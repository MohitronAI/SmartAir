function validateApiUrl(configured, isProduction) {
  let url;
  try {
    url = new URL(configured);
  } catch {
    throw new Error('SmartAir API configuration is invalid. REACT_APP_API_BASE_URL must be a valid absolute URL.');
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('SmartAir API configuration is invalid. REACT_APP_API_BASE_URL must use HTTP or HTTPS.');
  }
  if (isProduction && url.protocol !== 'https:') {
    throw new Error('SmartAir API configuration is invalid. Production requires an HTTPS API URL.');
  }
  if (url.username || url.password) {
    throw new Error('SmartAir API configuration is invalid. Credentials must not be included in the API URL.');
  }

  return configured.replace(/\/+$/, '');
}

export function validateProductionApiBaseUrl(value) {
  const configured = typeof value === 'string' ? value.trim() : '';
  if (!configured) {
    throw new Error(
      'SmartAir API configuration is missing. Set REACT_APP_API_BASE_URL to the HTTPS Cloud Run API URL.'
    );
  }
  return validateApiUrl(configured, true);
}

export function resolveApiBaseUrl(env = process.env) {
  const configured = typeof env.REACT_APP_API_BASE_URL === 'string'
    ? env.REACT_APP_API_BASE_URL.trim()
    : '';

  if (process.env.NODE_ENV === 'production') {
    return validateProductionApiBaseUrl(configured);
  }
  if (!configured) {
    return 'http://localhost:5000';
  }
  return validateApiUrl(configured, false);
}

const API_BASE_URL = resolveApiBaseUrl();

function resolveRequestTimeout(env = process.env) {
  const parsed = Number.parseInt(env.REACT_APP_API_TIMEOUT_MS, 10);
  if (Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 120_000) return parsed;
  return 20_000;
}

async function request(path, user, { method = 'GET', body, signal, timeoutMs } = {}) {
  if (!user || typeof user.getIdToken !== 'function') {
    throw new Error('Sign in with Firebase Authentication to use the SmartAir API.');
  }

  const token = await user.getIdToken();
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const options = {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  };
  const requestController = new AbortController();
  let timeout;
  let externallyAborted = false;

  const abortFromNavigation = () => {
    externallyAborted = true;
    requestController.abort();
  };
  if (signal) {
    if (signal.aborted) abortFromNavigation();
    else signal.addEventListener('abort', abortFromNavigation, { once: true });
  }

  const effectiveTimeout = Number.isSafeInteger(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : resolveRequestTimeout();
  timeout = setTimeout(() => requestController.abort(), effectiveTimeout);
  options.signal = requestController.signal;

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, options);
  } catch (error) {
    if (externallyAborted || signal?.aborted) {
      throw new Error('The SmartAir API request was cancelled.');
    }
    if (error?.name === 'AbortError') {
      throw new Error('The SmartAir API request timed out. Please try again.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    if (signal) signal.removeEventListener('abort', abortFromNavigation);
  }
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

export async function getFirestoreUsageEstimate(user, options = {}) {
  const result = await request('/api/firestore-usage-estimate', user, options);
  if (
    result?.estimateOnly !== true
    || result?.notFirebaseBillingMetrics !== true
    || !Number.isSafeInteger(result.documentReadsEstimated)
    || !Number.isSafeInteger(result.documentWritesEstimated)
    || !Number.isSafeInteger(result.documentDeletesEstimated)
    || !Number.isSafeInteger(result.queryExecutions)
  ) {
    throw new Error('The SmartAir API returned an invalid Firestore usage estimate.');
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
    user,
    { signal: options.signal }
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

export async function getModuleReadingsInRange(moduleId, user, { startAt, endAt, signal } = {}) {
  const readings = [];
  const seenCursors = new Set();
  let cursor;

  while (true) {
    const page = await getModuleReadingPage(moduleId, user, {
      limit: 100,
      cursor,
      startAt,
      endAt,
      signal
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

export async function getModuleHistory(moduleId, user, { startAt, endAt, resolution, signal } = {}) {
  const params = new URLSearchParams({ startAt, endAt, resolution });
  const result = await request(
    `/api/modules/${encodeURIComponent(moduleId)}/history?${params.toString()}`,
    user,
    { signal }
  );
  if (!result?.success || !Array.isArray(result.buckets)) {
    throw new Error('The SmartAir API returned an invalid history response.');
  }
  return result;
}

export async function getReports(user, options = {}) {
  const limit=Math.min(Math.max(Number(options.limit)||10,1),50);
  const params=new URLSearchParams({limit:String(limit)});
  if(options.cursor)params.set('cursor',options.cursor);
  const result = await request(`/api/reports?${params.toString()}`, user);
  if (!result?.success || !Array.isArray(result.reports)) {
    throw new Error('The SmartAir API returned an invalid report history response.');
  }
  return {
    reports:result.reports,
    hasMore:Boolean(result.hasMore),
    nextCursor:typeof result.nextCursor==='string'?result.nextCursor:null
  };
}

export async function generateReport(user, data) {
  const result = await request('/api/reports/generate', user, { method: 'POST', body: data });
  if (!result?.success || !result.report?.id) {
    throw new Error('The SmartAir API did not confirm report generation.');
  }
  return result.report;
}

export async function listAlerts(user, filters = {}) {
  const params = new URLSearchParams({ limit: String(Math.min(Math.max(Number(filters.limit) || 25, 1), 100)) });
  for (const field of ['cursor', 'status', 'severity', 'moduleId', 'locationId', 'startAt', 'endAt']) {
    if (filters[field] && filters[field] !== 'all') params.set(field, filters[field]);
  }
  const result = await request(`/api/alerts?${params.toString()}`, user);
  if (!result?.success || !Array.isArray(result.alerts)) {
    throw new Error('The SmartAir API returned an invalid alerts response.');
  }
  return result;
}

export async function getAlertSummary(user, options = {}) {
  const result = await request('/api/alerts/summary', user, options);
  if (!result?.success || !result.summary || !Number.isInteger(result.summary.unread)) {
    throw new Error('The SmartAir API returned an invalid alert summary.');
  }
  return result.summary;
}

export async function listAlertRules(user, { includeArchived = false } = {}) {
  const params = new URLSearchParams();
  if (includeArchived) params.set('includeArchived', 'true');
  const search = params.toString();
  const result = await request(`/api/alert-rules${search ? `?${search}` : ''}`, user);
  if (!result?.success || !Array.isArray(result.rules)) {
    throw new Error('The SmartAir API returned an invalid alert rules response.');
  }
  return result.rules;
}

export async function createAlertRule(rule, user) {
  const result = await request('/api/alert-rules', user, { method: 'POST', body: rule });
  if (!result?.success || !result.rule?.id) {
    throw new Error('The SmartAir API did not confirm the alert rule was created.');
  }
  return result.rule;
}

export async function updateAlertRule(ruleId, updates, user) {
  const result = await request(`/api/alert-rules/${encodeURIComponent(ruleId)}`, user, {
    method: 'PATCH',
    body: updates
  });
  if (!result?.success || !result.rule?.id) {
    throw new Error('The SmartAir API did not confirm the alert rule was updated.');
  }
  return result.rule;
}

export async function archiveAlertRule(ruleId, user) {
  const result = await request(`/api/alert-rules/${encodeURIComponent(ruleId)}`, user, { method: 'DELETE' });
  if (!result?.success) throw new Error('The SmartAir API did not confirm the alert rule was archived.');
}

async function updateAlert(alertId, action, user) {
  const result = await request(`/api/alerts/${encodeURIComponent(alertId)}/${action}`, user, { method: 'PATCH', body: {} });
  if (!result?.success) throw new Error(`The SmartAir API did not confirm the alert was ${action}.`);
  return result;
}

export function markAlertRead(alertId, user) {
  return updateAlert(alertId, 'read', user);
}

export function acknowledgeAlert(alertId, user) {
  return updateAlert(alertId, 'acknowledge', user);
}

export function resolveAlert(alertId, user) {
  return updateAlert(alertId, 'resolve', user);
}
