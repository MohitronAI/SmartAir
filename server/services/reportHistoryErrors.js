const FIRESTORE_ERROR_CODES = new Set([
  'aborted',
  'cancelled',
  'deadline-exceeded',
  'failed-precondition',
  'internal',
  'invalid-argument',
  'not-found',
  'permission-denied',
  'resource-exhausted',
  'unauthenticated',
  'unavailable',
  'unknown'
]);

function normalizeFirestoreErrorCode(code) {
  if (typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 16) {
    return String(code);
  }
  if (typeof code !== 'string') return 'unknown';
  const normalized = code.toLowerCase().replace(/^firestore\//, '');
  if (/^(?:[0-9]|1[0-6])$/.test(normalized) || FIRESTORE_ERROR_CODES.has(normalized)) {
    return normalized;
  }
  return 'unknown';
}

function getReportHistoryErrorDetails(error) {
  const code = normalizeFirestoreErrorCode(error?.code);
  const supportsIndexFailure = code === '9' || code === 'failed-precondition';
  const missingIndex = supportsIndexFailure
    && typeof error?.message === 'string'
    && /requires an index/i.test(error.message);

  return {
    code,
    category: missingIndex ? 'missing_composite_index' : 'firestore_query_failed',
    ...(missingIndex ? { requiredIndex: 'reports(userId ASCENDING, createdAt DESCENDING)' } : {}),
    missingIndex
  };
}

module.exports = { getReportHistoryErrorDetails };
