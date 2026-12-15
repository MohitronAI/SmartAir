const test = require('node:test');
const assert = require('node:assert/strict');
const { DEVICE_STATUS_MONITOR_INTERVAL_MS } = require('../services/deviceStatusMonitor');

test('device status evaluation uses a 60-second interval', () => {
  assert.equal(DEVICE_STATUS_MONITOR_INTERVAL_MS, 60_000);
});
