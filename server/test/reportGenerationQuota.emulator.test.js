const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const emulatorEnabled = Boolean(
  process.env.FIRESTORE_EMULATOR_HOST
  && process.env.FIREBASE_AUTH_EMULATOR_HOST
);

if (!emulatorEnabled) {
  test('shared report quota emulator tests (requires Firebase emulators)', {
    skip: 'Run npm run test:emulator to use isolated Firebase emulators.'
  }, () => {});
} else {
  process.env.FIREBASE_PROJECT_ID = 'demo-smartair';
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH = '';
  process.env.ALERT_WORKER_ENABLED = 'false';

  const admin = require('../config/firebase');
  const { FirestoreReportGenerationQuota } = require('../services/reportGenerationQuota');

  function makeQuota(policy) {
    return new FirestoreReportGenerationQuota(admin.firestore, {
      policyProvider: () => ({
        dailyLimit: 10,
        cooldownMs: 0,
        reservationTtlMs: 300_000,
        ...policy
      })
    });
  }

  function newUserId() {
    return `report-quota-${crypto.randomUUID()}`;
  }

  test('concurrent Cloud Run instances share a single reservation and daily limit', async () => {
    const uid = newUserId();
    const first = makeQuota({ dailyLimit: 1 });
    const second = makeQuota({ dailyLimit: 1 });
    const nowMs = Date.parse('2026-12-15T12:00:00.000Z');
    let reportRef;

    try {
      const results = await Promise.allSettled([
        first.reserve(uid, 'parallel-report-a', nowMs),
        second.reserve(uid, 'parallel-report-b', nowMs)
      ]);
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      const reservation = results.find(result => result.status === 'fulfilled').value;
      const rejected = results.find(result => result.status === 'rejected');
      assert.equal(rejected.reason.code, 'REPORT_IN_FLIGHT');

      reportRef = admin.firestore.collection('reports').doc(`quota-report-${crypto.randomUUID()}`);
      await first.completeWithReport(
        reservation,
        reportRef,
        { userId: uid, content: 'emulator sample' },
        nowMs
      );
      await assert.rejects(
        second.reserve(uid, 'over-daily-limit', nowMs + 1),
        error => error.code === 'REPORT_DAILY_LIMIT'
      );
    } finally {
      await Promise.all([
        first.getQuotaDocumentRef(uid).delete(),
        ...(reportRef ? [reportRef.delete()] : [])
      ]);
    }
  });

  test('cooldown remains active over UTC midnight and daily usage resets at UTC midnight', async () => {
    const uid = newUserId();
    const quota = makeQuota({ dailyLimit: 1, cooldownMs: 60_000 });
    const startedAt = Date.parse('2026-12-15T23:59:30.000Z');
    let reportRef;

    try {
      const reservation = await quota.reserve(uid, 'midnight-report', startedAt);
      reportRef = admin.firestore.collection('reports').doc(`quota-report-${crypto.randomUUID()}`);
      await quota.completeWithReport(
        reservation,
        reportRef,
        { userId: uid, content: 'emulator sample' },
        startedAt + 40_000
      );

      await assert.rejects(
        quota.reserve(uid, 'cooldown-report', startedAt + 99_999),
        error => error.code === 'REPORT_COOLDOWN'
      );
      const nextUtcDay = Date.parse('2026-12-16T00:01:10.000Z');
      const nextDayReservation = await quota.reserve(uid, 'next-day-report', nextUtcDay);
      await quota.release(nextDayReservation);
    } finally {
      await Promise.all([
        quota.getQuotaDocumentRef(uid).delete(),
        ...(reportRef ? [reportRef.delete()] : [])
      ]);
    }
  });

  test('failed generation can release and retry, and abandoned leases expire safely', async () => {
    const uid = newUserId();
    const quota = makeQuota({ reservationTtlMs: 100 });
    const nowMs = Date.parse('2026-12-15T12:00:00.000Z');
    try {
      const failedGeneration = await quota.reserve(uid, 'retry-report', nowMs);
      assert.equal(await quota.release(failedGeneration), true);

      const retry = await quota.reserve(uid, 'retry-report', nowMs + 1);
      assert.equal(await quota.renew(retry, nowMs + 2), true);
      assert.equal(await quota.release(retry), true);

      const abandoned = await quota.reserve(uid, 'abandoned-report', nowMs + 3);
      const recovered = await quota.reserve(uid, 'recovered-report', nowMs + 104);
      assert.equal(await quota.renew(abandoned, nowMs + 105), false);
      assert.equal(await quota.release(recovered), true);
    } finally {
      await quota.getQuotaDocumentRef(uid).delete();
    }
  });
}
