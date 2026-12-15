const test = require('node:test');
const assert = require('node:assert/strict');

process.env.FIREBASE_PROJECT_ID = 'demo-smartair';
process.env.FIREBASE_SERVICE_ACCOUNT_PATH = '';
process.env.ALERT_WORKER_ENABLED = 'false';

const app = require('../server');

test('health endpoint returns a minimal healthy response without configuration details', async () => {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/healthz`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});
