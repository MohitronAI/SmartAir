const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 3650 * DAY_MS;
export const MAX_CONTINUOUS_GAP_MS = 5 * 60 * 1000;
const COLORS = ['#ef8c52', '#3975cf', '#7c64cc', '#37a58d', '#d45478', '#778497'];

export const SENSOR_PARAMETERS = {
  temperature: { field: 'temperature', name: 'Temperature', unit: '°C', available: true },
  humidity: { field: 'humidity', name: 'Humidity', unit: '%', available: true },
  mq7: { field: 'mq7Raw', name: 'MQ-7 CO-related sensor response', unit: 'raw counts · uncalibrated', available: true },
  mq7Voltage: { field: 'mq7Voltage', name: 'MQ-7 sensor voltage', unit: 'V · uncalibrated', available: true },
  mq9: { field: 'mq9Raw', name: 'MQ-9 combustible-gas-related sensor response', unit: 'raw counts · uncalibrated', available: true },
  mq9Voltage: { field: 'mq9Voltage', name: 'MQ-9 sensor voltage', unit: 'V · uncalibrated', available: true },
  pm1: { field: null, name: 'PM1.0', unit: 'µg/m³', available: false },
  pm25: { field: null, name: 'PM2.5', unit: 'µg/m³', available: false },
  pm10: { field: null, name: 'PM10', unit: 'µg/m³', available: false }
};

function isValidDateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function getHistoryRange(period, customStart, customEnd, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  let start;
  let end = nowDate;

  if (period === 'custom') {
    if (!customStart || !customEnd) {
      return { error: 'Select both a start and end date.' };
    }
    if (!isValidDateOnly(customStart) || !isValidDateOnly(customEnd)) {
      return { error: 'Enter valid calendar dates for the custom range.' };
    }
    start = new Date(`${customStart}T00:00:00.000Z`);
    const lastDay = new Date(`${customEnd}T00:00:00.000Z`);
    if (lastDay < start) return { error: 'End date must be the same as or later than the start date.' };
    end = new Date(lastDay.getTime() + DAY_MS);
  } else {
    const durations = { '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS };
    if (!durations[period] || !Number.isFinite(nowDate.getTime())) {
      return { error: 'Choose a supported date range.' };
    }
    start = new Date(nowDate.getTime() - durations[period]);
  }

  if (end.getTime() - start.getTime() > MAX_RANGE_MS) {
    return { error: 'Custom date ranges can span up to 10 years.' };
  }
  const resolution = period === '30d' || end.getTime() - start.getTime() > 31 * DAY_MS
    ? 'day'
    : 'hour';

  return {
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    resolution
  };
}

export function filterModules(modules, scopeType, scopeId) {
  if (scopeType === 'location') return modules.filter(module => module.locationId === scopeId);
  if (scopeType === 'module') return modules.filter(module => module.id === scopeId);
  return modules;
}

function timestampValue(value) {
  if (value == null || value === '') return NaN;
  if (typeof value === 'number') return value;
  if (typeof value === 'object') {
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.toDate === 'function') return value.toDate().getTime();
    if (typeof value._seconds === 'number') return value._seconds * 1000 + Math.floor((value._nanoseconds || 0) / 1_000_000);
    if (typeof value.seconds === 'number') return value.seconds * 1000 + Math.floor((value.nanoseconds || 0) / 1_000_000);
  }
  if (value?.toDate) return value.toDate().getTime();
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : NaN;
}

function mergeSummary(first, second) {
  if (!first) return second || null;
  if (!second) return first;
  const count = (first.count || 0) + (second.count || 0);
  const firstLatest = timestampValue(first.latestTimestamp);
  const secondLatest = timestampValue(second.latestTimestamp);
  const secondIsNewer = Number.isFinite(secondLatest)
    && (!Number.isFinite(firstLatest) || secondLatest >= firstLatest);
  const latest = secondIsNewer ? second : first;
  const sum = (first.sum || 0) + (second.sum || 0);
  return {
    count,
    sum,
    min: Math.min(first.min, second.min),
    max: Math.max(first.max, second.max),
    average: count ? sum / count : null,
    latestValue: latest.latestValue,
    latestTimestamp: latest.latestTimestamp
  };
}

function formatBucketLabel(time, resolution) {
  const date = new Date(time);
  return resolution === 'day'
    ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: '2-digit' })
    : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric' });
}

export function formatHistoryAxisTick(value, range) {
  const date = new Date(Number(value));
  if (!Number.isFinite(date.getTime())) return '';
  const duration = new Date(range?.endAt).getTime() - new Date(range?.startAt).getTime();
  if (duration <= DAY_MS) {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  if (duration <= 7 * DAY_MS) {
    return date.toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
    });
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function buildRawSeriesData(readings, field, start, end) {
  const orderedReadings = readings
    .map(reading => ({
      reading,
      timestampMs: timestampValue(reading.timestamp)
    }))
    .filter(({ timestampMs }) => Number.isFinite(timestampMs) && timestampMs >= start && timestampMs < end)
    .sort((first, second) => first.timestampMs - second.timestampMs
      || String(first.reading.id || '').localeCompare(String(second.reading.id || '')));

  const points = [];
  let previousTimestamp = null;
  for (const { reading, timestampMs } of orderedReadings) {
    if (previousTimestamp !== null && timestampMs - previousTimestamp > MAX_CONTINUOUS_GAP_MS) {
      points.push({
        timestampMs: previousTimestamp + (timestampMs - previousTimestamp) / 2,
        value: null
      });
    }
    const value = reading[field];
    points.push({
      timestampMs,
      timestamp: reading.timestamp,
      readingId: reading.id,
      value: typeof value === 'number' && Number.isFinite(value) ? value : null
    });
    previousTimestamp = timestampMs;
  }
  return points;
}

export function buildHistoryView(entries, parameter, range, { useRawReadings = false } = {}) {
  const config = SENSOR_PARAMETERS[parameter] || SENSOR_PARAMETERS.temperature;
  if (!config.available || !range?.startAt || !range?.endAt) {
    return { stats: null, chartData: [], series: [], hasData: false, backfillComplete: true };
  }

  const interval = range.resolution === 'day' ? DAY_MS : 60 * 60 * 1000;
  const start = new Date(range.startAt).getTime();
  const end = new Date(range.endAt).getTime();
  const entriesWithSeries = entries.map((entry, index) => {
    const key = `series${index}`;
    const name = entry.module.deviceId
      ? `${entry.module.name} (${entry.module.deviceId})`
      : entry.module.name;
    const metric = entry.history.metrics?.[config.field]
      || (entry.history.buckets || []).reduce(
        (summary, bucket) => mergeSummary(summary, bucket.metrics?.[config.field]),
        null
      );
    return {
      key,
      name,
      color: COLORS[index % COLORS.length],
      metric,
      data: useRawReadings
        ? buildRawSeriesData(entry.readings || [], config.field, start, end)
        : undefined
    };
  });

  if (useRawReadings) {
    const timestamps = [...new Set(entriesWithSeries.flatMap(entry =>
      entry.data.filter(point => point.timestamp != null).map(point => point.timestampMs)
    ))].sort((first, second) => first - second);
    const metric = entriesWithSeries.reduce(
      (summary, entry) => mergeSummary(summary, entry.metric),
      null
    );
    const backfillComplete = entries.every(entry => entry.history.backfillComplete);
    return {
      stats: metric ? {
        minimum: metric.min,
        maximum: metric.max,
        average: metric.average,
        latest: metric.latestValue,
        latestTimestamp: metric.latestTimestamp,
        count: metric.count
      } : null,
      chartData: timestamps.map(timestampMs => ({ timestampMs })),
      series: entriesWithSeries.map(({ key, name, color, data }) => ({ key, name, color, data })),
      hasData: entriesWithSeries.some(entry => entry.data.some(point => Number.isFinite(point.value))),
      backfillComplete
    };
  }

  const chartData = [];
  for (let time = Math.floor(start / interval) * interval; time < end; time += interval) {
    const point = {
      bucketStart: new Date(time).toISOString(),
      time: formatBucketLabel(time, range.resolution)
    };
    for (const entry of entriesWithSeries) point[entry.key] = null;
    chartData.push(point);
  }

  const pointByTime = new Map(chartData.map(point => [new Date(point.bucketStart).getTime(), point]));
  entries.forEach((entry, index) => {
    for (const bucket of entry.history.buckets || []) {
      const time = timestampValue(bucket.bucketStart);
      const point = pointByTime.get(time);
      if (!point) continue;
      const value = bucket.metrics?.[config.field]?.average;
      point[`series${index}`] = Number.isFinite(value) ? value : null;
    }
  });

  const metric = entriesWithSeries.reduce(
    (summary, entry) => mergeSummary(summary, entry.metric),
    null
  );
  const backfillComplete = entries.every(entry => entry.history.backfillComplete);
  return {
    stats: metric ? {
      minimum: metric.min,
      maximum: metric.max,
      average: metric.average,
      latest: metric.latestValue,
      latestTimestamp: metric.latestTimestamp,
      count: metric.count
    } : null,
    chartData,
    series: entriesWithSeries.map(({ key, name, color }) => ({ key, name, color })),
    hasData: Boolean(metric?.count),
    backfillComplete
  };
}

export function formatReadingTimestamp(value) {
  const milliseconds = timestampValue(value);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toLocaleString() : 'Not available';
}
