import {
  resolveApiBaseUrl,
  validateProductionApiBaseUrl,
  acknowledgeAlert,
  archiveAlertRule,
  createAlertRule,
  getAlertSummary,
  getDeviceStatusConfig,
  getFirestoreUsageEstimate,
  getModuleHistory,
  getModuleReadingPage,
  getModuleReadings,
  getModuleReadingsInRange,
  getModuleStatus,
  getReports,
  generateReport,
  listAlerts,
  listAlertRules,
  markAlertRead,
  resolveAlert,
  updateAlertRule,
  provisionDevice
} from './backendApi';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

test('API base URL resolver uses the development localhost fallback', () => {
  expect(resolveApiBaseUrl({})).toBe('http://localhost:5000');
});

test('API base URL resolver rejects missing, invalid, and insecure production URLs', () => {
  expect(() => validateProductionApiBaseUrl('')).toThrow(/REACT_APP_API_BASE_URL/);
  expect(() => validateProductionApiBaseUrl('not-a-url'))
    .toThrow(/valid absolute URL/i);
  expect(() => validateProductionApiBaseUrl('http://api.example.test'))
    .toThrow(/HTTPS/i);
  expect(validateProductionApiBaseUrl('https://api.example.test/root/'))
    .toBe('https://api.example.test/root');
});

test('API base URL resolver rejects URLs containing embedded credentials', () => {
  expect(() => validateProductionApiBaseUrl('https://user:password@api.example.test'))
    .toThrow(/Credentials must not be included/i);
});

test('API requests abort with a clear timeout error', async () => {
  const previousTimeout = process.env.REACT_APP_API_TIMEOUT_MS;
  process.env.REACT_APP_API_TIMEOUT_MS = '10';
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  global.fetch = jest.fn((url, options) => new Promise((resolve, reject) => {
    if (options.signal.aborted) {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
      return;
    }
    options.signal.addEventListener('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    }, { once: true });
  }));

  try {
    await expect(provisionDevice('SMARTAIR-001', user)).rejects.toThrow(/timed out/i);
  } finally {
    if (previousTimeout === undefined) delete process.env.REACT_APP_API_TIMEOUT_MS;
    else process.env.REACT_APP_API_TIMEOUT_MS = previousTimeout;
  }
});

test('navigation cancellation is reported separately from timeout', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  const controller = new AbortController();
  global.fetch = jest.fn((url, options) => new Promise((resolve, reject) => {
    if (options.signal.aborted) {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
      return;
    }
    options.signal.addEventListener('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    }, { once: true });
  }));

  const pending = getModuleReadings('module-1', user, 1, { signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toThrow(/cancelled/i);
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
    expect.objectContaining({
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer test-id-token',
        'Content-Type': 'application/json'
      },
      body: '{}'
    })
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
      text: jest.fn().mockResolvedValue(JSON.stringify({ offlineTimeoutMs: 360_000 }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({
        success: true,
        moduleId: 'module-doc-1',
        status: 'offline',
        lastSeenAt: '2025-01-01T00:00:00.000Z',
        offlineTimeoutMs: 360_000
      }))
    });

  await expect(getDeviceStatusConfig(user)).resolves.toEqual({ offlineTimeoutMs: 360_000 });
  await expect(getModuleStatus('module-doc-1', user)).resolves.toMatchObject({
    moduleId: 'module-doc-1',
    status: 'offline'
  });
  expect(new URL(global.fetch.mock.calls[0][0]).pathname).toBe('/api/device-status-config');
  expect(new URL(global.fetch.mock.calls[1][0]).pathname).toBe('/api/modules/module-doc-1/status');
  expect(global.fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer test-id-token');
});

test('Firestore usage endpoint returns explicitly labelled application estimates', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  const estimate = {
    estimateOnly: true,
    notFirebaseBillingMetrics: true,
    documentReadsEstimated: 10,
    documentWritesEstimated: 2,
    documentDeletesEstimated: 0,
    queryExecutions: 4
  };
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    text: jest.fn().mockResolvedValue(JSON.stringify(estimate))
  });

  await expect(getFirestoreUsageEstimate(user)).resolves.toEqual(estimate);
  expect(new URL(global.fetch.mock.calls[0][0]).pathname).toBe('/api/firestore-usage-estimate');
  expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer test-id-token');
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

test('latest reading requests forward an abort signal to fetch', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  const signal = new AbortController().signal;
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    text: jest.fn().mockResolvedValue(JSON.stringify({
      success: true,
      readings: [{ id: 'reading-1' }],
      hasMore: false,
      nextCursor: null
    }))
  });

  await expect(getModuleReadings('module-doc-1', user, 1, { signal }))
    .resolves.toEqual([{ id: 'reading-1' }]);
  expect(global.fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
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

test('report history and generation use authenticated backend endpoints', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  global.fetch = jest.fn()
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({ success: true, reports: [{ id: 'report-1' }], hasMore: true, nextCursor: 'report-1' }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 201,
      text: jest.fn().mockResolvedValue(JSON.stringify({ success: true, report: { id: 'report-2', content: 'Measured report' } }))
    });

  await expect(getReports(user,{limit:10,cursor:'older'})).resolves.toEqual({
    reports:[{id:'report-1'}],
    hasMore:true,
    nextCursor:'report-1'
  });
  await expect(generateReport(user, {
    scopeType: 'module',
    scopeId: 'module-1',
    startAt: '2025-01-01T00:00:00.000Z',
    endAt: '2025-01-02T00:00:00.000Z',
    requestId: 'request-1'
  })).resolves.toEqual({ id: 'report-2', content: 'Measured report' });

  expect(new URL(global.fetch.mock.calls[0][0]).pathname).toBe('/api/reports');
  expect(new URL(global.fetch.mock.calls[0][0]).searchParams.get('limit')).toBe('10');
  expect(new URL(global.fetch.mock.calls[0][0]).searchParams.get('cursor')).toBe('older');
  expect(new URL(global.fetch.mock.calls[1][0]).pathname).toBe('/api/reports/generate');
  expect(global.fetch.mock.calls[1][1].method).toBe('POST');
});

test('alert APIs use registered authenticated endpoint paths and methods', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  global.fetch = jest.fn()
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({
        success: true,
        alerts: [{ id: 'alert-1' }],
        hasMore: true,
        nextCursor: 'alert-1'
      }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({
        success: true,
        summary: { active: 1, critical: 0, acknowledged: 0, resolved: 0, unread: 1 }
      }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({
        success: true,
        rules: [{ id: 'rule-1' }]
      }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 201,
      text: jest.fn().mockResolvedValue(JSON.stringify({
        success: true,
        rule: { id: 'rule-1' }
      }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({
        success: true,
        rule: { id: 'rule-1' }
      }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({ success: true }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({ success: true }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({ success: true }))
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(JSON.stringify({ success: true }))
    });

  await expect(listAlerts(user, {
    status: 'active',
    severity: 'critical',
    moduleId: 'module-1',
    locationId: 'location-1',
    startAt: '2025-01-01T00:00:00.000Z'
  })).resolves.toMatchObject({ alerts: [{ id: 'alert-1' }], hasMore: true });
  const alertUrl = new URL(global.fetch.mock.calls[0][0]);
  expect(alertUrl.pathname).toBe('/api/alerts');
  expect(alertUrl.searchParams.get('status')).toBe('active');
  expect(alertUrl.searchParams.get('moduleId')).toBe('module-1');
  expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer test-id-token');

  await expect(getAlertSummary(user)).resolves.toMatchObject({ unread: 1 });
  await expect(listAlertRules(user)).resolves.toEqual([{ id: 'rule-1' }]);
  await expect(createAlertRule({ name: 'Temperature rule' }, user)).resolves.toEqual({ id: 'rule-1' });
  await expect(updateAlertRule('rule-1', { enabled: false }, user)).resolves.toEqual({ id: 'rule-1' });
  await expect(archiveAlertRule('rule-1', user)).resolves.toBeUndefined();
  await expect(markAlertRead('alert-1', user)).resolves.toMatchObject({ success: true });
  await expect(acknowledgeAlert('alert-1', user)).resolves.toMatchObject({ success: true });
  await expect(resolveAlert('alert-1', user)).resolves.toMatchObject({ success: true });

  const requests = global.fetch.mock.calls.map(([url, options]) => ({
    path: new URL(url).pathname,
    method: options.method || 'GET',
    authorization: options.headers.Authorization
  }));
  expect(requests.map(({ path, method }) => [method, path])).toEqual([
    ['GET', '/api/alerts'],
    ['GET', '/api/alerts/summary'],
    ['GET', '/api/alert-rules'],
    ['POST', '/api/alert-rules'],
    ['PATCH', '/api/alert-rules/rule-1'],
    ['DELETE', '/api/alert-rules/rule-1'],
    ['PATCH', '/api/alerts/alert-1/read'],
    ['PATCH', '/api/alerts/alert-1/acknowledge'],
    ['PATCH', '/api/alerts/alert-1/resolve']
  ]);
  expect(requests.every(({ authorization }) => authorization === 'Bearer test-id-token')).toBe(true);
});
