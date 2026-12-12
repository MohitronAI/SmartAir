const METRIC_FIELDS = ['temperature', 'humidity', 'mq7Raw', 'mq9Raw'];
const BUCKET_LENGTHS = {
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000
};

function timestampMillis(value) {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  if (value?.toMillis) return value.toMillis();
  if (value?.toDate) return value.toDate().getTime();
  if (typeof value === 'string') return new Date(value).getTime();
  return NaN;
}

function getBucketStart(value, resolution) {
  const length = BUCKET_LENGTHS[resolution];
  const time = timestampMillis(value);
  if (!length || !Number.isFinite(time)) throw new Error('Invalid bucket resolution or timestamp.');
  return new Date(Math.floor(time / length) * length);
}

function getBucketId(value, resolution) {
  const start = getBucketStart(value, resolution).toISOString();
  return resolution === 'hour' ? start.slice(0, 13) : start.slice(0, 10);
}

function addReadingToMetrics(existing = {}, reading = {}, timestamp) {
  const result = { ...existing };
  const latestTimestampMs = timestampMillis(timestamp);

  for (const field of METRIC_FIELDS) {
    const value = reading[field];
    if (!Number.isFinite(value)) continue;

    const previous = existing[field];
    const count = (previous?.count || 0) + 1;
    const sum = (previous?.sum || 0) + value;
    const latestIsNewer = !Number.isFinite(previous?.latestTimestampMs)
      || (Number.isFinite(latestTimestampMs) && latestTimestampMs >= previous.latestTimestampMs);

    result[field] = {
      count,
      sum,
      min: previous ? Math.min(previous.min, value) : value,
      max: previous ? Math.max(previous.max, value) : value,
      average: sum / count,
      latestValue: latestIsNewer ? value : previous.latestValue,
      latestTimestampMs: latestIsNewer ? latestTimestampMs : previous.latestTimestampMs
    };
  }

  return result;
}

function mergeMetricSummaries(first, second) {
  if (!first) return second || null;
  if (!second) return first;

  const count = first.count + second.count;
  const sum = first.sum + second.sum;
  const secondIsNewer = second.latestTimestampMs >= first.latestTimestampMs;

  return {
    count,
    sum,
    min: Math.min(first.min, second.min),
    max: Math.max(first.max, second.max),
    average: count ? sum / count : null,
    latestValue: secondIsNewer ? second.latestValue : first.latestValue,
    latestTimestampMs: secondIsNewer ? second.latestTimestampMs : first.latestTimestampMs
  };
}

function mergeMetricMaps(first = {}, second = {}) {
  const result = { ...first };
  for (const field of METRIC_FIELDS) {
    const merged = mergeMetricSummaries(first[field], second[field]);
    if (merged) result[field] = merged;
  }
  return result;
}

module.exports = {
  BUCKET_LENGTHS,
  METRIC_FIELDS,
  addReadingToMetrics,
  getBucketId,
  getBucketStart,
  mergeMetricMaps,
  mergeMetricSummaries,
  timestampMillis
};
