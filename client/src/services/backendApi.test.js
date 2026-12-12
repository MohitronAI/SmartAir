import {
  getDeviceStatusConfig,
  getModuleHistory,
  getModuleReadingPage,
  getModuleReadingsInRange,
  getModuleStatus,
  provisionDevice
} from './backendApi';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

test('provisionDevice sends an authenticated JSON POST and validates the response', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  const result = {
    success: true,
    deviceId: 'SMARTAIR-001',
    deviceSecret: 'one-time-secret'
  };
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    text: jest.fn().mockResolvedValue(JSON.stringify(result))
  });

  await expect(provisionDevice('SMARTAIR-001', user)).resolves.toEqual(result);
  expect(global.fetch).toHaveBeenCalledWith(
    'http://localhost:5000/api/modules/SMARTAIR-001/provision',
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer test-id-token',
        'Content-Type': 'application/json'
      },
      body: '{}'
    }
  );
});

test('provisionDevice surfaces JSON API errors', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  global.fetch = jest.fn().mockResolvedValue({
    ok: false,
    status: 404,
    text: jest.fn().mockResolvedValue(JSON.stringify({ error: 'Module not found.' }))
  });

  await expect(provisionDevice('SMARTAIR-MISSING', user)).rejects.toThrow('Module not found.');
});

test('provisionDevice explains non-JSON backend responses with the HTTP status', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  global.fetch = jest.fn().mockResolvedValue({
    ok: false,
    status: 404,
    text: jest.fn().mockResolvedValue('<!doctype html><title>Not Found</title>')
  });

  await expect(provisionDevice('SMARTAIR-001', user)).rejects.toThrow(
    /non-JSON response \(HTTP 404\).*current API version/i
  );
});

test('device status configuration and module status use authenticated API responses', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  global.fetch = jest.fn()
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({ offlineTimeoutMs: 60_000 }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({
        success: true,
        moduleId: 'module-doc-1',
        status: 'offline',
        lastSeenAt: '2025-01-01T00:00:00.000Z',
        offlineTimeoutMs: 60_000
      }))
    });

  await expect(getDeviceStatusConfig(user)).resolves.toEqual({ offlineTimeoutMs: 60_000 });
  await expect(getModuleStatus('module-doc-1', user)).resolves.toMatchObject({
    moduleId: 'module-doc-1',
    status: 'offline'
  });
  expect(new URL(global.fetch.mock.calls[0][0]).pathname).toBe('/api/device-status-config');
  expect(new URL(global.fetch.mock.calls[1][0]).pathname).toBe('/api/modules/module-doc-1/status');
  expect(global.fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer test-id-token');
});

test('raw reading pages retain authenticated cursor and date-range filters', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    text: jest.fn().mockResolvedValue(JSON.stringify({
      success: true,
      readings: [{ id: 'reading-1' }],
      hasMore: true,
      nextCursor: 'reading-1'
    }))
  });

  const page = await getModuleReadingPage('module-doc-1', user, {
    limit: 25,
    cursor: 'reading-0',
    startAt: '2025-01-01T00:00:00.000Z',
    endAt: '2025-01-02T00:00:00.000Z'
  });

  expect(page).toEqual({ readings: [{ id: 'reading-1' }], hasMore: true, nextCursor: 'reading-1' });
  const url = new URL(global.fetch.mock.calls[0][0]);
  expect(url.pathname).toBe('/api/modules/module-doc-1/readings');
  expect(url.searchParams.get('cursor')).toBe('reading-0');
  expect(url.searchParams.get('startAt')).toBe('2025-01-01T00:00:00.000Z');
  expect(url.searchParams.get('endAt')).toBe('2025-01-02T00:00:00.000Z');
  expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer test-id-token');
});

test('raw range retrieval follows every authenticated cursor page', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  const readings = [
    { id: 'reading-new', timestamp: '2025-01-01T00:00:10.000Z' },
    { id: 'reading-old', timestamp: '2025-01-01T00:00:00.000Z' }
  ];
  global.fetch = jest.fn()
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({
        success: true,
        readings: [readings[0]],
        hasMore: true,
        nextCursor: 'reading-new'
      }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({
        success: true,
        readings: [readings[1]],
        hasMore: false,
        nextCursor: null
      }))
    });

  await expect(getModuleReadingsInRange('module-doc-1', user, {
    startAt: '2025-01-01T00:00:00.000Z',
    endAt: '2025-01-02T00:00:00.000Z'
  })).resolves.toEqual(readings);
  expect(global.fetch).toHaveBeenCalledTimes(2);
  const firstUrl = new URL(global.fetch.mock.calls[0][0]);
  const secondUrl = new URL(global.fetch.mock.calls[1][0]);
  expect(firstUrl.searchParams.get('limit')).toBe('100');
  expect(firstUrl.searchParams.get('startAt')).toBe('2025-01-01T00:00:00.000Z');
  expect(secondUrl.searchParams.get('cursor')).toBe('reading-new');
  expect(secondUrl.searchParams.get('endAt')).toBe('2025-01-02T00:00:00.000Z');
});

test('historical API requests use Firestore module document IDs and validate the response', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  const response = {
    success: true,
    moduleId: 'module-doc-1',
    resolution: 'hour',
    buckets: [],
    metrics: {}
  };
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    text: jest.fn().mockResolvedValue(JSON.stringify(response))
  });

  await expect(getModuleHistory('module-doc-1', user, {
    startAt: '2025-01-01T00:00:00.000Z',
    endAt: '2025-01-02T00:00:00.000Z',
    resolution: 'hour'
  })).resolves.toEqual(response);
  const url = new URL(global.fetch.mock.calls[0][0]);
  expect(url.pathname).toBe('/api/modules/module-doc-1/history');
  expect(url.searchParams.get('resolution')).toBe('hour');
});
