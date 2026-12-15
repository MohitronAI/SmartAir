const crypto = require('node:crypto');

const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SENSOR_FIELDS = new Set([
  'deviceId',
  'uploadId',
  'uploadGeneration',
  'uploadSequence',
  'mq9Raw',
  'mq9Voltage',
  'mq7Raw',
  'mq7Voltage',
  'temperature',
  'humidity',
  'diagnostics'
]);
const HEALTH_STATUSES = new Set(['healthy', 'warning', 'fault', 'unknown']);
const SENSOR_FAULTS = new Set([
  'none',
  'sensor_unavailable',
  'adc_unavailable',
  'invalid_reading',
  'possible_disconnected',
  'possible_stuck'
]);
const DIAGNOSTIC_SENSORS = ['temperature', 'humidity', 'mq7', 'mq9', 'ads1115'];
const CALIBRATED_SENSORS = ['mq7', 'mq9'];
const STABILIZATION_STATUSES = new Set(['unknown', 'stabilizing', 'ready']);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value, allowedKeys) {
  return isObject(value) && Object.keys(value).every(key => allowedKeys.includes(key));
}

function isNonnegativeSafeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isValidCalibrationRecord(record) {
  if (!hasOnlyKeys(record, ['status', 'calibratedAt', 'method', 'referenceCondition', 'parameters'])) {
    return false;
  }
  if (record.status === 'required') {
    return record.calibratedAt == null
      && record.method == null
      && record.referenceCondition == null
      && record.parameters == null;
  }
  if (
    record.status !== 'calibrated'
    || typeof record.calibratedAt !== 'string'
    || !Number.isFinite(Date.parse(record.calibratedAt))
    || typeof record.method !== 'string'
    || !record.method.trim()
    || !hasOnlyKeys(record.referenceCondition, [
      'gas',
      'concentrationPpm',
      'temperatureC',
      'humidityPercent'
    ])
    || typeof record.referenceCondition.gas !== 'string'
    || !record.referenceCondition.gas.trim()
    || !Number.isFinite(record.referenceCondition.concentrationPpm)
    || record.referenceCondition.concentrationPpm <= 0
    || !isObject(record.parameters)
    || !Object.keys(record.parameters).length
  ) {
    return false;
  }
  if (
    record.referenceCondition.temperatureC != null
    && (!Number.isFinite(record.referenceCondition.temperatureC)
      || record.referenceCondition.temperatureC < -40
      || record.referenceCondition.temperatureC > 80)
  ) {
    return false;
  }
  if (
    record.referenceCondition.humidityPercent != null
    && (!Number.isFinite(record.referenceCondition.humidityPercent)
      || record.referenceCondition.humidityPercent < 0
      || record.referenceCondition.humidityPercent > 100)
  ) {
    return false;
  }
  return Object.values(record.parameters).every(Number.isFinite);
}

function validateSensorDiagnostics(diagnostics) {
  if (!hasOnlyKeys(diagnostics, [
    'uptimeMs',
    'sensorOperatingMs',
    'health',
    'faults',
    'stabilization',
    'calibration'
  ])) {
    return false;
  }
  if (
    !isNonnegativeSafeInteger(diagnostics.uptimeMs)
    || !hasOnlyKeys(diagnostics.sensorOperatingMs, ['dht22', 'mq7', 'mq9'])
    || !['dht22', 'mq7', 'mq9'].every(sensor =>
      isNonnegativeSafeInteger(diagnostics.sensorOperatingMs[sensor]))
    || !hasOnlyKeys(diagnostics.health, DIAGNOSTIC_SENSORS)
    || !DIAGNOSTIC_SENSORS.every(sensor => HEALTH_STATUSES.has(diagnostics.health[sensor]))
    || !hasOnlyKeys(diagnostics.faults, DIAGNOSTIC_SENSORS)
    || !DIAGNOSTIC_SENSORS.every(sensor => SENSOR_FAULTS.has(diagnostics.faults[sensor]))
    || !hasOnlyKeys(diagnostics.stabilization, CALIBRATED_SENSORS)
    || !CALIBRATED_SENSORS.every(sensor =>
      STABILIZATION_STATUSES.has(diagnostics.stabilization[sensor]))
    || !hasOnlyKeys(diagnostics.calibration, CALIBRATED_SENSORS)
    || !CALIBRATED_SENSORS.every(sensor =>
      isValidCalibrationRecord(diagnostics.calibration[sensor]))
  ) {
    return false;
  }
  return true;
}

function isValidSensorValue(field, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  if (field === 'temperature') return value >= -40 && value <= 80;
  if (field === 'humidity') return value >= 0 && value <= 100;
  if (field.endsWith('Raw')) return Number.isInteger(value) && value >= 0 && value <= 32767;
  if (field.endsWith('Voltage')) return value >= 0 && value <= 4.096;
  return false;
}

function normalizeSensorPayload(payload) {
  const fields = ['mq9Raw', 'mq9Voltage', 'mq7Raw', 'mq7Voltage', 'temperature', 'humidity'];
  const readings = Object.fromEntries(fields.map(field => [
    field,
    isValidSensorValue(field, payload[field]) ? payload[field] : null
  ]));
  const invalidFields = fields.filter(field =>
    payload[field] != null && !isValidSensorValue(field, payload[field]));
  const diagnostics = payload.diagnostics ? JSON.parse(JSON.stringify(payload.diagnostics)) : null;

  if (diagnostics) {
    const failedSensors = new Set(invalidFields.map(field => {
      if (field === 'temperature' || field === 'humidity') return field;
      return field.startsWith('mq7') ? 'mq7' : 'mq9';
    }));
    for (const sensor of failedSensors) {
      if (diagnostics.health[sensor] === 'healthy') diagnostics.health[sensor] = 'warning';
      diagnostics.faults[sensor] = 'invalid_reading';
    }
  }

  return {
    readings,
    diagnostics,
    uploadId: typeof payload.uploadId === 'string'
      && payload.uploadId.length >= 16
      && payload.uploadId.length <= 80
      && /^[A-Za-z0-9._-]+$/.test(payload.uploadId)
      ? payload.uploadId
      : null,
    uploadGeneration: Number.isSafeInteger(payload.uploadGeneration)
      && payload.uploadGeneration >= 1
      && payload.uploadGeneration <= 4_294_967_295
      ? payload.uploadGeneration
      : null,
    uploadSequence: Number.isSafeInteger(payload.uploadSequence)
      && payload.uploadSequence >= 1
      && payload.uploadSequence <= 4_294_967_295
      ? payload.uploadSequence
      : null,
    hasValidSensorReading: Object.values(readings).some(Number.isFinite)
  };
}

function isValidDeviceId(deviceId) {
  return typeof deviceId === 'string' && DEVICE_ID_PATTERN.test(deviceId);
}

function generateDeviceSecret() {
  return crypto.randomBytes(32).toString('base64url');
}

function hashDeviceSecret(secret) {
  return crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
}

function verifyDeviceSecret(secret, storedHash) {
  if (
    typeof secret !== 'string'
    || typeof storedHash !== 'string'
    || !/^[a-f0-9]{64}$/i.test(storedHash)
  ) {
    return false;
  }

  const candidateHash = Buffer.from(hashDeviceSecret(secret), 'hex');
  const expectedHash = Buffer.from(storedHash, 'hex');
  return candidateHash.length === expectedHash.length
    && crypto.timingSafeEqual(candidateHash, expectedHash);
}

function getSensorPayloadValidationError(payload, headerDeviceId) {
  if (!isObject(payload)) {
    return { field: 'body', reason: 'A JSON object is required.' };
  }

  if (Object.keys(payload).some(field => !SENSOR_FIELDS.has(field))) {
    return { field: 'payload', reason: 'The sensor payload contains unsupported fields.' };
  }

  if (payload.deviceId !== headerDeviceId) {
    return { field: 'deviceId', reason: 'The payload device ID must match X-Device-ID.' };
  }

  if (
    payload.uploadId !== undefined
    && (
      typeof payload.uploadId !== 'string'
      || payload.uploadId.length < 16
      || payload.uploadId.length > 80
      || !/^[A-Za-z0-9._-]+$/.test(payload.uploadId)
    )
  ) {
    return { field: 'uploadId', reason: 'uploadId must be a 16-80 character device upload identifier.' };
  }
  if (
    payload.uploadGeneration !== undefined
    && (
      !Number.isSafeInteger(payload.uploadGeneration)
      || payload.uploadGeneration < 1
      || payload.uploadGeneration > 4_294_967_295
    )
  ) {
    return { field: 'uploadGeneration', reason: 'uploadGeneration must be a positive 32-bit integer.' };
  }

  if (
    payload.uploadSequence !== undefined
    && (
      !Number.isSafeInteger(payload.uploadSequence)
      || payload.uploadSequence < 1
      || payload.uploadSequence > 4_294_967_295
    )
  ) {
    return {
      field: 'uploadSequence',
      reason: 'uploadSequence must be a positive 32-bit integer.'
    };
  }

  if (payload.diagnostics !== undefined && !validateSensorDiagnostics(payload.diagnostics)) {
    return {
      field: 'diagnostics',
      reason: 'diagnostics must contain supported sensor status and calibration metadata.'
    };
  }

  const normalized = normalizeSensorPayload(payload);
  if (!normalized.hasValidSensorReading && !normalized.diagnostics) {
    return {
      field: 'readings',
      reason: 'At least one valid sensor value or diagnostic record is required.'
    };
  }

  return null;
}

function validateSensorPayload(payload, headerDeviceId) {
  return getSensorPayloadValidationError(payload, headerDeviceId)?.reason || null;
}

module.exports = {
  generateDeviceSecret,
  getSensorPayloadValidationError,
  hashDeviceSecret,
  isValidDeviceId,
  normalizeSensorPayload,
  validateSensorDiagnostics,
  validateSensorPayload,
  verifyDeviceSecret
};
