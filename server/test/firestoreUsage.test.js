const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getFirestoreUsageEstimate,
  getUsageLevel,
  recordFirestoreUsage,
  resetFirestoreUsageEstimate
} = require('../services/firestoreUsage');

test('backend counters expose labelled application estimates without persisting increments', () => {
  resetFirestoreUsageEstimate();
  recordFirestoreUsage({
    documentReads: 4,
    documentWrites: 2,
    documentDeletes: 1,
    queryExecutions: 3,
    queriesWithoutReadEstimate: 1,
    backgroundWorkerOperations: 2,
    operation: 'worker/alerts pending'
  });

  const estimate = getFirestoreUsageEstimate();
  assert.equal(estimate.estimateOnly, true);
  assert.equal(estimate.notFirebaseBillingMetrics, true);
  assert.equal(estimate.documentReadsEstimated, 4);
  assert.equal(estimate.documentWritesEstimated, 2);
  assert.equal(estimate.documentDeletesEstimated, 1);
  assert.equal(estimate.queryExecutions, 3);
  assert.equal(estimate.queriesWithoutReadEstimate, 1);
  assert.equal(estimate.backgroundWorkerOperations, 2);
  assert.equal(estimate.operations.worker_alerts_pending.documentReadsEstimated, 4);
});

test('application estimate threshold levels match the configured policy', () => {
  assert.equal(getUsageLevel(49.99), 'normal');
  assert.equal(getUsageLevel(50), 'notice');
  assert.equal(getUsageLevel(70), 'warning');
  assert.equal(getUsageLevel(85), 'reduce_history');
  assert.equal(getUsageLevel(95), 'pause_automatic_history');
});
