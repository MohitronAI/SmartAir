const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('Cloud Run Firebase Admin initialization uses ADC without reading a local key file', () => {
  const serverDirectory = path.resolve(__dirname, '..');
  const script = [
    "process.env.K_SERVICE='smartair-test-service';",
    "process.env.FIREBASE_PROJECT_ID='demo-smartair';",
    "process.env.FIREBASE_SERVICE_ACCOUNT_PATH='missing-local-key.json';",
    "const admin=require('./config/firebase');",
    "if(admin.app.options.projectId!=='demo-smartair') process.exit(2);",
    "admin.app.delete().then(()=>process.exit(0)).catch(()=>process.exit(3));"
  ].join('');
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: serverDirectory,
    encoding: 'utf8',
    timeout: 10_000
  });

  assert.equal(result.status, 0, result.stderr);
});
