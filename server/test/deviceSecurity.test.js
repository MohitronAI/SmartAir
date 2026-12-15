const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateDeviceSecret,
  getSensorPayloadValidationError,
  hashDeviceSecret,
  isValidDeviceId,
  normalizeSensorPayload,
  validateSensorPayload,
  verifyDeviceSecret
} = require('../services/deviceSecurity');

const validPayload = {
  deviceId: 'SMARTAIR-001',
  mq9Raw: 4608,
  mq9Voltage: 0.576,
  mq7Raw: 4624,
  mq7Voltage: 0.578,
  temperature: 27.7,
  humidity: 62.7
};

function validDiagnostics() {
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
    stabilization: { mq7: 'unknown', mq9: 'unknown' },
    calibration: {
      mq7: {
        status: 'required',
        calibratedAt: null,
        method: null,
        referenceCondition: null,
        parameters: null
      },
      mq9: {
        status: 'required',
        calibratedAt: null,
        method: null,
        referenceCondition: null,
        parameters: null
      }
    }
  };
}

test('device IDs use the supported format', () => {
  assert.equal(isValidDeviceId('SMARTAIR-001'), true);
  assert.equal(isValidDeviceId(''), false);
  assert.equal(isValidDeviceId('../modules'), false);
});

test('device secrets are random, hashed, and compared safely', () => {
  const first = generateDeviceSecret();
  const second = generateDeviceSecret();
  assert.equal(Buffer.from(first, 'base64url').length, 32);
  assert.ok(first !== second);
  assert.ok(verifyDeviceSecret(first, hashDeviceSecret(first)));
  assert.equal(verifyDeviceSecret('wrong-secret', hashDeviceSecret(first)), false);
  assert.equal(verifyDeviceSecret(first, 'invalid-hash'), false);
});

test('accepts normal DHT22 values and rejects structurally invalid payloads', () => {
  assert.equal(validateSensorPayload(validPayload, 'SMARTAIR-001'), null);
  assert.match(validateSensorPayload({
    deviceId: 'SMARTAIR-001',
    temperature: null,
    humidity: null
  }, 'SMARTAIR-001'), /At least one valid sensor value/);
  assert.equal(
    validateSensorPayload({ ...validPayload, humidity: 100.1 }, 'SMARTAIR-001'),
    null
  );
  assert.equal(
    normalizeSensorPayload({ ...validPayload, humidity: 100.1 }).readings.humidity,
    null
  );
  assert.match(
    validateSensorPayload({
      deviceId: 'SMARTAIR-001',
      mq9Raw: 32768,
      mq9Voltage: null,
      mq7Raw: null,
      mq7Voltage: null,
      temperature: null,
      humidity: null
    }, 'SMARTAIR-001'),
    /At least one valid sensor value/
  );
  assert.match(
    validateSensorPayload({ ...validPayload, ppm: 10 }, 'SMARTAIR-001'),
    /unsupported fields/
  );
  assert.match(
    validateSensorPayload({ ...validPayload, deviceId: 'SMARTAIR-002' }, 'SMARTAIR-001'),
    /match X-Device-ID/
  );
});

test('upload sequences are optional, positive and 32-bit bounded', () => {
  assert.equal(validateSensorPayload({ ...validPayload, uploadSequence: 1 }, 'SMARTAIR-001'), null);
  assert.match(
    validateSensorPayload({ ...validPayload, uploadSequence: 0 }, 'SMARTAIR-001'),
    /32-bit integer/
  );
  assert.match(
    validateSensorPayload({ ...validPayload, uploadSequence: 4_294_967_296 }, 'SMARTAIR-001'),
    /32-bit integer/
  );
  assert.match(
    validateSensorPayload({ ...validPayload, uploadSequence: 1.5 }, 'SMARTAIR-001'),
    /32-bit integer/
  );
});

test('upload identities validate format and generation bounds', () => {
  assert.equal(validateSensorPayload({
    ...validPayload,
    uploadId: 'SMARTAIR-001-1-1',
    uploadGeneration: 1,
    uploadSequence: 1
  }, 'SMARTAIR-001'), null);
  assert.match(validateSensorPayload({
    ...validPayload,
    uploadId: 'bad',
    uploadGeneration: 1,
    uploadSequence: 1
  }, 'SMARTAIR-001'), /uploadId/);
  assert.match(validateSensorPayload({
    ...validPayload,
    uploadId: 'SMARTAIR-001-1-1',
    uploadGeneration: 4_294_967_296,
    uploadSequence: 1
  }, 'SMARTAIR-001'), /uploadGeneration/);
});

test('firmware-shaped JSON accepts partial sensor values and complete diagnostics', () => {
  const diagnostics = validDiagnostics();
  diagnostics.health.mq7 = 'unknown';
  diagnostics.health.mq9 = 'unknown';
  diagnostics.health.ads1115 = 'fault';
  diagnostics.faults.mq7 = 'adc_unavailable';
  diagnostics.faults.mq9 = 'adc_unavailable';
  diagnostics.faults.ads1115 = 'adc_unavailable';
  diagnostics.stabilization.mq7 = 'unknown';
  diagnostics.stabilization.mq9 = 'unknown';

  const firmwarePayload = JSON.parse(JSON.stringify({
    deviceId: 'SMARTAIR-001',
    mq9Raw: null,
    mq9Voltage: null,
    mq7Raw: null,
    mq7Voltage: null,
    temperature: 27.7,
    humidity: 62.7,
    diagnostics
  }));

  assert.equal(validateSensorPayload(firmwarePayload, 'SMARTAIR-001'), null);
  assert.equal(normalizeSensorPayload(firmwarePayload).hasValidSensorReading, true);
  assert.equal(normalizeSensorPayload(firmwarePayload).readings.mq9Raw, null);
});

test('payload validation diagnostics identify the rejected field without echoing values', () => {
  const diagnostics = validDiagnostics();
  diagnostics.health.ads1115 = 'offline';
  const error = getSensorPayloadValidationError({
    ...validPayload,
    diagnostics
  }, 'SMARTAIR-001');

  assert.deepEqual(error, {
    field: 'diagnostics',
    reason: 'diagnostics must contain supported sensor status and calibration metadata.'
  });
});

test('invalid DHT22 values are nulled while independent MQ readings remain valid', () => {
  const diagnostics = validDiagnostics();
  const normalized = normalizeSensorPayload({
    ...validPayload,
    temperature: 81,
    diagnostics
  });

  assert.equal(normalized.readings.temperature, null);
  assert.equal(normalized.readings.humidity, validPayload.humidity);
  assert.equal(normalized.readings.mq9Raw, validPayload.mq9Raw);
  assert.equal(normalized.hasValidSensorReading, true);
  assert.equal(normalized.diagnostics.health.temperature, 'warning');
  assert.equal(normalized.diagnostics.faults.temperature, 'invalid_reading');
});

test('missing sensors and ADS1115 communication failures remain explicit', () => {
  const diagnostics = validDiagnostics();
  diagnostics.health.mq7 = 'unknown';
  diagnostics.health.mq9 = 'unknown';
  diagnostics.health.ads1115 = 'fault';
  diagnostics.faults.mq7 = 'adc_unavailable';
  diagnostics.faults.mq9 = 'adc_unavailable';
  diagnostics.faults.ads1115 = 'adc_unavailable';
  const normalized = normalizeSensorPayload({
    deviceId: 'SMARTAIR-001',
    mq9Raw: null,
    mq9Voltage: null,
    mq7Raw: null,
    mq7Voltage: null,
    temperature: 22,
    humidity: 48,
    diagnostics
  });

  assert.equal(normalized.hasValidSensorReading, true);
  assert.equal(normalized.readings.mq9Raw, null);
  assert.equal(normalized.readings.temperature, 22);
  assert.equal(normalized.diagnostics.faults.ads1115, 'adc_unavailable');
});

test('ADC rail and stuck-reading diagnostics are preserved without inventing a fault', () => {
  const diagnostics = validDiagnostics();
  diagnostics.health.mq7 = 'warning';
  diagnostics.faults.mq7 = 'possible_disconnected';
  const normalized = normalizeSensorPayload({
    ...validPayload,
    mq7Raw: 0,
    mq7Voltage: 0,
    diagnostics
  });

  assert.equal(normalized.readings.mq7Raw, 0);
  assert.equal(normalized.diagnostics.health.mq7, 'warning');
  assert.equal(normalized.diagnostics.faults.mq7, 'possible_disconnected');

  const fullScale = normalizeSensorPayload({
    ...validPayload,
    mq9Raw: 32767,
    mq9Voltage: 4.095875,
    diagnostics: validDiagnostics()
  });
  assert.equal(fullScale.readings.mq9Raw, 32767);
  assert.equal(fullScale.readings.mq9Voltage, 4.095875);
});

test('stabilizing MQ sensors remain uncalibrated until each has reference data', () => {
  const diagnostics = validDiagnostics();
  diagnostics.stabilization.mq7 = 'stabilizing';
  assert.equal(validateSensorPayload({ ...validPayload, diagnostics }, 'SMARTAIR-001'), null);
  assert.equal(normalizeSensorPayload({ ...validPayload, diagnostics }).diagnostics.calibration.mq7.status, 'required');

  diagnostics.calibration.mq7 = {
    status: 'calibrated',
    calibratedAt: null,
    method: null,
    referenceCondition: null,
    parameters: null
  };
  assert.match(
    validateSensorPayload({ ...validPayload, diagnostics }, 'SMARTAIR-001'),
    /calibration metadata/
  );

  diagnostics.calibration.mq7 = {
    status: 'calibrated',
    calibratedAt: '2026-12-01T10:00:00.000Z',
    method: 'certified reference-gas comparison',
    referenceCondition: {
      gas: 'CO',
      concentrationPpm: 50,
      temperatureC: 22,
      humidityPercent: 45
    },
    parameters: { r0Ohms: 1000, curveA: -0.75 }
  };
  assert.equal(validateSensorPayload({ ...validPayload, diagnostics }, 'SMARTAIR-001'), null);
});
