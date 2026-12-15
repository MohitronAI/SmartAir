const DEFAULT_MAX_DATE_RANGE_DAYS = 30;
const DEFAULT_MAX_READINGS = 50_000;
const DEFAULT_DAILY_LIMIT = 10;
const DEFAULT_COOLDOWN_MS = 60_000;
const DEFAULT_RESERVATION_TTL_MS = 300_000;

function positiveIntegerFromEnv(name, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = Number.parseInt(process.env[name], 10);
  if (Number.isSafeInteger(parsed) && parsed > 0) return Math.min(parsed, maximum);
  return fallback;
}

function getReportGenerationPolicy() {
  return {
    maxDateRangeMs:
      positiveIntegerFromEnv('SMARTAIR_REPORT_MAX_DATE_RANGE_DAYS', DEFAULT_MAX_DATE_RANGE_DAYS, 365)
      * 24 * 60 * 60 * 1000,
    maxReadings:
      positiveIntegerFromEnv('SMARTAIR_REPORT_MAX_READINGS', DEFAULT_MAX_READINGS, 1_000_000),
    dailyLimit:
      positiveIntegerFromEnv('SMARTAIR_REPORT_DAILY_LIMIT', DEFAULT_DAILY_LIMIT, 1_000),
    cooldownMs:
      positiveIntegerFromEnv('SMARTAIR_REPORT_COOLDOWN_MS', DEFAULT_COOLDOWN_MS, 86_400_000),
    reservationTtlMs:
      positiveIntegerFromEnv('SMARTAIR_REPORT_RESERVATION_TTL_MS', DEFAULT_RESERVATION_TTL_MS, 3_600_000)
  };
}

class ReportDateRangeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReportDateRangeError';
  }
}

class ReportReadingLimitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReportReadingLimitError';
  }
}

function validateReportDateRange(startAt, endAt, policy = getReportGenerationPolicy()) {
  if (!(startAt instanceof Date) || !(endAt instanceof Date)
    || !Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime())
    || startAt >= endAt) {
    throw new ReportDateRangeError('A valid start and end time is required.');
  }
  const rangeMs = endAt.getTime() - startAt.getTime();
  if (rangeMs > policy.maxDateRangeMs) {
    throw new ReportDateRangeError(
      `Report date range exceeds the ${Math.round(policy.maxDateRangeMs / 86400000)}-day limit.`
    );
  }
  return true;
}

function validateReportReadingCount(readingCount, policy = getReportGenerationPolicy()) {
  if (!Number.isSafeInteger(readingCount) || readingCount < 0) {
    throw new ReportReadingLimitError('Invalid report reading count.');
  }
  if (readingCount > policy.maxReadings) {
    throw new ReportReadingLimitError(
      `Report reading count exceeds the ${policy.maxReadings}-reading processing limit.`
    );
  }
  return true;
}

module.exports = {
  DEFAULT_COOLDOWN_MS,
  DEFAULT_DAILY_LIMIT,
  DEFAULT_MAX_DATE_RANGE_DAYS,
  DEFAULT_MAX_READINGS,
  DEFAULT_RESERVATION_TTL_MS,
  ReportDateRangeError,
  ReportReadingLimitError,
  getReportGenerationPolicy,
  validateReportDateRange,
  validateReportReadingCount
};