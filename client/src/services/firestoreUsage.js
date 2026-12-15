const DEFAULT_LIMITS = Object.freeze({ reads: 50_000, writes: 20_000, deletes: 20_000 });
const DEFAULT_THRESHOLDS = Object.freeze({
  notice: 50,
  warning: 70,
  reduceHistory: 85,
  pauseAutomaticHistory: 95
});
const DEFAULT_HISTORY_REFRESH_INTERVAL_MS = 15 * 60_000;
const REDUCED_HISTORY_REFRESH_INTERVAL_MS = 30 * 60_000;
const LEVELS = [
  ['notice', 'info'],
  ['warning', 'warn'],
  ['reduceHistory', 'warn'],
  ['pauseAutomaticHistory', 'warn']
];
const listeners = new Set();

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
  reads: readPositiveInteger('REACT_APP_FIRESTORE_USAGE_DAILY_READ_LIMIT', DEFAULT_LIMITS.reads),
  writes: readPositiveInteger('REACT_APP_FIRESTORE_USAGE_DAILY_WRITE_LIMIT', DEFAULT_LIMITS.writes),
  deletes: readPositiveInteger('REACT_APP_FIRESTORE_USAGE_DAILY_DELETE_LIMIT', DEFAULT_LIMITS.deletes)
});
const THRESHOLDS = Object.freeze({
  notice: readPercentage('REACT_APP_FIRESTORE_USAGE_NOTICE_PERCENT', DEFAULT_THRESHOLDS.notice),
  warning: readPercentage('REACT_APP_FIRESTORE_USAGE_WARNING_PERCENT', DEFAULT_THRESHOLDS.warning),
  reduceHistory: readPercentage('REACT_APP_FIRESTORE_USAGE_REDUCE_HISTORY_PERCENT', DEFAULT_THRESHOLDS.reduceHistory),
  pauseAutomaticHistory: readPercentage(
    'REACT_APP_FIRESTORE_USAGE_PAUSE_AUTOMATIC_HISTORY_PERCENT',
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
  if (state.dayUtc !== utcDay()) {
    state = createState();
    listeners.forEach(listener => listener(getFirestoreUsagePolicy()));
  }
}

function nonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function safeOperationLabel(label) {
  return typeof label === 'string'
    ? label.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60) || 'other'
    : 'other';
}

export function getUsagePercent(metrics = state) {
  return Math.max(
    metrics.documentReadsEstimated / LIMITS.reads,
    metrics.documentWritesEstimated / LIMITS.writes,
    metrics.documentDeletesEstimated / LIMITS.deletes
  ) * 100;
}

export function getUsageLevel(percentUsed = getUsagePercent()) {
  if (percentUsed >= THRESHOLDS.pauseAutomaticHistory) return 'pause_automatic_history';
  if (percentUsed >= THRESHOLDS.reduceHistory) return 'reduce_history';
  if (percentUsed >= THRESHOLDS.warning) return 'warning';
  if (percentUsed >= THRESHOLDS.notice) return 'notice';
  return 'normal';
}

export function getFirestoreUsageEstimate() {
  ensureCurrentDay();
  return {
    source: 'browser tab memory',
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

export function getFirestoreUsagePolicy(additionalEstimate = null) {
  const estimate = getFirestoreUsageEstimate();
  const combinedEstimate = additionalEstimate ? {
    documentReadsEstimated: estimate.documentReadsEstimated
      + (Number.isSafeInteger(additionalEstimate.documentReadsEstimated) ? additionalEstimate.documentReadsEstimated : 0),
    documentWritesEstimated: estimate.documentWritesEstimated
      + (Number.isSafeInteger(additionalEstimate.documentWritesEstimated) ? additionalEstimate.documentWritesEstimated : 0),
    documentDeletesEstimated: estimate.documentDeletesEstimated
      + (Number.isSafeInteger(additionalEstimate.documentDeletesEstimated) ? additionalEstimate.documentDeletesEstimated : 0)
  } : estimate;
  const percentUsed = getUsagePercent(combinedEstimate);
  const paused = percentUsed >= THRESHOLDS.pauseAutomaticHistory;
  const reduced = percentUsed >= THRESHOLDS.reduceHistory;
  return {
    ...estimate,
    documentReadsEstimated: combinedEstimate.documentReadsEstimated,
    documentWritesEstimated: combinedEstimate.documentWritesEstimated,
    documentDeletesEstimated: combinedEstimate.documentDeletesEstimated,
    level: getUsageLevel(percentUsed),
    percentUsed: Number(percentUsed.toFixed(2)),
    automaticHistoryRefreshIntervalMs: paused
      ? null
      : reduced
        ? REDUCED_HISTORY_REFRESH_INTERVAL_MS
        : DEFAULT_HISTORY_REFRESH_INTERVAL_MS,
    automaticHistoryRefreshPaused: paused
  };
}

function emitThresholds(previousPercent, currentPercent) {
  for (const [thresholdName, logMethod] of LEVELS) {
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

export function recordFirestoreUsage({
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
  listeners.forEach(listener => listener(getFirestoreUsagePolicy()));
}

export function subscribeFirestoreUsage(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetFirestoreUsageEstimate() {
  state = createState();
  listeners.forEach(listener => listener(getFirestoreUsagePolicy()));
}
