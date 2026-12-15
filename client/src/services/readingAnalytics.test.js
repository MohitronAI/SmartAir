import {
  buildHistoryView,
  filterModules,
  formatHistoryAxisTick,
  formatReadingTimestamp,
  getHistoryRange,
  SENSOR_PARAMETERS
} from './readingAnalytics';

const range = {
  startAt: '2025-01-01T00:00:00.000Z',
  endAt: '2025-01-01T03:00:00.000Z',
  resolution: 'hour'
};

test('date filters resolve to correct spans and reject invalid custom dates', () => {
  const now = new Date('2025-01-31T12:00:00.000Z');
  expect(new Date(getHistoryRange('24h', '', '', now).startAt).getTime())
    .toBe(now.getTime() - 24 * 60 * 60 * 1000);
  expect(getHistoryRange('30d', '', '', now).resolution).toBe('day');
  expect(getHistoryRange('custom', '2025-01-03', '2025-01-02')).toHaveProperty('error');
  expect(getHistoryRange('custom', '2025-02-30', '2025-03-01')).toHaveProperty('error');
  expect(getHistoryRange('custom', '2025-01-01', '2025-01-01').endAt)
    .toBe('2025-01-02T00:00:00.000Z');
});

test('location and module selection filters the registered module documents', () => {
  const modules = [
    { id: 'm1', locationId: 'l1' },
    { id: 'm2', locationId: 'l2' },
    { id: 'm3', locationId: 'l1' }
  ];
  expect(filterModules(modules, 'location', 'l1').map(module => module.id)).toEqual(['m1', 'm3']);
  expect(filterModules(modules, 'module', 'm2').map(module => module.id)).toEqual(['m2']);
  expect(filterModules(modules, 'all-locations', '').map(module => module.id)).toEqual(['m1', 'm2', 'm3']);
});

test('history view calculates weighted stats and keeps module series separate', () => {
  const entries = [
    {
      module: { id: 'm1', name: 'Kitchen', deviceId: 'SMARTAIR-1' },
      history: {
        backfillComplete: true,
        metrics: {
          temperature: {
            count: 2, sum: 44, min: 20, max: 24, average: 22,
            latestValue: 24, latestTimestamp: '2025-01-01T01:10:00.000Z'
          }
        },
        buckets: [
          {
            bucketStart: '2025-01-01T00:00:00.000Z',
            metrics: { temperature: { average: 20 } }
          },
          {
            bucketStart: '2025-01-01T01:00:00.000Z',
            metrics: { temperature: { average: 24 } }
          }
        ]
      }
    },
    {
      module: { id: 'm2', name: 'Office', deviceId: 'SMARTAIR-2' },
      history: {
        backfillComplete: true,
        metrics: {
          temperature: {
            count: 1, sum: 30, min: 30, max: 30, average: 30,
            latestValue: 30, latestTimestamp: '2025-01-01T00:30:00.000Z'
          }
        },
        buckets: [{
          bucketStart: '2025-01-01T00:00:00.000Z',
          metrics: { temperature: { average: 30 } }
        }]
      }
    }
  ];

  const view = buildHistoryView(entries, 'temperature', range);
  expect(view.stats).toMatchObject({ minimum: 20, maximum: 30, average: 24.666666666666668, latest: 24, count: 3 });
  expect(view.series.map(series => series.name)).toEqual([
    'Kitchen (SMARTAIR-1)',
    'Office (SMARTAIR-2)'
  ]);
  expect(view.chartData).toHaveLength(3);
  expect(view.chartData[0]).toMatchObject({ series0: 20, series1: 30 });
  expect(view.chartData[1]).toMatchObject({ series0: 24, series1: null });
  expect(view.chartData[2]).toMatchObject({ series0: null, series1: null });
});

test('Firestore Timestamp and serialized timestamp formats have readable fallbacks', () => {
  expect(formatReadingTimestamp({_seconds: 1765756800, _nanoseconds: 0}))
    .not.toBe('Not available');
  expect(formatReadingTimestamp({seconds: 1765756800, nanoseconds: 0}))
    .not.toBe('Not available');
  expect(formatReadingTimestamp('2026-12-15T00:00:00.000Z'))
    .not.toBe('Not available');
  expect(formatReadingTimestamp({unexpected: 'object'})).toBe('Not available');
  expect(formatReadingTimestamp(null)).toBe('Not available');
});

test('MQ sensor parameters remain uncalibrated scientific responses', () => {
  expect(SENSOR_PARAMETERS.mq7.name).toContain('CO-related');
  expect(SENSOR_PARAMETERS.mq7.name).not.toMatch(/ppm/i);
  expect(SENSOR_PARAMETERS.mq7.unit).toContain('uncalibrated');
  expect(SENSOR_PARAMETERS.mq9.name).toContain('combustible-gas-related');
  expect(SENSOR_PARAMETERS.mq9.name).not.toMatch(/methane/i);
  expect(SENSOR_PARAMETERS.mq7Voltage.field).toBe('mq7Voltage');
  expect(SENSOR_PARAMETERS.mq9Voltage.field).toBe('mq9Voltage');
});

test('missing sensors and empty ranges produce no fabricated readings', () => {
  const noReadings = buildHistoryView([{
    module: { id: 'm1', name: 'Unmeasured' },
    history: { backfillComplete: true, metrics: {}, buckets: [] }
  }], 'humidity', range);
  expect(noReadings.hasData).toBe(false);
  expect(noReadings.stats).toBeNull();
  expect(noReadings.chartData.every(point => point.series0 === null)).toBe(true);

  const pm = buildHistoryView([], 'pm25', range);
  expect(pm.hasData).toBe(false);
  expect(pm.series).toEqual([]);
  expect(formatReadingTimestamp(null)).toBe('Not available');
});

test('all installed sensor metrics map to numeric chronological chart points', () => {
  const cases=[
    ['temperature','temperature',22.4],
    ['humidity','humidity',61.2],
    ['mq7','mq7Raw',1430],
    ['mq7Voltage','mq7Voltage',0.578],
    ['mq9','mq9Raw',1760],
    ['mq9Voltage','mq9Voltage',0.692]
  ];

  for(const [parameter,field,value] of cases){
    const timestamp='2025-01-01T01:00:00.000Z';
    const view=buildHistoryView([{
      module:{id:'module-1',name:'Test module',deviceId:'SMARTAIR-001'},
      history:{
        backfillComplete:true,
        metrics:{
          [field]:{
            count:1,sum:value,min:value,max:value,average:value,
            latestValue:value,latestTimestamp:timestamp
          }
        },
        buckets:[{
          bucketStart:timestamp,
          metrics:{[field]:{average:value}}
        }]
      },
      readings:[{id:'reading-1',timestamp,[field]:value}]
    }],parameter,range,{useRawReadings:true});

    expect(view.hasData).toBe(true);
    expect(view.chartData.map(point=>point.timestampMs)).toEqual([
      Date.parse(timestamp)
    ]);
    expect(view.series[0].data).toEqual([{
      timestampMs:Date.parse(timestamp),
      timestamp,
      readingId:'reading-1',
      value
    }]);
    expect(view.stats.latest).toBe(value);
  }
});

test('raw charts retain actual timestamps and break lines across missing-data gaps', () => {
  const timestamps = [
    '2025-01-01T00:00:00.000Z',
    '2025-01-01T00:00:10.000Z',
    '2025-01-01T02:00:00.000Z',
    '2025-01-01T02:00:10.000Z'
  ];
  const readings = [
    { id:'reading-4',timestamp:timestamps[3],temperature:25 },
    { id:'reading-3',timestamp:timestamps[2],temperature:null },
    { id:'reading-2',timestamp:timestamps[1],temperature:21 },
    { id:'reading-1',timestamp:timestamps[0],temperature:20 }
  ];
  const view = buildHistoryView([{
    module:{id:'module-1',name:'Test module'},
    history:{
      backfillComplete:true,
      metrics:{
        temperature:{
            count:3,sum:66,min:20,max:25,average:22,
            latestValue:25,latestTimestamp:timestamps[3]
        }
      },
      buckets:[]
    },
    readings
  }], 'temperature', range, {useRawReadings:true});

  expect(view.chartData.map(point=>point.timestampMs)).toEqual(timestamps.map(Date.parse));
  expect(view.series[0].data).toEqual([
    {timestampMs:Date.parse(timestamps[0]),timestamp:timestamps[0],readingId:'reading-1',value:20},
    {timestampMs:Date.parse(timestamps[1]),timestamp:timestamps[1],readingId:'reading-2',value:21},
    {
      timestampMs:Date.parse(timestamps[1])+(Date.parse(timestamps[2])-Date.parse(timestamps[1]))/2,
      value:null
    },
    {timestampMs:Date.parse(timestamps[2]),timestamp:timestamps[2],readingId:'reading-3',value:null},
    {timestampMs:Date.parse(timestamps[3]),timestamp:timestamps[3],readingId:'reading-4',value:25}
  ]);
  expect(view.stats).toMatchObject({minimum:20,maximum:25,average:22,latest:25,count:3});
  expect(view.hasData).toBe(true);
});

test('raw charts keep module readings on separate timestamped series', () => {
  const firstTimestamp='2025-01-01T00:00:00.000Z';
  const secondTimestamp='2025-01-01T00:00:20.000Z';
  const view=buildHistoryView([
    {
      module:{id:'m1',name:'Module one'},
      history:{backfillComplete:true,metrics:{humidity:{
        count:1,sum:50,min:50,max:50,average:50,latestValue:50,latestTimestamp:firstTimestamp
      }},buckets:[]},
      readings:[{id:'r1',timestamp:firstTimestamp,humidity:50}]
    },
    {
      module:{id:'m2',name:'Module two'},
      history:{backfillComplete:true,metrics:{humidity:{
        count:1,sum:60,min:60,max:60,average:60,latestValue:60,latestTimestamp:secondTimestamp
      }},buckets:[]},
      readings:[{id:'r2',timestamp:secondTimestamp,humidity:60}]
    }
  ],'humidity',range,{useRawReadings:true});

  expect(view.chartData.map(point=>point.timestampMs)).toEqual([
    Date.parse(firstTimestamp),Date.parse(secondTimestamp)
  ]);
  expect(view.series.map(series=>series.data[0].value)).toEqual([50,60]);
  expect(view.stats).toMatchObject({minimum:50,maximum:60,average:55,count:2});
});

test('time axis labels format timestamps at readable range-specific resolutions', () => {
  const timestamp=Date.parse('2025-01-01T10:15:00.000Z');
  expect(formatHistoryAxisTick(timestamp,range)).not.toMatch(/invalid|nan/i);
  expect(formatHistoryAxisTick(timestamp,{
    startAt:'2025-01-01T00:00:00.000Z',
    endAt:'2025-01-10T00:00:00.000Z'
  })).not.toMatch(/invalid|nan/i);
});
