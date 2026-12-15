const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const emulatorEnabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

if (!emulatorEnabled) {
  test('device persistence emulator verification (requires Firestore emulator)', {
    skip: 'Run this test with FIRESTORE_EMULATOR_HOST configured.'
  }, () => {});
} else {
  process.env.FIREBASE_PROJECT_ID = 'demo-smartair';
  process.env.ALERT_WORKER_ENABLED = 'false';

  const admin = require('../config/firebase');
  const app = require('../server');

  test('authenticated device POST creates exactly one emulator reading document', async () => {
    const firestore = admin.firestore;
    const deviceId = `SMARTAIR-PERSIST-${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
    const deviceSecret = `persistence-test-${crypto.randomUUID()}`;
    const secretHash = crypto.createHash('sha256').update(deviceSecret, 'utf8').digest('hex');
    const moduleId = `persistence-test-${crypto.randomUUID()}`;
    const moduleRef = firestore.collection('modules').doc(moduleId);
    const before = await moduleRef.collection('readings').get();
    assert.equal(before.size, 0);

    await moduleRef.set({
      userId: 'persistence-test-user',
      deviceId,
      name: 'Persistence Test Module',
      locationId: 'persistence-test-location',
      status: 'never_connected',
      archived: false,
      disabled: false,
      replayProtectionEnabled: true,
      deviceSecretHash: secretHash
    });

    const server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const uploadId = `${deviceId}-1-1`;

    try {
      const response = await fetch(`${baseUrl}/api/device/readings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-ID': deviceId,
          'X-Device-Secret': deviceSecret
        },
        body: JSON.stringify({
          deviceId,
          uploadId,
          uploadGeneration: 1,
          uploadSequence: 1,
          temperature: 27.5,
          humidity: 61.2,
          mq7Raw: 1500,
          mq7Voltage: 0.62,
          mq9Raw: 1800,
          mq9Voltage: 0.74
        })
      });
      const body = await response.text();
      const result = body ? JSON.parse(body) : null;

      assert.equal(response.status, 201);
      assert.equal(result.success, true);
      assert.equal(typeof result.readingId, 'string');
      assert.notEqual(result.readingId, '');

      const readingRef = moduleRef.collection('readings').doc(result.readingId);
      const reading = await readingRef.get();
      assert.equal(reading.exists, true);
      assert.equal(reading.data().deviceId, deviceId);
      assert.equal(typeof reading.data().timestamp.toMillis, 'function');

      const after = await moduleRef.collection('readings').get();
      assert.equal(after.size, 1);

      const missingId = await fetch(`${baseUrl}/api/device/readings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-ID': deviceId,
          'X-Device-Secret': deviceSecret
        },
        body: JSON.stringify({
          deviceId,
          uploadGeneration: 1,
          uploadSequence: 2,
          temperature: 27.5,
          humidity: 61.2
        })
      });
      assert.equal(missingId.status, 409);
      const missingIdResult = await missingId.json();
      assert.equal(missingIdResult.lastUploadGeneration, 1);
      assert.equal(missingIdResult.lastUploadSequence, 1);
      assert.equal((await moduleRef.collection('readings').get()).size, 1);

      const incompleteIdentity = await fetch(`${baseUrl}/api/device/readings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-ID': deviceId,
          'X-Device-Secret': deviceSecret
        },
        body: JSON.stringify({
          deviceId,
          uploadId: `${deviceId}-1-2`,
          uploadSequence: 2,
          temperature: 27.5,
          humidity: 61.2
        })
      });
      assert.equal(incompleteIdentity.status, 409);
      const incompleteIdentityResult = await incompleteIdentity.json();
      assert.equal(incompleteIdentityResult.lastUploadGeneration, 1);
      assert.equal(incompleteIdentityResult.lastUploadSequence, 1);

      const mismatchedId = await fetch(`${baseUrl}/api/device/readings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-ID': deviceId,
          'X-Device-Secret': deviceSecret
        },
        body: JSON.stringify({
          deviceId,
          uploadId: `${deviceId}-1-999`,
          uploadGeneration: 1,
          uploadSequence: 2,
          temperature: 27.5,
          humidity: 61.2
        })
      });
      assert.equal(mismatchedId.status, 409);
      const mismatchedIdResult = await mismatchedId.json();
      assert.equal(mismatchedIdResult.lastUploadGeneration, 1);
      assert.equal(mismatchedIdResult.lastUploadSequence, 1);
      assert.equal((await moduleRef.collection('readings').get()).size, 1);

      const repeated = await fetch(`${baseUrl}/api/device/readings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-ID': deviceId,
          'X-Device-Secret': deviceSecret
        },
        body: JSON.stringify({
          deviceId,
          uploadId,
          uploadGeneration: 1,
          uploadSequence: 1,
          temperature: 27.5,
          humidity: 61.2,
          mq7Raw: 1500,
          mq7Voltage: 0.62,
          mq9Raw: 1800,
          mq9Voltage: 0.74
        })
      });
      const repeatedResult = await repeated.json();
      assert.equal(repeated.status, 201);
      assert.equal(repeatedResult.duplicate, true);
      assert.equal(repeatedResult.readingId, result.readingId);
      assert.equal((await moduleRef.collection('readings').get()).size, 1);

      const concurrentRetries = await Promise.all(Array.from({ length: 3 }, () =>
        fetch(`${baseUrl}/api/device/readings`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Device-ID': deviceId,
            'X-Device-Secret': deviceSecret
          },
          body: JSON.stringify({
            deviceId,
            uploadId,
            uploadGeneration: 1,
            uploadSequence: 1,
            temperature: 27.5,
            humidity: 61.2,
            mq7Raw: 1500,
            mq7Voltage: 0.62,
            mq9Raw: 1800,
            mq9Voltage: 0.74
          })
        })
      ));
      const concurrentResults = await Promise.all(concurrentRetries.map(async response => ({
        status: response.status,
        body: await response.json()
      })));
      assert.ok(concurrentResults.every(item => item.status === 201 && item.body.duplicate === true));
      assert.ok(concurrentResults.every(item => item.body.readingId === result.readingId));
      assert.equal((await moduleRef.collection('readings').get()).size, 1);

      const replayChanged = await fetch(`${baseUrl}/api/device/readings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-ID': deviceId,
          'X-Device-Secret': deviceSecret
        },
        body: JSON.stringify({
          deviceId,
          uploadId,
          uploadGeneration: 1,
          uploadSequence: 1,
          temperature: 99,
          humidity: 61.2,
          mq7Raw: 1500,
          mq7Voltage: 0.62,
          mq9Raw: 1800,
          mq9Voltage: 0.74
        })
      });
      assert.equal(replayChanged.status, 409);
      const replayChangedResult = await replayChanged.json();
      assert.equal(replayChangedResult.lastUploadGeneration, 1);
      assert.equal(replayChangedResult.lastUploadSequence, 1);
      assert.equal((await moduleRef.collection('readings').get()).size, 1);

      const unauthorized = await fetch(`${baseUrl}/api/device/readings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-ID': deviceId,
          'X-Device-Secret': `${deviceSecret}-invalid`
        },
        body: JSON.stringify({
          deviceId,
          uploadId: `${deviceId}-1-2`,
          uploadGeneration: 1,
          uploadSequence: 2,
          temperature: 27.5,
          humidity: 61.2
        })
      });
      assert.equal(unauthorized.status, 401);
      const unauthorizedResult = await unauthorized.json();
      assert.equal(Object.hasOwn(unauthorizedResult, 'lastUploadGeneration'), false);
      assert.equal(Object.hasOwn(unauthorizedResult, 'lastUploadSequence'), false);
    } finally {
      await new Promise(resolve => server.close(resolve));
      const readings = await moduleRef.collection('readings').get();
      await Promise.all(readings.docs.map(doc => doc.ref.delete()));
      await moduleRef.delete();
    }
  });
}
