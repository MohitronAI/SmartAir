const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const emulatorEnabled = Boolean(
  process.env.FIRESTORE_EMULATOR_HOST
  && process.env.FIREBASE_AUTH_EMULATOR_HOST
);

if (!emulatorEnabled) {
  test('device API integration (requires Firebase Auth and Firestore emulators)', {
    skip: 'Run npm run test:emulator to use isolated Firebase emulators.'
  }, () => {});
} else {
  process.env.FIREBASE_PROJECT_ID = 'demo-smartair';
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH = '';

  const admin = require('../config/firebase');
  const app = require('../server');
  const { backfill } = require('../scripts/backfillReadingAggregates');
  const {
    DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS,
    onDeviceStatusChange
  } = require('../services/deviceStatus');
  const { reconcileExpiredDeviceStatuses } = require('../services/deviceStatusMonitor');
  const authEmulator = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`;

  async function createTestAccount() {
    const suffix = crypto.randomUUID();
    const email = `device-api-${suffix}@example.test`;
    const password = crypto.randomBytes(24).toString('base64url');
    const response = await fetch(
      `${authEmulator}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnSecureToken: true })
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

  function makeDiagnostics() {
    return {
      uptimeMs: 120_000,
      sensorOperatingMs: { dht22: 120_000, mq7: 110_000, mq9: 110_000 },
      health: {
        temperature: 'healthy',
        humidity: 'healthy',
        mq7: 'healthy',
        mq9: 'healthy',
        ads1115: 'healthy'
      },
      faults: {
        temperature: 'none',
        humidity: 'none',
        mq7: 'none',
        mq9: 'none',
        ads1115: 'none'
      },
      stabilization: { mq7: 'stabilizing', mq9: 'ready' },
      calibration: {
        mq7: { status: 'required', calibratedAt: null, method: null, referenceCondition: null, parameters: null },
        mq9: { status: 'required', calibratedAt: null, method: null, referenceCondition: null, parameters: null }
      }
    };
  }

  function makeFirmwarePayload() {
    const diagnostics = makeDiagnostics();
    diagnostics.health.mq7 = 'unknown';
    diagnostics.health.mq9 = 'unknown';
    diagnostics.health.ads1115 = 'fault';
    diagnostics.faults.mq7 = 'adc_unavailable';
    diagnostics.faults.mq9 = 'adc_unavailable';
    diagnostics.faults.ads1115 = 'adc_unavailable';
    diagnostics.stabilization.mq7 = 'unknown';
    diagnostics.stabilization.mq9 = 'unknown';

    return {
      deviceId: 'SMARTAIR-001',
      mq9Raw: null,
      mq9Voltage: null,
      mq7Raw: null,
      mq7Voltage: null,
      temperature: 27.7,
      humidity: 62.7,
      diagnostics
    };
  }

  test('device provisioning, authentication, and readings stay emulator-only', async t => {
    const firestore = admin.firestore;
    const accounts = [];
    const moduleRefs = [];
    const locationRefs = [];
    let server;
    let emptyModuleRef;

    try {
      const owner = await createTestAccount();
      const otherUser = await createTestAccount();
      accounts.push(owner.uid, otherUser.uid);

      const ownerModule = firestore.collection('modules').doc(`test-module-${crypto.randomUUID()}`);
      const otherModule = firestore.collection('modules').doc(`test-module-${crypto.randomUUID()}`);
      const ownerLocation = firestore.collection('locations').doc(`test-location-${crypto.randomUUID()}`);
      const otherLocation = firestore.collection('locations').doc(`test-location-${crypto.randomUUID()}`);
      moduleRefs.push(ownerModule, otherModule);
      locationRefs.push(ownerLocation, otherLocation);
      await Promise.all([
        ownerLocation.set({ userId: owner.uid, name: 'Owner location', archived: false }),
        otherLocation.set({ userId: otherUser.uid, name: 'Other location', archived: false }),
        ownerModule.set({
          userId: owner.uid,
          deviceId: 'SMARTAIR-001',
          name: 'Integration Test Module',
          locationId: ownerLocation.id,
          hardwareVersion: 'ESP8266 NodeMCU ESP-12E',
          sensors: ['DHT22', 'MQ-7', 'MQ-9'],
          status: 'never_connected',
          archived: false,
          createdAt: admin.FieldValue.serverTimestamp(),
          updatedAt: admin.FieldValue.serverTimestamp()
        }),
        otherModule.set({
          userId: otherUser.uid,
          deviceId: 'SMARTAIR-OTHER',
          name: 'Other User Module',
          locationId: otherLocation.id,
          hardwareVersion: 'ESP8266 NodeMCU ESP-12E',
          sensors: ['DHT22'],
          status: 'never_connected',
          archived: false,
          createdAt: admin.FieldValue.serverTimestamp(),
          updatedAt: admin.FieldValue.serverTimestamp()
        })
      ]);

      server = app.listen(0);
      await new Promise(resolve => server.once('listening', resolve));
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const payload = {
        deviceId: 'SMARTAIR-001',
        mq9Raw: 4608,
        mq9Voltage: 0.576,
        mq7Raw: 4624,
        mq7Voltage: 0.578,
        temperature: 27.7,
        humidity: 62.7
      };

      await t.test('authenticated module registration enforces unique IDs and owned locations', async () => {
        const duplicate = await request(baseUrl, '/api/modules', {
          token: owner.token,
          body: {
            deviceId: 'SMARTAIR-001',
            name: 'Duplicate ID',
            locationId: ownerLocation.id,
            sensors: ['DHT22']
          }
        });
        assert.equal(duplicate.response.status, 409);

        const foreignLocation = await request(baseUrl, '/api/modules', {
          token: owner.token,
          body: {
            deviceId: 'SMARTAIR-FOREIGN-LOCATION',
            name: 'Foreign location',
            locationId: otherLocation.id,
            sensors: ['DHT22']
          }
        });
        assert.equal(foreignLocation.response.status, 404);

        const created = await request(baseUrl, '/api/modules', {
          token: owner.token,
          body: {
            deviceId: 'SMARTAIR-NEW',
            name: 'New module',
            locationId: ownerLocation.id,
            sensors: ['DHT22']
          }
        });
        assert.equal(created.response.status, 201);
        const createdModule=firestore.collection('modules').doc(created.data.id);
        moduleRefs.push(createdModule);
        emptyModuleRef=createdModule;
        assert.equal((await createdModule.get()).data().historyBackfillStatus,'complete');
      });

      await t.test('new modules report never connected and status is owner-scoped', async () => {
        const status=await request(baseUrl,`/api/modules/${emptyModuleRef.id}/status`,{token:owner.token});
        assert.equal(status.response.status,200);
        assert.equal(status.data.status,'never_connected');
        assert.equal(status.data.lastSeenAt,null);

        const denied=await request(baseUrl,`/api/modules/${emptyModuleRef.id}/status`,{token:otherUser.token});
        assert.equal(denied.response.status,404);
        const config=await request(baseUrl,'/api/device-status-config',{token:owner.token});
        assert.equal(config.response.status,200);
        assert.equal(config.data.offlineTimeoutMs,DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS);
        const usage=await request(baseUrl,'/api/firestore-usage-estimate',{token:owner.token});
        assert.equal(usage.response.status,200);
        assert.equal(usage.data.estimateOnly,true);
        assert.equal(usage.data.notFirebaseBillingMetrics,true);
        const deniedUsage=await request(baseUrl,'/api/firestore-usage-estimate');
        assert.equal(deniedUsage.response.status,401);
      });

      await t.test('existing Firebase user authentication remains required', async () => {
        const authenticated = await request(baseUrl, '/api/users/me', { token: owner.token });
        assert.equal(authenticated.response.status, 200);
        assert.equal(authenticated.data.uid, owner.uid);
        const unauthenticated = await request(baseUrl, '/api/users/me');
        assert.equal(unauthenticated.response.status, 401);

        const unauthenticatedProvision = await request(baseUrl, '/api/modules/SMARTAIR-001/provision', {
          body: {}
        });
        assert.equal(unauthenticatedProvision.response.status, 401);
        assert.match(unauthenticatedProvision.response.headers.get('content-type'), /application\/json/);
        assert.equal(unauthenticatedProvision.data.error, 'Authentication token required');
      });

      await t.test('unknown API routes return JSON rather than an HTML 404 page', async () => {
        const missingRoute = await request(baseUrl, '/api/no-such-route', {
          token: owner.token
        });
        assert.equal(missingRoute.response.status, 404);
        assert.match(missingRoute.response.headers.get('content-type'), /application\/json/);
        assert.equal(missingRoute.data.error, 'API route not found.');
      });

      await t.test('authenticated provisioning returns JSON 404 for nonexistent modules', async () => {
        const missing = await request(baseUrl, '/api/modules/SMARTAIR-MISSING/provision', {
          token: owner.token,
          body: {}
        });
        assert.equal(missing.response.status, 404);
        assert.match(missing.response.headers.get('content-type'), /application\/json/);
        assert.equal(missing.data.error, 'Module not found.');
      });

      await t.test('only the owning user can provision a module', async () => {
        const denied = await request(baseUrl, '/api/modules/SMARTAIR-001/provision', {
          token: otherUser.token,
          body: {}
        });
        assert.equal(denied.response.status, 404);
        assert.equal(denied.data.error, 'Module not found.');
      });

      let firstSecret;
      await t.test('provisioning returns a secret once and stores only its hash', async () => {
        const provisioned = await request(baseUrl, '/api/modules/SMARTAIR-001/provision', {
          token: owner.token,
          body: {}
        });
        assert.equal(provisioned.response.status, 200);
        assert.match(provisioned.response.headers.get('content-type'), /application\/json/);
        assert.equal(provisioned.response.headers.get('cache-control'), 'no-store');
        assert.equal(provisioned.data.success, true);
        assert.equal(provisioned.data.deviceId, 'SMARTAIR-001');
        assert.equal(typeof provisioned.data.deviceSecret, 'string');
        assert.equal(Buffer.from(provisioned.data.deviceSecret, 'base64url').length, 32);
        assert.match(provisioned.data.warning, /shown only once/i);
        firstSecret = provisioned.data.deviceSecret;

        const stored = (await ownerModule.get()).data();
        assert.equal(stored.deviceSecret, undefined);
        assert.equal(stored.deviceSecretHash, crypto.createHash('sha256').update(firstSecret).digest('hex'));

        const edited = await request(baseUrl, `/api/modules/${ownerModule.id}`, {
          method: 'PATCH',
          token: owner.token,
          body: { name: 'Edited integration module' }
        });
        assert.equal(edited.response.status, 200);
        assert.equal((await ownerModule.get()).data().deviceSecretHash, stored.deviceSecretHash);

        const listing = await request(baseUrl, '/api/modules', { token: owner.token });
        assert.equal(listing.response.status, 200);
        assert.equal(listing.data[0].deviceSecretHash, undefined);
        assert.equal(listing.data[0].deviceSecret, undefined);
      });

      await t.test('device route rejects missing, unknown, and invalid credentials', async () => {
        const missing = await request(baseUrl, '/api/device/readings', { body: payload });
        assert.equal(missing.response.status, 401);

        const invalid = await request(baseUrl, '/api/device/readings', {
          headers: { 'X-Device-ID': 'SMARTAIR-001', 'X-Device-Secret': 'invalid-secret' },
          body: payload
        });
        assert.equal(invalid.response.status, 401);

        const unknownPayload = { ...payload, deviceId: 'SMARTAIR-UNKNOWN' };
        const unknown = await request(baseUrl, '/api/device/readings', {
          headers: { 'X-Device-ID': 'SMARTAIR-UNKNOWN', 'X-Device-Secret': firstSecret },
          body: unknownPayload
        });
        assert.equal(unknown.response.status, 401);
      });

      await t.test('uploads without any valid sensor value or diagnostics are rejected', async () => {
        const staleTimestamp=admin.Timestamp.fromMillis(Date.now()-DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS-1);
        const originalUpdatedAt=admin.Timestamp.fromMillis(Date.now()-180_000);
        await ownerModule.update({status:'online',lastSeenAt:staleTimestamp,updatedAt:originalUpdatedAt});
        const invalid = await request(baseUrl, '/api/device/readings', {
          headers: { 'X-Device-ID': 'SMARTAIR-001', 'X-Device-Secret': firstSecret },
          body: {
            deviceId:'SMARTAIR-001',
            mq9Raw:32768,
            mq9Voltage:null,
            mq7Raw:null,
            mq7Voltage:null,
            temperature:null,
            humidity:null
          }
        });
        assert.equal(invalid.response.status, 400);
        assert.equal((await ownerModule.collection('readings').get()).size, 0);
        const unchanged=(await ownerModule.get()).data();
        assert.equal(unchanged.lastSeenAt.toMillis(),staleTimestamp.toMillis());
        assert.equal(unchanged.updatedAt.toMillis(),originalUpdatedAt.toMillis());
      });

      await t.test('status endpoint marks stale modules offline once and protects ownership', async () => {
        const events=[];
        const unsubscribe=onDeviceStatusChange(event=>events.push(event));
        const changed=await reconcileExpiredDeviceStatuses();
        const first=await request(baseUrl,`/api/modules/${ownerModule.id}/status`,{token:owner.token});
        const statusUpdatedAt=(await ownerModule.get()).data().updatedAt.toMillis();
        const second=await request(baseUrl,`/api/modules/${ownerModule.id}/status`,{token:owner.token});
        const unchangedUpdatedAt=(await ownerModule.get()).data().updatedAt.toMillis();
        unsubscribe();
        assert.equal(changed,1);
        assert.equal(first.response.status,200);
        assert.equal(first.data.status,'offline');
        assert.equal(second.data.status,'offline');
        assert.equal(unchangedUpdatedAt,statusUpdatedAt);
        assert.equal(events.length,1);
        assert.equal(events[0].eventType,'device_offline');

        const denied=await request(baseUrl,`/api/modules/${ownerModule.id}/status`,{token:otherUser.token});
        assert.equal(denied.response.status,404);
      });

      let rotatedSecret;
      let deviceReadingId;
      await t.test('provisioning rotates the secret and invalidates the old value', async () => {
        const rotated = await request(baseUrl, '/api/modules/SMARTAIR-001/provision', {
          token: owner.token,
          body: {}
        });
        assert.equal(rotated.response.status, 200);
        assert.match(rotated.response.headers.get('content-type'), /application\/json/);
        rotatedSecret = rotated.data.deviceSecret;
        assert.ok(rotatedSecret !== firstSecret);
        assert.equal(
          (await ownerModule.get()).data().deviceSecretHash,
          crypto.createHash('sha256').update(rotatedSecret).digest('hex')
        );

        const rejectedOldSecret = await request(baseUrl, '/api/device/readings', {
          headers: { 'X-Device-ID': 'SMARTAIR-001', 'X-Device-Secret': firstSecret },
          body: payload
        });
        assert.equal(rejectedOldSecret.response.status, 401);
      });

      await t.test('valid device data reconnects and refreshes the last-seen timestamp', async () => {
        const events=[];
        const unsubscribe=onDeviceStatusChange(event=>events.push(event));
        const created = await request(baseUrl, '/api/device/readings', {
          headers: { 'X-Device-ID': 'SMARTAIR-001', 'X-Device-Secret': rotatedSecret },
          body: payload
        });
        unsubscribe();
        assert.equal(created.response.status, 201);
        assert.equal(created.data.success, true);
        deviceReadingId=created.data.readingId;
        assert.equal(events.length,1);
        assert.equal(events[0].eventType,'device_reconnected');

        const readings = await ownerModule.collection('readings').get();
        assert.equal(readings.size, 1);
        const reading = readings.docs[0].data();
        assert.equal(reading.deviceId, 'SMARTAIR-001');
        assert.equal(reading.mq9Raw, payload.mq9Raw);
        assert.equal(reading.mq9Voltage, payload.mq9Voltage);
        assert.equal(reading.mq7Raw, payload.mq7Raw);
        assert.equal(reading.mq7Voltage, payload.mq7Voltage);
        assert.equal(reading.temperature, payload.temperature);
        assert.equal(reading.humidity, payload.humidity);
        assert.equal(typeof reading.timestamp.toDate, 'function');

        const updatedModule = (await ownerModule.get()).data();
        assert.equal(updatedModule.status, 'online');
        assert.equal(typeof updatedModule.lastSeen.toDate, 'function');
        assert.equal(typeof updatedModule.lastSeenAt.toDate, 'function');
        assert.equal(typeof updatedModule.updatedAt.toDate, 'function');
        assert.equal(updatedModule.historyBackfillStatus, 'pending');
        assert.equal(typeof updatedModule.historyAggregationStartedAt.toDate, 'function');

        const hourly=await ownerModule.collection('hourlyAggregates').get();
        const daily=await ownerModule.collection('dailyAggregates').get();
        assert.equal(hourly.size,1);
        assert.equal(daily.size,1);
        assert.equal(hourly.docs[0].data().liveMetrics.temperature.count,1);
        assert.equal(hourly.docs[0].data().liveMetrics.temperature.average,payload.temperature);
        assert.equal(daily.docs[0].data().liveMetrics.mq7Raw.average,payload.mq7Raw);
      });

      await t.test('authenticated user can read only owned module readings', async () => {
        const ownerRead = await request(baseUrl, `/api/modules/${ownerModule.id}/readings?limit=1`, {
          token: owner.token
        });
        assert.equal(ownerRead.response.status, 200);
        assert.equal(ownerRead.data.readings.length, 1);
        const otherRead = await request(baseUrl, `/api/modules/${ownerModule.id}/readings`, {
          token: otherUser.token
        });
        assert.equal(otherRead.response.status, 404);
      });

      await t.test('historical API returns actual bounded readings and enforces ownership', async () => {
        const readingSnapshot=await ownerModule.collection('readings').limit(1).get();
        const timestamp=readingSnapshot.docs[0].data().timestamp.toDate();
        const range={
          startAt:new Date(timestamp.getTime()-60000).toISOString(),
          endAt:new Date(timestamp.getTime()+60000).toISOString(),
          resolution:'hour'
        };
        const query=new URLSearchParams(range);
        const history=await request(baseUrl,`/api/modules/${ownerModule.id}/history?${query}`,{
          token:owner.token
        });
        assert.equal(history.response.status,200);
        assert.equal(history.data.moduleId,ownerModule.id);
        assert.equal(history.data.backfillStatus,'pending');
        assert.equal(history.data.backfillComplete,false);
        assert.ok(Number.isFinite(Date.parse(history.data.buckets[0].bucketStart)));
        assert.equal(history.data.buckets[0].metrics.humidity.average,payload.humidity);
        assert.equal(history.data.metrics.temperature.count,1);
        assert.equal(history.data.metrics.temperature.average,payload.temperature);
        assert.equal(history.data.metrics.mq9Raw.latestValue,payload.mq9Raw);
        assert.ok(Number.isFinite(Date.parse(history.data.metrics.temperature.latestTimestamp)));
        assert.equal(history.data.metrics.pm25,undefined);

        const foreign=await request(baseUrl,`/api/modules/${ownerModule.id}/history?${query}`,{
          token:otherUser.token
        });
        assert.equal(foreign.response.status,404);

        const invalid=await request(baseUrl,`/api/modules/${ownerModule.id}/history?${new URLSearchParams({
          startAt:range.endAt,
          endAt:range.startAt,
          resolution:'hour'
        })}`,{token:owner.token});
        assert.equal(invalid.response.status,400);
        assert.match(invalid.data.error,/valid range/i);

        const empty=await request(baseUrl,`/api/modules/${emptyModuleRef.id}/history?${query}`,{
          token:owner.token
        });
        assert.equal(empty.response.status,200);
        assert.deepEqual(empty.data.buckets,[]);
        assert.deepEqual(empty.data.metrics,{});
        assert.equal(empty.data.backfillComplete,true);
      });

      await t.test('raw readings support cursor pagination and timestamp filtering', async () => {
        const readingsRef=ownerModule.collection('readings');
        const base=Date.now()+10000;
        const fixtures=[
          ['pagination-oldest',base-3000],
          ['pagination-middle',base-2000],
          ['pagination-newest',base-1000]
        ];
        await Promise.all(fixtures.map(([id,millis])=>readingsRef.doc(id).set({
          ...payload,
          timestamp:admin.Timestamp.fromMillis(millis)
        })));

        const first=await request(baseUrl,`/api/modules/${ownerModule.id}/readings?limit=2`,{
          token:owner.token
        });
        assert.equal(first.response.status,200);
        assert.deepEqual(first.data.readings.map(reading=>reading.id),['pagination-newest','pagination-middle']);
        assert.equal(first.data.readings[0].timestamp,new Date(base-1000).toISOString());
        assert.equal(first.data.hasMore,true);
        assert.equal(first.data.nextCursor,'pagination-middle');

        const second=await request(baseUrl,`/api/modules/${ownerModule.id}/readings?limit=2&cursor=${first.data.nextCursor}`,{
          token:owner.token
        });
        assert.equal(second.response.status,200);
        assert.deepEqual(second.data.readings.map(reading=>reading.id),['pagination-oldest',deviceReadingId]);
        assert.equal(second.data.hasMore,false);

        const filtered=await request(baseUrl,`/api/modules/${ownerModule.id}/readings?startAt=${encodeURIComponent(new Date(base-2500).toISOString())}&endAt=${encodeURIComponent(new Date(base-500).toISOString())}`,{
          token:owner.token
        });
        assert.equal(filtered.response.status,200);
        assert.deepEqual(filtered.data.readings.map(reading=>reading.id),['pagination-newest','pagination-middle']);
        assert.equal(filtered.data.readings[0].timestamp,new Date(base-1000).toISOString());
        assert.equal(filtered.data.hasMore,false);

        const invalidCursor=await request(baseUrl,`/api/modules/${ownerModule.id}/readings?cursor=unknown-cursor`,{
          token:owner.token
        });
        assert.equal(invalidCursor.response.status,400);
      });

      await t.test('concurrent device uploads update rollups without losing counts', async () => {
        const temperatures=[20,30,40];
        const uploads=await Promise.all(temperatures.map(temperature=>request(baseUrl,'/api/device/readings',{
          headers:{'X-Device-ID':'SMARTAIR-001','X-Device-Secret':rotatedSecret},
          body:{...payload,temperature}
        })));
        assert.ok(uploads.every(result=>result.response.status===201));

        const hourly=await ownerModule.collection('hourlyAggregates').get();
        const live=hourly.docs[0].data().liveMetrics.temperature;
        assert.equal(live.count,4);
        assert.equal(live.sum,117.7);
        assert.equal(live.average,29.425);
      });

      await t.test('manual backfill creates idempotent rollups and preserves raw readings', async () => {
        const readingsRef=emptyModuleRef.collection('readings');
        const historical=[
          {
            id:'backfill-reading-1',
            timestamp:admin.Timestamp.fromDate(new Date('2025-01-01T10:00:00.000Z')),
            temperature:18,
            humidity:45,
            mq7Raw:1000,
            mq9Raw:2000
          },
          {
            id:'backfill-reading-2',
            timestamp:admin.Timestamp.fromDate(new Date('2025-01-01T10:00:10.000Z')),
            temperature:22,
            humidity:55,
            mq7Raw:1400,
            mq9Raw:2400
          }
        ];
        await Promise.all(historical.map(reading=>readingsRef.doc(reading.id).set(reading)));
        const cutoff=admin.Timestamp.fromDate(new Date('2025-01-02T00:00:00.000Z'));

        const first=await backfill(emptyModuleRef,cutoff);
        assert.deepEqual(first,{readingCount:2,hourlyBuckets:1,dailyBuckets:1});
        const hourly=await emptyModuleRef.collection('hourlyAggregates').get();
        const daily=await emptyModuleRef.collection('dailyAggregates').get();
        assert.equal(hourly.docs[0].data().backfillMetrics.temperature.count,2);
        assert.equal(hourly.docs[0].data().backfillMetrics.temperature.average,20);
        assert.equal(daily.docs[0].data().backfillMetrics.mq9Raw.min,2000);

        const second=await backfill(emptyModuleRef,cutoff);
        assert.deepEqual(second,first);
        assert.equal((await emptyModuleRef.collection('readings').get()).size,2);
        assert.equal((await emptyModuleRef.collection('hourlyAggregates').get()).docs[0].data().backfillMetrics.temperature.count,2);

        const history=await request(baseUrl,`/api/modules/${emptyModuleRef.id}/history?${new URLSearchParams({
          startAt:'2025-01-01T00:00:00.000Z',
          endAt:'2025-01-02T00:00:00.000Z',
          resolution:'day'
        })}`,{token:owner.token});
        assert.equal(history.response.status,200);
        assert.equal(history.data.buckets.length,1);
        assert.equal(history.data.metrics.temperature.count,2);
        assert.equal(history.data.metrics.temperature.average,20);
        assert.equal(history.data.backfillComplete,true);
      });

      await t.test('partial sensor failure stores only valid measurements with diagnostics', async () => {
        const diagnostics=makeDiagnostics();
        diagnostics.health.temperature='warning';
        diagnostics.faults.temperature='invalid_reading';
        diagnostics.health.humidity='warning';
        diagnostics.faults.humidity='invalid_reading';
        diagnostics.health.mq7='warning';
        diagnostics.faults.mq7='possible_disconnected';

        const uploaded=await request(baseUrl,'/api/device/readings',{
          headers:{'X-Device-ID':'SMARTAIR-001','X-Device-Secret':rotatedSecret},
          body:{
            ...payload,
            mq7Raw:null,
            mq7Voltage:null,
            temperature:81,
            humidity:null,
            diagnostics
          }
        });
        assert.equal(uploaded.response.status,201);

        const stored=(await ownerModule.collection('readings').doc(uploaded.data.readingId).get()).data();
        assert.equal(stored.mq7Raw,null);
        assert.equal(stored.mq7Voltage,null);
        assert.equal(stored.temperature,null);
        assert.equal(stored.humidity,null);
        assert.equal(stored.mq9Raw,payload.mq9Raw);
        assert.equal(stored.diagnostics.stabilization.mq7,'stabilizing');
        assert.equal(stored.diagnostics.calibration.mq7.status,'required');

        const module=(await ownerModule.get()).data();
        assert.equal(module.sensorDiagnostics.health.mq7,'warning');
        assert.equal(module.status,'online');
      });

      await t.test('diagnostics-only uploads preserve prior valid-reading connectivity time', async () => {
        const diagnostics=makeDiagnostics();
        diagnostics.health.temperature='fault';
        diagnostics.health.humidity='fault';
        diagnostics.health.mq7='unknown';
        diagnostics.health.mq9='unknown';
        diagnostics.health.ads1115='fault';
        diagnostics.faults.temperature='invalid_reading';
        diagnostics.faults.humidity='invalid_reading';
        diagnostics.faults.mq7='adc_unavailable';
        diagnostics.faults.mq9='adc_unavailable';
        diagnostics.faults.ads1115='adc_unavailable';
        diagnostics.stabilization.mq7='unknown';
        diagnostics.stabilization.mq9='unknown';
        const before=(await ownerModule.get()).data().lastSeenAt.toMillis();
        const readingCount=(await ownerModule.collection('readings').get()).size;

        const uploaded=await request(baseUrl,'/api/device/readings',{
          headers:{'X-Device-ID':'SMARTAIR-001','X-Device-Secret':rotatedSecret},
          body:{
            deviceId:'SMARTAIR-001',
            mq9Raw:null,
            mq9Voltage:null,
            mq7Raw:null,
            mq7Voltage:null,
            temperature:null,
            humidity:null,
            diagnostics
          }
        });
        assert.equal(uploaded.response.status,202);
        assert.equal(uploaded.data.diagnosticsOnly,true);
        assert.equal((await ownerModule.collection('readings').get()).size,readingCount);
        const module=(await ownerModule.get()).data();
        assert.equal(module.lastSeenAt.toMillis(),before);
        assert.equal(module.sensorDiagnostics.faults.ads1115,'adc_unavailable');
      });

      await t.test('firmware-shaped partial JSON upload stores a reading and refreshes module status', async () => {
        const firmwarePayload = makeFirmwarePayload();
        const beforeModule = (await ownerModule.get()).data();
        const beforeReadingCount = (await ownerModule.collection('readings').get()).size;
        const response = await fetch(`${baseUrl}/api/device/readings`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Device-ID': 'SMARTAIR-001',
            'X-Device-Secret': rotatedSecret
          },
          body: JSON.stringify(firmwarePayload)
        });
        const result = await response.json();

        assert.equal(response.status, 201);
        assert.equal(result.success, true);
        const reading = (await ownerModule.collection('readings').doc(result.readingId).get()).data();
        assert.equal(reading.mq9Raw, null);
        assert.equal(reading.mq9Voltage, null);
        assert.equal(reading.mq7Raw, null);
        assert.equal(reading.mq7Voltage, null);
        assert.equal(reading.temperature, firmwarePayload.temperature);
        assert.equal(reading.humidity, firmwarePayload.humidity);
        assert.equal(reading.diagnostics.faults.ads1115, 'adc_unavailable');
        assert.equal((await ownerModule.collection('readings').get()).size, beforeReadingCount + 1);

        const updatedModule = (await ownerModule.get()).data();
        assert.equal(updatedModule.status, 'online');
        assert.ok(updatedModule.lastSeenAt.toMillis() >= beforeModule.lastSeenAt.toMillis());
      });

      await t.test('device request size is bounded', async () => {
        const response = await fetch(`${baseUrl}/api/device/readings`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Device-ID': 'SMARTAIR-001',
            'X-Device-Secret': rotatedSecret
          },
          body: JSON.stringify({ payload: 'x'.repeat(12 * 1024) })
        });
        assert.equal(response.status, 413);
      });
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      const cleanupErrors = [];
      for (const ref of moduleRefs) {
        try {
          for (const collectionName of ['readings','hourlyAggregates','dailyAggregates']) {
            const records=await ref.collection(collectionName).get();
            for (const record of records.docs) await record.ref.delete();
          }
          await ref.delete();
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
      for (const ref of locationRefs) {
        try {
          await ref.delete();
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
      for (const uid of accounts) {
        try {
          await admin.auth.deleteUser(uid);
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
      if (cleanupErrors.length) throw new Error(`Test cleanup failed for ${cleanupErrors.length} emulator resource(s).`);
    }
  });
}
