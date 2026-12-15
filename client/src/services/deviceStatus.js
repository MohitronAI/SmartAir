export const DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS = 360_000;

export function timestampToMillis(value) {
  if (value == null) return null;
  if (typeof value.toMillis === 'function') {
    const millis = value.toMillis();
    return Number.isFinite(millis) ? millis : null;
  }
  if (typeof value.toDate === 'function') {
    const millis = value.toDate().getTime();
    return Number.isFinite(millis) ? millis : null;
  }
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const millis = new Date(value).getTime();
    return Number.isFinite(millis) ? millis : null;
  }
  if (Number.isFinite(value.seconds)) {
    const nanos = Number.isFinite(value.nanoseconds) ? value.nanoseconds : 0;
    return value.seconds * 1000 + Math.floor(nanos / 1_000_000);
  }
  return null;
}

export function getModuleDeviceStatus(module, now = Date.now(), timeoutMs = DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS) {
  if (
    module?.disabled === true
    || (module?.disabled == null && module?.status === 'disabled')
  ) {
    return 'disabled';
  }
  const lastSeenAt = module?.lastSeenAt ?? module?.lastSeen;
  if (
    lastSeenAt == null
    || (typeof lastSeenAt === 'string' && lastSeenAt.trim().toLowerCase() === 'never connected')
  ) {
    return 'never_connected';
  }
  const lastSeenMillis = timestampToMillis(lastSeenAt);
  const nowMillis = timestampToMillis(now);
  if (lastSeenMillis == null || nowMillis == null) return 'offline';
  const ageMs = nowMillis - lastSeenMillis;
  return ageMs >= 0 && ageMs <= timeoutMs ? 'online' : 'offline';
}

export function formatLastSeen(value) {
  if (value == null) return 'Never connected';
  const millis = timestampToMillis(value);
  return millis == null ? 'Unavailable' : new Date(millis).toLocaleString();
}
