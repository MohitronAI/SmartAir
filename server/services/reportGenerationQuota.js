const crypto = require('node:crypto');
const { getReportGenerationPolicy } = require('./reportGenerationPolicy');

const UTC_DAY_MS = 24 * 60 * 60 * 1000;

class ReportQuotaError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReportQuotaError';
    this.code = code;
  }
}

class ReportReservationLostError extends Error {
  constructor() {
    super('The report generation reservation expired. Please retry the request.');
    this.name = 'ReportReservationLostError';
  }
}

function utcDayStartMs(timestampMs) {
  if (!Number.isSafeInteger(timestampMs) || timestampMs < 0) {
    throw new TypeError('Report quota timestamp must be a non-negative integer.');
  }
  return Math.floor(timestampMs / UTC_DAY_MS) * UTC_DAY_MS;
}

function assertValidUserAndReport(uid, reportId) {
  if (typeof uid !== 'string' || !uid || typeof reportId !== 'string' || !reportId) {
    throw new TypeError('Report quota requires a user and report identifier.');
  }
}

class FirestoreReportGenerationQuota {
  constructor(firestore, {
    policyProvider = getReportGenerationPolicy,
    tokenFactory = () => crypto.randomUUID()
  } = {}) {
    if (!firestore || typeof firestore.collection !== 'function'
      || typeof firestore.runTransaction !== 'function') {
      throw new TypeError('Firestore is required for report quota enforcement.');
    }
    this.firestore = firestore;
    this.policyProvider = policyProvider;
    this.tokenFactory = tokenFactory;
  }

  getQuotaDocumentRef(uid) {
    const documentId = crypto.createHash('sha256').update(uid).digest('hex');
    return this.firestore.collection('reportGenerationQuotas').doc(documentId);
  }

  createReservation(uid, reportId, token, utcDayStart, nowMs, policy) {
    return {
      uid,
      reportId,
      token,
      utcDayStartMs: utcDayStart,
      expiresAtMs: nowMs + policy.reservationTtlMs,
      quotaRef: this.getQuotaDocumentRef(uid)
    };
  }

  async reserve(uid, reportId, nowMs = Date.now()) {
    assertValidUserAndReport(uid, reportId);
    const dayStart = utcDayStartMs(nowMs);
    const policy = this.policyProvider();
    const token = this.tokenFactory();
    const quotaRef = this.getQuotaDocumentRef(uid);
    const reservation = this.createReservation(uid, reportId, token, dayStart, nowMs, policy);

    await this.firestore.runTransaction(async transaction => {
      const snapshot = await transaction.get(quotaRef);
      const state = snapshot.exists ? snapshot.data() : {};
      const currentReservation = state.reservation;

      if (currentReservation?.expiresAtMs > nowMs) {
        if (currentReservation.token === token && currentReservation.reportId === reportId) return;
        throw new ReportQuotaError(
          'REPORT_IN_FLIGHT',
          currentReservation.reportId === reportId
            ? 'A report for this submission is already being generated.'
            : 'A report generation request is already in progress.'
        );
      }

      const dailyCount = state.utcDayStartMs === dayStart ? state.dailyCount ?? 0 : 0;
      if (!Number.isSafeInteger(dailyCount) || dailyCount < 0) {
        throw new ReportQuotaError('REPORT_QUOTA_STATE_INVALID', 'Report quota state is invalid.');
      }
      const lastGeneratedAtMs = state.lastGeneratedAtMs ?? null;
      if (lastGeneratedAtMs !== null && !Number.isSafeInteger(lastGeneratedAtMs)) {
        throw new ReportQuotaError('REPORT_QUOTA_STATE_INVALID', 'Report quota state is invalid.');
      }
      if (lastGeneratedAtMs !== null && nowMs < lastGeneratedAtMs + policy.cooldownMs) {
        throw new ReportQuotaError(
          'REPORT_COOLDOWN',
          'Please wait before generating another AI report.'
        );
      }
      if (dailyCount >= policy.dailyLimit) {
        throw new ReportQuotaError(
          'REPORT_DAILY_LIMIT',
          'The daily AI report generation limit has been reached.'
        );
      }

      transaction.set(quotaRef, {
        utcDayStartMs: dayStart,
        dailyCount,
        lastGeneratedAtMs,
        reservation: {
          token,
          reportId,
          utcDayStartMs: dayStart,
          createdAtMs: nowMs,
          expiresAtMs: reservation.expiresAtMs
        }
      });
    });

    return reservation;
  }

  async renew(reservation, nowMs = Date.now()) {
    const policy = this.policyProvider();
    return this.firestore.runTransaction(async transaction => {
      const snapshot = await transaction.get(reservation.quotaRef);
      const active = snapshot.exists ? snapshot.data().reservation : null;
      if (!active
        || active.token !== reservation.token
        || active.reportId !== reservation.reportId
        || active.expiresAtMs <= nowMs) {
        return false;
      }

      const expiresAtMs = nowMs + policy.reservationTtlMs;
      transaction.update(reservation.quotaRef, {
        reservation: { ...active, expiresAtMs }
      });
      reservation.expiresAtMs = expiresAtMs;
      return true;
    });
  }

  async release(reservation) {
    return this.firestore.runTransaction(async transaction => {
      const snapshot = await transaction.get(reservation.quotaRef);
      const active = snapshot.exists ? snapshot.data().reservation : null;
      if (!active
        || active.token !== reservation.token
        || active.reportId !== reservation.reportId) {
        return false;
      }

      transaction.update(reservation.quotaRef, { reservation: null });
      return true;
    });
  }

  async completeWithReport(reservation, reportRef, reportData, nowMs = Date.now()) {
    return this.firestore.runTransaction(async transaction => {
      const quotaSnapshot = await transaction.get(reservation.quotaRef);
      const reportSnapshot = await transaction.get(reportRef);
      const state = quotaSnapshot.exists ? quotaSnapshot.data() : {};
      const active = state.reservation;

      if (!active
        || active.token !== reservation.token
        || active.reportId !== reservation.reportId
        || active.expiresAtMs <= nowMs) {
        throw new ReportReservationLostError();
      }
      if (reportSnapshot.exists) {
        if (reportSnapshot.data().userId !== reservation.uid) {
          throw new ReportQuotaError('REPORT_CONFLICT', 'Unable to save this report.');
        }
        transaction.update(reservation.quotaRef, { reservation: null });
        return { duplicate: true, report: reportSnapshot.data() };
      }

      const dailyCount = state.utcDayStartMs === reservation.utcDayStartMs
        ? state.dailyCount
        : 0;
      if (!Number.isSafeInteger(dailyCount) || dailyCount < 0) {
        throw new ReportQuotaError('REPORT_QUOTA_STATE_INVALID', 'Report quota state is invalid.');
      }
      transaction.create(reportRef, reportData);
      transaction.update(reservation.quotaRef, {
        utcDayStartMs: reservation.utcDayStartMs,
        dailyCount: dailyCount + 1,
        lastGeneratedAtMs: nowMs,
        reservation: null
      });
      return { duplicate: false };
    });
  }
}

module.exports = {
  FirestoreReportGenerationQuota,
  ReportQuotaError,
  ReportReservationLostError,
  UTC_DAY_MS,
  utcDayStartMs
};
