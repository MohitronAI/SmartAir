const crypto = require('node:crypto');
const admin = require('../config/firebase');
const {
  calculateDeviceStatus,
  getDeviceOfflineTimeoutMs,
  timestampToMillis
} = require('./deviceStatus');
const {
  HEALTH_SENSORS,
  THRESHOLD_SENSORS,
  normalizeExistingAlertRule
} = require('./alertRules');
const { recordFirestoreUsage } = require('./firestoreUsage');

const JOBS = 'alertEvaluationJobs';
const STATES = 'alertEvaluationStates';
const ACTIVE_KEYS = 'alertActiveKeys';
const MAX_ATTEMPTS = 8;
const JOB_LEASE_MS = 60_000;
const DEFAULT_WORKER_POLL_INTERVAL_MS = 60_000;
const DEFAULT_WORKER_BATCH_SIZE = 50;
const DEFAULT_WORKER_CONCURRENCY = 5;
const ACTIVE_WORKER_POLL_INTERVAL_MS = 1_000;
const MIN_WORKER_POLL_INTERVAL_MS = 1_000;
const MAX_WORKER_POLL_INTERVAL_MS = 86_400_000;
const MAX_WORKER_BATCH_SIZE = 100;
const MAX_WORKER_CONCURRENCY = 10;
const WORKER_FAILURE_BACKOFF_BASE_MS = 5_000;
const WORKER_FAILURE_BACKOFF_MAX_MS = 300_000;
const SAFE_WORKER_OPERATIONS = new Set([
  'pending_queue_query',
  'expired_lease_query'
]);
const SAFE_DIAGNOSTICS = new Set([
  'Firestore reported an index-related precondition; verify the query and configured index.',
  'Firestore returned FAILED_PRECONDITION; the sanitized log cannot determine the underlying cause.',
  'Firestore reported resource exhaustion or a quota limit.',
  'Firestore denied the operation; verify the backend service identity and IAM permissions.',
  'Firestore is unavailable; verify service connectivity.',
  'A dependency reported an HTTP rate or quota limit.',
  'A dependency returned an HTTP server error.',
  'Worker operation failed; original error message suppressed for safety.'
]);
const FIRESTORE_ERROR_CODES = new Set([
  'cancelled',
  'unknown',
  'invalid-argument',
  'deadline-exceeded',
  'not-found',
  'already-exists',
  'permission-denied',
  'resource-exhausted',
  'failed-precondition',
  'aborted',
  'out-of-range',
  'unimplemented',
  'internal',
  'unavailable',
  'data-loss',
  'unauthenticated'
]);
const TRANSPORT_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE'
]);

function isAlertWorkerEnabled(value = process.env.ALERT_WORKER_ENABLED) {
  if (value === undefined || value === null || String(value).trim() === '') return true;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error('ALERT_WORKER_ENABLED must be true or false.');
}

function getWorkerPollIntervalMs(value = process.env.ALERT_EVALUATION_POLL_INTERVAL_MS) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return DEFAULT_WORKER_POLL_INTERVAL_MS;
  }

  const intervalMs = Number(value);
  if (
    !Number.isSafeInteger(intervalMs)
    || intervalMs < MIN_WORKER_POLL_INTERVAL_MS
    || intervalMs > MAX_WORKER_POLL_INTERVAL_MS
  ) {
    throw new RangeError(
      `ALERT_EVALUATION_POLL_INTERVAL_MS must be an integer between ${MIN_WORKER_POLL_INTERVAL_MS} and ${MAX_WORKER_POLL_INTERVAL_MS}.`
    );
  }
  return intervalMs;
}

function getWorkerBatchSize(value = process.env.ALERT_EVALUATION_BATCH_SIZE) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return DEFAULT_WORKER_BATCH_SIZE;
  }

  const batchSize = Number(value);
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > MAX_WORKER_BATCH_SIZE) {
    throw new RangeError(
      `ALERT_EVALUATION_BATCH_SIZE must be an integer between 1 and ${MAX_WORKER_BATCH_SIZE}.`
    );
  }
  return batchSize;
}

function getWorkerConcurrency(value = process.env.ALERT_EVALUATION_CONCURRENCY) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return DEFAULT_WORKER_CONCURRENCY;
  }

  const concurrency = Number(value);
  if (
    !Number.isSafeInteger(concurrency)
    || concurrency < 1
    || concurrency > MAX_WORKER_CONCURRENCY
  ) {
    throw new RangeError(
      `ALERT_EVALUATION_CONCURRENCY must be an integer between 1 and ${MAX_WORKER_CONCURRENCY}.`
    );
  }
  return concurrency;
}

function getErrorStatus(error) {
  return [
    error?.statusCode,
    error?.status,
    error?.response?.status
  ]
    .map(value => {
      if (typeof value === 'number') return value;
      return typeof value === 'string' && /^\d{3}$/.test(value.trim())
        ? Number(value)
        : null;
    })
    .find(value => Number.isInteger(value) && value >= 100 && value <= 599);
}

function getSafeDiagnosticMessage(error) {
  const rawCode = error?.code;
  const code = typeof rawCode === 'number'
    ? rawCode
    : typeof rawCode === 'string'
      ? rawCode.toLowerCase().replace(/^firestore\//, '')
      : '';
  const message = typeof error?.message === 'string' ? error.message.toLowerCase() : '';

  if (code === 9 || code === '9' || code === 'failed-precondition') {
    if (message.includes('index')) {
      return 'Firestore reported an index-related precondition; verify the query and configured index.';
    }
    return 'Firestore returned FAILED_PRECONDITION; the sanitized log cannot determine the underlying cause.';
  }
  if (code === 8 || code === '8' || code === 'resource-exhausted') {
    return 'Firestore reported resource exhaustion or a quota limit.';
  }
  if (code === 7 || code === '7' || code === 'permission-denied') {
    return 'Firestore denied the operation; verify the backend service identity and IAM permissions.';
  }
  if (code === 14 || code === '14' || code === 'unavailable') {
    return 'Firestore is unavailable; verify service connectivity.';
  }
  if (getErrorStatus(error) === 429) {
    return 'A dependency reported an HTTP rate or quota limit.';
  }
  if (getErrorStatus(error) >= 500) {
    return 'A dependency returned an HTTP server error.';
  }
  return 'Worker operation failed; original error message suppressed for safety.';
}

function safeErrorDetails(error, fallbackCode) {
  const details = {};
  const code = error?.code;
  if (typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 16) {
    details.code = code;
  } else if (
    typeof code === 'string'
    && (
      (/^\d{1,2}$/.test(code) && Number(code) <= 16)
      || FIRESTORE_ERROR_CODES.has(code.toLowerCase())
      || FIRESTORE_ERROR_CODES.has(code.toLowerCase().replace(/^firestore\//, ''))
      || TRANSPORT_ERROR_CODES.has(code.toUpperCase())
    )
  ) {
    details.code = code;
  } else {
    details.code = fallbackCode;
  }

  details.diagnostic = getSafeDiagnosticMessage(error);
  if (SAFE_DIAGNOSTICS.has(error?.safeDiagnostic)) {
    details.diagnostic = error.safeDiagnostic;
  }
  if (SAFE_WORKER_OPERATIONS.has(error?.workerOperation)) {
    details.operation = error.workerOperation;
  }
  const status = getErrorStatus(error);
  if (status !== undefined) {
    details.status = status;
  }
  return details;
}

function documentKey(ruleId, moduleId) {
  return crypto.createHash('sha256').update(`${ruleId}\u0000${moduleId}`).digest('hex');
}

function timestampAt(millis) {
  return admin.Timestamp.fromMillis(millis);
}

function createAlertEvaluationJob(transaction, data) {
  if (!isAlertWorkerEnabled()) return null;
  const ref = admin.firestore.collection(JOBS).doc();
  const now = Date.now();
  transaction.create(ref, {
    ...data,
    status: 'pending',
    attempts: 0,
    nextAttemptAt: timestampAt(now),
    createdAt: admin.FieldValue.serverTimestamp(),
    updatedAt: admin.FieldValue.serverTimestamp()
  });
  return ref;
}

function ruleAppliesToModule(rule, module) {
  if (module.archived === true || module.disabled === true || module.status === 'disabled') return false;
  if (rule.moduleScope === 'module' && rule.moduleId !== module.id) return false;
  if (rule.locationScope === 'location' && rule.locationId !== module.locationId) return false;
  return true;
}

function eventValue(rule, { kind, module, reading, job, now }) {
  if (rule.type === 'device_offline') {
    if (!['reading', 'diagnostics', 'status', 'rule', 'module'].includes(kind)) return null;
    if (kind === 'status' && job.deviceStatus !== calculateDeviceStatus(module, now)) return null;
    const status = calculateDeviceStatus(module, now);
    if (status === 'disabled' || status === 'never_connected') {
      return { matched: null, reason: 'no-current-status' };
    }
    const evidenceAt = kind === 'status'
      ? now
      : timestampToMillis(reading?.timestamp) || now;
    return {
      matched: status === 'offline',
      evidenceAt,
      measuredValue: status,
      thresholdValue: null,
      unit: null,
      message: `${module.name || module.deviceId} is ${status} according to the configured device-status timeout.`
    };
  }

  if (rule.type === 'threshold') {
    if (!['reading', 'rule', 'module'].includes(kind) || !reading) return null;
    const sensor = THRESHOLD_SENSORS[rule.sensor];
    const value = reading[rule.sensor];
    if (!sensor || typeof value !== 'number' || !Number.isFinite(value) || value < sensor.min || value > sensor.max) {
      return null;
    }
    const evidenceAt = timestampToMillis(reading.timestamp);
    if (evidenceAt == null) return null;
    const matched = rule.operator === 'above'
      ? value > rule.threshold
      : value < rule.threshold;
    return {
      matched,
      evidenceAt,
      measuredValue: value,
      thresholdValue: rule.threshold,
      unit: sensor.unit,
      message: `${module.name || module.deviceId} reported ${value} ${sensor.unit}; threshold ${rule.operator} ${rule.threshold} ${sensor.unit}.`
    };
  }

  if (rule.type === 'sensor_health') {
    if (!['reading', 'diagnostics', 'rule', 'module'].includes(kind)) return null;
    const diagnostics = kind === 'reading' ? reading?.diagnostics : module.sensorDiagnostics;
    const health = diagnostics?.health?.[rule.sensor];
    if (health === 'unknown' || typeof health !== 'string') return null;
    const evidenceAt = kind === 'reading'
      ? timestampToMillis(reading?.timestamp)
      : timestampToMillis(module.sensorDiagnosticsAt);
    if (evidenceAt == null) return null;
    const fault = diagnostics?.faults?.[rule.sensor] || 'none';
    const sensorLabel = HEALTH_SENSORS[rule.sensor] || rule.sensor;
    return {
      matched: health === 'warning' || health === 'fault',
      evidenceAt,
      measuredValue: health,
      thresholdValue: null,
      unit: null,
      message: `${module.name || module.deviceId}: ${sensorLabel} health is ${health}${fault !== 'none' ? ` (${fault})` : ''}.`
    };
  }

  return null;
}

function isFreshEvidence(evidenceAt, now) {
  return Number.isFinite(evidenceAt)
    && now - evidenceAt >= 0
    && now - evidenceAt <= getDeviceOfflineTimeoutMs();
}

async function resolveActiveKey(keyRef, now, reason) {
  return admin.firestore.runTransaction(async transaction => {
    const keySnapshot = await transaction.get(keyRef);
    if (!keySnapshot.exists) return false;
    const key = keySnapshot.data();
    const alertRef = admin.firestore.collection('alerts').doc(key.alertId);
    const stateRef = admin.firestore.collection(STATES).doc(key.stateId);
    const [alertSnapshot, stateSnapshot] = await Promise.all([
      transaction.get(alertRef),
      transaction.get(stateRef)
    ]);
    const resolvedAt = timestampAt(now);
    if (alertSnapshot.exists && alertSnapshot.data().status !== 'resolved') {
      transaction.update(alertRef, {
        status: 'resolved',
        resolvedAt,
        resolutionReason: reason,
        updatedAt: resolvedAt
      });
    }
    transaction.delete(keyRef);
    transaction.set(stateRef, {
      userId: key.userId,
      ruleId: key.ruleId,
      moduleId: key.moduleId,
      pendingCount: 0,
      lastResolvedAt: resolvedAt,
      updatedAt: resolvedAt,
      ...(stateSnapshot.exists ? {} : { createdAt: resolvedAt })
    }, { merge: true });
    return true;
  });
}

async function resolveRuleAlerts(ruleId, userId, now, reason) {
  const [keys, states] = await Promise.all([
    admin.firestore.collection(ACTIVE_KEYS)
      .where('userId', '==', userId)
      .where('ruleId', '==', ruleId)
      .get(),
    admin.firestore.collection(STATES)
      .where('userId', '==', userId)
      .where('ruleId', '==', ruleId)
      .get()
  ]);
  for (const key of keys.docs) await resolveActiveKey(key.ref, now, reason);
  await resetPendingStates(states.docs, now, reason);
}

async function resolveModuleAlerts(moduleId, userId, now, reason) {
  const [keys, states] = await Promise.all([
    admin.firestore.collection(ACTIVE_KEYS)
      .where('userId', '==', userId)
      .where('moduleId', '==', moduleId)
      .get(),
    admin.firestore.collection(STATES)
      .where('userId', '==', userId)
      .where('moduleId', '==', moduleId)
      .get()
  ]);
  for (const key of keys.docs) await resolveActiveKey(key.ref, now, reason);
  await resetPendingStates(states.docs, now, reason);
}

async function resetPendingStates(states, now, reason) {
  for (let offset = 0; offset < states.length; offset += 400) {
    const batch = admin.firestore.batch();
    for (const state of states.slice(offset, offset + 400)) {
      batch.update(state.ref, {
        pendingCount: 0,
        lastResetReason: reason,
        updatedAt: timestampAt(now)
      });
    }
    await batch.commit();
  }
}

async function evaluateRuleForModule(ruleRef, moduleRef, { kind, job, now }) {
  const stateId = documentKey(ruleRef.id, moduleRef.id);
  const stateRef = admin.firestore.collection(STATES).doc(stateId);
  const activeKeyRef = admin.firestore.collection(ACTIVE_KEYS).doc(stateId);
  const newAlertRef = admin.firestore.collection('alerts').doc();

  return admin.firestore.runTransaction(async transaction => {
    const [ruleSnapshot, moduleSnapshot] = await Promise.all([
      transaction.get(ruleRef),
      transaction.get(moduleRef)
    ]);
    if (!ruleSnapshot.exists || !moduleSnapshot.exists) return false;

    const rawRule = ruleSnapshot.data();
    const rule = normalizeExistingAlertRule(rawRule);
    const module = { id: moduleSnapshot.id, ...moduleSnapshot.data() };
    if (
      rawRule.userId !== job.userId
      || rawRule.enabled !== true
      || rawRule.archived === true
    ) {
      return false;
    }
    if (!ruleAppliesToModule(rule, module)) return false;

    let reading = null;
    if (kind === 'reading' && job.readingId) {
      const readingSnapshot = await transaction.get(moduleRef.collection('readings').doc(job.readingId));
      reading = readingSnapshot.exists ? readingSnapshot.data() : null;
    } else if (kind === 'rule' && rule.type === 'threshold') {
      const readings = await transaction.get(
        moduleRef.collection('readings').orderBy('timestamp', 'desc').limit(1)
      );
      reading = readings.empty ? null : readings.docs[0].data();
    }

    const [stateSnapshot, activeKeySnapshot] = await Promise.all([
      transaction.get(stateRef),
      transaction.get(activeKeyRef)
    ]);
    const activeKey = activeKeySnapshot.exists ? activeKeySnapshot.data() : null;
    const activeAlertRef = activeKey
      ? admin.firestore.collection('alerts').doc(activeKey.alertId)
      : null;
    const activeAlertSnapshot = activeAlertRef ? await transaction.get(activeAlertRef) : null;
    const activeAlert = activeAlertSnapshot?.exists ? activeAlertSnapshot.data() : null;

    const value = eventValue(rule, { kind, module, reading, job, now });
    if (!value || value.matched == null || !Number.isFinite(value.evidenceAt)) {
      if (kind === 'reading' && rule.type === 'threshold' && reading) {
        const evidenceAt = timestampToMillis(reading.timestamp);
        const previousEvidenceAt = stateSnapshot.exists
          ? timestampToMillis(stateSnapshot.data().lastEvidenceAt)
          : null;
        if (evidenceAt != null && (previousEvidenceAt == null || evidenceAt > previousEvidenceAt)) {
          const nowTimestamp = timestampAt(now);
          transaction.set(stateRef, {
            userId: job.userId,
            ruleId: ruleRef.id,
            moduleId: moduleRef.id,
            pendingCount: 0,
            lastEvidenceAt: timestampAt(evidenceAt),
            updatedAt: nowTimestamp,
            ...(stateSnapshot.exists ? {} : { createdAt: nowTimestamp })
          }, { merge: true });
        }
      }
      return false;
    }
    if (!isFreshEvidence(value.evidenceAt, now)) return false;
    if (kind === 'reading' && rule.type !== 'device_offline') {
      const ruleCreatedAt = timestampToMillis(rawRule.createdAt);
      const ruleUpdatedAt = timestampToMillis(rawRule.updatedAt);
      if (
        (ruleCreatedAt != null && ruleCreatedAt > value.evidenceAt)
        || (ruleUpdatedAt != null && ruleUpdatedAt > value.evidenceAt)
      ) {
        return false;
      }
    }
    if (['rule', 'module'].includes(kind) && rule.type !== 'device_offline') {
      const status = calculateDeviceStatus(module, now);
      if (status !== 'online') return false;
    }

    const state = stateSnapshot.exists ? stateSnapshot.data() : {};
    const previousEvidenceAt = timestampToMillis(state.lastEvidenceAt);
    const isNewEvidence = previousEvidenceAt == null || value.evidenceAt > previousEvidenceAt;
    const isSameRuleRecheck = kind === 'rule' && previousEvidenceAt === value.evidenceAt;
    if (!isNewEvidence && !isSameRuleRecheck) return false;

    const nowTimestamp = timestampAt(now);
    if (!value.matched) {
      if (activeAlert && activeAlert.status !== 'resolved') {
        transaction.update(activeAlertRef, {
          status: 'resolved',
          resolvedAt: nowTimestamp,
          resolutionReason: 'condition_normal',
          updatedAt: nowTimestamp
        });
        transaction.delete(activeKeyRef);
      } else if (activeKeySnapshot.exists) {
        transaction.delete(activeKeyRef);
      }
      transaction.set(stateRef, {
        userId: job.userId,
        ruleId: ruleRef.id,
        moduleId: moduleRef.id,
        pendingCount: 0,
        lastEvidenceAt: timestampAt(value.evidenceAt),
        ...(activeAlert || stateSnapshot.exists ? {} : { createdAt: nowTimestamp }),
        ...(activeAlert && activeAlert.status !== 'resolved' ? { lastResolvedAt: nowTimestamp } : {}),
        updatedAt: nowTimestamp
      }, { merge: true });
      return true;
    }

    const pendingCount = (Number.isInteger(state.pendingCount) ? state.pendingCount : 0)
      + (isNewEvidence ? 1 : 0);
    if (activeAlert && activeAlert.status !== 'resolved') {
      transaction.update(activeAlertRef, {
        title: makeAlertTitle(rule),
        message: value.message,
        measuredValue: value.measuredValue,
        thresholdValue: value.thresholdValue,
        unit: value.unit,
        severity: rule.severity,
        lastTriggeredAt: nowTimestamp,
        updatedAt: nowTimestamp
      });
      transaction.set(stateRef, {
        userId: job.userId,
        ruleId: ruleRef.id,
        moduleId: moduleRef.id,
        pendingCount: 0,
        lastEvidenceAt: timestampAt(value.evidenceAt),
        updatedAt: nowTimestamp
      }, { merge: true });
      return true;
    }

    const lastResolvedAt = timestampToMillis(state.lastResolvedAt) || 0;
    if (
      pendingCount < rule.persistenceCount
      || now - lastResolvedAt < rule.cooldownMs
    ) {
      transaction.set(stateRef, {
        userId: job.userId,
        ruleId: ruleRef.id,
        moduleId: moduleRef.id,
        pendingCount,
        lastEvidenceAt: timestampAt(value.evidenceAt),
        updatedAt: nowTimestamp,
        ...(stateSnapshot.exists ? {} : { createdAt: nowTimestamp })
      }, { merge: true });
      return true;
    }

    const alert = {
      userId: job.userId,
      ruleId: ruleRef.id,
      moduleId: moduleRef.id,
      deviceId: module.deviceId,
      locationId: module.locationId || null,
      type: rule.type,
      sensor: rule.sensor,
      severity: rule.severity,
      title: makeAlertTitle(rule),
      message: value.message,
      measuredValue: value.measuredValue,
      thresholdValue: value.thresholdValue,
      unit: value.unit,
      status: 'active',
      isRead: false,
      firstTriggeredAt: nowTimestamp,
      lastTriggeredAt: nowTimestamp,
      acknowledgedAt: null,
      acknowledgedBy: null,
      resolvedAt: null,
      createdAt: nowTimestamp,
      updatedAt: nowTimestamp
    };
    transaction.create(newAlertRef, alert);
    transaction.set(activeKeyRef, {
      userId: job.userId,
      ruleId: ruleRef.id,
      moduleId: moduleRef.id,
      alertId: newAlertRef.id,
      stateId,
      createdAt: nowTimestamp
    });
    transaction.set(stateRef, {
      userId: job.userId,
      ruleId: ruleRef.id,
      moduleId: moduleRef.id,
      pendingCount: 0,
      lastEvidenceAt: timestampAt(value.evidenceAt),
      lastTriggeredAt: nowTimestamp,
      updatedAt: nowTimestamp,
      ...(stateSnapshot.exists ? {} : { createdAt: nowTimestamp })
    }, { merge: true });
    return true;
  });
}

function makeAlertTitle(rule) {
  if (rule.type === 'device_offline') return 'Module offline';
  if (rule.type === 'sensor_health') {
    return `${HEALTH_SENSORS[rule.sensor] || rule.sensor} unhealthy`;
  }
  const sensor = THRESHOLD_SENSORS[rule.sensor];
  return `${sensor?.label || rule.sensor} ${rule.operator} threshold`;
}

async function processModuleEvent(job, now) {
  const moduleRef = admin.firestore.collection('modules').doc(job.moduleId);
  const moduleSnapshot = await moduleRef.get();
  if (!moduleSnapshot.exists || moduleSnapshot.data().userId !== job.userId) return;
  const module = { id: moduleSnapshot.id, ...moduleSnapshot.data() };
  if (module.archived === true || module.disabled === true || module.status === 'disabled') {
    await resolveModuleAlerts(module.id, job.userId, now, 'module_disabled_or_archived');
    return;
  }
  if (job.kind === 'status' && job.deviceStatus === 'offline') {
    const states = await admin.firestore.collection(STATES)
      .where('userId', '==', job.userId)
      .where('moduleId', '==', job.moduleId)
      .get();
    await resetPendingStates(states.docs, now, 'device_offline');
  }

  const rules = await getEnabledRules(job.userId, job.batchContext);
  const applicableRuleIds = new Set();
  for (const ruleSnapshot of rules.docs) {
    const rule = normalizeExistingAlertRule(ruleSnapshot.data());
    if (!ruleAppliesToModule(rule, module)) continue;
    applicableRuleIds.add(ruleSnapshot.id);
    if (job.kind === 'status' && rule.type !== 'device_offline') continue;
    if (job.kind === 'diagnostics' && rule.type !== 'sensor_health' && rule.type !== 'device_offline') continue;
    if (['reading', 'module'].includes(job.kind) && !['threshold', 'sensor_health', 'device_offline'].includes(rule.type)) continue;
    await evaluateRuleForModule(ruleSnapshot.ref, moduleRef, { kind: job.kind, job, now });
  }
  if (job.kind === 'module') {
    const activeKeys = await admin.firestore.collection(ACTIVE_KEYS)
      .where('userId', '==', job.userId)
      .where('moduleId', '==', job.moduleId)
      .get();
    for (const keySnapshot of activeKeys.docs) {
      if (!applicableRuleIds.has(keySnapshot.data().ruleId)) {
        await resolveActiveKey(keySnapshot.ref, now, 'rule_scope_changed');
      }
    }
    const states = await admin.firestore.collection(STATES)
      .where('userId', '==', job.userId)
      .where('moduleId', '==', job.moduleId)
      .get();
    await resetPendingStates(
      states.docs.filter(state => !applicableRuleIds.has(state.data().ruleId)),
      now,
      'rule_scope_changed'
    );
  }
}

function getEnabledRules(userId, batchContext) {
  if (!batchContext) {
    return admin.firestore.collection('alertRules')
      .where('userId', '==', userId)
      .where('enabled', '==', true)
      .get();
  }

  if (!batchContext.enabledRules.has(userId)) {
    batchContext.enabledRules.set(
      userId,
      admin.firestore.collection('alertRules')
        .where('userId', '==', userId)
        .where('enabled', '==', true)
        .get()
    );
  }
  return batchContext.enabledRules.get(userId);
}

async function processRuleChange(job, now) {
  const ruleRef = admin.firestore.collection('alertRules').doc(job.ruleId);
  const ruleSnapshot = await ruleRef.get();
  if (!ruleSnapshot.exists || ruleSnapshot.data().userId !== job.userId) {
    await resolveRuleAlerts(job.ruleId, job.userId, now, 'rule_removed');
    return;
  }

  const rawRule = ruleSnapshot.data();
  if (rawRule.enabled !== true || rawRule.archived === true) {
    await resolveRuleAlerts(job.ruleId, job.userId, now, 'rule_disabled');
    return;
  }

  const rule = normalizeExistingAlertRule(rawRule);
  if (job.resetPending === true) {
    const states = await admin.firestore.collection(STATES)
      .where('userId', '==', job.userId)
      .where('ruleId', '==', job.ruleId)
      .get();
    await resetPendingStates(states.docs, now, 'rule_updated');
  }
  const modules = await admin.firestore.collection('modules')
    .where('userId', '==', job.userId)
    .get();
  const applicableIds = new Set();
  for (const moduleSnapshot of modules.docs) {
    const module = { id: moduleSnapshot.id, ...moduleSnapshot.data() };
    if (!ruleAppliesToModule(rule, module)) continue;
    applicableIds.add(module.id);
    await evaluateRuleForModule(ruleRef, moduleSnapshot.ref, { kind: 'rule', job, now });
  }

  const activeKeys = await admin.firestore.collection(ACTIVE_KEYS)
    .where('userId', '==', job.userId)
    .where('ruleId', '==', job.ruleId)
    .get();
  for (const keySnapshot of activeKeys.docs) {
    if (!applicableIds.has(keySnapshot.data().moduleId)) {
      await resolveActiveKey(keySnapshot.ref, now, 'rule_scope_changed');
    }
  }
  const states = await admin.firestore.collection(STATES)
    .where('userId', '==', job.userId)
    .where('ruleId', '==', job.ruleId)
    .get();
  await resetPendingStates(
    states.docs.filter(state => !applicableIds.has(state.data().moduleId)),
    now,
    'rule_scope_changed'
  );
}

async function claimJob(jobRef, now) {
  const leaseToken = crypto.randomUUID();
  return admin.firestore.runTransaction(async transaction => {
    const snapshot = await transaction.get(jobRef);
    if (!snapshot.exists) return null;
    const job = snapshot.data();
    if (job.status === 'done' || job.status === 'failed') return null;
    if (job.status === 'pending' && timestampToMillis(job.nextAttemptAt) > now) return null;
    if (job.status === 'processing' && timestampToMillis(job.leaseUntil) > now) return null;
    const attempts = (Number.isInteger(job.attempts) ? job.attempts : 0) + 1;
    transaction.update(jobRef, {
      status: 'processing',
      attempts,
      leaseToken,
      leaseUntil: timestampAt(now + JOB_LEASE_MS),
      updatedAt: timestampAt(now)
    });
    return { ...job, attempts, leaseToken };
  });
}

async function finishJob(jobRef, leaseToken, now) {
  await admin.firestore.runTransaction(async transaction => {
    const snapshot = await transaction.get(jobRef);
    if (!snapshot.exists || snapshot.data().leaseToken !== leaseToken) return;
    transaction.update(jobRef, {
      status: 'done',
      completedAt: timestampAt(now),
      updatedAt: timestampAt(now),
      leaseToken: admin.FieldValue.delete(),
      leaseUntil: admin.FieldValue.delete(),
      lastErrorCode: admin.FieldValue.delete()
    });
  });
}

async function retryJob(jobRef, claim, now, error) {
  const exhausted = claim.attempts >= MAX_ATTEMPTS;
  const delayMs = Math.min(1_000 * (2 ** claim.attempts), 60_000);
  const safeCode = typeof error?.code === 'number'
    ? String(error.code)
    : typeof error?.code === 'string'
      ? error.code.slice(0,60)
      : 'evaluation_failed';
  await admin.firestore.runTransaction(async transaction => {
    const snapshot = await transaction.get(jobRef);
    if (!snapshot.exists || snapshot.data().leaseToken !== claim.leaseToken) return;
    transaction.update(jobRef, {
      status: exhausted ? 'failed' : 'pending',
      nextAttemptAt: timestampAt(now + delayMs),
      updatedAt: timestampAt(now),
      ...(exhausted ? {
        completedAt: timestampAt(now),
        permanentFailureReason: 'retry_limit_exceeded'
      } : {}),
      lastErrorCode: safeCode,
      leaseToken: admin.FieldValue.delete(),
      leaseUntil: admin.FieldValue.delete()
    });
  });
}

async function processJob(jobRef, now, batchContext) {
  const claim = await claimJob(jobRef, now);
  if (!claim) return false;
  try {
    if (claim.kind === 'rule') await processRuleChange(claim, now);
    else await processModuleEvent({ ...claim, batchContext }, now);
    await finishJob(jobRef, claim.leaseToken, Date.now());
    return true;
  } catch (error) {
    console.error('[alerts] evaluation job failed', {
      jobId: jobRef.id,
      operation: claim.kind === 'rule' ? 'rule_evaluation' : 'module_evaluation',
      ...safeErrorDetails(error, 'evaluation_failed')
    });
    await retryJob(jobRef, claim, Date.now(), error);
    return false;
  }
}

function annotateQueueQueryError(error, operation) {
  const annotated = new Error('Alert evaluation queue query failed.');
  annotated.code = error?.code;
  annotated.statusCode = getErrorStatus(error);
  annotated.safeDiagnostic = getSafeDiagnosticMessage(error);
  annotated.workerOperation = operation;
  return annotated;
}

async function getQueueSnapshot(operation, query, fallback) {
  try {
    const snapshot = await query.get();
    recordFirestoreUsage({
      documentReads: snapshot.size,
      queryExecutions: 1,
      backgroundWorkerOperations: 1,
      operation: `worker.alerts.${operation}`
    });
    return snapshot;
  } catch (error) {
    if ((error?.code === 9 || error?.code === '9' || error?.code === 'failed-precondition') && fallback) {
      console.warn('[alerts] composite queue query failed; using status-only fallback', {
        operation,
        code: 9,
        diagnostic: getSafeDiagnosticMessage(error)
      });
      return fallback(error);
    }
    throw annotateQueueQueryError(error, operation);
  }
}

async function getQueueFallbackSnapshot(operation, status, timeField, cutoff, limit) {
  const snapshot = await admin.firestore.collection(JOBS)
    .where('status', '==', status)
    .limit(Math.max(limit * 4, limit))
    .get();
  recordFirestoreUsage({
    documentReads: snapshot.size,
    queryExecutions: 1,
    backgroundWorkerOperations: 1,
    operation: `worker.alerts.${operation}.fallback`
  });
  const docs = snapshot.docs.filter(document => {
    const millis = timestampToMillis(document.data()[timeField]);
    return millis != null && millis <= cutoff;
  }).sort((left, right) => (
    timestampToMillis(left.data()[timeField]) - timestampToMillis(right.data()[timeField])
    || left.id.localeCompare(right.id)
  )).slice(0, limit);
  return { docs, size: docs.length };
}

async function runWithConcurrency(items, concurrency, task) {
  const results = new Array(items.length);
  const failures = [];
  let nextIndex = 0;
  const workerCount = Math.min(items.length, concurrency);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        results[index] = await task(items[index], index);
      } catch (error) {
        failures.push(error);
      }
    }
  });
  await Promise.all(workers);
  if (failures.length) throw failures[0];
  return results;
}

function createConcurrencyLimiter(limit) {
  let active = 0;
  const waiting = [];
  return task => new Promise((resolve, reject) => {
    const start = () => {
      active += 1;
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          active -= 1;
          const next = waiting.shift();
          if (next) next();
        });
    };
    if (active < limit) start();
    else waiting.push(start);
  });
}

function getQueueEventTime(snapshot) {
  const job = snapshot.data();
  return timestampToMillis(job.eventAt)
    ?? timestampToMillis(job.nextAttemptAt)
    ?? timestampToMillis(job.leaseUntil)
    ?? 0;
}

async function processQueuedJobs(snapshots, { now, concurrency }) {
  const batchContext = { enabledRules: new Map() };
  const executeJob = createConcurrencyLimiter(concurrency);
  const processJobWithLimit = snapshot => {
    recordFirestoreUsage({
      backgroundWorkerOperations: 1,
      operation: 'worker.alerts.process_job'
    });
    return executeJob(() => processJob(snapshot.ref, now, batchContext));
  };
  const sortedJobs = [...snapshots].sort((left, right) => (
    getQueueEventTime(left) - getQueueEventTime(right)
    || left.id.localeCompare(right.id)
  ));
  const jobsByUser = new Map();
  for (const snapshot of sortedJobs) {
    const userId = snapshot.data().userId || '';
    if (!jobsByUser.has(userId)) jobsByUser.set(userId, []);
    jobsByUser.get(userId).push(snapshot);
  }

  let processed = 0;
  await runWithConcurrency([...jobsByUser.values()], concurrency, async userJobs => {
    const moduleJobs = new Map();
    const flushModuleJobs = async () => {
      const moduleQueues = [...moduleJobs.values()];
      moduleJobs.clear();
      await runWithConcurrency(moduleQueues, concurrency, async queue => {
        for (const snapshot of queue) {
          if (await processJobWithLimit(snapshot)) processed += 1;
        }
      });
    };

    for (const snapshot of userJobs) {
      const job = snapshot.data();
      if (job.kind === 'rule') {
        await flushModuleJobs();
        if (await processJobWithLimit(snapshot)) processed += 1;
        continue;
      }

      const moduleKey = typeof job.moduleId === 'string' ? job.moduleId : snapshot.id;
      if (!moduleJobs.has(moduleKey)) moduleJobs.set(moduleKey, []);
      moduleJobs.get(moduleKey).push(snapshot);
    }
    await flushModuleJobs();
  });
  return processed;
}

async function processPendingAlertEvaluationJobs({
  limit = getWorkerBatchSize(),
  concurrency = getWorkerConcurrency(),
  now = Date.now()
} = {}) {
  const boundedLimit = getWorkerBatchSize(limit);
  const boundedConcurrency = getWorkerConcurrency(concurrency);
  const instant = timestampAt(now);
  const queries = await Promise.allSettled([
    getQueueSnapshot('pending_queue_query', admin.firestore.collection(JOBS)
      .where('status', '==', 'pending')
      .where('nextAttemptAt', '<=', instant)
      .orderBy('nextAttemptAt', 'asc')
      .limit(boundedLimit),
      () => getQueueFallbackSnapshot('pending_queue_query', 'pending', 'nextAttemptAt', now, boundedLimit)),
    getQueueSnapshot('expired_lease_query', admin.firestore.collection(JOBS)
      .where('status', '==', 'processing')
      .where('leaseUntil', '<=', instant)
      .orderBy('leaseUntil', 'asc')
      .limit(boundedLimit),
      () => getQueueFallbackSnapshot('expired_lease_query', 'processing', 'leaseUntil', now, boundedLimit))
  ]);
  const queryFailure = queries.find(result => result.status === 'rejected');
  if (queryFailure) throw queryFailure.reason;
  const [pending, expired] = queries.map(result => result.value);

  const uniqueJobs = [...new Map([...pending.docs, ...expired.docs]
    .map(snapshot => [snapshot.id, snapshot])).values()];
  const hasMore = pending.size === boundedLimit || expired.size === boundedLimit;
  const processed = await processQueuedJobs(uniqueJobs, {
    now,
    concurrency: boundedConcurrency
  });
  return { processed, available: uniqueJobs.length, hasMore };
}

function startAlertEvaluationWorker(options = {}) {
  const enabled = options.enabled === undefined
    ? isAlertWorkerEnabled()
    : isAlertWorkerEnabled(options.enabled);
  if (!enabled) {
    console.info('[alerts] evaluation worker disabled by ALERT_WORKER_ENABLED=false');
    return () => {};
  }

  const {
    intervalMs = getWorkerPollIntervalMs(),
    activePollIntervalMs = ACTIVE_WORKER_POLL_INTERVAL_MS,
    backoffBaseMs = WORKER_FAILURE_BACKOFF_BASE_MS,
    maxBackoffMs = WORKER_FAILURE_BACKOFF_MAX_MS,
    processJobs,
    scheduleTimeout = setTimeout,
    cancelTimeout = clearTimeout,
    onError = error => console.error(
      '[alerts] evaluation worker failed',
      safeErrorDetails(error, 'worker_failed')
    )
  } = options;

  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) {
    throw new RangeError('Worker poll interval must be a positive integer.');
  }
  if (!Number.isSafeInteger(activePollIntervalMs) || activePollIntervalMs < 1) {
    throw new RangeError('Worker active poll interval must be a positive integer.');
  }
  if (!Number.isSafeInteger(backoffBaseMs) || backoffBaseMs < 1) {
    throw new RangeError('Worker failure backoff base must be a positive integer.');
  }
  if (!Number.isSafeInteger(maxBackoffMs) || maxBackoffMs < backoffBaseMs) {
    throw new RangeError('Worker failure backoff maximum must be at least its base delay.');
  }

  let running = false;
  let stopped = false;
  let failureCount = 0;
  let timeout = null;
  const workerBatchSize = getWorkerBatchSize();
  const workerConcurrency = getWorkerConcurrency();
  const runJobs = processJobs || (() => processPendingAlertEvaluationJobs({
    limit: workerBatchSize,
    concurrency: workerConcurrency
  }));
  const scheduleNext = delayMs => {
    if (stopped) return;
    timeout = scheduleTimeout(run, delayMs);
    timeout?.unref?.();
  };
  const run = async () => {
    if (stopped || running) return;
    running = true;
    let nextDelayMs = intervalMs;
    try {
      const result = await runJobs();
      failureCount = 0;
      if (result?.hasMore === true) nextDelayMs = activePollIntervalMs;
    } catch (error) {
      failureCount += 1;
      nextDelayMs = Math.min(
        backoffBaseMs * (2 ** Math.min(failureCount - 1, 30)),
        maxBackoffMs
      );
      try {
        onError(error);
      } catch (loggingError) {
        console.error(
          '[alerts] worker error logging failed',
          safeErrorDetails(loggingError, 'worker_logging_failed')
        );
      }
    } finally {
      running = false;
      scheduleNext(nextDelayMs);
    }
  };
  void run();
  return () => {
    stopped = true;
    if (timeout) cancelTimeout(timeout);
  };
}

module.exports = {
  ACTIVE_KEYS,
  ACTIVE_WORKER_POLL_INTERVAL_MS,
  DEFAULT_WORKER_BATCH_SIZE,
  DEFAULT_WORKER_CONCURRENCY,
  DEFAULT_WORKER_POLL_INTERVAL_MS,
  JOBS,
  STATES,
  createAlertEvaluationJob,
  documentKey,
  getWorkerBatchSize,
  getWorkerConcurrency,
  getWorkerPollIntervalMs,
  getQueueFallbackSnapshot,
  getQueueSnapshot,
  isAlertWorkerEnabled,
  processPendingAlertEvaluationJobs,
  resolveActiveKey,
  ruleAppliesToModule,
  runWithConcurrency,
  safeErrorDetails,
  startAlertEvaluationWorker
};
