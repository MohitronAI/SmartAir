const test = require('node:test');
const assert = require('node:assert/strict');
const {
  addReadingToMetrics,
  getBucketId,
  getBucketStart,
  mergeMetricMaps
} = require('../services/readingAggregates');

test('metric summaries skip missing sensor values and retain weighted statistics', () => {
  const first = addReadingToMetrics({}, {
    temperature: 20,
    humidity: 50,
    mq7Raw: 1200
  }, new Date('2025-01-01T10:00:00Z'));
  const second = addReadingToMetrics(first, {
    temperature: 24,
    humidity: null,
    mq7Raw: 1400,
    mq9Raw: 1800
  }, new Date('2025-01-01T10:00:10Z'));

  assert.deepEqual(second.temperature, {
    count: 2,
    sum: 44,
    min: 20,
    max: 24,
    average: 22,
    latestValue: 24,
    latestTimestampMs: Date.parse('2025-01-01T10:00:10Z')
  });
  assert.equal(second.humidity.count, 1);
  assert.equal(second.mq9Raw.count, 1);
  assert.equal(second.pm25, undefined);
});

test('out-of-order arrivals do not replace the latest metric value', () => {
  const recent = addReadingToMetrics({}, { temperature: 25 }, new Date('2025-01-01T10:00:10Z'));
  const older = addReadingToMetrics(recent, { temperature: 19 }, new Date('2025-01-01T10:00:00Z'));
  assert.equal(older.temperature.count, 2);
  assert.equal(older.temperature.latestValue, 25);
  assert.equal(older.temperature.latestTimestampMs, Date.parse('2025-01-01T10:00:10Z'));
});

test('merging bucket summaries uses weighted averages and preserves latest timestamp', () => {
  const first = addReadingToMetrics({}, { temperature: 10 }, new Date('2025-01-01T10:00:00Z'));
  const second = addReadingToMetrics({}, { temperature: 20, humidity: 60 }, new Date('2025-01-01T11:00:00Z'));
  const merged = mergeMetricMaps(first, second);

  assert.equal(merged.temperature.count, 2);
  assert.equal(merged.temperature.average, 15);
  assert.equal(merged.temperature.min, 10);
  assert.equal(merged.temperature.max, 20);
  assert.equal(merged.temperature.latestValue, 20);
  assert.equal(merged.humidity.count, 1);
});

test('UTC bucket starts and IDs are stable', () => {
  const timestamp = new Date('2025-03-04T10:37:21Z');
  assert.equal(getBucketStart(timestamp, 'hour').toISOString(), '2025-03-04T10:00:00.000Z');
  assert.equal(getBucketId(timestamp, 'hour'), '2025-03-04T10');
  assert.equal(getBucketStart(timestamp, 'day').toISOString(), '2025-03-04T00:00:00.000Z');
  assert.equal(getBucketId(timestamp, 'day'), '2025-03-04');
});
