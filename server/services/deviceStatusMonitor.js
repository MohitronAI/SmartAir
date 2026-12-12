const admin = require('../config/firebase');
const {
  calculateDeviceStatus,
  getDeviceOfflineTimeoutMs,
  publishDeviceStatusChange,
  timestampToMillis
} = require('./deviceStatus');

async function reconcileDeviceModule(moduleRef, { ownerUid, now = Date.now() } = {}) {
  let transition = null;
  const result = await admin.firestore.runTransaction(async transaction => {
    transition = null;
    const snapshot = await transaction.get(moduleRef);
    if (!snapshot.exists) return { notFound: true };

    const module = snapshot.data();
    if (ownerUid && module.userId !== ownerUid) return { notFound: true };

    const status = calculateDeviceStatus(module, now);
    if (module.status !== status) {
      const previousStatus = module.status || (module.lastSeenAt == null ? 'never_connected' : 'online');
      transaction.update(moduleRef, {
        status,
        updatedAt: admin.FieldValue.serverTimestamp()
      });
      transition = {
        moduleId: snapshot.id,
        userId: module.userId,
        previousStatus,
        status,
        lastSeenAt: timestampToMillis(module.lastSeenAt)
      };
    }

    return {
      notFound: false,
      moduleId: snapshot.id,
      status,
      lastSeenAt: timestampToMillis(module.lastSeenAt),
      invalidLastSeenAt: module.lastSeenAt != null && timestampToMillis(module.lastSeenAt) == null,
      offlineTimeoutMs: getDeviceOfflineTimeoutMs()
    };
  });

  return { ...result, transition };
}

async function reconcileExpiredDeviceStatuses(now = Date.now()) {
  const timeoutMs = getDeviceOfflineTimeoutMs();
  const cutoff = admin.Timestamp.fromMillis(now - timeoutMs - 1);
  const expiredModules = await admin.firestore
    .collection('modules')
    .where('status', '==', 'online')
    .where('lastSeenAt', '<=', cutoff)
    .get();

  let changed = 0;
  for (const snapshot of expiredModules.docs) {
    const result = await reconcileDeviceModule(snapshot.ref, { now });
    if (result.transition) {
      publishDeviceStatusChange(result.transition);
      changed += 1;
    }
  }
  return changed;
}

function startDeviceStatusMonitor({ onError = error => console.error('Device status monitor failed.', error) } = {}) {
  const timeoutMs = getDeviceOfflineTimeoutMs();
  const intervalMs = Math.max(1_000, Math.min(15_000, Math.floor(timeoutMs / 4)));
  let running = false;

  const reconcile = async () => {
    if (running) return;
    running = true;
    try {
      await reconcileExpiredDeviceStatuses();
    } catch (error) {
      onError(error);
    } finally {
      running = false;
    }
  };

  void reconcile();
  const interval = setInterval(reconcile, intervalMs);
  return () => clearInterval(interval);
}

module.exports = { reconcileDeviceModule, reconcileExpiredDeviceStatuses, startDeviceStatusMonitor };
