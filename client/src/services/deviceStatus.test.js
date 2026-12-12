import {
  DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS,
  formatLastSeen,
  getModuleDeviceStatus
} from './deviceStatus';

test('new, online, offline, disabled, and malformed timestamp states are distinct', () => {
  const now=1_000_000;
  expect(getModuleDeviceStatus({status:'never_connected'},now)).toBe('never_connected');
  expect(getModuleDeviceStatus({lastSeenAt:now-DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS},now)).toBe('online');
  expect(getModuleDeviceStatus({lastSeenAt:now-DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS-1},now)).toBe('offline');
  expect(getModuleDeviceStatus({disabled:true,lastSeenAt:now},now)).toBe('disabled');
  expect(getModuleDeviceStatus({lastSeenAt:'not-a-date'},now)).toBe('offline');
});

test('Firestore timestamp shapes format consistently and missing values stay explicit', () => {
  expect(formatLastSeen({seconds:1_735_689_600,nanoseconds:0})).not.toBe('Unavailable');
  expect(formatLastSeen(null)).toBe('Never connected');
  expect(formatLastSeen('invalid')).toBe('Unavailable');
});
