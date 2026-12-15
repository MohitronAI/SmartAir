import { fireEvent, render, screen, within } from '@testing-library/react';
jest.mock('./services/firebase', () => ({ firebaseConfigured: false, auth: null }));
jest.mock('recharts', () => {
  const React = require('react');
  const EmptyChartPart = () => null;
  return {
    ResponsiveContainer: ({ children }) => React.createElement('div', null, children),
    LineChart: ({ children }) => React.createElement('div', null, children),
    Line: ({ data, dataKey, dot, activeDot, stroke, strokeWidth, connectNulls }) => React.createElement('span', {
      'data-testid': `chart-line-${dataKey}`,
      'data-point-count': Array.isArray(data) ? data.length : '',
      'data-chart-data-key': dataKey,
      'data-dot-radius': dot?.r,
      'data-dot-fill': dot?.fill,
      'data-dot-stroke': dot?.stroke,
      'data-active-dot-radius': activeDot?.r,
      'data-active-dot-fill': activeDot?.fill,
      'data-stroke': stroke,
      'data-stroke-width': strokeWidth,
      'data-connect-nulls': String(connectNulls)
    }),
    XAxis: ({ dataKey, type, scale }) => React.createElement('span', {
      'data-testid': 'chart-x-axis',
      'data-axis-key': dataKey,
      'data-axis-type': type || '',
      'data-axis-scale': scale || ''
    }),
    YAxis: EmptyChartPart,
    CartesianGrid: EmptyChartPart,
    Tooltip: EmptyChartPart,
    Legend: EmptyChartPart
  };
});
import App, { AuthPage, buildReportPdfData, getNewReadingModuleIds, readingDisplayLabel, ReportMarkdown, sortReportsNewestFirst, stripMarkdownForPdf, SensorHealthPanel, TrendChart } from './App';
import { AuthProvider } from './context/AuthContext';

beforeEach(() => {
  localStorage.clear();
});

test('renders the Firebase-only dashboard without sample records', () => {
  render(<App />);
  expect(screen.getByText('System overview')).toBeInTheDocument();
  expect(screen.getByText('Firebase Error')).toBeInTheDocument();
  expect(screen.queryByText('DEMO MODE')).not.toBeInTheDocument();
  expect(screen.queryByText('Office Monitoring Device')).not.toBeInTheDocument();
});

test('opens and closes the add module modal', () => {
  render(<App />);
  fireEvent.click(screen.getByText('Modules'));
  fireEvent.click(screen.getByRole('button', { name: /add module/i }));
  expect(screen.getByRole('dialog', { name: /register module/i })).toBeInTheDocument();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: /register module/i })).not.toBeInTheDocument();
});

test('opens and closes the add location modal', () => {
  render(<App />);
  fireEvent.click(screen.getByRole('link', { name: 'Locations' }));
  fireEvent.click(screen.getByRole('button', { name: /add location/i }));
  const dialog=screen.getByRole('dialog', { name: /add location/i });
  expect(dialog).toBeVisible();
  expect(dialog).not.toHaveClass('modal');
  expect(dialog).toHaveClass('smartair-modal');
  fireEvent.click(screen.getByRole('button', { name: /close/i }));
  expect(screen.queryByRole('dialog', { name: /add location/i })).not.toBeInTheDocument();
});

test('location creation fails clearly instead of falling back to local storage', async () => {
  render(<App />);
  fireEvent.click(screen.getByRole('link', { name: 'Locations' }));
  fireEvent.click(screen.getByRole('button', { name: /add location/i }));
  const dialog=screen.getByRole('dialog', { name: /add location/i });
  expect(dialog).toBeVisible();
  fireEvent.change(screen.getByLabelText('Location name'), { target: { value: 'Location A' } });
  fireEvent.click(screen.getByRole('button', { name: /create location/i }));
  const openDialog=screen.getByRole('dialog', { name: /add location/i });
  expect(await within(openDialog).findByRole('alert')).toHaveTextContent(/you must be signed in to save a location to firestore/i);
  expect(openDialog).toBeInTheDocument();
  expect(localStorage.getItem('smartair_locations')).toBeNull();
});

test('location modal locks page scrolling and closes from the backdrop', () => {
  render(<App />);
  fireEvent.click(screen.getByRole('link', { name: 'Locations' }));
  fireEvent.click(screen.getByRole('button', { name: /add location/i }));
  expect(document.body.style.overflow).toBe('hidden');
  fireEvent.mouseDown(screen.getByRole('presentation'));
  expect(screen.queryByRole('dialog', { name: /add location/i })).not.toBeInTheDocument();
  expect(document.body.style.overflow).toBe('');
});

test('reports page shows only saved Firestore reports and explains when unavailable', () => {
  render(<App />);
  fireEvent.click(screen.getByText('AI Reports'));
  expect(screen.getByRole('heading', { name: 'AI Reports', level: 2 })).toBeInTheDocument();
  expect(screen.getByText('Firebase is not configured. Reports cannot be loaded.')).toBeInTheDocument();
  expect(screen.queryByText(/demo report/i)).not.toBeInTheDocument();
});

test('analytics uses the selected parameter and custom range validation', () => {
  render(<App />);
  fireEvent.click(screen.getByText('Analytics'));
  fireEvent.change(screen.getByLabelText('Analytics parameter'),{target:{value:'humidity'}});
  expect(screen.getByText('Humidity trend')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Analytics date range'),{target:{value:'custom'}});
  expect(screen.getByText('Choose a custom date range')).toBeInTheDocument();
});

test('chart markers stay visible for one reading and use each series color', () => {
  const series=[
    {key:'series0',name:'Humidity (SMARTAIR-001)',color:'#3975cf'},
    {key:'series1',name:'Humidity (SMARTAIR-002)',color:'#ef8c52'}
  ];
  const {rerender}=render(
    <TrendChart
      data={[{time:'10 AM',series0:61.5,series1:null}]}
      series={series}
      unit="%"
    />
  );
  const singlePoint=screen.getByTestId('chart-line-series0');
  expect(singlePoint).toHaveAttribute('data-dot-radius','4');
  expect(singlePoint).toHaveAttribute('data-dot-fill','#3975cf');
  expect(singlePoint).toHaveAttribute('data-dot-stroke','#3975cf');
  expect(singlePoint).toHaveAttribute('data-active-dot-radius','6');
  fireEvent.mouseLeave(singlePoint);
  expect(singlePoint).toHaveAttribute('data-dot-radius','4');

  rerender(
    <TrendChart
      data={[
        {time:'10 AM',series0:61.5,series1:55.2},
        {time:'11 AM',series0:62.1,series1:56.4}
      ]}
      series={series}
      unit="%"
    />
  );
  const firstSeries=screen.getByTestId('chart-line-series0');
  const secondSeries=screen.getByTestId('chart-line-series1');
  expect(firstSeries).toHaveAttribute('data-dot-radius','4');
  expect(firstSeries).toHaveAttribute('data-active-dot-radius','6');
  expect(firstSeries).toHaveAttribute('data-stroke','#3975cf');
  expect(firstSeries).toHaveAttribute('data-stroke-width','2.5');
  expect(firstSeries).toHaveAttribute('data-connect-nulls','false');
  expect(secondSeries).toHaveAttribute('data-dot-fill','#ef8c52');
  expect(secondSeries).toHaveAttribute('data-dot-stroke','#ef8c52');
});

test('fresh-reading indicator ignores initial load and unchanged readings', () => {
  expect(getNewReadingModuleIds({}, {
    'module-1': { id: 'reading-1', timestamp: '2026-12-14T18:00:00.000Z' }
  })).toEqual([]);
  expect(getNewReadingModuleIds({
    'module-1': { id: 'reading-1', timestamp: '2026-12-14T18:00:00.000Z' }
  }, {
    'module-1': { id: 'reading-1', timestamp: '2026-12-14T18:00:00.000Z' }
  })).toEqual([]);
});

test('saved report history sorts newest first and preserves older entries', () => {
  const reports=sortReportsNewestFirst([
    {id:'old',createdAt:'2026-12-13T10:00:00.000Z'},
    {id:'new',createdAt:{_seconds:Date.parse('2026-12-14T10:00:00.000Z')/1000,_nanoseconds:0}},
    {id:'missing',createdAt:null}
  ]);
  expect(reports.map(report=>report.id)).toEqual(['new','old','missing']);
});

test('report Markdown renders headings, bold text, lists and tables safely', () => {
  render(<ReportMarkdown content={'## Executive summary\n\n**Temperature is within this series.**\n\n- Item one\n- Item two\n\n| Sensor | Value |\n|---|---|\n| Temperature | 25 °C |\n\n<script>window.__smartairUnsafe=true</script><img src=x onerror="window.__smartairUnsafe=true">'} />);
  expect(screen.getByRole('heading',{name:'Executive summary'})).toBeInTheDocument();
  expect(screen.getByText('Temperature is within this series.')).toBeInTheDocument();
  expect(screen.getByText('Item one')).toBeInTheDocument();
  expect(screen.getByRole('table')).toBeInTheDocument();
  expect(document.querySelector('script')).not.toBeInTheDocument();
  expect(document.querySelector('[onerror]')).not.toBeInTheDocument();
  expect(window.__smartairUnsafe).toBeUndefined();
});

test('PDF report data includes title, period, measurement summary and scientific disclaimer', () => {
  const data=buildReportPdfData({
    title:'SmartAir Office report',
    period:{startAt:'2026-12-14T00:00:00.000Z',endAt:'2026-12-15T00:00:00.000Z'},
    content:'## Executive summary\n\nMeasured temperatures were stable.',
    measured:{
      measured:{temperature:{count:2,minimum:24,maximum:26,average:25}},
      dataQuality:{readingCount:2,moduleCount:1,missingTimestampCount:0}
    }
  });
  expect(data.title).toBe('SmartAir Office report');
  expect(data.period.endAt).toContain('2026-12-15');
  expect(data.measurementSummary[1]).toEqual(['Temperature',2,24,26,25,'°C']);
  expect(data.content).not.toMatch(/#/);
  expect(data.disclaimer).toMatch(/uncalibrated/i);
  expect(data.disclaimer).toMatch(/stable voltage/i);
});

test('PDF Markdown conversion removes syntax while preserving scientific text', () => {
  const plain=stripMarkdownForPdf('## Executive summary\n\n**MQ readings are uncalibrated.**\n\n1. Review ventilation');
  expect(plain).not.toMatch(/#/);
  expect(plain).not.toMatch(/\*\*/);
  expect(plain).toContain('MQ readings are uncalibrated.');
  expect(plain).toContain('Review ventilation');
});

test('fresh-reading indicator triggers only when reading ID or timestamp changes', () => {
  expect(getNewReadingModuleIds({
    'module-1': { id: 'reading-1', timestamp: '2026-12-14T18:00:00.000Z' }
  }, {
    'module-1': { id: 'reading-2', timestamp: '2026-12-14T18:02:00.000Z' }
  })).toEqual(['module-1']);
});

test('stale device readings are labelled historical rather than current', () => {
  expect(readingDisplayLabel('offline','Temperature')).toBe('Historical Temperature');
  expect(readingDisplayLabel('disabled','MQ-7 raw reading')).toBe('Historical MQ-7 raw reading');
  expect(readingDisplayLabel('online','Humidity')).toBe('Humidity');
});

test('sensor health panel distinguishes diagnostics, stabilization, and calibration', () => {
  render(<SensorHealthPanel diagnostics={{
    health: {
      temperature: 'healthy',
      humidity: 'warning',
      mq7: 'warning',
      mq9: 'unknown',
      ads1115: 'fault'
    },
    faults: {
      temperature: 'none',
      humidity: 'invalid_reading',
      mq7: 'possible_disconnected',
      mq9: 'none',
      ads1115: 'adc_unavailable'
    },
    stabilization: { mq7: 'stabilizing', mq9: 'unknown' },
    calibration: {
      mq7: { status: 'required' },
      mq9: { status: 'required' }
    }
  }}/>);

  expect(screen.getByText('DHT22 temperature')).toBeInTheDocument();
  expect(screen.getByText('Possible disconnected sensor')).toBeInTheDocument();
  expect(screen.getByText('ADS1115 unavailable')).toBeInTheDocument();
  expect(screen.getByText('Stabilizing · Calibration required')).toBeInTheDocument();
  expect(screen.getAllByText('Warning')).toHaveLength(2);
  expect(screen.getByText('Fault')).toBeInTheDocument();
});

test('detailed charts use each module raw points on a numeric time axis', () => {
  const timestamp='2025-01-01T00:00:00.000Z';
  render(
    <TrendChart
      data={[{timestampMs:Date.parse(timestamp)}]}
      timeRange={{startAt:timestamp,endAt:'2025-01-02T00:00:00.000Z'}}
      series={[{
        key:'series0',
        name:'Temperature (SMARTAIR-001)',
        color:'#3975cf',
        data:[{timestampMs:Date.parse(timestamp),timestamp,value:22.4}]
      }]}
    />
  );
  expect(screen.getByTestId('chart-line-value')).toHaveAttribute('data-point-count','1');
  expect(screen.getByTestId('chart-line-value')).toHaveAttribute('data-chart-data-key','value');
  expect(screen.getByTestId('chart-x-axis')).toHaveAttribute('data-axis-key','timestampMs');
  expect(screen.getByTestId('chart-x-axis')).toHaveAttribute('data-axis-type','number');
  expect(screen.getByTestId('chart-x-axis')).toHaveAttribute('data-axis-scale','time');
});

test('Firebase configuration errors are visible and never switch to sample records', async () => {
  render(<App />);
  expect(screen.getByText('Firebase Error')).toBeInTheDocument();
  expect(screen.getAllByText(/Firebase is not configured/i).length).toBeGreaterThan(0);
  expect(screen.queryByText('Office Monitoring Device')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Data source')).not.toBeInTheDocument();
});

test('live monitoring displays an empty state without registered modules', () => {
  render(<App />);
  fireEvent.click(screen.getByRole('link', { name: 'Live Monitoring' }));
  expect(screen.getByText('Live readings unavailable')).toBeInTheDocument();
  expect(screen.queryByText('29.4 °C')).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/DEMO MODE/i)).not.toBeInTheDocument();
});

test('alerts page does not display simulated alerts or rules', () => {
  render(<App />);
  fireEvent.click(screen.getByText('Alerts'));
  expect(screen.getByText('Firebase is not configured. Alerts and rules cannot be loaded.')).toBeInTheDocument();
  expect(screen.queryByText(/PM2\.5 above 35/)).not.toBeInTheDocument();
});

test('settings page reports unavailable Firebase preferences instead of local fallback data', () => {
  render(<App />);
  fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
  expect(screen.getByText('Firebase profile')).toBeInTheDocument();
  expect(screen.getByText('Firebase is not configured. Preferences cannot be loaded.')).toBeInTheDocument();
});

test('login password visibility toggles without submitting the form', () => {
  render(<AuthProvider><AuthPage/></AuthProvider>);
  const password=screen.getByLabelText('Password');
  expect(password).toHaveAttribute('type','password');
  fireEvent.change(password,{target:{value:'not-a-real-password'}});
  fireEvent.click(screen.getByRole('button',{name:'Show password'}));
  expect(password).toHaveAttribute('type','text');
  expect(screen.getByRole('button',{name:'Hide password'})).toHaveAttribute('type','button');
  fireEvent.click(screen.getByRole('button',{name:'Hide password'}));
  expect(password).toHaveAttribute('type','password');
  expect(screen.getByRole('heading',{name:'Sign in'})).toBeInTheDocument();
});

test('registration password visibility toggles and starts hidden', () => {
  render(<AuthProvider><AuthPage/></AuthProvider>);
  fireEvent.click(screen.getByRole('button',{name:'Create account'}));
  expect(screen.getByRole('heading',{name:'Create account'})).toBeInTheDocument();
  const password=screen.getByLabelText('Password');
  expect(password).toHaveAttribute('type','password');
  fireEvent.click(screen.getByRole('button',{name:'Show password'}));
  expect(password).toHaveAttribute('type','text');
  fireEvent.click(screen.getByRole('button',{name:'Back to sign in'}));
  expect(screen.getByLabelText('Password')).toHaveAttribute('type','password');
});
