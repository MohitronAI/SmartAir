import {
  getFirestoreUsageEstimate,
  getFirestoreUsagePolicy,
  recordFirestoreUsage,
  resetFirestoreUsageEstimate
} from './firestoreUsage';

beforeEach(() => {
  jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  resetFirestoreUsageEstimate();
  jest.restoreAllMocks();
});

test('browser usage counters are estimates and reduce then pause automatic history refreshes', () => {
  recordFirestoreUsage({
    documentReads: 42_500,
    documentWrites: 17_000,
    documentDeletes: 1,
    queryExecutions: 7,
    queriesWithoutReadEstimate: 2,
    operation: 'history query'
  });
  expect(getFirestoreUsagePolicy().automaticHistoryRefreshIntervalMs).toBe(30 * 60_000);

  recordFirestoreUsage({ documentReads: 5_000, operation: 'history' });
  expect(getFirestoreUsagePolicy().automaticHistoryRefreshPaused).toBe(true);

  const estimate = getFirestoreUsageEstimate();
  expect(estimate.estimateOnly).toBe(true);
  expect(estimate.notFirebaseBillingMetrics).toBe(true);
  expect(estimate.queryExecutions).toBe(7);
  expect(estimate.queriesWithoutReadEstimate).toBe(2);
  expect(estimate.operations.history_query.documentReadsEstimated).toBe(42_500);
});

test('history safeguards include the authenticated backend process estimate', () => {
  recordFirestoreUsage({ documentReads: 40_000, operation: 'browser subscriptions' });

  const policy = getFirestoreUsagePolicy({
    documentReadsEstimated: 2_500,
    documentWritesEstimated: 0,
    documentDeletesEstimated: 0
  });
  expect(policy.percentUsed).toBe(85);
  expect(policy.automaticHistoryRefreshIntervalMs).toBe(30 * 60_000);
});
