const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AlertRuleValidationError,
  normalizeExistingAlertRule,
  validateAlertRule
} = require('../services/alertRules');

function makeRule(overrides = {}) {
  return {
    name: 'Temperature high',
    type: 'threshold',
    sensor: 'temperature',
    moduleScope: 'all',
    moduleId: null,
    locationScope: 'all',
    locationId: null,
    operator: 'above',
    threshold: 35,
    unit: '°C',
    severity: 'high',
    enabled: true,
    persistenceCount: 2,
    cooldownMs: 300_000,
    ...overrides
  };
}

test('accepts temperature, humidity, MQ raw-count, and voltage thresholds with matching units', () => {
  for (const [sensor, threshold, unit] of [
    ['temperature', 35, '°C'],
    ['humidity', 80, '%'],
    ['mq7Raw', 12000, 'raw counts'],
    ['mq7Voltage', 1.2, 'V'],
    ['mq9Raw', 12000, 'raw counts'],
    ['mq9Voltage', 1.2, 'V']
  ]) {
    assert.equal(validateAlertRule(makeRule({ sensor, threshold, unit })).sensor, sensor);
  }
});

test('rejects invalid units, ppm, out-of-range values, and transient single-reading thresholds', () => {
  assert.throws(
    () => validateAlertRule(makeRule({ sensor: 'mq7Ppm', unit: 'ppm' })),
    AlertRuleValidationError
  );
  assert.throws(
    () => validateAlertRule(makeRule({ sensor: 'mq9Voltage', unit: 'ppm', threshold: 1.2 })),
    /unit must be V/
  );
  assert.throws(
    () => validateAlertRule(makeRule({ threshold: 81 })),
    /between -40 and 80/
  );
  assert.throws(
    () => validateAlertRule(makeRule({ persistenceCount: 1 })),
    /at least 2 consecutive/
  );
});

test('validates sensor health and offline rules without invented measurements', () => {
  const healthRule = validateAlertRule(makeRule({
    type: 'sensor_health',
    sensor: 'ads1115',
    operator: 'unhealthy',
    threshold: null,
    unit: null
  }));
  assert.equal(healthRule.threshold, null);

  const offlineRule = validateAlertRule(makeRule({
    type: 'device_offline',
    sensor: 'device',
    operator: 'offline',
    threshold: null,
    unit: null,
    persistenceCount: 1
  }));
  assert.equal(offlineRule.sensor, 'device');
  assert.throws(
    () => validateAlertRule({ ...offlineRule, persistenceCount: 2 }),
    /existing device-status timeout/
  );
});

test('normalizes legacy Firestore threshold rules without dropping their settings', () => {
  const normalized = normalizeExistingAlertRule({
    name: 'Old humidity rule',
    parameter: 'humidity',
    operator: 'below',
    threshold: 20,
    moduleId: 'module-1',
    enabled: true
  });
  assert.equal(normalized.type, 'threshold');
  assert.equal(normalized.sensor, 'humidity');
  assert.equal(normalized.unit, '%');
  assert.equal(normalized.moduleScope, 'module');
  assert.equal(normalized.moduleId, 'module-1');
  assert.equal(normalized.enabled, true);
  assert.equal(normalized.persistenceCount, 2);
});
