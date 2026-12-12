require('dotenv').config();
const admin = require('../config/firebase');
const {
  addReadingToMetrics,
  getBucketId,
  getBucketStart
} = require('../services/readingAggregates');

const PAGE_SIZE = 500;
const WRITE_BATCH_SIZE = 400;

function getModuleDocId(args) {
  const index = args.indexOf('--module-doc-id');
  return index >= 0 ? args[index + 1] : '';
}

function addToBucket(groups, resolution, reading, timestamp) {
  const bucketStart = getBucketStart(timestamp, resolution);
  const key = getBucketId(timestamp, resolution);
  const bucket = groups.get(key) || {
    bucketStart: admin.Timestamp.fromDate(bucketStart),
    backfillMetrics: {}
  };
  bucket.backfillMetrics = addReadingToMetrics(bucket.backfillMetrics, reading, timestamp);
  groups.set(key, bucket);
}

async function setBackfillState(moduleRef, status, cutoff) {
  await admin.firestore.runTransaction(async transaction => {
    const snapshot = await transaction.get(moduleRef);
    if (!snapshot.exists) throw new Error('Module document was not found.');
    const updates = {
      historyBackfillStatus: status,
      updatedAt: admin.FieldValue.serverTimestamp()
    };
    if (cutoff) updates.historyAggregationStartedAt = cutoff;
    if (status === 'complete') updates.historyBackfillCompletedAt = admin.FieldValue.serverTimestamp();
    transaction.update(moduleRef, updates);
  });
}

async function backfill(moduleRef, cutoff) {
  const readings = moduleRef.collection('readings');
  const hourly = new Map();
  const daily = new Map();
  let cursor = null;
  let readingCount = 0;

  while (true) {
    let query = readings
      .where('timestamp', '<', cutoff)
      .orderBy('timestamp', 'asc')
      .limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const snapshot = await query.get();

    for (const doc of snapshot.docs) {
      const reading = doc.data();
      const timestamp = reading.timestamp?.toDate ? reading.timestamp.toDate() : reading.timestamp;
      if (!timestamp || !Number.isFinite(new Date(timestamp).getTime())) continue;
      addToBucket(hourly, 'hour', reading, timestamp);
      addToBucket(daily, 'day', reading, timestamp);
      readingCount += 1;
    }

    if (snapshot.size < PAGE_SIZE) break;
    cursor = snapshot.docs[snapshot.docs.length - 1];
  }

  const writes = [
    ...[...hourly].map(([id, value]) => ({
      ref: moduleRef.collection('hourlyAggregates').doc(id),
      value
    })),
    ...[...daily].map(([id, value]) => ({
      ref: moduleRef.collection('dailyAggregates').doc(id),
      value
    }))
  ];

  for (let offset = 0; offset < writes.length; offset += WRITE_BATCH_SIZE) {
    const batch = admin.firestore.batch();
    for (const write of writes.slice(offset, offset + WRITE_BATCH_SIZE)) {
      batch.set(write.ref, {
        ...write.value,
        updatedAt: admin.FieldValue.serverTimestamp()
      }, { merge: true });
    }
    await batch.commit();
  }

  return { readingCount, hourlyBuckets: hourly.size, dailyBuckets: daily.size };
}

async function main() {
  const moduleDocId = getModuleDocId(process.argv.slice(2));
  const apply = process.argv.includes('--apply');
  if (!moduleDocId) {
    throw new Error('Usage: node scripts/backfillReadingAggregates.js --module-doc-id <Firestore document ID> [--apply]');
  }

  const moduleRef = admin.firestore.collection('modules').doc(moduleDocId);
  const moduleSnapshot = await moduleRef.get();
  if (!moduleSnapshot.exists) throw new Error('Module document was not found.');

  let cutoff = moduleSnapshot.data().historyAggregationStartedAt;
  if (!cutoff) cutoff = admin.Timestamp.now();

  if (!apply) {
    const countResult = await moduleRef.collection('readings')
      .where('timestamp', '<', cutoff)
      .count()
      .get();
    console.log(JSON.stringify({
      moduleDocId,
      cutoff: cutoff.toDate().toISOString(),
      readingsToScan: countResult.data().count,
      apply: false,
      instruction: 'Review the impact, then rerun with --apply to write hourly and daily rollups.'
    }, null, 2));
    return;
  }

  await setBackfillState(moduleRef, 'running', cutoff);
  const result = await backfill(moduleRef, cutoff);
  await setBackfillState(moduleRef, 'complete', cutoff);
  console.log(JSON.stringify({ moduleDocId, cutoff: cutoff.toDate().toISOString(), ...result }, null, 2));
}

if (require.main === module) {
  main()
    .catch(error => {
      console.error(`Reading aggregate backfill failed: ${error.message}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await admin.app.delete();
    });
}

module.exports = { backfill, main };
