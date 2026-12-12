const API_BASE_URL = (process.env.REACT_APP_API_BASE_URL || 'http://localhost:5000').replace(/\/+$/, '');

async function request(path, user, { method = 'GET', body } = {}) {
  if (!user || typeof user.getIdToken !== 'function') {
    throw new Error('Sign in with Firebase Authentication to use the SmartAir API.');
  }

  const token = await user.getIdToken();
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let result = null;
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      if (!response.ok) {
        throw new Error(
          `The SmartAir API returned a non-JSON response (HTTP ${response.status}). Check that the backend is running the current API version.`
        );
      }
      throw new Error('The SmartAir API returned an invalid response.');
    }
  }
  if (!response.ok) {
    throw new Error(result?.error || `SmartAir API request failed (${response.status}).`);
  }
  return result;
}

export function createModule(data, user) {
  return request('/api/modules', user, { method: 'POST', body: data });
}

export function updateModule(moduleId, data, user) {
  return request(`/api/modules/${encodeURIComponent(moduleId)}`, user, { method: 'PATCH', body: data });
}

export async function getDeviceStatusConfig(user) {
  const result = await request('/api/device-status-config', user);
  if (!Number.isSafeInteger(result?.offlineTimeoutMs) || result.offlineTimeoutMs <= 0) {
    throw new Error('The SmartAir API returned an invalid device status configuration.');
  }
  return result;
}

export async function getModuleStatus(moduleId, user) {
  const result = await request(`/api/modules/${encodeURIComponent(moduleId)}/status`, user);
  if (!result?.success || typeof result.status !== 'string') {
    throw new Error('The SmartAir API returned an invalid module status response.');
  }
  return result;
}

export async function provisionDevice(deviceId, user) {
  const result = await request(
    `/api/modules/${encodeURIComponent(deviceId)}/provision`,
    user,
    { method: 'POST', body: {} }
  );
  if (!result?.success || typeof result.deviceSecret !== 'string') {
    throw new Error('The SmartAir API did not return a device secret.');
  }
  return result;
}

export async function getModuleReadingPage(moduleId, user, options = {}) {
  const safeLimit = Math.min(Math.max(Number(options.limit) || 50, 1), 100);
  const params = new URLSearchParams({ limit: String(safeLimit) });
  if (options.cursor) params.set('cursor', options.cursor);
  if (options.startAt) params.set('startAt', options.startAt);
  if (options.endAt) params.set('endAt', options.endAt);
  const result = await request(
    `/api/modules/${encodeURIComponent(moduleId)}/readings?${params.toString()}`,
    user
  );
  return {
    readings: Array.isArray(result?.readings) ? result.readings : [],
    hasMore: Boolean(result?.hasMore),
    nextCursor: typeof result?.nextCursor === 'string' ? result.nextCursor : null
  };
}

export async function getModuleReadings(moduleId, user, limit = 1, options = {}) {
  const page = await getModuleReadingPage(moduleId, user, { ...options, limit });
  return page.readings;
}

export async function getModuleReadingsInRange(moduleId, user, { startAt, endAt } = {}) {
  const readings = [];
  const seenCursors = new Set();
  let cursor;

  while (true) {
    const page = await getModuleReadingPage(moduleId, user, {
      limit: 100,
      cursor,
      startAt,
      endAt
    });
    readings.push(...page.readings);
    if (!page.hasMore) return readings;
    if (!page.nextCursor || seenCursors.has(page.nextCursor)) {
      throw new Error('The SmartAir API returned an invalid reading pagination response.');
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

export async function getModuleHistory(moduleId, user, { startAt, endAt, resolution } = {}) {
  const params = new URLSearchParams({ startAt, endAt, resolution });
  const result = await request(
    `/api/modules/${encodeURIComponent(moduleId)}/history?${params.toString()}`,
    user
  );
  if (!result?.success || !Array.isArray(result.buckets)) {
    throw new Error('The SmartAir API returned an invalid history response.');
  }
  return result;
}
