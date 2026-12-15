const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const emulatorEnabled = Boolean(
  process.env.FIRESTORE_EMULATOR_HOST
  && process.env.FIREBASE_AUTH_EMULATOR_HOST
);

if (!emulatorEnabled) {
  test('Gemini report API emulator verification (requires Firebase emulators)', {
    skip: 'Run npm run test:emulator to use isolated Firebase emulators.'
  }, () => {});
} else {
  process.env.FIREBASE_PROJECT_ID = 'demo-smartair';
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH = '';
  process.env.SMARTAIR_AI_PROVIDER = 'gemini';
  process.env.SMARTAIR_AI_API_KEY = 'mock-gemini-key';
  process.env.SMARTAIR_AI_MODEL = 'test-gemini-model';
  process.env.ALERT_WORKER_ENABLED = 'false';

  const admin = require('../config/firebase');
  const app = require('../server');

  async function createTestAccount() {
    const suffix = crypto.randomUUID();
    const response = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: `gemini-${suffix}@example.test`,
          password: crypto.randomBytes(24).toString('base64url'),
          returnSecureToken: true
        })
      }
    );
    assert.equal(response.status, 200);
    const result = await response.json();
    return { uid: result.localId, token: result.idToken };
  }

  test('authenticated report POST persists mocked Gemini output in emulator Firestore', async () => {
    const firestore = admin.firestore;
    const owner = await createTestAccount();
    const suffix = crypto.randomUUID();
    const locationRef = firestore.collection('locations').doc(`gemini-location-${suffix}`);
    const moduleRef = firestore.collection('modules').doc(`gemini-module-${suffix}`);
    const readingRef = moduleRef.collection('readings').doc(`gemini-reading-${suffix}`);

    await Promise.all([
      locationRef.set({
        userId: owner.uid,
        name: 'Gemini Test Location',
        archived: false
      }),
      moduleRef.set({
        userId: owner.uid,
        deviceId: 'SMARTAIR-001',
        name: 'Gemini Test Module',
        locationId: locationRef.id,
        status: 'online',
        archived: false
      })
    ]);
    await readingRef.set({
      deviceId: 'SMARTAIR-001',
      temperature: 25,
      humidity: 50,
      mq7Raw: 1000,
      mq7Voltage: 0.5,
      mq9Raw: 1200,
      mq9Voltage: 0.6,
      timestamp: admin.Timestamp.now()
    });

    const server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const originalFetch = global.fetch;
    let geminiCalls = 0;
    global.fetch = async (url, options) => {
      if (String(url).startsWith(baseUrl)) return originalFetch(url, options);
      if (String(url).startsWith('https://generativelanguage.googleapis.com/')) {
        geminiCalls += 1;
        assert.equal(options.headers['x-goog-api-key'], 'mock-gemini-key');
        if (geminiCalls === 1) return { ok: false, status: 503 };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{ text: 'Mocked Gemini executive summary.' }]
              }
            }]
          })
        };
      }
      return originalFetch(url, options);
    };

    try {
      const requestId = `gemini-request-${suffix}`;
      const now = new Date();
      const requestBody = JSON.stringify({
        scopeType: 'module',
        scopeId: moduleRef.id,
        startAt: new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString(),
        endAt: now.toISOString(),
        requestId
      });
      const requestOptions = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${owner.token}`
        },
        body: requestBody
      };
      const failedResponse = await originalFetch(`${baseUrl}/api/reports/generate`, requestOptions);
      assert.equal(failedResponse.status, 502);
      const response = await originalFetch(`${baseUrl}/api/reports/generate`, requestOptions);
      const body = await response.text();
      const result = body ? JSON.parse(body) : null;
      assert.equal(response.status, 201);
      assert.equal(result.success, true);
      assert.equal(geminiCalls, 2);

      const reportRef = firestore.collection('reports').doc(result.report.id);
      const report = await reportRef.get();
      assert.equal(report.exists, true);
      assert.equal(report.data().userId, owner.uid);
      assert.equal(report.data().mode, 'ai');
      assert.equal(report.data().isDemo, false);
      assert.equal(report.data().providerModel, 'test-gemini-model');
      assert.equal(report.data().measured.dataQuality.readingCount, 1);

      const historyResponse = await originalFetch(`${baseUrl}/api/reports?limit=10`, {
        headers: { Authorization: `Bearer ${owner.token}` }
      });
      assert.equal(historyResponse.status, 200);
      const history = await historyResponse.json();
      assert.ok(history.reports.some(item => item.id === result.report.id));

      const duplicateResponse = await originalFetch(`${baseUrl}/api/reports/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${owner.token}`
        },
        body: JSON.stringify({
          scopeType: 'module',
          scopeId: moduleRef.id,
          startAt: new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString(),
          endAt: now.toISOString(),
          requestId
        })
      });
      const duplicateBody = await duplicateResponse.json();
      assert.equal(duplicateResponse.status, 200);
      assert.equal(duplicateBody.duplicate, true);
      assert.equal(geminiCalls, 2);

      await reportRef.delete();
    } finally {
      global.fetch = originalFetch;
      await new Promise(resolve => server.close(resolve));
      await readingRef.delete();
      await moduleRef.delete();
      await locationRef.delete();
    }
  });
}
