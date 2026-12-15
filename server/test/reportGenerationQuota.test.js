const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FirestoreReportGenerationQuota,
  ReportQuotaError,
  ReportReservationLostError,
  UTC_DAY_MS,
  utcDayStartMs
} = require('../services/reportGenerationQuota');

class FakeDocumentSnapshot {
  constructor(value) {
    this.exists = value !== undefined;
    this.value = value;
  }

  data() {
    return this.value === undefined ? undefined : structuredClone(this.value);
  }
}

class FakeDocumentReference {
  constructor(firestore, path) {
    this.firestore = firestore;
    this.path = path;
    this.id = path.split('/').pop();
  }

  async get() {
    return new FakeDocumentSnapshot(this.firestore.documents.get(this.path));
  }
}

class FakeFirestore {
  constructor() {
    this.documents = new Map();
    this.transactionTail = Promise.resolve();
    this.failNextTransaction = false;
    this.retryNextTransaction = false;
  }

  collection(name) {
    return {
      doc: id => new FakeDocumentReference(this, `${name}/${id}`)
    };
  }

  async runTransaction(callback) {
    const previous = this.transactionTail;
    let unlock;
    this.transactionTail = new Promise(resolve => {
      unlock = resolve;
    });
    await previous;

    try {
      if (this.failNextTransaction) {
        this.failNextTransaction = false;
        throw new Error('simulated transaction failure');
      }

      const attempts = this.retryNextTransaction ? 2 : 1;
      this.retryNextTransaction = false;
      let result;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const writes = [];
        const transaction = {
          get: async ref => new FakeDocumentSnapshot(this.documents.get(ref.path)),
          set: (ref, value) => writes.push({ kind: 'set', ref, value }),
          update: (ref, value) => writes.push({ kind: 'update', ref, value }),
          create: (ref, value) => writes.push({ kind: 'create', ref, value })
        };
        result = await callback(transaction);
        if (attempt === attempts - 1) {
          for (const write of writes) {
            const existing = this.documents.get(write.ref.path);
            if (write.kind === 'create' && existing !== undefined) {
              throw new Error('document already exists');
            }
            if (write.kind === 'update' && existing === undefined) {
              throw new Error('document does not exist');
            }
            this.documents.set(
              write.ref.path,
              write.kind === 'update'
                ? { ...existing, ...structuredClone(write.value) }
                : structuredClone(write.value)
            );
          }
        }
      }
      return result;
    } finally {
      unlock();
    }
  }
}

function createQuota(firestore, overrides = {}) {
  return new FirestoreReportGenerationQuota(firestore, {
    policyProvider: () => ({
      dailyLimit: 10,
      cooldownMs: 0,
      reservationTtlMs: 300_000,
      ...overrides
    })
  });
}

async function complete(quota, reservation, firestore, nowMs) {
  const reportRef = firestore.collection('reports').doc(reservation.reportId);
  return quota.completeWithReport(
    reservation,
    reportRef,
    { userId: reservation.uid, content: 'mock report' },
    nowMs
  );
}

test('UTC quota window starts at midnight independently of local timezone', () => {
  const timestamp = Date.parse('2026-12-15T23:59:59.999Z');
  assert.equal(utcDayStartMs(timestamp), Date.parse('2026-12-15T00:00:00.000Z'));
  assert.equal(utcDayStartMs(timestamp + 1), Date.parse('2026-12-16T00:00:00.000Z'));
  assert.equal(UTC_DAY_MS, 86_400_000);
});

test('Firestore transactions serialize concurrent reservations across quota instances', async () => {
  const firestore = new FakeFirestore();
  const firstQuota = createQuota(firestore);
  const secondQuota = createQuota(firestore);
  const nowMs = Date.parse('2026-12-15T12:00:00.000Z');

  const results = await Promise.allSettled([
    firstQuota.reserve('shared-user', 'report-a', nowMs),
    secondQuota.reserve('shared-user', 'report-b', nowMs)
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.find(result => result.status === 'rejected');
  assert.equal(rejected.reason.code, 'REPORT_IN_FLIGHT');
});

test('daily limits use UTC day windows while cooldown crosses midnight', async () => {
  const firestore = new FakeFirestore();
  const quota = createQuota(firestore, { dailyLimit: 1, cooldownMs: 60_000 });
  const start = Date.parse('2026-12-15T23:59:30.000Z');
  const reservation = await quota.reserve('boundary-user', 'boundary-report', start);
  await complete(quota, reservation, firestore, start + 40_000);

  await assert.rejects(
    quota.reserve('boundary-user', 'same-day-report', start + 99_999),
    error => error instanceof ReportQuotaError && error.code === 'REPORT_COOLDOWN'
  );
  const nextUtcDay = Date.parse('2026-12-16T00:01:10.000Z');
  const nextDayReservation = await quota.reserve('boundary-user', 'next-day-report', nextUtcDay);
  await quota.release(nextDayReservation);
});

test('completed generation enforces daily cap after cooldown expires', async () => {
  const firestore = new FakeFirestore();
  const quota = createQuota(firestore, { dailyLimit: 1, cooldownMs: 10 });
  const start = Date.parse('2026-12-15T12:00:00.000Z');
  const reservation = await quota.reserve('daily-user', 'daily-report', start);
  await complete(quota, reservation, firestore, start);

  await assert.rejects(
    quota.reserve('daily-user', 'second-daily-report', start + 11),
    error => error instanceof ReportQuotaError && error.code === 'REPORT_DAILY_LIMIT'
  );
});

test('failed generation releases its lease so a retry can reserve immediately', async () => {
  const firestore = new FakeFirestore();
  const quota = createQuota(firestore);
  const nowMs = Date.parse('2026-12-15T12:00:00.000Z');
  const failed = await quota.reserve('retry-user', 'retry-report', nowMs);
  assert.equal(await quota.release(failed), true);

  const retry = await quota.reserve('retry-user', 'retry-report', nowMs + 1);
  assert.equal(await quota.renew(retry, nowMs + 2), true);
  await quota.release(retry);
});

test('expired reservations recover after a worker crash and cannot complete later', async () => {
  const firestore = new FakeFirestore();
  const quota = createQuota(firestore, { reservationTtlMs: 100 });
  const start = Date.parse('2026-12-15T12:00:00.000Z');
  const expired = await quota.reserve('expired-user', 'expired-report', start);
  const recovered = await quota.reserve('expired-user', 'retry-report', start + 101);

  await assert.rejects(
    complete(quota, expired, firestore, start + 102),
    ReportReservationLostError
  );
  await quota.release(recovered);
});

test('transaction retries remain idempotent and failed report commits can be released', async () => {
  const firestore = new FakeFirestore();
  const quota = createQuota(firestore);
  const nowMs = Date.parse('2026-12-15T12:00:00.000Z');
  firestore.retryNextTransaction = true;
  const reservation = await quota.reserve('transaction-user', 'transaction-report', nowMs);

  firestore.failNextTransaction = true;
  await assert.rejects(
    complete(quota, reservation, firestore, nowMs),
    /simulated transaction failure/
  );
  assert.equal(await quota.release(reservation), true);
  const retry = await quota.reserve('transaction-user', 'transaction-report', nowMs + 1);
  await quota.release(retry);
});
