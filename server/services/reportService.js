const GEMINI_API_HOST = 'https://generativelanguage.googleapis.com';
const GEMINI_DEFAULT_MODEL = 'gemini-2.0-flash';
const GEMINI_SYSTEM_INSTRUCTION = 'Create a factual SmartAir environmental report using only the supplied validated readings and reporting period. Format the report with Markdown headings and tables. Use this structure: Executive summary; Environmental overview; Sensor measurement tables; Historical trends; Anomaly analysis; AI interpretation; Future prediction; Recommendations; Data quality and limitations. Clearly label each claim as a measurement, statistical observation, AI interpretation or forecast. Uncalibrated MQ-7/MQ-9 raw counts and voltages cannot establish CO or combustible-gas concentration or safety. Stable voltage does not prove that no gas spikes occurred; temperature/humidity values alone do not establish indoor environmental safety. Never convert MQ values to ppm or certified safety measurements, never invent readings or patterns, and only describe diurnal or other temporal patterns if the supplied time series directly supports them. If data is insufficient, state "prediction not supported", explain confidence and coverage, and give no unsupported trend estimate.';
const AI_API_KEY_NAMES = ['SMARTAIR_AI_API_KEY'];
const AI_MODEL_NAMES = ['SMARTAIR_AI_MODEL'];

function firstConfigured(names) {
  for (const name of names) {
    const value = process.env[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function getAiConfiguration() {
  return {
    provider: (process.env.SMARTAIR_AI_PROVIDER || '').trim().toLowerCase(),
    apiKey: firstConfigured(AI_API_KEY_NAMES),
    model: firstConfigured(AI_MODEL_NAMES) || GEMINI_DEFAULT_MODEL
  };
}

function numericValues(readings, field) {
  return readings
    .map(reading => reading[field])
    .filter(value => typeof value === 'number' && Number.isFinite(value));
}

function summarizeField(readings, field, unit) {
  const values = numericValues(readings, field);
  if (!values.length) return { count: 0, minimum: null, maximum: null, average: null, unit };
  const sum = values.reduce((total, value) => total + value, 0);
  return {
    count: values.length,
    minimum: Math.min(...values),
    maximum: Math.max(...values),
    average: sum / values.length,
    unit
  };
}

function buildMeasuredAnalysis({ readings, modules, locations, startAt, endAt }) {
  const timestamped = readings
    .filter(reading => typeof reading.timestamp === 'string'
      && Number.isFinite(new Date(reading.timestamp).getTime()))
    .sort((left, right) => new Date(left.timestamp) - new Date(right.timestamp));
  const timeSeries = timestamped.map(reading => ({
    timestamp: reading.timestamp,
    moduleId: reading.moduleId || null,
    temperature: reading.temperature ?? null,
    humidity: reading.humidity ?? null,
    mq7Raw: reading.mq7Raw ?? null,
    mq7Voltage: reading.mq7Voltage ?? null,
    mq9Raw: reading.mq9Raw ?? null,
    mq9Voltage: reading.mq9Voltage ?? null
  }));

  const moduleNames = modules.map(module => module.name || module.deviceId);
  const locationNames = locations.map(location => location.name);
  return {
    reportType: 'measured_environmental_report',
    reportingPeriod: { startAt, endAt },
    scope: {
      modules: modules.map(module => ({ id: module.id, name: module.name || module.deviceId, deviceId: module.deviceId })),
      locations: locations.map(location => ({ id: location.id, name: location.name }))
    },
    dataQuality: {
      readingCount: timestamped.length,
      timestampedReadingCount: timestamped.length,
      missingTimestampCount: readings.length - timestamped.length,
      moduleCount: modules.length,
      locationCount: locationNames.length,
      mqSensorsAreUncalibratedRaw: true
    },
    measured: {
      temperature: summarizeField(timestamped, 'temperature', '°C'),
      humidity: summarizeField(timestamped, 'humidity', '%'),
      mq7Raw: summarizeField(timestamped, 'mq7Raw', 'raw counts'),
      mq7Voltage: summarizeField(timestamped, 'mq7Voltage', 'V'),
      mq9Raw: summarizeField(timestamped, 'mq9Raw', 'raw counts'),
      mq9Voltage: summarizeField(timestamped, 'mq9Voltage', 'V')
    },
    analysisBasis: {
      moduleNames,
      locationNames,
      oldestTimestamp: timestamped[0]?.timestamp || null,
      newestTimestamp: timestamped[timestamped.length - 1]?.timestamp || null
    },
    timeSeries
  };
}

async function generateWithConfiguredAi(measured, timeoutMs = 20_000) {
  const config = getAiConfiguration();
  if (config.provider !== 'gemini') {
    return {
      configured: false,
      error: 'Real AI report generation is unavailable. Set SMARTAIR_AI_PROVIDER=gemini in the backend environment.'
    };
  }
  if (!config.apiKey) {
    return {
      configured: false,
      error: 'Real AI report generation is unavailable. Configure SMARTAIR_AI_API_KEY in the backend environment.'
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const modelPath = encodeURIComponent(config.model);
  const endpoint = `${GEMINI_API_HOST}/v1beta/models/${modelPath}:generateContent`;
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.apiKey
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{
            text: GEMINI_SYSTEM_INSTRUCTION
          }]
        },
        contents: [{
          role: 'user',
          parts: [{ text: JSON.stringify(measured) }]
        }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 4096
        }
      }),
      signal: controller.signal
    });
    if (!response.ok) {
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        return {
          configured: true,
          error: 'Gemini rejected the API key or request authorization.',
          status: response.status
        };
      }
      if (response.status === 429) {
        return {
          configured: true,
          error: 'Gemini quota or rate limit was reached.',
          status: response.status
        };
      }
      if (response.status === 408 || response.status === 504) {
        return {
          configured: true,
          error: 'Gemini report generation timed out.',
          status: response.status
        };
      }
      return {
        configured: true,
        error: `Gemini returned HTTP ${response.status}.`,
        status: response.status
      };
    }
    const body = await response.json();
    const content = body?.candidates?.[0]?.content?.parts
      ?.map(part => typeof part?.text === 'string' ? part.text : '')
      .join('')
      .trim();
    if (typeof content !== 'string' || !content.trim()) {
      return { configured: true, error: 'Gemini returned an empty report.' };
    }
    return { configured: true, content: content.trim(), providerModel: config.model };
  } catch (error) {
    if (error?.name === 'AbortError') {
      return { configured: true, error: 'Gemini report generation timed out.' };
    }
    return { configured: true, error: 'Gemini provider request failed.' };
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  buildMeasuredAnalysis,
  GEMINI_SYSTEM_INSTRUCTION,
  generateWithConfiguredAi,
  getAiConfiguration,
  summarizeField
};
