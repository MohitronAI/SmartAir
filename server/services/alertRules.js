const THRESHOLD_SENSORS = Object.freeze({
  temperature: { unit: '°C', min: -40, max: 80, label: 'Temperature' },
  humidity: { unit: '%', min: 0, max: 100, label: 'Humidity' },
  mq7Raw: { unit: 'raw counts', min: 0, max: 32767, label: 'MQ-7 raw reading' },
  mq7Voltage: { unit: 'V', min: 0, max: 4.096, label: 'MQ-7 voltage' },
  mq9Raw: { unit: 'raw counts', min: 0, max: 32767, label: 'MQ-9 raw reading' },
  mq9Voltage: { unit: 'V', min: 0, max: 4.096, label: 'MQ-9 voltage' }
});

const HEALTH_SENSORS = Object.freeze({
  temperature: 'DHT22 temperature',
  humidity: 'DHT22 humidity',
  ads1115: 'ADS1115',
  mq7: 'MQ-7',
  mq9: 'MQ-9'
});
const SEVERITIES = new Set(['low', 'medium', 'high', 'critical']);
const RULE_TYPES = new Set(['threshold', 'sensor_health', 'device_offline']);
const RULE_FIELDS = new Set([
  'name',
  'type',
  'sensor',
  'moduleScope',
  'moduleId',
  'locationScope',
  'locationId',
  'operator',
  'threshold',
  'unit',
  'severity',
  'enabled',
  'persistenceCount',
  'cooldownMs'
]);

class AlertRuleValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AlertRuleValidationError';
  }
}

function normalizeExistingAlertRule(rule) {
  const sensor = rule.sensor || rule.parameter || (rule.type === 'device_offline' ? 'device' : '');
  const type = rule.type || (THRESHOLD_SENSORS[sensor] ? 'threshold' : 'device_offline');
  const moduleScope = rule.moduleScope || (rule.moduleId ? 'module' : 'all');
  const locationScope = rule.locationScope || (rule.locationId ? 'location' : 'all');

  return {
    name: typeof rule.name === 'string' && rule.name.trim()
      ? rule.name.trim()
      : 'Alert rule',
    type,
    sensor,
    moduleScope,
    moduleId: moduleScope === 'module' ? rule.moduleId || null : null,
    locationScope,
    locationId: locationScope === 'location' ? rule.locationId || null : null,
    operator: rule.operator || (type === 'sensor_health' ? 'unhealthy' : type === 'device_offline' ? 'offline' : ''),
    threshold: rule.threshold ?? null,
    unit: rule.unit || THRESHOLD_SENSORS[sensor]?.unit || null,
    severity: rule.severity || 'medium',
    enabled: rule.enabled === true,
    persistenceCount: Number.isInteger(rule.persistenceCount)
      ? rule.persistenceCount
      : type === 'device_offline' ? 1 : 2,
    cooldownMs: Number.isInteger(rule.cooldownMs) ? rule.cooldownMs : 0
  };
}

function validateAlertRule(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AlertRuleValidationError('An alert rule object is required.');
  }
  if (Object.keys(input).some(field => !RULE_FIELDS.has(field))) {
    throw new AlertRuleValidationError('The alert rule contains unsupported fields.');
  }

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 120) {
    throw new AlertRuleValidationError('Rule name must contain 1 to 120 characters.');
  }
  if (!RULE_TYPES.has(input.type)) {
    throw new AlertRuleValidationError('Select a supported alert type.');
  }
  if (!SEVERITIES.has(input.severity)) {
    throw new AlertRuleValidationError('Select a supported alert severity.');
  }
  if (typeof input.enabled !== 'boolean') {
    throw new AlertRuleValidationError('Rule enabled state must be a boolean.');
  }
  if (!Number.isInteger(input.persistenceCount) || input.persistenceCount < 1 || input.persistenceCount > 10) {
    throw new AlertRuleValidationError('Persistence must be between 1 and 10 consecutive observations.');
  }
  if (!Number.isSafeInteger(input.cooldownMs) || input.cooldownMs < 0 || input.cooldownMs > 86_400_000) {
    throw new AlertRuleValidationError('Cooldown must be between 0 and 24 hours.');
  }

  if (!['all', 'module'].includes(input.moduleScope)) {
    throw new AlertRuleValidationError('Select all modules or one module.');
  }
  if (input.moduleScope === 'module' && (typeof input.moduleId !== 'string' || !input.moduleId.trim())) {
    throw new AlertRuleValidationError('Select a module for this rule.');
  }
  if (!['all', 'location'].includes(input.locationScope)) {
    throw new AlertRuleValidationError('Select all locations or one location.');
  }
  if (input.locationScope === 'location' && (typeof input.locationId !== 'string' || !input.locationId.trim())) {
    throw new AlertRuleValidationError('Select a location for this rule.');
  }

  const canonical = {
    ...input,
    name,
    moduleId: input.moduleScope === 'module' ? input.moduleId.trim() : null,
    locationId: input.locationScope === 'location' ? input.locationId.trim() : null
  };

  if (input.type === 'threshold') {
    const sensor = THRESHOLD_SENSORS[input.sensor];
    if (!sensor) {
      throw new AlertRuleValidationError('Select a supported measurement; MQ sensors may use raw counts or volts only.');
    }
    if (!['above', 'below'].includes(input.operator)) {
      throw new AlertRuleValidationError('Select whether the measurement is above or below the threshold.');
    }
    if (
      typeof input.threshold !== 'number'
      || !Number.isFinite(input.threshold)
      || input.threshold < sensor.min
      || input.threshold > sensor.max
    ) {
      throw new AlertRuleValidationError(
        `${sensor.label} threshold must be between ${sensor.min} and ${sensor.max} ${sensor.unit}.`
      );
    }
    if (input.unit !== sensor.unit) {
      throw new AlertRuleValidationError(`The selected measurement unit must be ${sensor.unit}.`);
    }
    if (input.persistenceCount < 2) {
      throw new AlertRuleValidationError('Threshold rules require at least 2 consecutive readings.');
    }
    canonical.threshold = input.threshold;
  } else if (input.type === 'sensor_health') {
    if (!Object.hasOwn(HEALTH_SENSORS, input.sensor)) {
      throw new AlertRuleValidationError('Select a supported sensor health condition.');
    }
    if (input.operator !== 'unhealthy' || input.threshold != null || input.unit != null) {
      throw new AlertRuleValidationError('Sensor health rules do not use numeric thresholds.');
    }
    if (input.persistenceCount < 2) {
      throw new AlertRuleValidationError('Sensor health rules require at least 2 consecutive unhealthy observations.');
    }
    canonical.threshold = null;
    canonical.unit = null;
  } else {
    if (input.sensor !== 'device' || input.operator !== 'offline' || input.threshold != null || input.unit != null) {
      throw new AlertRuleValidationError('Offline rules use device status and do not accept a sensor threshold.');
    }
    if (input.persistenceCount !== 1) {
      throw new AlertRuleValidationError('Offline rules use the existing device-status timeout; persistence must be 1.');
    }
    canonical.threshold = null;
    canonical.unit = null;
  }

  return canonical;
}

module.exports = {
  AlertRuleValidationError,
  HEALTH_SENSORS,
  THRESHOLD_SENSORS,
  normalizeExistingAlertRule,
  validateAlertRule
};
