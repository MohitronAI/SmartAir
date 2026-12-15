const DEFAULT_LIMITS = Object.freeze({ reads: 50_000, writes: 20_000, deletes: 20_000 });
const DEFAULT_THRESHOLDS = Object.freeze({
  notice: 50,
  warning: 70,
  reduceHistory: 85,
  pauseAutomaticHistory: 95
});
const THRESHOLD_LEVELS = [
  ['notice', 'info'],
  ['warning', 'warn'],
  ['reduceHistory', 'warn'],
  ['pauseAutomaticHistory', 'warn']
];

function readPositiveInteger(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer.`);
  }
  return value;
}

function readPercentage(name, fallback) {
  const value = readPositiveInteger(name, fallback);
  if (value > 100) throw new RangeError(`${name} must be between 1 and 100.`);
  return value;
}

const LIMITS = Object.freeze({
  reads: readPositiveInteger('FIRESTORE_USAGE_DAILY_READ_LIMIT', DEFAULT_LIMITS.reads),
  writes: readPositiveInteger('FIRESTORE_USAGE_DAILY_WRITE_LIMIT', DEFAULT_LIMITS.writes),
  deletes: readPositiveInteger('FIRESTORE_USAGE_DAILY_DELETE_LIMIT', DEFAULT_LIMITS.deletes)
});
const THRESHOLDS = Object.freeze({
  notice: readPercentage('FIRESTORE_USAGE_NOTICE_PERCENT', DEFAULT_THRESHOLDS.notice),
  warning: readPercentage('FIRESTORE_USAGE_WARNING_PERCENT', DEFAULT_THRESHOLDS.warning),
  reduceHistory: readPercentage('FIRESTORE_USAGE_REDUCE_HISTORY_PERCENT', DEFAULT_THRESHOLDS.reduceHistory),
  pauseAutomaticHistory: readPercentage(
    'FIRESTORE_USAGE_PAUSE_AUTOMATIC_HISTORY_PERCENT',
    DEFAULT_THRESHOLDS.pauseAutomaticHistory
  )
});

if (
  THRESHOLDS.notice >= THRESHOLDS.warning
  || THRESHOLDS.warning >= THRESHOLDS.reduceHistory
  || THRESHOLDS.reduceHistory >= THRESHOLDS.pauseAutomaticHistory
) {
  throw new RangeError('Firestore usage thresholds must be strictly increasing.');
}

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

function createState(day = utcDay()) {
  return {
    dayUtc: day,
    documentReadsEstimated: 0,
    documentWritesEstimated: 0,
    documentDeletesEstimated: 0,
    queryExecutions: 0,
    queriesWithoutReadEstimate: 0,
    backgroundWorkerOperations: 0,
    operations: {},
    emittedThresholds: []
  };
}

let state = createState();

function ensureCurrentDay() {
  if (state.dayUtc !== utcDay()) state = createState();
}

function nonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function safeOperationLabel(label) {
  return typeof label === 'string'
    ? label.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60) || 'other'
    : 'other';
}

function getUsagePercent(metrics = state) {
  return Math.max(
    metrics.documentReadsEstimated / LIMITS.reads,
    metrics.documentWritesEstimated / LIMITS.writes,
    metrics.documentDeletesEstimated / LIMITS.deletes
  ) * 100;
}

function getUsageLevel(percentUsed = getUsagePercent()) {
  if (percentUsed >= THRESHOLDS.pauseAutomaticHistory) return 'pause_automatic_history';
  if (percentUsed >= THRESHOLDS.reduceHistory) return 'reduce_history';
  if (percentUsed >= THRESHOLDS.warning) return 'warning';
  if (percentUsed >= THRESHOLDS.notice) return 'notice';
  return 'normal';
}

function getFirestoreUsageEstimate() {
  ensureCurrentDay();
  return {
    source: 'backend process memory',
    estimateOnly: true,
    notFirebaseBillingMetrics: true,
    dayUtc: state.dayUtc,
    documentReadsEstimated: state.documentReadsEstimated,
    documentWritesEstimated: state.documentWritesEstimated,
    documentDeletesEstimated: state.documentDeletesEstimated,
    queryExecutions: state.queryExecutions,
    queriesWithoutReadEstimate: state.queriesWithoutReadEstimate,
    backgroundWorkerOperations: state.backgroundWorkerOperations,
    configuredDailyLimits: { ...LIMITS },
    thresholds: { ...THRESHOLDS },
    percentUsed: Number(getUsagePercent().toFixed(2)),
    level: getUsageLevel(),
    operations: Object.fromEntries(
      Object.entries(state.operations).map(([label, counts]) => [label, { ...counts }])
    )
  };
}

function emitThresholds(previousPercent, currentPercent) {
  for (const [thresholdName, logMethod] of THRESHOLD_LEVELS) {
    const threshold = THRESHOLDS[thresholdName];
    if (
      previousPercent < threshold
      && currentPercent >= threshold
      && !state.emittedThresholds.includes(thresholdName)
    ) {
      state.emittedThresholds.push(thresholdName);
      console[logMethod]('[firestore-usage-estimate] application-side threshold reached', {
        estimateOnly: true,
        thresholdName,
        thresholdPercent: threshold,
        estimate: getFirestoreUsageEstimate()
      });
    }
  }
}

function recordFirestoreUsage({
  documentReads = 0,
  documentWrites = 0,
  documentDeletes = 0,
  queryExecutions = 0,
  queriesWithoutReadEstimate = 0,
  backgroundWorkerOperations = 0,
  operation
} = {}) {
  ensureCurrentDay();
  const previousPercent = getUsagePercent();
  const counts = {
    documentReadsEstimated: nonNegativeInteger(documentReads),
    documentWritesEstimated: nonNegativeInteger(documentWrites),
    documentDeletesEstimated: nonNegativeInteger(documentDeletes),
    queryExecutions: nonNegativeInteger(queryExecutions),
    queriesWithoutReadEstimate: nonNegativeInteger(queriesWithoutReadEstimate),
    backgroundWorkerOperations: nonNegativeInteger(backgroundWorkerOperations)
  };
  for (const [key, count] of Object.entries(counts)) state[key] += count;

  const label = safeOperationLabel(operation);
  const operationCounts = state.operations[label] || {
    documentReadsEstimated: 0,
    documentWritesEstimated: 0,
    documentDeletesEstimated: 0,
    queryExecutions: 0,
    queriesWithoutReadEstimate: 0,
    backgroundWorkerOperations: 0
  };
  for (const [key, count] of Object.entries(counts)) operationCounts[key] += count;
  state.operations[label] = operationCounts;
  emitThresholds(previousPercent, getUsagePercent());
}

function resetFirestoreUsageEstimate() {
  state = createState();
}

module.exports = {
  getFirestoreUsageEstimate,
  getUsageLevel,
  getUsagePercent,
  recordFirestoreUsage,
  resetFirestoreUsageEstimate
};
