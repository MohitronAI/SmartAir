const { EventEmitter } = require('node:events');

const DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS = 360_000;
const statusEvents = new EventEmitter();

function getDeviceOfflineTimeoutMs(value = process.env.DEVICE_OFFLINE_TIMEOUT_MS) {
  if (value === undefined || value === '') return DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS;
  const timeoutMs = Number(value);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error('DEVICE_OFFLINE_TIMEOUT_MS must be a positive integer.');
  }
  return timeoutMs;
}

function timestampToMillis(value) {
  if (value == null) return null;
  if (typeof value.toMillis === 'function') {
    const millis = value.toMillis();
    return Number.isFinite(millis) ? millis : null;
  }
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'object') {
    const seconds = typeof value._seconds === 'number'
      ? value._seconds
      : typeof value.seconds === 'number'
        ? value.seconds
        : null;
    if (seconds != null) {
      const nanos = typeof value._nanoseconds === 'number'
        ? value._nanoseconds
        : typeof value.nanoseconds === 'number'
          ? value.nanoseconds
          : 0;
      const millis = seconds * 1000 + Math.floor(nanos / 1_000_000);
      return Number.isFinite(millis) ? millis : null;
    }
  }
  if (typeof value === 'string') {
    const millis = new Date(value).getTime();
    return Number.isFinite(millis) ? millis : null;
  }
  return null;
}

function calculateDeviceStatus(module, now = Date.now(), timeoutMs = getDeviceOfflineTimeoutMs()) {
  if (
    module?.disabled === true
    || (module?.disabled == null && module?.status === 'disabled')
  ) {
    return 'disabled';
  }

  const lastSeenAt = module?.lastSeenAt;
  if (lastSeenAt == null) return 'never_connected';

  const lastSeenMillis = timestampToMillis(lastSeenAt);
  const nowMillis = timestampToMillis(now);
  if (lastSeenMillis == null || nowMillis == null) return 'offline';

  const ageMs = nowMillis - lastSeenMillis;
  return ageMs >= 0 && ageMs <= timeoutMs ? 'online' : 'offline';
}

function eventTypeForStatusChange(previousStatus, status) {
  if (status === 'offline') return 'device_offline';
  if (status === 'online' && previousStatus === 'offline') return 'device_reconnected';
  if (status === 'online' && previousStatus === 'never_connected') return 'device_connected';
  if (status === 'disabled') return 'device_disabled';
  return 'device_status_changed';
}

function publishDeviceStatusChange(transition) {
  if (!transition || transition.previousStatus === transition.status) return false;
  statusEvents.emit('statusChanged', Object.freeze({
    ...transition,
    eventType: eventTypeForStatusChange(transition.previousStatus, transition.status),
    occurredAt: new Date().toISOString()
  }));
  return true;
}

function onDeviceStatusChange(listener) {
  statusEvents.on('statusChanged', listener);
  return () => statusEvents.off('statusChanged', listener);
}

module.exports = {
  DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS,
  calculateDeviceStatus,
  eventTypeForStatusChange,
  getDeviceOfflineTimeoutMs,
  onDeviceStatusChange,
  publishDeviceStatusChange,
  timestampToMillis
};
