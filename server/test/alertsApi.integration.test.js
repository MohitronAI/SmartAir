const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const emulatorEnabled = Boolean(
  process.env.FIRESTORE_EMULATOR_HOST
  && process.env.FIREBASE_AUTH_EMULATOR_HOST
);

if (!emulatorEnabled) {
  test('alerts API integration (requires Firebase Auth and Firestore emulators)', {
    skip: 'Run npm run test:emulator to use isolated Firebase emulators.'
  }, () => {});
} else {
  process.env.FIREBASE_PROJECT_ID = 'demo-smartair';
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH = '';

  const admin = require('../config/firebase');
  const app = require('../server');
  const { reconcileDeviceModule } = require('../services/deviceStatusMonitor');
  const { DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS } = require('../services/deviceStatus');
  const {
    hashDeviceSecret
  } = require('../services/deviceSecurity');
  const { processPendingAlertEvaluationJobs } = require('../services/alertEngine');
  const authEmulator = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`;

  async function createTestAccount() {
    const suffix = crypto.randomUUID();
    const response = await fetch(
      `${authEmulator}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: `alerts-${suffix}@example.test`,
          password: crypto.randomBytes(24).toString('base64url'),
          returnSecureToken: true
        })
      }
    );
    assert.equal(response.status, 200);
    const result = await response.json();
    return { uid: result.localId, token: result.idToken };
  }

  async function request(baseUrl, route, { method, token, headers = {}, body } = {}) {
    const requestHeaders = { ...headers };
    if (token) requestHeaders.Authorization = `Bearer ${token}`;
    if (body !== undefined) requestHeaders['Content-Type'] = 'application/json';
    const response = await fetch(`${baseUrl}${route}`, {
      method: method || (body === undefined ? 'GET' : 'POST'),
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await response.text();
    return { response, data: text ? JSON.parse(text) : null };
  }

  async function removeCollectionDocuments(query) {
    const snapshot = await query.get();
    await Promise.all(snapshot.docs.map(document => document.ref.delete()));
  }

  test('authenticated alert lifecycle evaluates valid readings and remains owner-scoped', async t => {
    const firestore = admin.firestore;
    const owner = await createTestAccount();
    const otherUser = await createTestAccount();
    const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();
    const moduleRef = firestore.collection('modules').doc(`alert-test-module-${suffix}`);
    const locationRef = firestore.collection('locations').doc(`alert-test-location-${suffix}`);
    const deviceId = `SMARTAIR-${suffix}`;
    const deviceSecret = crypto.randomBytes(32).toString('hex');
    let server;
    const ruleIds = [];
    let createdAlertId = null;

    try {
      await locationRef.set({ userId: owner.uid, name: 'Alert test location', archived: false });
      await moduleRef.set({
        userId: owner.uid,
        deviceId,
        deviceSecretHash: hashDeviceSecret(deviceSecret),
        name: 'Alert test module',
        locationId: locationRef.id,
        status: 'never_connected',
        archived: false,
        disabled: false
      });

      server = app.listen(0);
      await new Promise(resolve => server.once('listening', resolve));
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const rulePayload = {
        name: 'Temperature threshold',
        type: 'threshold',
        sensor: 'temperature',
        moduleScope: 'module',
        moduleId: moduleRef.id,
        locationScope: 'location',
        locationId: locationRef.id,
        operator: 'above',
        threshold: 30,
        unit: '°C',
        severity: 'high',
        enabled: true,
        persistenceCount: 2,
        cooldownMs: 0
      };

      await t.test('rejects unsupported ppm thresholds and foreign module scopes', async () => {
        const ppm = await request(baseUrl, '/api/alert-rules', {
          token: owner.token,
          body: { ...rulePayload, sensor: 'mq7Ppm', threshold: 100, unit: 'ppm' }
        });
        assert.equal(ppm.response.status, 400);
        assert.match(ppm.data.error, /supported measurement/i);

        const foreign = await request(baseUrl, '/api/alert-rules', {
          token: otherUser.token,
          body: rulePayload
        });
        assert.equal(foreign.response.status, 404);
      });

      await t.test('creates an owned rule and persists evaluation jobs with accepted readings', async () => {
        const created = await request(baseUrl, '/api/alert-rules', {
          token: owner.token,
          body: rulePayload
        });
        assert.equal(created.response.status, 201);
        assert.equal(created.data.rule.userId, undefined);
        ruleIds.push(created.data.rule.id);

        await processPendingAlertEvaluationJobs();
        const payload = {
          deviceId,
          mq7Raw: null,
          mq7Voltage: null,
          mq9Raw: null,
          mq9Voltage: null,
          temperature: 35,
          humidity: 55
        };
        const upload = async temperature => request(baseUrl, '/api/device/readings', {
          headers: { 'X-Device-ID': deviceId, 'X-Device-Secret': deviceSecret },
          body: { ...payload, temperature }
        });

        const first = await upload(35);
        assert.equal(first.response.status, 201);
        await processPendingAlertEvaluationJobs();
        await new Promise(resolve => setTimeout(resolve, 5));
        const missingValue = await upload(null);
        assert.equal(missingValue.response.status, 201);
        await processPendingAlertEvaluationJobs();
        const afterMissing = await request(baseUrl, '/api/alerts?limit=10', { token: owner.token });
        assert.deepEqual(afterMissing.data.alerts, []);

        await new Promise(resolve => setTimeout(resolve, 5));
        const third = await upload(35);
        assert.equal(third.response.status, 201);
        await processPendingAlertEvaluationJobs();
        const afterSingleMatch = await request(baseUrl, '/api/alerts?limit=10', { token: owner.token });
        assert.deepEqual(afterSingleMatch.data.alerts, []);

        await new Promise(resolve => setTimeout(resolve, 5));
        const fourth = await upload(35);
        assert.equal(fourth.response.status, 201);
        await processPendingAlertEvaluationJobs();

        const results = await request(baseUrl, '/api/alerts?limit=10', { token: owner.token });
        assert.equal(results.response.status, 200);
        assert.equal(results.data.alerts.length, 1);
        assert.equal(results.data.alerts[0].sensor, 'temperature');
        assert.equal(results.data.alerts[0].measuredValue, 35);
        assert.equal(results.data.alerts[0].status, 'active');
        createdAlertId = results.data.alerts[0].id;

        const filtered = await request(baseUrl, `/api/alerts?${new URLSearchParams({
          status: 'active',
          severity: 'high',
          moduleId: moduleRef.id,
          locationId: locationRef.id,
          startAt: new Date(Date.now() - 60_000).toISOString(),
          endAt: new Date(Date.now() + 60_000).toISOString()
        })}`, { token: owner.token });
        assert.equal(filtered.response.status, 200);
        assert.equal(filtered.data.alerts.length, 1);

        const otherResults = await request(baseUrl, '/api/alerts?limit=10', { token: otherUser.token });
        assert.equal(otherResults.response.status, 200);
        assert.deepEqual(otherResults.data.alerts, []);
        const foreignDetail = await request(baseUrl, `/api/alerts/${createdAlertId}`, { token: otherUser.token });
        assert.equal(foreignDetail.response.status, 404);
      });

      await t.test('supports summary, acknowledge, read, resolve, and soft archive', async () => {
        const summary = await request(baseUrl, '/api/alerts/summary', { token: owner.token });
        assert.equal(summary.response.status, 200);
        assert.equal(summary.data.summary.active, 1);
        assert.equal(summary.data.summary.unread, 1);

        const acknowledged = await request(baseUrl, `/api/alerts/${createdAlertId}/acknowledge`, {
          method: 'PATCH',
          token: owner.token,
          body: {}
        });
        assert.equal(acknowledged.response.status, 200);
        const resolved = await request(baseUrl, `/api/alerts/${createdAlertId}/resolve`, {
          method: 'PATCH',
          token: owner.token,
          body: {}
        });
        assert.equal(resolved.response.status, 200);
        const detail = await request(baseUrl, `/api/alerts/${createdAlertId}`, { token: owner.token });
        assert.equal(detail.data.alert.status, 'resolved');

        const archived = await request(baseUrl, `/api/alert-rules/${ruleIds[0]}`, {
          method: 'DELETE',
          token: owner.token
        });
        assert.equal(archived.response.status, 200);
        const rules = await request(baseUrl, '/api/alert-rules', { token: owner.token });
        assert.deepEqual(rules.data.rules, []);
        const archivedRules = await request(baseUrl, '/api/alert-rules?includeArchived=true', { token: owner.token });
        assert.equal(archivedRules.data.rules.length, 1);
        assert.equal(archivedRules.data.rules[0].enabled, false);
      });

      await t.test('offline alerts follow the authoritative six-minute module status', async () => {
        const offlineRule = await request(baseUrl, '/api/alert-rules', {
          token: owner.token,
          body: {
            name: 'Module offline',
            type: 'device_offline',
            sensor: 'device',
            moduleScope: 'module',
            moduleId: moduleRef.id,
            locationScope: 'all',
            locationId: null,
            operator: 'offline',
            threshold: null,
            unit: null,
            severity: 'critical',
            enabled: true,
            persistenceCount: 1,
            cooldownMs: 0
          }
        });
        assert.equal(offlineRule.response.status, 201);
        ruleIds.push(offlineRule.data.rule.id);
        await processPendingAlertEvaluationJobs();

        const module = (await moduleRef.get()).data();
        const lastSeenAt = module.lastSeenAt.toMillis();
        const expiredAt = lastSeenAt + DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS + 1;
        const transition = await reconcileDeviceModule(moduleRef, { now: expiredAt });
        assert.equal(transition.status, 'offline');
        assert.equal(transition.transition.status, 'offline');
        await processPendingAlertEvaluationJobs({ now: expiredAt });

        const response = await request(baseUrl, '/api/alerts?status=active', { token: owner.token });
        assert.equal(response.response.status, 200);
        assert.ok(response.data.alerts.some(alert => alert.type === 'device_offline'));
      });

      await t.test('reclaims a job with an expired processing lease', async () => {
        const jobRef = firestore.collection('alertEvaluationJobs').doc();
        const now = Date.now();
        await jobRef.set({
          kind: 'module',
          userId: owner.uid,
          moduleId: moduleRef.id,
          status: 'processing',
          attempts: 1,
          leaseToken: 'stale-lease',
          leaseUntil: admin.Timestamp.fromMillis(now - 1_000),
          nextAttemptAt: admin.Timestamp.fromMillis(now),
          createdAt: admin.Timestamp.fromMillis(now),
          updatedAt: admin.Timestamp.fromMillis(now)
        });

        await processPendingAlertEvaluationJobs({ now });
        const completedJob = (await jobRef.get()).data();
        assert.equal(completedJob.status, 'done');
        assert.equal(completedJob.leaseUntil, undefined);
        assert.equal(completedJob.leaseToken, undefined);
      });

      await t.test('processes bounded batches from pending and expired-lease queues until the backlog is drained', async () => {
        const now = Date.now();
        const jobRefs = [];
        for (let index = 0; index < 4; index += 1) {
          jobRefs.push(firestore.collection('alertEvaluationJobs').doc());
        }
        for (let index = 0; index < 2; index += 1) {
          jobRefs.push(firestore.collection('alertEvaluationJobs').doc());
        }
        await Promise.all(jobRefs.map((jobRef, index) => jobRef.set({
          kind: 'module',
          userId: owner.uid,
          moduleId: `missing-module-${jobRef.id}`,
          status: index < 4 ? 'pending' : 'processing',
          attempts: index < 4 ? 0 : 1,
          ...(index >= 4 ? {
            leaseToken: `expired-lease-${index}`,
            leaseUntil: admin.Timestamp.fromMillis(now - 1)
          } : {}),
          nextAttemptAt: admin.Timestamp.fromMillis(now - 1),
          eventAt: admin.Timestamp.fromMillis(now - 10 + index),
          createdAt: admin.Timestamp.fromMillis(now - 10 + index),
          updatedAt: admin.Timestamp.fromMillis(now - 10 + index)
        })));

        const firstBatch = await processPendingAlertEvaluationJobs({
          limit: 3,
          concurrency: 2,
          now
        });
        assert.equal(firstBatch.processed, 5);
        assert.equal(firstBatch.available, 5);
        assert.equal(firstBatch.hasMore, true);

        const secondBatch = await processPendingAlertEvaluationJobs({
          limit: 3,
          concurrency: 2,
          now
        });
        assert.equal(secondBatch.processed, 1);
        const completedJobs = await Promise.all(jobRefs.map(jobRef => jobRef.get()));
        assert.ok(completedJobs.every(snapshot => snapshot.data().status === 'done'));
      });

      await t.test('serializes same-module readings in evidence order and prevents duplicate alerts', async () => {
        const created = await request(baseUrl, '/api/alert-rules', {
          token: owner.token,
          body: { ...rulePayload, name: 'Ordered batch threshold' }
        });
        assert.equal(created.response.status, 201);
        ruleIds.push(created.data.rule.id);
        await processPendingAlertEvaluationJobs();

        const eventBase = Date.now() + 1_000;
        const readingRefs = [firestore.collection('modules').doc(moduleRef.id).collection('readings').doc(),
          firestore.collection('modules').doc(moduleRef.id).collection('readings').doc()];
        const eventTimes = [eventBase + 100, eventBase + 200];
        await Promise.all(readingRefs.map((readingRef, index) => readingRef.set({
          temperature: 35,
          humidity: 55,
          timestamp: admin.Timestamp.fromMillis(eventTimes[index])
        })));
        const jobRefs = readingRefs.map(() => firestore.collection('alertEvaluationJobs').doc());
        await Promise.all(jobRefs.map((jobRef, index) => jobRef.set({
          kind: 'reading',
          userId: owner.uid,
          moduleId: moduleRef.id,
          readingId: readingRefs[index].id,
          status: 'pending',
          attempts: 0,
          nextAttemptAt: admin.Timestamp.fromMillis(eventBase + (index === 0 ? 20 : 10)),
          eventAt: admin.Timestamp.fromMillis(eventTimes[index]),
          createdAt: admin.Timestamp.fromMillis(eventBase),
          updatedAt: admin.Timestamp.fromMillis(eventBase)
        })));

        const batch = await processPendingAlertEvaluationJobs({
          limit: 10,
          concurrency: 5,
          now: eventBase + 300
        });
        assert.ok(batch.processed >= 2);
        const processedJobs = await Promise.all(jobRefs.map(jobRef => jobRef.get()));
        assert.ok(processedJobs.every(snapshot => snapshot.data().status === 'done'));
        const alerts = await request(baseUrl, '/api/alerts?limit=10', { token: owner.token });
        const matchingAlerts = alerts.data.alerts.filter(alert => (
          alert.ruleId === created.data.rule.id && alert.status === 'active'
        ));
        assert.equal(matchingAlerts.length, 1);
      });

      await t.test('generates sensor-failure alerts from consecutive diagnostics', async () => {
        const created = await request(baseUrl, '/api/alert-rules', {
          token: owner.token,
          body: {
            name: 'ADC sensor health',
            type: 'sensor_health',
            sensor: 'ads1115',
            moduleScope: 'module',
            moduleId: moduleRef.id,
            locationScope: 'all',
            locationId: null,
            operator: 'unhealthy',
            threshold: null,
            unit: null,
            severity: 'high',
            enabled: true,
            persistenceCount: 2,
            cooldownMs: 0
          }
        });
        assert.equal(created.response.status, 201);
        ruleIds.push(created.data.rule.id);
        await processPendingAlertEvaluationJobs();

        const sendFaultObservation = async observedAt => {
          await moduleRef.set({
            sensorDiagnostics: {
              health: { ads1115: 'fault' },
              faults: { ads1115: 'adc_unavailable' }
            },
            sensorDiagnosticsAt: admin.Timestamp.fromMillis(observedAt)
          }, { merge: true });
          const jobRef = firestore.collection('alertEvaluationJobs').doc();
          await jobRef.set({
            kind: 'diagnostics',
            userId: owner.uid,
            moduleId: moduleRef.id,
            status: 'pending',
            attempts: 0,
            nextAttemptAt: admin.Timestamp.fromMillis(observedAt),
            eventAt: admin.Timestamp.fromMillis(observedAt),
            createdAt: admin.Timestamp.fromMillis(observedAt),
            updatedAt: admin.Timestamp.fromMillis(observedAt)
          });
          await processPendingAlertEvaluationJobs({ now: observedAt + 1 });
        };
        const firstObservation = Date.now();
        await sendFaultObservation(firstObservation);
        await sendFaultObservation(firstObservation + 10);

        const alerts = await request(baseUrl, '/api/alerts?limit=10', { token: owner.token });
        assert.ok(alerts.data.alerts.some(alert => (
          alert.ruleId === created.data.rule.id
          && alert.type === 'sensor_health'
          && alert.status === 'active'
        )));
      });

      await t.test('failed evaluation jobs keep their bounded retry schedule', async () => {
        const jobRef = firestore.collection('alertEvaluationJobs').doc();
        const startedAt = Date.now();
        await jobRef.set({
          kind: 'module',
          userId: owner.uid,
          moduleId: 'invalid/module',
          status: 'pending',
          attempts: 0,
          nextAttemptAt: admin.Timestamp.fromMillis(startedAt),
          createdAt: admin.Timestamp.fromMillis(startedAt),
          updatedAt: admin.Timestamp.fromMillis(startedAt)
        });

        await processPendingAlertEvaluationJobs();
        const retriedJob = (await jobRef.get()).data();
        assert.equal(retriedJob.status, 'pending');
        assert.equal(retriedJob.attempts, 1);
        assert.equal(retriedJob.lastErrorCode, 'evaluation_failed');
        assert.ok(retriedJob.nextAttemptAt.toMillis() >= startedAt + 1_000);
        assert.ok(retriedJob.nextAttemptAt.toMillis() <= startedAt + 5_000);
      });

      await t.test('marks an evaluation job failed after the configured retry limit', async () => {
        const jobRef = firestore.collection('alertEvaluationJobs').doc();
        const now = Date.now();
        await jobRef.set({
          kind: 'module',
          userId: owner.uid,
          moduleId: 'invalid/module',
          status: 'pending',
          attempts: 7,
          nextAttemptAt: admin.Timestamp.fromMillis(now),
          createdAt: admin.Timestamp.fromMillis(now),
          updatedAt: admin.Timestamp.fromMillis(now)
        });

        await processPendingAlertEvaluationJobs({ now });
        const failedJob = (await jobRef.get()).data();
        assert.equal(failedJob.status, 'failed');
        assert.equal(failedJob.attempts, 8);
        assert.equal(failedJob.leaseToken, undefined);
        assert.equal(failedJob.permanentFailureReason, 'retry_limit_exceeded');
      });
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      await Promise.all(ruleIds.map(ruleId => firestore.collection('alertRules').doc(ruleId).delete()));
      await removeCollectionDocuments(firestore.collection('alerts').where('userId', '==', owner.uid));
      await removeCollectionDocuments(firestore.collection('alertEvaluationJobs').where('userId', '==', owner.uid));
      await removeCollectionDocuments(firestore.collection('alertEvaluationStates').where('userId', '==', owner.uid));
      await removeCollectionDocuments(firestore.collection('alertActiveKeys').where('userId', '==', owner.uid));
      await removeCollectionDocuments(moduleRef.collection('readings'));
      await moduleRef.delete();
      await locationRef.delete();
      await Promise.all([
        admin.auth.deleteUser(owner.uid),
        admin.auth.deleteUser(otherUser.uid)
      ]);
    }
  });
}
