const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ReportDateRangeError,
  ReportReadingLimitError,
  getReportGenerationPolicy,
  validateReportDateRange,
  validateReportReadingCount
} = require('../services/reportGenerationPolicy');

test('report policy uses conservative configurable limits', () => {
  const previous = {
    range: process.env.SMARTAIR_REPORT_MAX_DATE_RANGE_DAYS,
    readings: process.env.SMARTAIR_REPORT_MAX_READINGS,
    daily: process.env.SMARTAIR_REPORT_DAILY_LIMIT,
    cooldown: process.env.SMARTAIR_REPORT_COOLDOWN_MS,
    reservationTtl: process.env.SMARTAIR_REPORT_RESERVATION_TTL_MS
  };
  process.env.SMARTAIR_REPORT_MAX_DATE_RANGE_DAYS = '7';
  process.env.SMARTAIR_REPORT_MAX_READINGS = '1234';
  process.env.SMARTAIR_REPORT_DAILY_LIMIT = '3';
  process.env.SMARTAIR_REPORT_COOLDOWN_MS = '5000';
  process.env.SMARTAIR_REPORT_RESERVATION_TTL_MS = '90000';
  try {
    const policy = getReportGenerationPolicy();
    assert.equal(policy.maxDateRangeMs, 7 * 24 * 60 * 60 * 1000);
    assert.equal(policy.maxReadings, 1234);
    assert.equal(policy.dailyLimit, 3);
    assert.equal(policy.cooldownMs, 5000);
    assert.equal(policy.reservationTtlMs, 90000);
  } finally {
    for (const [name, value] of Object.entries({
      SMARTAIR_REPORT_MAX_DATE_RANGE_DAYS: previous.range,
      SMARTAIR_REPORT_MAX_READINGS: previous.readings,
      SMARTAIR_REPORT_DAILY_LIMIT: previous.daily,
      SMARTAIR_REPORT_COOLDOWN_MS: previous.cooldown,
      SMARTAIR_REPORT_RESERVATION_TTL_MS: previous.reservationTtl
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('report date range rejects invalid and over-limit ranges', () => {
  const policy = { maxDateRangeMs: 30 * 24 * 60 * 60 * 1000 };
  assert.throws(
    () => validateReportDateRange(new Date('2026-12-31T00:00:00Z'), new Date('2026-12-01T00:00:00Z'), policy),
    ReportDateRangeError
  );
  assert.throws(
    () => validateReportDateRange(
      new Date('2026-11-01T00:00:00Z'),
      new Date('2026-12-15T00:00:00Z'),
      policy
    ),
    /30-day limit/
  );
  assert.equal(validateReportDateRange(
    new Date('2026-12-14T00:00:00Z'),
    new Date('2026-12-15T00:00:00Z'),
    policy
  ), true);
});

test('report reading count rejects values above the configured limit', () => {
  const policy = { maxReadings: 100 };
  assert.throws(
    () => validateReportReadingCount(101, policy),
    ReportReadingLimitError
  );
  assert.throws(
    () => validateReportReadingCount(-1, policy),
    ReportReadingLimitError
  );
  assert.equal(validateReportReadingCount(100, policy), true);
});
