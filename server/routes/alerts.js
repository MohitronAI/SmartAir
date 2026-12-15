const express = require('express');
const admin = require('../config/firebase');
const { timestampToMillis } = require('../services/deviceStatus');
const {
  AlertRuleValidationError,
  normalizeExistingAlertRule,
  validateAlertRule
} = require('../services/alertRules');
const {
  ACTIVE_KEYS,
  STATES,
  createAlertEvaluationJob,
  documentKey
} = require('../services/alertEngine');
const { recordFirestoreUsage } = require('../services/firestoreUsage');

const router = express.Router();
const severities = new Set(['low', 'medium', 'high', 'critical']);
const alertStatuses = new Set(['active', 'acknowledged', 'resolved']);
const editableRuleFields = new Set([
  'name',
  'type',
  'sensor',
  'moduleScope',
  'moduleId',
  'locationScope',
  'locationId',
  'operator',
  'threshold',
  'unit',
  'severity',
  'enabled',
  'persistenceCount',
  'cooldownMs'
]);

class AlertRequestValidationError extends Error {}

function toIso(value) {
  const millis = timestampToMillis(value);
  return millis == null ? null : new Date(millis).toISOString();
}

function logAlertError(operation, error) {
  console.error(`[alerts] ${operation} failed`, {
    code: typeof error?.code === 'string' ? error.code : 'alert_api_error'
  });
}

function serializeRule(snapshot) {
  const data = snapshot.data();
  return {
    id: snapshot.id,
    ...normalizeExistingAlertRule(data),
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
    archived: data.archived === true
  };
}

function serializeAlert(snapshot) {
  const data = snapshot.data();
  return {
    id: snapshot.id,
    ...data,
    type: data.type || 'threshold',
    sensor: data.sensor || data.parameter || null,
    measuredValue: data.measuredValue ?? data.observedValue ?? null,
    thresholdValue: data.thresholdValue ?? data.threshold ?? null,
    status: alertStatuses.has(data.status) ? data.status : 'active',
    severity: severities.has(data.severity) ? data.severity : null,
    isRead: data.isRead === true,
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
    firstTriggeredAt: toIso(data.firstTriggeredAt || data.createdAt),
    lastTriggeredAt: toIso(data.lastTriggeredAt || data.createdAt),
    acknowledgedAt: toIso(data.acknowledgedAt),
    resolvedAt: toIso(data.resolvedAt),
    readAt: toIso(data.readAt)
  };
}

function parseRulePayload(body) {
  try {
    return { rule: validateAlertRule(body), error: null };
  } catch (error) {
    if (error instanceof AlertRuleValidationError) return { rule: null, error: error.message };
    throw error;
  }
}

function normalizeRulePatch(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { rule: null, error: 'An alert rule update object is required.' };
  }
  if (Object.keys(patch).some(field => !editableRuleFields.has(field))) {
    return { rule: null, error: 'The alert rule update contains unsupported fields.' };
  }

  const existing = normalizeExistingAlertRule(current);
  const combined = { ...existing, ...patch };
  if (Object.hasOwn(patch, 'moduleId') && !Object.hasOwn(patch, 'moduleScope')) {
    combined.moduleScope = patch.moduleId ? 'module' : 'all';
  }
  if (Object.hasOwn(patch, 'locationId') && !Object.hasOwn(patch, 'locationScope')) {
    combined.locationScope = patch.locationId ? 'location' : 'all';
  }
  return parseRulePayload(combined);
}

async function validateRuleScope(transaction, rule, userId) {
  const refs = [];
  let moduleRef = null;
  let locationRef = null;
  if (rule.moduleScope === 'module') {
    moduleRef = admin.firestore.collection('modules').doc(rule.moduleId);
    refs.push(moduleRef);
  }
  if (rule.locationScope === 'location') {
    locationRef = admin.firestore.collection('locations').doc(rule.locationId);
    refs.push(locationRef);
  }
  const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
  let index = 0;
  let module = null;
  let location = null;
  if (moduleRef) module = snapshots[index++].exists ? snapshots[index - 1].data() : null;
  if (locationRef) location = snapshots[index].exists ? snapshots[index].data() : null;

  if (moduleRef && (!module || module.userId !== userId || module.archived || module.disabled)) {
    return 'The selected module is not available in your account.';
  }
  if (locationRef && (!location || location.userId !== userId || location.archived)) {
    return 'The selected location is not available in your account.';
  }
  if (module && location && module.locationId !== rule.locationId) {
    return 'The selected module is not assigned to the selected location.';
  }
  return null;
}

function parseDate(value, field) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 64) {
    throw new AlertRequestValidationError(`${field} must be a valid ISO date.`);
  }
  const millis = new Date(value).getTime();
  if (!Number.isFinite(millis)) throw new AlertRequestValidationError(`${field} must be a valid ISO date.`);
  return admin.Timestamp.fromMillis(millis);
}

function parseLimit(value) {
  if (value === undefined) return 25;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 100) {
    throw new AlertRequestValidationError('limit must be an integer between 1 and 100.');
  }
  return number;
}

function validateOptionalId(value, field) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > 150 || value.includes('/')) {
    throw new AlertRequestValidationError(`${field} is invalid.`);
  }
  return value;
}

router.get('/alert-rules', async (req, res) => {
  try {
    const snapshot = await admin.firestore.collection('alertRules')
      .where('userId', '==', req.user.uid)
      .get();
    recordFirestoreUsage({
      documentReads: snapshot.size,
      queryExecutions: 1,
      operation: 'api.alert_rules.list'
    });
    const rules = snapshot.docs
      .filter(document => req.query.includeArchived === 'true' || document.data().archived !== true)
      .map(serializeRule)
      .sort((left, right) => (Date.parse(right.createdAt) || 0) - (Date.parse(left.createdAt) || 0));
    return res.json({ success: true, rules });
  } catch (error) {
    logAlertError('list rules', error);
    return res.status(500).json({ error: 'Unable to load alert rules.' });
  }
});

router.post('/alert-rules', async (req, res) => {
  const parsed = parseRulePayload(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const ruleRef = admin.firestore.collection('alertRules').doc();
  const now = admin.Timestamp.now();

  try {
    let scopeError = null;
    await admin.firestore.runTransaction(async transaction => {
      scopeError = await validateRuleScope(transaction, parsed.rule, req.user.uid);
      if (scopeError) return;
      transaction.create(ruleRef, {
        ...parsed.rule,
        userId: req.user.uid,
        createdAt: admin.FieldValue.serverTimestamp(),
        updatedAt: admin.FieldValue.serverTimestamp(),
        archived: false
      });
      createAlertEvaluationJob(transaction, {
        kind: 'rule',
        userId: req.user.uid,
        ruleId: ruleRef.id,
        eventAt: now
      });
    });
    if (scopeError) return res.status(404).json({ error: scopeError });
    const saved = await ruleRef.get();
    recordFirestoreUsage({
      documentReads: 1 + Number(parsed.rule.moduleScope === 'module') + Number(parsed.rule.locationScope === 'location'),
      documentWrites: 2,
      backgroundWorkerOperations: 1,
      operation: 'api.alert_rules.create'
    });
    return res.status(201).json({ success: true, rule: serializeRule(saved) });
  } catch (error) {
    logAlertError('create rule', error);
    return res.status(500).json({ error: 'Unable to create alert rule.' });
  }
});

router.patch('/alert-rules/:ruleId', async (req, res) => {
  const ruleRef = admin.firestore.collection('alertRules').doc(req.params.ruleId);
  const now = admin.Timestamp.now();
  let responseStatus = 200;
  let responseError = null;

  try {
    await admin.firestore.runTransaction(async transaction => {
      const currentSnapshot = await transaction.get(ruleRef);
      if (!currentSnapshot.exists || currentSnapshot.data().userId !== req.user.uid) {
        responseStatus = 404;
        responseError = 'Alert rule not found.';
        return;
      }
      const parsed = normalizeRulePatch(currentSnapshot.data(), req.body);
      if (parsed.error) {
        responseStatus = 400;
        responseError = parsed.error;
        return;
      }
      const scopeError = await validateRuleScope(transaction, parsed.rule, req.user.uid);
      if (scopeError) {
        responseStatus = 404;
        responseError = scopeError;
        return;
      }
      transaction.update(ruleRef, {
        ...parsed.rule,
        updatedAt: admin.FieldValue.serverTimestamp()
      });
      createAlertEvaluationJob(transaction, {
        kind: 'rule',
        userId: req.user.uid,
        ruleId: ruleRef.id,
        resetPending: true,
        eventAt: now
      });
    });
    if (responseError) return res.status(responseStatus).json({ error: responseError });
    const saved = await ruleRef.get();
    recordFirestoreUsage({
      documentReads: 2 + Number(Object.hasOwn(req.body || {}, 'moduleId')) + Number(Object.hasOwn(req.body || {}, 'locationId')),
      documentWrites: 2,
      backgroundWorkerOperations: 1,
      operation: 'api.alert_rules.update'
    });
    return res.json({ success: true, rule: serializeRule(saved) });
  } catch (error) {
    logAlertError('update rule', error);
    return res.status(500).json({ error: 'Unable to update alert rule.' });
  }
});

router.delete('/alert-rules/:ruleId', async (req, res) => {
  const ruleRef = admin.firestore.collection('alertRules').doc(req.params.ruleId);
  const now = admin.Timestamp.now();
  try {
    const result = await admin.firestore.runTransaction(async transaction => {
      const snapshot = await transaction.get(ruleRef);
      if (!snapshot.exists || snapshot.data().userId !== req.user.uid) {
        return { notFound: true, documentReads: 1, documentWrites: 0 };
      }
      transaction.update(ruleRef, {
        enabled: false,
        archived: true,
        updatedAt: admin.FieldValue.serverTimestamp()
      });
      createAlertEvaluationJob(transaction, {
        kind: 'rule',
        userId: req.user.uid,
        ruleId: ruleRef.id,
        eventAt: now
      });
      return { notFound: false };
    });
    if (result.notFound) return res.status(404).json({ error: 'Alert rule not found.' });
    recordFirestoreUsage({
      documentReads: 1,
      documentWrites: 2,
      backgroundWorkerOperations: 1,
      operation: 'api.alert_rules.archive'
    });
    return res.json({ success: true });
  } catch (error) {
    logAlertError('archive rule', error);
    return res.status(500).json({ error: 'Unable to archive alert rule.' });
  }
});

router.get('/alerts/summary', async (req, res) => {
  try {
    const collection = admin.firestore.collection('alerts');
    const owner = collection.where('userId', '==', req.user.uid);
    const count = async query => (await query.count().get()).data().count;
    const [active, critical, acknowledged, resolved, unread] = await Promise.all([
      count(owner.where('status', '==', 'active')),
      count(owner.where('severity', '==', 'critical').where('status', 'in', ['active', 'acknowledged'])),
      count(owner.where('status', '==', 'acknowledged')),
      count(owner.where('status', '==', 'resolved')),
      count(owner.where('isRead', '==', false))
    ]);
    recordFirestoreUsage({
      queryExecutions: 5,
      queriesWithoutReadEstimate: 5,
      operation: 'api.alerts.summary'
    });
    return res.json({
      success: true,
      summary: { active, critical, acknowledged, resolved, unread }
    });
  } catch (error) {
    logAlertError('load summary', error);
    return res.status(500).json({ error: 'Unable to load alert summary.' });
  }
});

router.get('/alerts', async (req, res) => {
  try {
    const limit = parseLimit(req.query.limit);
    const cursor = validateOptionalId(req.query.cursor, 'cursor');
    const moduleId = validateOptionalId(req.query.moduleId, 'moduleId');
    const locationId = validateOptionalId(req.query.locationId, 'locationId');
    const status = req.query.status === undefined || req.query.status === 'all' ? null : req.query.status;
    const severity = req.query.severity === undefined || req.query.severity === 'all'
      ? null
      : req.query.severity;
    if (status && !alertStatuses.has(status)) throw new AlertRequestValidationError('status is invalid.');
    if (severity && !severities.has(severity)) throw new AlertRequestValidationError('severity is invalid.');
    const startAt = parseDate(req.query.startAt, 'startAt');
    const endAt = parseDate(req.query.endAt, 'endAt');
    if (startAt && endAt && startAt.toMillis() >= endAt.toMillis()) {
      throw new AlertRequestValidationError('endAt must be after startAt.');
    }

    let query = admin.firestore.collection('alerts').where('userId', '==', req.user.uid);
    if (status) query = query.where('status', '==', status);
    if (severity) query = query.where('severity', '==', severity);
    if (moduleId) query = query.where('moduleId', '==', moduleId);
    if (locationId) query = query.where('locationId', '==', locationId);
    if (startAt) query = query.where('createdAt', '>=', startAt);
    if (endAt) query = query.where('createdAt', '<', endAt);
    query = query.orderBy('createdAt', 'desc');

    if (cursor) {
      const cursorSnapshot = await admin.firestore.collection('alerts').doc(cursor).get();
      recordFirestoreUsage({ documentReads: 1, operation: 'api.alerts.cursor' });
      if (!cursorSnapshot.exists || cursorSnapshot.data().userId !== req.user.uid) {
        throw new AlertRequestValidationError('cursor is invalid.');
      }
      query = query.startAfter(cursorSnapshot);
    }

    const snapshot = await query.limit(limit + 1).get();
    recordFirestoreUsage({
      documentReads: snapshot.size,
      queryExecutions: 1,
      operation: 'api.alerts.list'
    });
    const hasMore = snapshot.docs.length > limit;
    const page = snapshot.docs.slice(0, limit);
    return res.json({
      success: true,
      alerts: page.map(serializeAlert),
      hasMore,
      nextCursor: hasMore ? page[page.length - 1].id : null
    });
  } catch (error) {
    if (error instanceof AlertRequestValidationError) {
      return res.status(400).json({ error: error.message });
    }
    logAlertError('list alerts', error);
    return res.status(500).json({ error: 'Unable to load alerts.' });
  }
});

router.get('/alerts/:alertId', async (req, res) => {
  try {
    const snapshot = await admin.firestore.collection('alerts').doc(req.params.alertId).get();
    recordFirestoreUsage({ documentReads: 1, operation: 'api.alerts.get' });
    if (!snapshot.exists || snapshot.data().userId !== req.user.uid) {
      return res.status(404).json({ error: 'Alert not found.' });
    }
    return res.json({ success: true, alert: serializeAlert(snapshot) });
  } catch (error) {
    logAlertError('get alert', error);
    return res.status(500).json({ error: 'Unable to load alert.' });
  }
});

router.patch('/alerts/:alertId/acknowledge', async (req, res) => {
  const alertRef = admin.firestore.collection('alerts').doc(req.params.alertId);
  try {
    const result = await admin.firestore.runTransaction(async transaction => {
      const snapshot = await transaction.get(alertRef);
      if (!snapshot.exists || snapshot.data().userId !== req.user.uid) {
        return { notFound: true, documentReads: 1, documentWrites: 0 };
      }
      const alert = snapshot.data();
      if (alert.status === 'resolved') return { conflict: true, documentReads: 1, documentWrites: 0 };
      if (alert.status !== 'acknowledged') {
        const now = admin.Timestamp.now();
        transaction.update(alertRef, {
          status: 'acknowledged',
          acknowledgedAt: now,
          acknowledgedBy: req.user.uid,
          isRead: true,
          readAt: now,
          updatedAt: now
        });
      }
      return { notFound: false, documentReads: 1, documentWrites: alert.status === 'acknowledged' ? 0 : 1 };
    });
    recordFirestoreUsage({
      documentReads: result.documentReads,
      documentWrites: result.documentWrites,
      operation: 'api.alerts.acknowledge'
    });
    if (result.notFound) return res.status(404).json({ error: 'Alert not found.' });
    if (result.conflict) return res.status(409).json({ error: 'Resolved alerts cannot be acknowledged.' });
    return res.json({ success: true });
  } catch (error) {
    logAlertError('acknowledge alert', error);
    return res.status(500).json({ error: 'Unable to acknowledge alert.' });
  }
});

router.patch('/alerts/:alertId/resolve', async (req, res) => {
  const alertRef = admin.firestore.collection('alerts').doc(req.params.alertId);
  try {
    const result = await admin.firestore.runTransaction(async transaction => {
      const snapshot = await transaction.get(alertRef);
      if (!snapshot.exists || snapshot.data().userId !== req.user.uid) {
        return { notFound: true, documentReads: 1, documentWrites: 0, documentDeletes: 0 };
      }
      const alert = snapshot.data();
      if (alert.status === 'resolved') {
        return { notFound: false, alreadyResolved: true, documentReads: 1, documentWrites: 0, documentDeletes: 0 };
      }
      const now = admin.Timestamp.now();
      const hasEvaluationState = typeof alert.ruleId === 'string' && typeof alert.moduleId === 'string';
      const stateId = hasEvaluationState ? documentKey(alert.ruleId, alert.moduleId) : null;
      const keyRef = stateId ? admin.firestore.collection(ACTIVE_KEYS).doc(stateId) : null;
      const stateRef = stateId ? admin.firestore.collection(STATES).doc(stateId) : null;
      const [keySnapshot, stateSnapshot] = stateId
        ? await Promise.all([transaction.get(keyRef), transaction.get(stateRef)])
        : [null, null];
      transaction.update(alertRef, {
        status: 'resolved',
        resolvedAt: now,
        resolvedBy: req.user.uid,
        resolutionReason: 'user_resolved',
        updatedAt: now
      });
      const deleteActiveKey = Boolean(keySnapshot?.exists && keySnapshot.data().alertId === alertRef.id);
      if (deleteActiveKey) transaction.delete(keyRef);
      if (stateRef) {
        transaction.set(stateRef, {
          userId: req.user.uid,
          ruleId: alert.ruleId,
          moduleId: alert.moduleId,
          pendingCount: 0,
          lastResolvedAt: now,
          updatedAt: now,
          ...(stateSnapshot.exists ? {} : { createdAt: now })
        }, { merge: true });
      }
      return {
        notFound: false,
        documentReads: 1 + (stateId ? 2 : 0),
        documentWrites: 1 + (stateRef ? 1 : 0),
        documentDeletes: Number(deleteActiveKey)
      };
    });
    recordFirestoreUsage({
      documentReads: result.documentReads,
      documentWrites: result.documentWrites,
      documentDeletes: result.documentDeletes,
      operation: 'api.alerts.resolve'
    });
    if (result.notFound) return res.status(404).json({ error: 'Alert not found.' });
    return res.json({ success: true, alreadyResolved: Boolean(result.alreadyResolved) });
  } catch (error) {
    logAlertError('resolve alert', error);
    return res.status(500).json({ error: 'Unable to resolve alert.' });
  }
});

router.patch('/alerts/:alertId/read', async (req, res) => {
  const alertRef = admin.firestore.collection('alerts').doc(req.params.alertId);
  try {
    const result = await admin.firestore.runTransaction(async transaction => {
      const snapshot = await transaction.get(alertRef);
      if (!snapshot.exists || snapshot.data().userId !== req.user.uid) {
        return { notFound: true, documentReads: 1, documentWrites: 0 };
      }
      const now = admin.Timestamp.now();
      transaction.update(alertRef, { isRead: true, readAt: now, updatedAt: now });
      return { notFound: false, documentReads: 1, documentWrites: 1 };
    });
    recordFirestoreUsage({
      documentReads: result.documentReads,
      documentWrites: result.documentWrites,
      operation: 'api.alerts.mark_read'
    });
    if (result.notFound) return res.status(404).json({ error: 'Alert not found.' });
    return res.json({ success: true });
  } catch (error) {
    logAlertError('mark alert read', error);
    return res.status(500).json({ error: 'Unable to mark alert as read.' });
  }
});

module.exports = router;
