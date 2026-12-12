const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS,
  calculateDeviceStatus,
  getDeviceOfflineTimeoutMs,
  onDeviceStatusChange,
  publishDeviceStatusChange
} = require('../services/deviceStatus');

test('new modules remain never connected until a valid reading timestamp exists', () => {
  assert.equal(calculateDeviceStatus({ status: 'never_connected' }), 'never_connected');
  assert.equal(calculateDeviceStatus({ lastSeenAt: null }), 'never_connected');
});

test('a reading is online at the 60-second boundary and offline after it', () => {
  const now = 1_000_000;
  assert.equal(calculateDeviceStatus({ lastSeenAt: now - 60_000 }, now), 'online');
  assert.equal(calculateDeviceStatus({ lastSeenAt: now - 60_001 }, now), 'offline');
});

test('the offline timeout uses backend configuration and validates invalid values', () => {
  assert.equal(getDeviceOfflineTimeoutMs(undefined), DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS);
  assert.equal(getDeviceOfflineTimeoutMs('90000'), 90_000);
  assert.throws(() => getDeviceOfflineTimeoutMs('0'), /positive integer/i);
});

test('disabled modules remain disabled regardless of their last reading', () => {
  assert.equal(calculateDeviceStatus({
    disabled: true,
    lastSeenAt: Date.now()
  }), 'disabled');
});

test('invalid last-seen timestamps fail closed as offline', () => {
  assert.equal(calculateDeviceStatus({ lastSeenAt: 'not-a-date' }), 'offline');
});

test('status transitions publish once and expose a removable event listener', () => {
  const events = [];
  const unsubscribe = onDeviceStatusChange(event => events.push(event));
  assert.equal(publishDeviceStatusChange({
    moduleId: 'module-1',
    previousStatus: 'offline',
    status: 'online'
  }), true);
  assert.equal(publishDeviceStatusChange({
    moduleId: 'module-1',
    previousStatus: 'online',
    status: 'online'
  }), false);
  unsubscribe();

  assert.equal(events.length, 1);
  assert.equal(events[0].eventType, 'device_reconnected');
  assert.equal(events[0].moduleId, 'module-1');
});
