const admin = require('../config/firebase');
const {
  BUCKET_LENGTHS,
  addReadingToMetrics,
  getBucketStart,
  mergeMetricMaps
} = require('./readingAggregates');
const { recordFirestoreUsage } = require('./firestoreUsage');

const MAX_RANGE_MS = 3650 * 24 * 60 * 60 * 1000;
const RAW_PAGE_SIZE = 500;
const METRIC_FIELDS = ['temperature', 'humidity', 'mq7Raw', 'mq9Raw'];

class InvalidHistoryRangeError extends Error {}

function serializeMetrics(metrics = {}) {
  const result = {};
  for (const field of METRIC_FIELDS) {
    const summary = metrics[field];
    if (!summary) continue;
    result[field] = {
      count: summary.count,
      sum: summary.sum,
      min: summary.min,
      max: summary.max,
      average: summary.average,
      latestValue: summary.latestValue,
      latestTimestamp: Number.isFinite(summary.latestTimestampMs)
        ? new Date(summary.latestTimestampMs).toISOString()
        : null
    };
  }
  return result;
}

function parseHistoryRange(startAt, endAt, resolution) {
  const start = new Date(startAt);
  const end = new Date(endAt);
  if (
    typeof startAt !== 'string'
    || typeof endAt !== 'string'
    || !Number.isFinite(start.getTime())
    || !Number.isFinite(end.getTime())
    || start >= end
    || end.getTime() - start.getTime() > MAX_RANGE_MS
  ) {
    throw new InvalidHistoryRangeError('Provide a valid range no longer than 10 years, with the end after the start.');
  }
  if (!Object.prototype.hasOwnProperty.call(BUCKET_LENGTHS, resolution)) {
    throw new InvalidHistoryRangeError('Resolution must be hour or day.');
  }

  return { start, end, resolution };
}

async function readRawRange(moduleRef, start, end, resolution, bucketMap) {
  let cursor = null;
  const queryStart = admin.Timestamp.fromDate(start);
  const queryEnd = admin.Timestamp.fromDate(end);

  while (true) {
    let query = moduleRef.collection('readings')
      .where('timestamp', '>=', queryStart)
      .where('timestamp', '<', queryEnd)
      .orderBy('timestamp', 'asc')
      .limit(RAW_PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);

    const snapshot = await query.get();
    recordFirestoreUsage({
      documentReads: snapshot.size,
      queryExecutions: 1,
      operation: 'api.module_history.raw_readings'
    });
    for (const doc of snapshot.docs) {
      const reading = doc.data();
      const timestamp = reading.timestamp?.toDate ? reading.timestamp.toDate() : reading.timestamp;
      if (!timestamp || !Number.isFinite(new Date(timestamp).getTime())) continue;

      const bucketStart = getBucketStart(timestamp, resolution);
      const key = bucketStart.toISOString();
      const bucket = bucketMap.get(key) || { bucketStart, metrics: {} };
      bucket.metrics = addReadingToMetrics(bucket.metrics, reading, timestamp);
      bucketMap.set(key, bucket);
    }

    if (snapshot.size < RAW_PAGE_SIZE) break;
    cursor = snapshot.docs[snapshot.docs.length - 1];
  }
}

async function getModuleHistory(moduleRef, moduleData, range) {
  const { start, end, resolution } = range;
  const interval = BUCKET_LENGTHS[resolution];
  const startMs = start.getTime();
  const endMs = end.getTime();
  const firstFullBucketMs = Math.ceil(startMs / interval) * interval;
  const fullEndMs = Math.floor(endMs / interval) * interval;
  const bucketMap = new Map();
  const rawRanges = [];

  if (firstFullBucketMs >= fullEndMs) {
    rawRanges.push([start, end]);
  } else {
    if (startMs < firstFullBucketMs) {
      rawRanges.push([start, new Date(Math.min(firstFullBucketMs, endMs))]);
    }
    if (fullEndMs < endMs) {
      rawRanges.push([new Date(Math.max(fullEndMs, startMs)), end]);
    }

    const aggregates = moduleRef.collection(
      resolution === 'hour' ? 'hourlyAggregates' : 'dailyAggregates'
    );
    const snapshot = await aggregates
      .where('bucketStart', '>=', admin.Timestamp.fromMillis(firstFullBucketMs))
      .where('bucketStart', '<', admin.Timestamp.fromMillis(fullEndMs))
      .orderBy('bucketStart', 'asc')
      .get();
    recordFirestoreUsage({
      documentReads: snapshot.size,
      queryExecutions: 1,
      operation: 'api.module_history.aggregates'
    });

    for (const doc of snapshot.docs) {
      const data = doc.data();
      const bucketStart = data.bucketStart?.toDate ? data.bucketStart.toDate() : null;
      if (!bucketStart) continue;
      const key = bucketStart.toISOString();
      const bucket = bucketMap.get(key) || { bucketStart, metrics: {} };
      bucket.metrics = mergeMetricMaps(
        bucket.metrics,
        mergeMetricMaps(data.backfillMetrics, data.liveMetrics)
      );
      bucketMap.set(key, bucket);
    }
  }

  for (const [rangeStart, rangeEnd] of rawRanges) {
    if (rangeStart < rangeEnd) {
      await readRawRange(moduleRef, rangeStart, rangeEnd, resolution, bucketMap);
    }
  }

  const orderedBuckets = [...bucketMap.values()].sort((a, b) => a.bucketStart - b.bucketStart);
  const metrics = orderedBuckets.reduce(
    (result, bucket) => mergeMetricMaps(result, bucket.metrics),
    {}
  );
  const buckets = orderedBuckets
    .map(bucket => ({
      bucketStart: bucket.bucketStart.toISOString(),
      metrics: serializeMetrics(bucket.metrics)
    }));
  const backfillStatus = moduleData.historyBackfillStatus || 'pending';

  return {
    resolution,
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    backfillStatus,
    backfillComplete: backfillStatus === 'complete',
    buckets,
    metrics: serializeMetrics(metrics)
  };
}

module.exports = {
  InvalidHistoryRangeError,
  MAX_RANGE_MS,
  getModuleHistory,
  parseHistoryRange
};
