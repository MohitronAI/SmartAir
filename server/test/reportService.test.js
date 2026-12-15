const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildMeasuredAnalysis,
  GEMINI_SYSTEM_INSTRUCTION,
  generateWithConfiguredAi
} = require('../services/reportService');

test('measured report analysis summarizes only stored numeric readings', () => {
  const analysis = buildMeasuredAnalysis({
    readings: [
      { id: 'r1', timestamp: '2026-12-15T00:00:00.000Z', temperature: 25, humidity: 50, mq7Raw: 1000, mq7Voltage: 0.5 },
      { id: 'r2', timestamp: '2026-12-15T00:02:00.000Z', temperature: 27, humidity: null, mq7Raw: null, mq7Voltage: null },
      { id: 'r3', timestamp: null, temperature: 99 }
    ],
    modules: [{ id: 'm1', name: 'SmartAir Module', deviceId: 'SMARTAIR-001' }],
    locations: [{ id: 'l1', name: 'Office' }],
    startAt: '2026-12-14T00:00:00.000Z',
    endAt: '2026-12-15T00:00:00.000Z'
  });

  assert.equal(analysis.dataQuality.readingCount, 2);
  assert.equal(analysis.dataQuality.missingTimestampCount, 1);
  assert.equal(analysis.measured.temperature.minimum, 25);
  assert.equal(analysis.measured.temperature.maximum, 27);
  assert.equal(analysis.measured.temperature.average, 26);
  assert.equal(analysis.measured.humidity.count, 1);
  assert.equal(analysis.dataQuality.mqSensorsAreUncalibratedRaw, true);
});

test('Gemini scientific instructions preserve MQ and forecast disclaimers', () => {
  assert.match(GEMINI_SYSTEM_INSTRUCTION, /cannot establish CO or combustible-gas concentration or safety/i);
  assert.match(GEMINI_SYSTEM_INSTRUCTION, /does not prove that no gas spikes occurred/i);
  assert.match(GEMINI_SYSTEM_INSTRUCTION, /temperature\/humidity values alone do not establish/i);
  assert.match(GEMINI_SYSTEM_INSTRUCTION, /prediction not supported/i);
  assert.match(GEMINI_SYSTEM_INSTRUCTION, /never invent readings or patterns/i);
});

test('missing Gemini configuration returns exact provider requirements', async () => {
  const names = ['SMARTAIR_AI_PROVIDER', 'SMARTAIR_AI_API_KEY', 'SMARTAIR_AI_MODEL'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  try {
    const result = await generateWithConfiguredAi({ dataQuality: { readingCount: 1 } });
    assert.equal(result.configured, false);
    assert.match(result.error, /SMARTAIR_AI_PROVIDER=gemini/);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('missing Gemini API key returns a backend configuration error', async () => {
  const previousProvider = process.env.SMARTAIR_AI_PROVIDER;
  const previousKey = process.env.SMARTAIR_AI_API_KEY;
  process.env.SMARTAIR_AI_PROVIDER = 'gemini';
  delete process.env.SMARTAIR_AI_API_KEY;
  try {
    const result = await generateWithConfiguredAi({ dataQuality: { readingCount: 1 } });
    assert.equal(result.configured, false);
    assert.match(result.error, /SMARTAIR_AI_API_KEY/);
  } finally {
    if (previousProvider === undefined) delete process.env.SMARTAIR_AI_PROVIDER;
    else process.env.SMARTAIR_AI_PROVIDER = previousProvider;
    if (previousKey === undefined) delete process.env.SMARTAIR_AI_API_KEY;
    else process.env.SMARTAIR_AI_API_KEY = previousKey;
  }
});

test('Gemini uses the official REST endpoint and never places the key in the JSON body', async () => {
  const previous = {
    provider: process.env.SMARTAIR_AI_PROVIDER,
    key: process.env.SMARTAIR_AI_API_KEY,
    model: process.env.SMARTAIR_AI_MODEL
  };
  process.env.SMARTAIR_AI_PROVIDER = 'gemini';
  process.env.SMARTAIR_AI_API_KEY = 'test-key-not-a-real-secret';
  process.env.SMARTAIR_AI_MODEL = 'test-model';
  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    assert.match(url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\//);
    assert.equal(options.headers['x-goog-api-key'], 'test-key-not-a-real-secret');
    assert.doesNotMatch(options.body, /test-key-not-a-real-secret/);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{ text: 'Executive summary' }, { text: 'Data limitations' }]
          }
        }]
      })
    };
  };
  try {
    const result = await generateWithConfiguredAi({ measured: { temperature: { average: 25 } } });
    assert.equal(result.configured, true);
    assert.equal(result.content, 'Executive summaryData limitations');
    assert.equal(result.providerModel, 'test-model');
  } finally {
    global.fetch = originalFetch;
    for (const [name, value] of Object.entries({
      SMARTAIR_AI_PROVIDER: previous.provider,
      SMARTAIR_AI_API_KEY: previous.key,
      SMARTAIR_AI_MODEL: previous.model
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('Gemini invalid-key and quota responses are safely classified', async () => {
  const previous = {
    provider: process.env.SMARTAIR_AI_PROVIDER,
    key: process.env.SMARTAIR_AI_API_KEY
  };
  process.env.SMARTAIR_AI_PROVIDER = 'gemini';
  process.env.SMARTAIR_AI_API_KEY = 'invalid-test-key';
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => ({ ok: false, status: 401 });
    const invalid = await generateWithConfiguredAi({ dataQuality: { readingCount: 0 } });
    assert.match(invalid.error, /API key or request authorization/i);

    global.fetch = async () => ({ ok: false, status: 429 });
    const quota = await generateWithConfiguredAi({ dataQuality: { readingCount: 0 } });
    assert.match(quota.error, /quota or rate limit/i);
  } finally {
    global.fetch = originalFetch;
    if (previous.provider === undefined) delete process.env.SMARTAIR_AI_PROVIDER;
    else process.env.SMARTAIR_AI_PROVIDER = previous.provider;
    if (previous.key === undefined) delete process.env.SMARTAIR_AI_API_KEY;
    else process.env.SMARTAIR_AI_API_KEY = previous.key;
  }
});
