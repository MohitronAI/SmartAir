const test = require('node:test');
const assert = require('node:assert/strict');
const { getReportHistoryErrorDetails } = require('../services/reportHistoryErrors');

test('report history identifies a Firestore missing-index error without logging its raw message', () => {
  assert.deepEqual(getReportHistoryErrorDetails({
    code: 9,
    message: 'The query requires an index. Do not expose this diagnostic URL.'
  }), {
    code: '9',
    category: 'missing_composite_index',
    requiredIndex: 'reports(userId ASCENDING, createdAt DESCENDING)',
    missingIndex: true
  });
});

test('report history does not mislabel unrelated Firestore failures as index errors', () => {
  assert.deepEqual(getReportHistoryErrorDetails({
    code: 9,
    message: 'A different failed precondition.'
  }), {
    code: '9',
    category: 'firestore_query_failed',
    missingIndex: false
  });
  assert.deepEqual(getReportHistoryErrorDetails({
    code: 14,
    message: 'The query requires an index.'
  }), {
    code: '14',
    category: 'firestore_query_failed',
    missingIndex: false
  });
});

test('report history suppresses unrecognized Firestore error codes', () => {
  assert.deepEqual(getReportHistoryErrorDetails({
    code: 'private-error-code',
    message: 'Sensitive error contents.'
  }), {
    code: 'unknown',
    category: 'firestore_query_failed',
    missingIndex: false
  });
});
