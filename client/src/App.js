import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity, AlertTriangle, BarChart3, Bell, ChevronDown, Cpu, FileText, Gauge, LayoutDashboard,
  MapPin, Menu, Moon, Plus, RefreshCw, Search, Settings as SettingsIcon, Sun, Thermometer, Droplets, Wind, X, Eye, EyeOff
} from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { AuthProvider, useAuth } from './context/AuthContext';
import { DataProvider, useData } from './context/DataContext';
import DeviceProvisioning from './components/DeviceProvisioning';
import { LATEST_READING_POLL_INTERVAL_MS, useLatestReadingPolling, usePollingTask } from './hooks/useLatestReadingPolling';
import { useFirestoreUsagePolicy } from './hooks/useFirestoreUsagePolicy';
import './Alerts.css';
import {
  acknowledgeAlert,
  archiveAlertRule,
  createAlertRule,
  getAlertSummary,
  getFirestoreUsageEstimate,
  getModuleHistory,
  getModuleReadings,
  getModuleReadingsInRange,
  getReports,
  generateReport,
  listAlerts,
  listAlertRules,
  markAlertRead,
  resolveAlert,
  updateAlertRule
} from './services/backendApi';
import {
  saveUserPreferences,
  subscribeUserPreferences,
  subscribeUserReports
} from './services/firestoreService';
import {
  buildHistoryView,
  filterModules,
  formatHistoryAxisTick,
  formatReadingTimestamp,
  getHistoryRange,
  SENSOR_PARAMETERS
} from './services/readingAnalytics';
import { formatLastSeen } from './services/deviceStatus';
const navItems = [
  ['Dashboard', '/', LayoutDashboard],
  ['Modules', '/modules', Cpu],
  ['Locations', '/locations', MapPin],
  ['Live Monitoring', '/live', Activity],
  ['Analytics', '/analytics', BarChart3],
  ['AI Reports', '/reports', FileText],
  ['Alerts', '/alerts', AlertTriangle],
  ['Settings', '/settings', SettingsIcon]
];
const AlertNotificationContext = createContext(() => {});
const SERVER_USAGE_ESTIMATE_REFRESH_INTERVAL_MS = 5 * 60_000;

function Modal({ open, onClose, title, subtitle, children, className = '', footer }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = event => {
      if (event.key === 'Escape') onClose();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      className="smartair-modal-backdrop"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={`smartair-modal ${className}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="smartair-modal-header">
          <div><h3>{title}</h3>{subtitle && <p>{subtitle}</p>}</div>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </div>
        {children}
        {footer && <div className="smartair-modal-footer">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

function Shell({ children }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [dark, setDark] = useState(() => localStorage.getItem('smartair_theme') === 'dark');
  const [profileOpen, setProfileOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const {error,loading,statusConfigError}=useData();
  const {user,logout,firebaseConfigured}=useAuth();
  const [unreadAlertCount,setUnreadAlertCount]=useState(null);
  const title = navItems.find(([, path]) => path === location.pathname)?.[0] || 'SmartAir';
  const setTheme = value => { setDark(value); localStorage.setItem('smartair_theme', value ? 'dark' : 'light'); };
  useEffect(() => { const sync=e=>setDark(e.detail==='dark');window.addEventListener('smartair-theme-change',sync);return()=>window.removeEventListener('smartair-theme-change',sync)},[]);
  usePollingTask(async({signal,isActive})=>{
    if(!firebaseConfigured||!user){if(isActive())setUnreadAlertCount(null);return}
    try{
      const summary=await getAlertSummary(user,{signal});
      if(isActive())setUnreadAlertCount(summary.unread);
    }catch(error){
      if(error?.name!=='AbortError'&&isActive()){
        setUnreadAlertCount(null);
        console.error('Unable to refresh alert notification count.',error);
      }
    }
  },`${firebaseConfigured}:${user?.uid||''}:${location.pathname}`,{
    enabled:Boolean(firebaseConfigured&&user&&location.pathname!=='/alerts'),
    intervalMs:60_000
  });
  return (
    <div className={dark ? 'app dark' : 'app'}>
      <aside className={sidebarOpen ? 'sidebar open' : 'sidebar'}>
        <div className="brand"><div className="brand-mark"><Wind size={21} /></div><span>Smart<span>Air</span></span></div>
        <nav>
          {navItems.map(([label, path, Icon]) => (
            <NavLink key={path} to={path} className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'} onClick={() => setSidebarOpen(false)}>
              <Icon size={19} /><span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className={`firebase-status ${error?'error':'connected'}`}>
          <div className="firebase-status-title"><span /><strong>{error?'Firebase Error':loading?'Connecting to Firebase…':'Firebase Connected'}</strong></div>
          <small>{error?'Firestore data unavailable':'Firestore · signed-in account'}</small>
          {loading&&<small>Loading your records…</small>}
          {error&&<small className="firebase-status-error">Connection error</small>}
        </div>
      </aside>
      {sidebarOpen && <button className="sidebar-backdrop" aria-label="Close menu" onClick={() => setSidebarOpen(false)} />}
      <div className="main-shell">
        <header className="topbar">
          <button className="icon-button menu-button" onClick={() => setSidebarOpen(true)}><Menu size={20} /></button>
          <div className="page-title"><h1>{title}</h1><span>Environmental monitoring</span></div>
          <div className="top-actions">
            <div className="search-box"><Search size={17} /><input placeholder="Search modules..." /></div>
            <button className="icon-button" aria-label="Toggle theme" onClick={() => setTheme(!dark)}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button>
            <button className="icon-button notification" aria-label={unreadAlertCount==null?'Alerts':`Alerts, ${unreadAlertCount} unread`} onClick={() => navigate('/alerts')}><Bell size={18} />{unreadAlertCount>0&&<span className="notification-count">{unreadAlertCount>99?'99+':unreadAlertCount}</span>}</button>
            <div className="profile-wrap"><button className="profile" onClick={() => setProfileOpen(!profileOpen)}><div className="avatar">{user?.email?.slice(0,2).toUpperCase()||'U'}</div><div><strong>{user?.displayName||user?.email||'Signed-in user'}</strong><small>Firebase account</small></div><ChevronDown size={14} /></button>{profileOpen && <div className="profile-menu"><button onClick={() => { setProfileOpen(false); navigate('/settings'); }}>Profile & settings</button>{user&&<button onClick={async()=>{setProfileOpen(false);await logout()}}>Sign out</button>}</div>}</div>
          </div>
        </header>
        <main>{error&&<div className="firebase-error" role="alert"><strong>Firebase data unavailable</strong><span>{error}</span></div>}{statusConfigError&&<div className="history-notice" role="status">{statusConfigError}</div>}<AlertNotificationContext.Provider value={setUnreadAlertCount}>{children}</AlertNotificationContext.Provider></main>
      </div>
    </div>
  );
}

function StatusBadge({ status }) {
  const displayStatus=status==='never_connected'?'never':status;
  const labels={warning:'Warning',offline:'Offline',never:'Never connected',disabled:'Disabled',online:'Online'};
  return <span className={`status-badge ${displayStatus}`}><i />{labels[displayStatus]||displayStatus}</span>;
}

export function readingDisplayLabel(status,label) {
  return status==='online'?label:`Historical ${label}`;
}

function MetricCard({ icon: Icon, label, value, unit, tone, detail }) {
  return <div className="metric-card"><div className={`metric-icon ${tone}`}><Icon size={20} /></div><div><span>{label}</span><strong>{value ?? 'Unavailable'}{value != null && unit && <small>{unit}</small>}</strong>{detail && <em>{detail}</em>}</div></div>;
}

function diagnosticLabel(value) {
  if (value === 'healthy') return 'Healthy';
  if (value === 'warning') return 'Warning';
  if (value === 'fault') return 'Fault';
  return 'Unknown';
}

function faultLabel(value) {
  const labels = {
    sensor_unavailable: 'Sensor unavailable',
    adc_unavailable: 'ADS1115 unavailable',
    invalid_reading: 'Invalid reading',
    possible_disconnected: 'Possible disconnected sensor',
    possible_stuck: 'Possible stuck reading'
  };
  return labels[value] || '';
}

function calibrationLabel(calibration) {
  if (calibration?.status === 'calibrated') {
    return `Calibrated${calibration.calibratedAt ? ` · ${formatReadingTimestamp(calibration.calibratedAt)}` : ''}`;
  }
  return calibration?.status === 'required' ? 'Calibration required' : 'Unknown';
}

function stabilizationLabel(status) {
  if (status === 'stabilizing') return 'Stabilizing';
  if (status === 'ready') return 'Warm-up complete';
  return 'Unknown';
}

export function SensorHealthPanel({ diagnostics, compact = false }) {
  const health = diagnostics?.health || {};
  const faults = diagnostics?.faults || {};
  const stabilization = diagnostics?.stabilization || {};
  const calibration = diagnostics?.calibration || {};
  const sensors = [
    { key: 'temperature', name: 'DHT22 temperature' },
    { key: 'humidity', name: 'DHT22 humidity' },
    { key: 'mq7', name: 'MQ-7 CO-related response' },
    { key: 'mq9', name: 'MQ-9 combustible-gas-related response' },
    { key: 'ads1115', name: 'ADS1115' }
  ];

  return <section className={`sensor-health-panel${compact ? ' compact' : ''}`} aria-label="Sensor health">
    {sensors.map(sensor => {
      const status = health[sensor.key] || 'unknown';
      const detail = sensor.key === 'mq7' || sensor.key === 'mq9'
        ? `${stabilizationLabel(stabilization[sensor.key])} · ${calibrationLabel(calibration[sensor.key])}`
        : '';
      return <div className="sensor-health-row" key={sensor.key}>
        <strong>{sensor.name}</strong>
        <span className={`sensor-health-badge ${status}`}>{diagnosticLabel(status)}</span>
        {!compact && faultLabel(faults[sensor.key]) && <small>{faultLabel(faults[sensor.key])}</small>}
        {detail && <small>{detail}</small>}
      </div>;
    })}
  </section>;
}

export function getNewReadingModuleIds(previousReadings, latestReadings) {
  const freshIds = [];
  for (const [moduleId, reading] of Object.entries(latestReadings || {})) {
    const previous = previousReadings?.[moduleId];
    if (!previous) continue;
    const previousKey = `${previous.id || ''}|${previous.timestamp || ''}`;
    const latestKey = `${reading?.id || ''}|${reading?.timestamp || ''}`;
    if (latestKey !== '|' && latestKey !== previousKey) freshIds.push(moduleId);
  }
  return freshIds;
}

export function TrendChart({ data = [], compact = false, parameter, parameterName, unit, series, timeRange }) {
  const isTimeSeries = Boolean(series?.some(item => Array.isArray(item.data)));
  const lines = series?.length
    ? series.map(item => (
      <Line
        key={item.key}
        data={isTimeSeries ? item.data : undefined}
        type="monotone"
        name={item.name}
        stroke={item.color}
        strokeWidth={2.5}
        dot={{r:4,fill:item.color,stroke:item.color}}
        activeDot={{r:6,fill:item.color,stroke:item.color}}
        dataKey={isTimeSeries ? 'value' : item.key}
        connectNulls={false}
      />
    ))
    : <Line
      type="monotone"
      dataKey={parameter || 'temperature'}
      name={parameterName || 'Temperature'}
      stroke="#3975cf"
      strokeWidth={2.5}
      dot={{r:4,fill:'#3975cf',stroke:'#3975cf'}}
      activeDot={{r:6,fill:'#3975cf',stroke:'#3975cf'}}
      connectNulls={false}
    />;
  return <div className={compact ? 'chart-wrap compact' : 'chart-wrap'}><ResponsiveContainer width="100%" height="100%">
    <LineChart data={data} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
      <CartesianGrid strokeDasharray="3 3" vertical={false} />
      {isTimeSeries
        ? <XAxis dataKey="timestampMs" type="number" scale="time"
          domain={timeRange ? [new Date(timeRange.startAt).getTime(), new Date(timeRange.endAt).getTime()] : ['dataMin', 'dataMax']}
          tickFormatter={value => formatHistoryAxisTick(value, timeRange)}
          interval="preserveStartEnd" minTickGap={28} tickLine={false} axisLine={false} fontSize={12} />
        : <XAxis dataKey="time" tickLine={false} axisLine={false} fontSize={12} />}
      <YAxis tickLine={false} axisLine={false} fontSize={12} label={unit ? { value: unit, angle: -90, position: 'insideLeft' } : undefined} />
      <Tooltip
        labelFormatter={value => isTimeSeries ? formatReadingTimestamp(value) : value}
        contentStyle={{ borderRadius: 10, border: '1px solid #e5e7eb', boxShadow: '0 8px 24px rgba(15,23,42,.08)' }}
      />
      <Legend />
      {lines}
    </LineChart>
  </ResponsiveContainer></div>;
}

function Dashboard() {
  const {modules,locations,loading,error}=useData();
  const {user}=useAuth();
  const [serverUsageEstimate,setServerUsageEstimate]=useState(null);
  usePollingTask(async({signal,isActive})=>{
    try{
      const estimate=await getFirestoreUsageEstimate(user,{signal});
      if(isActive())setServerUsageEstimate(estimate);
    }catch(error){
      if(error?.name!=='AbortError'&&isActive())console.error('Unable to refresh the application-side Firestore usage estimate.',error);
    }
  },user?.uid||'',{
    enabled:Boolean(user?.uid),
    intervalMs:SERVER_USAGE_ESTIMATE_REFRESH_INTERVAL_MS
  });
  const usagePolicy=useFirestoreUsagePolicy(serverUsageEstimate);
  const [scope, setScope] = useState('all');
  const [latestReadings,setLatestReadings]=useState({});
  const [latestErrors,setLatestErrors]=useState([]);
  const [latestLoading,setLatestLoading]=useState(false);
  const [freshModuleIds,setFreshModuleIds]=useState(()=>new Set());
  const previousLatestReadings=useRef({});
  const freshReadingTimer=useRef(null);
  const [history,setHistory]=useState({entries:[],range:null,error:'',backfillComplete:true});
  const [historyLoading,setHistoryLoading]=useState(false);
  const moduleIds=modules.map(module=>module.id).join('|');
  const selectedModules=scope==='all'?modules:modules.filter(module=>module.id===scope);
  const selectedIds=selectedModules.map(module=>module.id).join('|');
  const automaticHistoryRefreshEnabled=Boolean(
    serverUsageEstimate
    && usagePolicy.automaticHistoryRefreshIntervalMs!==null
    && user?.uid
    && !loading
    && selectedIds
  );

  const refreshLatest=useLatestReadingPolling(async ({ signal, isActive, firstLoad, manual }) => {
    if (!user?.uid || loading || !moduleIds) {
      if (isActive()) {
        setLatestReadings({});
        setLatestErrors([]);
        setLatestLoading(Boolean(user?.uid && loading));
      }
      return;
    }
    if (firstLoad||manual) setLatestLoading(true);
    const results = await Promise.all(moduleIds.split('|').map(async moduleId => {
      try {
        const readings = await getModuleReadings(moduleId, user, 1, { signal });
        return { moduleId, reading: readings[0] || null, error: '' };
      } catch (error) {
        return { moduleId, reading: null, error: error.message };
      }
    }));
    if (isActive()) {
      setLatestReadings(Object.fromEntries(results.filter(item => item.reading).map(item => [item.moduleId, item.reading])));
      setLatestErrors(results.filter(item => item.error).map(item => item.error));
      setLatestLoading(false);
    }
  }, `${user?.uid || ''}:${loading}:${moduleIds}`, Boolean(user?.uid && !loading && moduleIds));

  useEffect(() => {
    const previousReadings = previousLatestReadings.current;
    const freshIds = getNewReadingModuleIds(previousReadings, latestReadings);
    previousLatestReadings.current = latestReadings;
    if (!freshIds.length) return undefined;
    setFreshModuleIds(new Set(freshIds));
    if (freshReadingTimer.current) window.clearTimeout(freshReadingTimer.current);
    freshReadingTimer.current = window.setTimeout(() => setFreshModuleIds(new Set()), 3000);
    return undefined;
  }, [latestReadings]);

  useEffect(() => () => {
    if (freshReadingTimer.current) window.clearTimeout(freshReadingTimer.current);
  }, []);

  const refreshHistory=usePollingTask(async({signal,isActive,firstLoad,manual})=>{
    if(!user?.uid||loading||!selectedIds){
      if(isActive()){
        setHistory({entries:[],range:null,error:'',backfillComplete:true});
        setHistoryLoading(false);
      }
      return;
    }
    const end=new Date();
    const range=getHistoryRange('24h','','',end);
    if(firstLoad||manual)setHistoryLoading(true);
    const results=await Promise.all(selectedIds.split('|').map(async moduleId=>{
      try{
        const [history,readings]=await Promise.all([
          getModuleHistory(moduleId,user,range,{signal}),
          getModuleReadingsInRange(moduleId,user,{...range,signal})
        ]);
        return {moduleId,history,readings};
      }catch(error){
        return {moduleId,error:error.message};
      }
    }));
    if(!isActive())return;
    const entries=results.filter(item=>item.history);
    const failures=results.filter(item=>item.error);
    setHistory({
      entries,
      range,
      error:failures.length?`${failures.length} module history request(s) failed: ${failures.map(item=>item.error).join('; ')}`:'',
      backfillComplete:entries.every(item=>item.history.backfillComplete)
    });
    setHistoryLoading(false);
  },`${user?.uid||''}:${loading}:${selectedIds}:${usagePolicy.automaticHistoryRefreshIntervalMs}:${automaticHistoryRefreshEnabled}`,{
    enabled:automaticHistoryRefreshEnabled,
    intervalMs:usagePolicy.automaticHistoryRefreshIntervalMs||0,
    runOnMount:automaticHistoryRefreshEnabled
  });
  useEffect(()=>{
    if(usagePolicy.automaticHistoryRefreshPaused)setHistoryLoading(false);
  },[usagePolicy.automaticHistoryRefreshPaused]);

  const historyEntries=history.entries.map(entry=>({
    ...entry,
    module:modules.find(module=>module.id===entry.moduleId)||{id:entry.moduleId,name:entry.moduleId}
  }));
  const historyView=history.range?buildHistoryView(historyEntries,'temperature',history.range,{useRawReadings:true}):null;
  const latestValues=modules.filter(module=>module.status==='online').map(module=>latestReadings[module.id]).filter(Boolean);
  const average=field=>{
    const values=latestValues.map(reading=>reading[field]).filter(Number.isFinite);
    return values.length?(values.reduce((sum,value)=>sum+value,0)/values.length).toFixed(1):null;
  };
  const moduleStatus=module=>module.status;
  const online=modules.filter(module=>module.status==='online').length;
  const chartScope=scope==='all'?'All modules':modules.find(module=>module.id===scope)?.name||'Selected module';
  return <>
    <div className="toolbar">
      <div><h2>System overview</h2><p>Live environmental monitoring across all locations</p></div>
      <div className="filter-row"><select aria-label="Dashboard module" value={scope} onChange={e => setScope(e.target.value)}><option value="all">All modules</option>{modules.map(m => <option key={m.id} value={m.id}>{m.name} · {m.status==='never_connected'?'Never connected':m.status}</option>)}</select></div>
    </div>
    <section className="stats-grid">
      <MetricCard icon={Cpu} label="Total modules" value={error?null:modules.length} tone="blue" detail={error?'Unavailable':`${online} currently online`} />
      <MetricCard icon={Activity} label="Online modules" value={error?null:online} tone="green" detail={error?'Unavailable':`${modules.length-online} need attention`} />
      <MetricCard icon={MapPin} label="Locations" value={error?null:locations.length} tone="purple" detail={error?'Unavailable':'Active monitored zones'} />
      <MetricCard icon={Gauge} label="Modules with readings" value={error?null:latestValues.length} tone="amber" detail={error?'Unavailable':'Actual device uploads'} />
    </section>
    <section className="content-grid">
      <div className="panel chart-panel">
        <div className="panel-header"><div><h3>Temperature trend</h3><p>Actual Firestore readings · Temperature (°C) · Last 24 hours · {chartScope} · {automaticHistoryRefreshEnabled?`history refreshes every ${usagePolicy.automaticHistoryRefreshIntervalMs/60_000} minutes`:'history refresh is on demand'}</p></div><div className="filter-row"><button type="button" className="secondary-button" onClick={refreshHistory} disabled={historyLoading||!selectedIds}><RefreshCw size={15}/>Refresh history</button><NavLink className="text-button" to="/analytics">View analytics</NavLink></div></div>
        {error?<div className="empty-state dashboard-empty" role="alert"><h3>Reading history unavailable</h3><p>{error}</p></div>:
          historyLoading?<div className="empty-state dashboard-empty"><h3>Loading reading history…</h3></div>:
          history.error&&!historyView?.hasData?<div className="empty-state dashboard-empty" role="alert"><h3>Unable to load complete reading history</h3><p>{history.error}</p></div>:
          !selectedModules.length?<div className="empty-state dashboard-empty"><h3>No modules registered</h3><p>Register a module to view its sensor history.</p></div>:
          !historyView?.hasData?<div className="empty-state dashboard-empty"><Activity size={30}/><h3>No readings in this range</h3><p>Connect a registered device to start sending sensor readings.</p></div>:
          <><TrendChart compact data={historyView.chartData} series={historyView.series} unit="°C"/>
            {history.error&&<div className="form-error" role="alert">{history.error}</div>}
            {!history.backfillComplete&&<p className="history-notice" role="status">Earlier readings are not included until the documented manual historical backfill is completed.</p>}
          </>}
      </div>
      <div className="panel readings-panel"><div className="panel-header"><div><h3>Latest readings</h3><p>Across active modules · refreshes every {LATEST_READING_POLL_INTERVAL_MS/1000} seconds</p></div></div>
        <div className="reading-list">
          <div><span className="reading-dot orange"><Thermometer size={16} /></span><p>Temperature<strong>{average('temperature') ?? 'Unavailable'} °C</strong></p></div>
          <div><span className="reading-dot blue"><Droplets size={16} /></span><p>Humidity<strong>{average('humidity') ?? 'Unavailable'} %</strong></p></div>
          <div><span className="reading-dot purple"><Gauge size={16} /></span><p>MQ-7 CO-related response · Uncalibrated<strong>{average('mq7Raw') ?? 'Unavailable'} raw · {average('mq7Voltage') ?? 'Unavailable'} V</strong></p></div>
          <div><span className="reading-dot teal"><Gauge size={16} /></span><p>MQ-9 combustible-gas-related response · Uncalibrated<strong>{average('mq9Raw') ?? 'Unavailable'} raw · {average('mq9Voltage') ?? 'Unavailable'} V</strong></p></div>
        </div>
        <button type="button" className="text-button" onClick={refreshLatest} disabled={latestLoading||!moduleIds}><RefreshCw size={15}/>Refresh latest readings</button>
        {latestLoading&&<p className="history-notice">Loading latest readings…</p>}
        {latestErrors.length>0&&<div className="form-error" role="alert">{latestErrors.join('; ')}</div>}
      </div>
    </section>
    {!serverUsageEstimate&&<p className="history-notice" role="status">Automatic history refresh is waiting for the backend usage estimate; manual refresh is available.</p>}
    {usagePolicy.automaticHistoryRefreshPaused&&<p className="history-notice" role="status">Automatic historical refresh is paused at the current application-side usage estimate. Use Refresh history when needed.</p>}
    <section className="panel"><div className="panel-header"><div><h3>Monitoring modules</h3><p>{modules.length} registered devices · Firestore</p></div></div>{error?<div className="empty-state dashboard-empty" role="alert"><h3>Unable to load modules</h3><p>{error}</p></div>:loading?<div className="empty-state dashboard-empty"><h3>Loading modules…</h3></div>:modules.length?<div className="module-grid">{modules.map(m => <ModuleCard key={m.id} module={m} reading={latestReadings[m.id]} status={moduleStatus(m)} fresh={freshModuleIds.has(m.id)} />)}</div>:<div className="empty-state dashboard-empty"><h3>No modules registered</h3><p>Register a module and connect its device to begin monitoring.</p></div>}</section>
  </>;
}

function ModuleCard({ module: m, reading, status, fresh = false }) {
  const {locations}=useData();
  const loc = locations.find(l => l.id === m.locationId);
  const lastData=formatReadingTimestamp(reading?.timestamp||m.lastSeenAt);
  const temperature=reading?.temperature==null?'Unavailable':`${reading.temperature} °C`;
  return <article className={`module-card${fresh?' new-reading':''}`}><div className="module-card-head"><div className="device-icon"><Cpu size={21} /></div><StatusBadge status={status||m.status} /></div><h3>{m.name}</h3><span className="device-id">{m.deviceId}</span><p><MapPin size={14} />{loc?.name || 'Unassigned location'}</p><div className="module-meta"><span>Last reading<strong>{lastData}</strong></span><span>{readingDisplayLabel(status||m.status,'Temperature')}<strong>{temperature}</strong></span></div><div className="sensor-pills">{(m.sensors||[]).length?m.sensors.map(s => <span key={s}>{s}</span>):<span>No sensors configured</span>}</div><SensorHealthPanel diagnostics={m.sensorDiagnostics} compact/></article>;
}

export function Modules() {
  const {modules,locations,loading,error,saveModule,archiveModule}=useData();
  const {user}=useAuth();
  const [open, setOpen] = useState(false);
  const [errors, setErrors] = useState({});
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState({ name: '', deviceId: '', locationId: locations[0]?.id || '', hardwareVersion: 'ESP8266 v1', sensors: ['DHT22'], description: '' });
  const blankForm = { name: '', deviceId: '', locationId: locations[0]?.id || '', hardwareVersion: 'ESP8266 v1', sensors: ['DHT22'], description: '' };
  const openAdd = () => { setErrors({}); setEditingId(null); setForm(blankForm); setOpen(true); };
  const openEdit = module => { setErrors({}); setEditingId(module.id); setForm({ name: module.name, deviceId: module.deviceId, locationId: module.locationId, hardwareVersion: module.hardwareVersion, sensors: [...(module.sensors||[])], description: module.description || '' }); setOpen(true); };
  const add = async e => {
    e.preventDefault();
    const nextErrors = {};
    if (!form.name.trim()) nextErrors.name = 'Module name is required.';
    if (!form.deviceId.trim()) nextErrors.deviceId = 'Unique device ID is required.';
    if (!form.locationId) nextErrors.locationId = 'Select or create a location.';
    if (modules.some(m => m.id !== editingId && String(m.deviceId||'').toLowerCase() === form.deviceId.trim().toLowerCase())) nextErrors.deviceId = 'Device ID already exists.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    try {
      await saveModule({...form,name:form.name.trim(),deviceId:form.deviceId.trim()},editingId);
      setOpen(false);
    } catch (saveError) {
      setErrors(current=>({...current,submit:saveError.message}));
    }
  };
  const archive = async module => {
    if (!window.confirm(`Archive ${module.name}? Historical readings will be retained.`)) return;
    try { await archiveModule(module); } catch (archiveError) { setErrors(current=>({...current,submit:archiveError.message})); }
  };
  const reactivate = async module => { try { await saveModule({...module,archived:false,disabled:false},module.id); } catch (reactivateError) { setErrors(current=>({...current,submit:reactivateError.message})); } };
  return <>
    <div className="toolbar"><div><h2>Module management</h2><p>Register and manage devices in Firestore</p></div><button className="primary-button" onClick={openAdd}><Plus size={18} />Add module</button></div>
    {errors.submit&&<div className="form-error" role="alert">{errors.submit}</div>}
    <div className="panel">{error?<div className="empty-state dashboard-empty" role="alert"><h3>Unable to load modules</h3><p>{error}</p></div>:loading?<div className="empty-state dashboard-empty"><h3>Loading modules…</h3></div>:modules.length?<div className="table-wrap"><table><thead><tr><th>Module</th><th>Location</th><th>Hardware</th><th>Sensors</th><th>Status</th><th>Last seen</th><th>Sensor health</th><th>Actions</th></tr></thead><tbody>{modules.map(m => <tr key={m.id}><td><strong>{m.name}</strong><small>{m.deviceId}</small></td><td>{locations.find(l => l.id === m.locationId)?.name || 'Unassigned'}</td><td>{m.hardwareVersion||'Unavailable'}</td><td>{(m.sensors||[]).join(', ')||'None configured'}</td><td><StatusBadge status={m.status} /></td><td>{m.lastSeen}</td><td><SensorHealthPanel diagnostics={m.sensorDiagnostics} compact/></td><td><button className="text-button" onClick={()=>openEdit(m)}>Edit</button>{m.disabled?<button className="text-button" onClick={()=>reactivate(m)}>Reactivate</button>:<button className="text-button danger" onClick={()=>archive(m)}>Archive</button>}{user&&<DeviceProvisioning deviceId={m.deviceId} user={user}/>}</td></tr>)}</tbody></table></div>:<div className="empty-state dashboard-empty"><h3>No modules registered</h3><p>Add a location, register a module, then provision and connect its device.</p></div>}</div>
    <Modal
      open={open}
      onClose={() => setOpen(false)}
      title={editingId ? 'Edit module' : 'Register module'}
      subtitle="Module is saved to your authenticated Firestore account."
    >
      <form onSubmit={add}>
        <div className="form-grid">
          <label>Module name<input required value={form.name} onChange={e => { setForm({...form,name:e.target.value}); setErrors({...errors,name:''}); }} placeholder="e.g. Office Monitoring Device" />{errors.name && <small className="field-error">{errors.name}</small>}</label>
          <label>Unique device ID<input required value={form.deviceId} onChange={e => { setForm({...form,deviceId:e.target.value}); setErrors({...errors,deviceId:''}); }} placeholder="MOD-004" />{errors.deviceId && <small className="field-error">{errors.deviceId}</small>}</label>
          <label>Location<select required value={form.locationId} onChange={e => setForm({...form,locationId:e.target.value})}><option value="" disabled>Select a location</option>{locations.filter(l=>!l.archived).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select>{errors.locationId && <small className="field-error">{errors.locationId}</small>}</label>
          <label>Hardware version<input value={form.hardwareVersion} onChange={e => setForm({...form,hardwareVersion:e.target.value})} /></label>
          <label className="full">Sensor configuration<div className="check-row">{['DHT22','MQ-7','MQ-9','PMS5003','PMS7003'].map(s => <label key={s}><input type="checkbox" checked={form.sensors.includes(s)} onChange={() => setForm({...form,sensors:form.sensors.includes(s)?form.sensors.filter(x=>x!==s):[...form.sensors,s]})}/>{s}</label>)}</div></label>
          <label className="full">Description<textarea value={form.description} onChange={e => setForm({...form,description:e.target.value})} placeholder="Installation or operational notes" /></label>
        </div>
        <div className="smartair-modal-footer"><button type="button" className="secondary-button" onClick={() => setOpen(false)}>Cancel</button><button className="primary-button" type="submit">{editingId?'Save changes':'Register module'}</button></div>
      </form>
    </Modal>
  </>;
}

function Locations() {
  const {locations,modules,loading,error: dataError,createLocation,updateLocation,archiveLocation,saveModule}=useData();
  const [open, setOpen] = useState(false);
  const [error,setError]=useState('');
  const [editingId,setEditingId]=useState(null);
  const [form,setForm]=useState({name:'',address:'',latitude:'',longitude:''});
  const openAdd=()=>{setError('');setEditingId(null);setForm({name:'',address:'',latitude:'',longitude:''});setOpen(true)};
  const openEdit=loc=>{setError('');setEditingId(loc.id);setForm({name:loc.name,address:loc.address||'',latitude:loc.latitude??'',longitude:loc.longitude??''});setOpen(true)};
  const save = async e => { e.preventDefault(); if (!form.name.trim()) { setError('Location name is required.'); return; } const latitude= form.latitude===''?null:Number(form.latitude);const longitude=form.longitude===''?null:Number(form.longitude);if((form.latitude!==''&&!Number.isFinite(latitude))||(form.longitude!==''&&!Number.isFinite(longitude))||(latitude!==null&&(latitude<-90||latitude>90))||(longitude!==null&&(longitude<-180||longitude>180))){setError('Enter valid latitude and longitude values.');return;}try{const data={name:form.name.trim(),address:form.address.trim()||'Address not specified',latitude,longitude};if(editingId)await updateLocation(editingId,data);else await createLocation(data);setOpen(false)}catch(saveError){setError(saveError.message)}};
  const archive=async loc=>{if(!window.confirm(`Archive ${loc.name}?`))return;try{await archiveLocation(loc.id)}catch(archiveError){setError(archiveError.message)}};
  const assign=async(moduleId,locationId)=>{const module=modules.find(item=>item.id===moduleId);if(!module)return;try{await saveModule({locationId},module.id)}catch(assignError){setError(assignError.message)}};
  return <>
    <div className="toolbar"><div><h2>Locations</h2><p>Manage monitoring locations in Firestore</p></div><button className="primary-button" onClick={openAdd}><Plus size={18} />Add location</button></div>
    {error&&<div className="form-error" role="alert">{error}</div>}
    <div className="location-grid">{dataError?<div className="empty-state dashboard-empty" role="alert"><h3>Unable to load locations</h3><p>{dataError}</p></div>:loading?<div className="empty-state dashboard-empty"><h3>Loading locations…</h3></div>:locations.filter(l=>!l.archived).length?locations.filter(l=>!l.archived).map(loc => { const assigned=modules.filter(m=>m.locationId===loc.id);const online=assigned.filter(m=>m.status==='online').length;const status=!assigned.length?'never_connected':online?'online':assigned.every(m=>m.status==='never_connected')?'never_connected':assigned.every(m=>m.status==='disabled')?'disabled':'offline';return <article className="location-card" key={loc.id}><div className="location-visual"><MapPin size={28} /></div><div className="location-body"><div className="location-head"><h3>{loc.name}</h3><StatusBadge status={status} /></div><p>{loc.address||'Address unavailable'}</p><div className="location-stats"><div><span>Devices</span><strong>{assigned.length}</strong></div><div><span>Online</span><strong>{online}</strong></div><div><span>Coordinates</span><strong>{loc.latitude != null&&loc.longitude!=null?`${loc.latitude}, ${loc.longitude}`:'Not set'}</strong></div></div><div className="location-actions"><button className="text-button" onClick={()=>openEdit(loc)}>Edit</button><button className="text-button danger" onClick={()=>archive(loc)}>Archive</button></div><div className="assignment-list">{assigned.map(m=><label key={m.id}>{m.name}<select value={m.locationId} onChange={e=>assign(m.id,e.target.value)}>{locations.filter(l=>!l.archived).map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select></label>)}</div></div></article>; }):<div className="empty-state dashboard-empty"><h3>No locations registered</h3><p>Add a location, then register a module to associate devices with it.</p></div>}</div>
    <Modal open={open} onClose={()=>setOpen(false)} title={editingId?'Edit location':'Add location'} subtitle="Location is saved to your authenticated Firestore account." className="smartair-small-modal">
      <form onSubmit={save}>
        <div className="form-grid">
          <label className="full">Location name<input required value={form.name} onChange={e=>{setForm({...form,name:e.target.value});setError('')}} placeholder="e.g. Warehouse" /></label>
          <label className="full">Address or description<input value={form.address} onChange={e=>setForm({...form,address:e.target.value})} /></label>
          <label>Latitude<input type="number" step="any" min="-90" max="90" value={form.latitude} onChange={e=>setForm({...form,latitude:e.target.value})}/></label>
          <label>Longitude<input type="number" step="any" min="-180" max="180" value={form.longitude} onChange={e=>setForm({...form,longitude:e.target.value})}/></label>
          {error&&<div className="field-error full" role="alert">{error}</div>}
        </div>
        <div className="smartair-modal-footer"><button type="button" className="secondary-button" onClick={()=>setOpen(false)}>Cancel</button><button className="primary-button" type="submit">{editingId?'Save location':'Create location'}</button></div>
      </form>
    </Modal>
  </>;
}

function Live() {
  const {modules,locations,loading:modulesLoading,error:modulesError}=useData();
  const {user}=useAuth();
  const [scope,setScope]=useState('all');
  const [readings,setReadings]=useState({});
  const [readingErrors,setReadingErrors]=useState({});
  const [readingsLoading,setReadingsLoading]=useState(false);
  const [freshModuleIds,setFreshModuleIds]=useState(()=>new Set());
  const previousLiveReadings=useRef({});
  const liveFreshTimer=useRef(null);
  const selected=scope==='all'?modules:modules.filter(module=>module.id===scope);
  const selectedIds=selected.map(module=>module.id).join('|');

  const refreshReadings=useLatestReadingPolling(async ({ signal, isActive, firstLoad, manual }) => {
    if (!user?.uid || modulesLoading || !selectedIds) {
      if (isActive()) {
        setReadings({});
        setReadingErrors({});
        setReadingsLoading(false);
      }
      return;
    }
    if (firstLoad||manual) setReadingsLoading(true);
    const results = await Promise.all(selectedIds.split('|').map(async moduleId => {
      try {
        const items = await getModuleReadings(moduleId, user, 1, { signal });
        return [moduleId, { reading: items[0] || null, error: '' }];
      } catch (error) {
        return [moduleId, { reading: null, error: error.message }];
      }
    }));
    if (isActive()) {
      setReadings(Object.fromEntries(results.map(([moduleId, result]) => [moduleId, result.reading])));
      setReadingErrors(Object.fromEntries(results.filter(([, result]) => result.error).map(([moduleId, result]) => [moduleId, result.error])));
      setReadingsLoading(false);
    }
  }, `${user?.uid || ''}:${modulesLoading}:${selectedIds}`, Boolean(user?.uid && !modulesLoading && selectedIds));

  useEffect(() => {
    const freshIds = getNewReadingModuleIds(previousLiveReadings.current, readings);
    previousLiveReadings.current = readings;
    if (!freshIds.length) return undefined;
    setFreshModuleIds(new Set(freshIds));
    if (liveFreshTimer.current) window.clearTimeout(liveFreshTimer.current);
    liveFreshTimer.current = window.setTimeout(() => setFreshModuleIds(new Set()), 3000);
    return undefined;
  }, [readings]);

  useEffect(() => () => {
    if (liveFreshTimer.current) window.clearTimeout(liveFreshTimer.current);
  }, []);

  return <>
    <div className="toolbar"><div><h2>Live monitoring</h2><p>Actual readings from registered modules</p></div><div className="filter-row"><select aria-label="Live module" className="scope-select" value={scope} onChange={event=>setScope(event.target.value)}><option value="all">All modules</option>{modules.map(module=><option key={module.id} value={module.id}>{module.name} · {module.status==='never_connected'?'Never connected':module.status}</option>)}</select></div></div>
    <div className="panel">
      <div className="panel-header"><div><h3>Authenticated device readings</h3><p>Actual uploads only · refreshes every {LATEST_READING_POLL_INTERVAL_MS/1000} seconds</p></div><button type="button" className="secondary-button" onClick={refreshReadings} disabled={readingsLoading||!selectedIds}><RefreshCw size={15}/>Refresh now</button></div>
      {modulesError?<div className="empty-state live-empty-state" role="alert"><h3>Live readings unavailable</h3><p>{modulesError}</p></div>:
       modulesLoading||readingsLoading?<div className="empty-state live-empty-state"><div className="spinner"/><h3>Loading readings…</h3></div>:
       !modules.length?<div className="empty-state live-empty-state"><h3>No modules registered</h3><p>Register a module, provision its device, and connect it to start receiving readings.</p></div>:
       !selected.length?<div className="empty-state live-empty-state"><h3>No module in this selection</h3><p>Select a registered module to view its readings.</p></div>:
       selected.map(module=>{
         const location=locations.find(item=>item.id===module.locationId);
         const reading=readings[module.id];
         const stamp=module.lastSeenAt||module.lastSeen||reading?.timestamp;
         const status=module.status;
         const lastReceived=formatLastSeen(stamp);
         const historical=Boolean(reading&&status!=='online');
         return <section className={`live-module${freshModuleIds.has(module.id)?' new-reading':''}`} key={module.id}>
          <div className="live-empty-row"><div><strong>{module.name}</strong><span>{location?.name||'Unassigned location'} · {module.deviceId}</span></div><div><span>Last successful communication: {lastReceived}</span><StatusBadge status={status}/></div></div>
           {readingErrors[module.id]&&<div className="form-error" role="alert">{readingErrors[module.id]}</div>}
          {historical&&<p className="history-notice" role="status">The module is {status==='disabled'?'disabled':status==='never_connected'?'never connected':'offline'}. The most recent reading below is historical, not a current live value.</p>}
          {status==='offline'&&!reading&&<p className="history-notice" role="status">This module is offline. Its last successful communication was {lastReceived}; there is no current live reading.</p>}
          <SensorHealthPanel diagnostics={reading?.diagnostics||module.sensorDiagnostics}/>
          {reading?<div className="stats-grid live-grid">
            <MetricCard icon={Thermometer} label={readingDisplayLabel(status,'Temperature')} value={reading.temperature} unit="°C" tone="orange"/>
            <MetricCard icon={Droplets} label={readingDisplayLabel(status,'Humidity')} value={reading.humidity} unit="%" tone="blue"/>
            <MetricCard icon={Activity} label={readingDisplayLabel(status,'MQ-7 CO-related response')} value={reading.mq7Raw} unit="raw · Uncalibrated" tone="amber" detail={reading.mq7Voltage==null?'Sensor unavailable':`${reading.mq7Voltage} V · not calibrated to ppm`}/>
            <MetricCard icon={Activity} label={readingDisplayLabel(status,'MQ-9 combustible-gas-related response')} value={reading.mq9Raw} unit="raw · Uncalibrated" tone="amber" detail={reading.mq9Voltage==null?'Sensor unavailable':`${reading.mq9Voltage} V · not calibrated to ppm or methane concentration`}/>
           </div>:<div className="empty-state live-empty-state"><Activity size={30}/><h3>{readingErrors[module.id]?'Unable to load readings':status==='never_connected'?'Device has not uploaded its first valid reading':'No readings available'}</h3><p>{status==='never_connected'?'Provision and connect the registered device to receive its first valid sensor reading.':'Missing sensors are shown as unavailable; no sample values are substituted.'}</p></div>}
         </section>;
       })}
    </div>
  </>;
}

function Analytics() {
  const {locations,modules,loading:modulesLoading,error:modulesError}=useData();
  const {user}=useAuth();
  const [parameter,setParameter]=useState('temperature');
  const [period,setPeriod]=useState('24h');
  const [scopeType,setScopeType]=useState('all-locations');
  const [scopeId,setScopeId]=useState('');
  const [customStart,setCustomStart]=useState('');
  const [customEnd,setCustomEnd]=useState('');
  const [remoteHistory,setRemoteHistory]=useState({entries:[],range:null,loading:false,error:''});
  const range=getHistoryRange(period,customStart,customEnd);
  const config=SENSOR_PARAMETERS[parameter]||SENSOR_PARAMETERS.temperature;
  const selectedModules=filterModules(modules,scopeType,scopeId);
  const selectedIds=selectedModules.map(module=>module.id).join('|');
  const shouldFetch=Boolean(user?.uid&&!modulesLoading&&selectedIds&&!range.error&&config.available);

  const refreshAnalytics=usePollingTask(async({signal,isActive})=>{
    const requestRange=getHistoryRange(period,customStart,customEnd);
    setRemoteHistory(current=>({...current,loading:true,error:''}));
    const results=await Promise.all(selectedIds.split('|').map(async moduleId=>{
      try{
        const [history,readings]=await Promise.all([
          getModuleHistory(moduleId,user,{...requestRange,signal}),
          getModuleReadingsInRange(moduleId,user,{...requestRange,signal})
        ]);
        return {moduleId,history,readings};
      }catch(error){
        return {moduleId,error:error.message};
      }
    }));
    if(!isActive())return;
    const entries=results.filter(item=>item.history);
    const failures=results.filter(item=>item.error);
    setRemoteHistory({
      entries,
      range:requestRange,
      loading:false,
      error:failures.length?`${failures.length} module history request(s) failed: ${failures.map(item=>item.error).join('; ')}`:''
    });
  },`${user?.uid||''}:${parameter}:${period}:${customStart}:${customEnd}:${scopeType}:${scopeId}:${selectedIds}`,{
    enabled:shouldFetch,
    intervalMs:0
  });

  const historyEntries=(shouldFetch?remoteHistory.entries:[]).map(entry=>({
    ...entry,
    module:modules.find(module=>module.id===entry.moduleId)||{id:entry.moduleId,name:entry.moduleId}
  }));
  const view=remoteHistory.range?buildHistoryView(
    historyEntries,
    parameter,
    remoteHistory.range,
    {useRawReadings:true}
  ):null;
  const stats=view?.stats;
  const hasData=Boolean(view?.hasData);
  const chartData=view?.chartData||[];
  const chartSeries=view?.series;
  const scopeModule=scopeType==='module'?modules.find(m=>m.id===scopeId):null;
  const scopeName=scopeType==='all-locations'?'All locations':scopeType==='location'?locations.find(l=>l.id===scopeId)?.name||'Selected location':scopeType==='all-modules'?'All modules':scopeModule?.name||'Selected module';
  const scopeStatus=scopeModule?` · ${scopeModule.status==='never_connected'?'Never connected':scopeModule.status} · Last communication ${scopeModule.lastSeen}`:'';
  const periodName=period==='custom'?`${customStart||'Start'} to ${customEnd||'End'}`:period==='24h'?'Last 24 hours':period==='7d'?'Last 7 days':'Last 30 days';
  const exportCsv=()=>{
    const rows=[['timestamp','module_id','module_name','temperature_c','humidity_pct','mq7_raw','mq7_voltage','mq9_raw','mq9_voltage']];
    for(const entry of historyEntries){
      for(const reading of entry.readings||[]){
        rows.push([
          reading.timestamp||'',
          entry.moduleId,
          entry.module?.name||entry.moduleId,
          reading.temperature ?? '',
          reading.humidity ?? '',
          reading.mq7Raw ?? '',
          reading.mq7Voltage ?? '',
          reading.mq9Raw ?? '',
          reading.mq9Voltage ?? ''
        ]);
      }
    }
    const csv=rows.map(row=>row.map(value=>`"${String(value).replace(/"/g,'""')}"`).join(',')).join('\r\n');
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const anchor=document.createElement('a');
    anchor.href=url;
    anchor.download=`smartair-${parameter}-${period}-${new Date().toISOString().slice(0,10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  const metricValue=(key)=>{
    if(!Number.isFinite(stats?.[key]))return null;
    if(parameter==='mq7'||parameter==='mq9')return key==='average'?stats[key].toFixed(1):String(Math.round(stats[key]));
    if(parameter==='mq7Voltage'||parameter==='mq9Voltage')return stats[key].toFixed(3);
    return stats[key].toFixed(1);
  };
  return <>
    <div className="toolbar"><div><h2>Analytics</h2><p>Historical trends and statistical summaries</p></div><div className="filter-row"><select aria-label="Analytics scope" value={scopeId?`${scopeType}:${scopeId}`:scopeType} onChange={e=>{const [type,id]=e.target.value.split(':');setScopeType(type||e.target.value);setScopeId(id||'')}}><option value="all-locations">All locations</option>{locations.map(l=><option key={l.id} value={`location:${l.id}`}>Location: {l.name}</option>)}<option value="all-modules">All modules</option>{modules.map(m=><option key={m.id} value={`module:${m.id}`}>Module: {m.name} · {m.status==='never_connected'?'Never connected':m.status} · {m.lastSeen}</option>)}</select><select aria-label="Analytics parameter" value={parameter} onChange={e=>setParameter(e.target.value)}><option value="temperature">Temperature</option><option value="humidity">Humidity</option><option value="mq7">MQ-7 CO-related response (raw, uncalibrated)</option><option value="mq7Voltage">MQ-7 voltage (uncalibrated)</option><option value="mq9">MQ-9 combustible-gas-related response (raw, uncalibrated)</option><option value="mq9Voltage">MQ-9 voltage (uncalibrated)</option><option value="pm1">PM1.0</option><option value="pm25">PM2.5</option><option value="pm10">PM10</option></select><select aria-label="Analytics date range" value={period} onChange={e=>setPeriod(e.target.value)}><option value="24h">Last 24 hours</option><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="custom">Custom range</option></select><button type="button" className="secondary-button" onClick={refreshAnalytics} disabled={remoteHistory.loading||!shouldFetch}><RefreshCw size={15}/>Refresh</button><button type="button" className="secondary-button" onClick={exportCsv} disabled={!hasData}>Export CSV</button></div></div>
    {period==='custom'&&<div className="custom-range"><label>Start<input aria-label="Custom start date" type="date" value={customStart} onChange={e=>setCustomStart(e.target.value)}/></label><label>End<input aria-label="Custom end date" type="date" value={customEnd} onChange={e=>setCustomEnd(e.target.value)}/></label><small>Custom ranges use UTC calendar days and are limited to 10 years.</small></div>}
    <section className="stats-grid"><MetricCard icon={Activity} label="Minimum" value={metricValue('minimum')} unit={config.unit} tone="blue"/><MetricCard icon={Activity} label="Maximum" value={metricValue('maximum')} unit={config.unit} tone="orange"/><MetricCard icon={Activity} label="Average" value={metricValue('average')} unit={config.unit} tone="purple"/><MetricCard icon={Activity} label="Latest" value={metricValue('latest')} unit={config.unit} tone="green" detail={stats?.latestTimestamp?`Received ${formatReadingTimestamp(stats.latestTimestamp)}`:undefined}/></section>
    <div className="panel"><div className="panel-header"><div><h3>{config.name} trend</h3><p>{scopeName}{scopeStatus} · {config.name} · {config.unit} · {periodName} · Firestore actual readings{remoteHistory.range?' · line breaks after 5 minutes without a reading':''}</p></div></div>
      {range.error?<div className="empty-state"><h3>{range.error.includes('Select both')?'Choose a custom date range':'Invalid date range'}</h3><p>{range.error}</p></div>:
       modulesError?<div className="empty-state" role="alert"><h3>Analytics unavailable</h3><p>{modulesError}</p></div>:
       !config.available?<div className="empty-state"><h3>{config.name} data unavailable</h3><p>No particulate sensor is installed. PM1.0, PM2.5 and PM10 are not inferred from gas-sensor readings.</p></div>:
       remoteHistory.loading?<div className="empty-state"><h3>Loading historical readings…</h3></div>:
       remoteHistory.error&&!hasData?<div className="empty-state" role="alert"><h3>Unable to load complete history</h3><p>{remoteHistory.error}</p></div>:
       !selectedModules.length?<div className="empty-state"><h3>No modules in this selection</h3><p>Select another location or module to view readings.</p></div>:
       !hasData?<div className="empty-state"><h3>No readings in this date range</h3><p>Connect a registered device to start sending sensor readings.</p></div>:
       <><TrendChart compact data={chartData} parameter={parameter} parameterName={config.name} unit={config.unit} series={chartSeries} timeRange={remoteHistory.range}/>
         {remoteHistory.error&&<div className="form-error" role="alert">{remoteHistory.error}</div>}
         {view&&!view.backfillComplete&&<p className="history-notice" role="status">Earlier readings are not included until the documented manual historical backfill is completed.</p>}
       </>}
    </div>
  </>;
}

export function stripMarkdownForPdf(markdown) {
  if (typeof markdown !== 'string') return '';
  return markdown
    .replace(/^\s{0,3}#{1,6}\s+/gm,'')
    .replace(/\*\*(.*?)\*\*/g,'$1')
    .replace(/__(.*?)__/g,'$1')
    .replace(/`([^`]+)`/g,'$1')
    .replace(/^\s{0,3}[-*]\s+/gm,'• ')
    .replace(/^\s{0,3}\d+\.\s+/gm,'• ')
    .replace(/^\s*\|?\s*:?-+:?\s*(\||$)/gm,'')
    .replace(/\|/g,'  ');
}

export function ReportMarkdown({content=''}) {
  const html=DOMPurify.sanitize(marked.parse(typeof content==='string'?content:''),{
    USE_PROFILES:{html:true}
  });
  return <div className="smartair-markdown" dangerouslySetInnerHTML={{__html:html}} />;
}

export function buildReportPdfData(report) {
  const measured=report?.measured?.measured||{};
  const dataQuality=report?.measured?.dataQuality||null;
  return {
    title:report?.title||'SmartAir report',
    period:report?.period||null,
    scope:report?.scope||null,
    measurementSummary: [
      ['Sensor','Count','Minimum','Maximum','Average','Unit'],
      ['Temperature',measured.temperature?.count??0,measured.temperature?.minimum??null,measured.temperature?.maximum??null,measured.temperature?.average??null,'°C'],
      ['Humidity',measured.humidity?.count??0,measured.humidity?.minimum??null,measured.humidity?.maximum??null,measured.humidity?.average??null,'%'],
      ['MQ-7 CO-related response',measured.mq7Raw?.count??0,measured.mq7Raw?.minimum??null,measured.mq7Raw?.maximum??null,measured.mq7Raw?.average??null,'raw counts · uncalibrated'],
      ['MQ-7 voltage',measured.mq7Voltage?.count??0,measured.mq7Voltage?.minimum??null,measured.mq7Voltage?.maximum??null,measured.mq7Voltage?.average??null,'V'],
      ['MQ-9 combustible-gas-related response',measured.mq9Raw?.count??0,measured.mq9Raw?.minimum??null,measured.mq9Raw?.maximum??null,measured.mq9Raw?.average??null,'raw counts · uncalibrated'],
      ['MQ-9 voltage',measured.mq9Voltage?.count??0,measured.mq9Voltage?.minimum??null,measured.mq9Voltage?.maximum??null,measured.mq9Voltage?.average??null,'V']
    ],
    content:stripMarkdownForPdf(report?.content||''),
    dataQuality,
    disclaimer:'MQ-7/MQ-9 raw counts and voltage are uncalibrated and cannot establish CO or combustible-gas concentration or safety. Stable voltage does not prove absence of gas spikes. Temperature and humidity alone do not establish indoor safety.'
  };
}

export function sortReportsNewestFirst(reports) {
  return [...(Array.isArray(reports)?reports:[])].sort((left,right)=>{
    const leftTime=timestampValueForReports(left?.createdAt);
    const rightTime=timestampValueForReports(right?.createdAt);
    return (rightTime||0)-(leftTime||0);
  });
}

function timestampValueForReports(value) {
  if(!value)return 0;
  if(typeof value.toMillis==='function')return value.toMillis();
  if(typeof value.toDate==='function')return value.toDate().getTime();
  if(typeof value==='number')return value;
  if(typeof value._seconds==='number')return value._seconds*1000+(value._nanoseconds||0)/1_000_000;
  if(typeof value.seconds==='number')return value.seconds*1000+(value.nanoseconds||0)/1_000_000;
  if(typeof value==='string'){const parsed=Date.parse(value);return Number.isFinite(parsed)?parsed:0}
  return 0;
}

function Reports() {
  const {modules,locations}=useData();
  const {user,firebaseConfigured}=useAuth();
  const [reports,setReports]=useState([]);
  const [loading,setLoading]=useState(true);
  const [loadingMore,setLoadingMore]=useState(false);
  const [generating,setGenerating]=useState(false);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');
  const [selectedReport,setSelectedReport]=useState(null);
  const [hasMore,setHasMore]=useState(false);
  const [nextCursor,setNextCursor]=useState(null);
  const [scopeType,setScopeType]=useState('all-locations');
  const [scopeId,setScopeId]=useState('');
  const [period,setPeriod]=useState('24h');
  const [reload,setReload]=useState(0);

  useEffect(()=>{
    let active=true;
    setReports([]);
    if(!firebaseConfigured){setError('Firebase is not configured. Reports cannot be loaded.');setLoading(false);return undefined}
    if(!user?.uid){setError('Sign in to load saved reports.');setLoading(false);return undefined}
    setError('');
    setLoading(true);
    getReports(user,{limit:10}).then(page=>{
      if(active){
        setReports(sortReportsNewestFirst(page.reports.filter(report=>report.mode!=='demo'&&report.isDemo!==true)));
        setHasMore(page.hasMore);
        setNextCursor(page.nextCursor);
        setLoading(false);
      }
    }).catch(loadError=>{
      if(active){setReports([]);setError(`Saved reports could not be loaded: ${loadError.message}`);setLoading(false)}
    });
    return ()=>{active=false};
  },[user?.uid,firebaseConfigured,reload]);

  const generate=async()=>{
    if(generating||!user?.uid)return;
    setGenerating(true);
    setError('');
    setSuccess('');
    const end=new Date();
    const duration=period==='7d'?7*24*60*60*1000:period==='30d'?30*24*60*60*1000:24*60*60*1000;
    try{
      const generated=await generateReport(user,{
        scopeType,
        scopeId,
        startAt:new Date(end.getTime()-duration).toISOString(),
        endAt:end.toISOString(),
        requestId:crypto.randomUUID()
      });
      setSelectedReport(generated);
      setSuccess('Report generated and saved successfully.');
      setReload(value=>value+1);
    }catch(generateError){setError(generateError.message)}
    finally{setGenerating(false)}
  };

  const loadMore=async()=>{
    if(!user?.uid||loadingMore||!hasMore||!nextCursor)return;
    setLoadingMore(true);
    try{
      const page=await getReports(user,{limit:10,cursor:nextCursor});
      setReports(current=>sortReportsNewestFirst([
        ...current,
        ...page.reports.filter(report=>report.mode!=='demo'&&report.isDemo!==true)
      ]));
      setHasMore(page.hasMore);
      setNextCursor(page.nextCursor);
    }catch(loadError){setError(`More reports could not be loaded: ${loadError.message}`)}
    finally{setLoadingMore(false)}
  };

  const reportScopeLabel=report=>{
    const scope=report?.measured?.scope;
    if(scope?.locations?.length) return scope.locations.map(location=>location.name||location.id).join(', ');
    if(report?.scope?.type==='location') return locations.find(location=>location.id===report.scope.id)?.name||'Selected location';
    if(report?.scope?.type==='all-locations') return 'All locations';
    return 'No location';
  };
  const reportModuleLabel=report=>{
    const scope=report?.measured?.scope;
    if(scope?.modules?.length) return scope.modules.map(module=>module.name||module.deviceId||module.id).join(', ');
    if(report?.scope?.type==='module') return modules.find(module=>module.id===report.scope.id)?.name||'Selected module';
    if(report?.scope?.type==='all-modules') return 'All modules';
    return 'No module';
  };
  const reportPeriodLabel=report=>{
    const start=report?.period?.startAt;
    const end=report?.period?.endAt;
    if(!start&&!end)return 'Reporting period unavailable';
    return `${formatReadingTimestamp(start)} – ${formatReadingTimestamp(end)}`;
  };

  const downloadPdf=async report=>{
    const { jsPDF }=await import('jspdf');
    const pdfData=buildReportPdfData(report);
    const pdf=new jsPDF({unit:'pt',format:'a4'});
    const margin=48;
    const width=pdf.internal.pageSize.getWidth()-margin*2;
    const pageHeight=pdf.internal.pageSize.getHeight();
    const today=new Date();
    const addFooter=()=>{
      const pageCount=pdf.getNumberOfPages();
      for(let page=1;page<=pageCount;page++){
        pdf.setPage(page);
        pdf.setDrawColor(220);
        pdf.line(margin,pageHeight-36,pageHeight?pdf.internal.pageSize.getWidth()-margin:margin,pageHeight-36);
        pdf.setFont('helvetica','normal');
        pdf.setFontSize(8);
        pdf.setTextColor(110);
        pdf.text(`Generated ${today.toLocaleString()} · SmartAir · Page ${page} of ${pageCount}`,margin,pageHeight-20);
        pdf.setTextColor(20);
      }
    };
    const ensureSpace=required=>{
      if(y+required>pageHeight-48){pdf.addPage();y=52}
    };
    let y=52;
    pdf.setFont('helvetica','bold');
    pdf.setFontSize(10);
    pdf.setTextColor(57,112,199);
    pdf.text('SMARTAIR ENVIRONMENTAL REPORT',margin,y); y+=24;
    pdf.setTextColor(20);
    pdf.setFont('helvetica','bold');
    pdf.setFontSize(16);
    pdf.text(pdfData.title,margin,y); y+=28;
    pdf.setFont('helvetica','normal');
    pdf.setFontSize(10);
    const periodStart=pdfData.period?.startAt;
    const periodEnd=pdfData.period?.endAt;
    pdf.text(`Reporting period: ${formatReadingTimestamp(periodStart)} to ${formatReadingTimestamp(periodEnd)}`,margin,y); y+=16;
    const scopeModules=report.scope?.moduleIds?.length ? `${report.scope.moduleIds.length} module(s)` : 'Selected scope';
    pdf.text(`Scope: ${scopeModules}`,margin,y); y+=20;

    const measured=report.measured?.measured||{};
    ensureSpace(150);
    pdf.setFont('helvetica','bold');
    pdf.setFontSize(12);
    pdf.text('Measurement summary',margin,y); y+=16;
    pdf.setFontSize(9);
    const tableRows=[
      ['Sensor','Count','Minimum','Maximum','Average','Unit'],
      ['Temperature',String(measured.temperature?.count??0),String(measured.temperature?.minimum??'Unavailable'),String(measured.temperature?.maximum??'Unavailable'),String(measured.temperature?.average?.toFixed?.(2)??'Unavailable'),'°C'],
      ['Humidity',String(measured.humidity?.count??0),String(measured.humidity?.minimum??'Unavailable'),String(measured.humidity?.maximum??'Unavailable'),String(measured.humidity?.average?.toFixed?.(2)??'Unavailable'),'%'],
      ['MQ-7 CO-related response',String(measured.mq7Raw?.count??0),String(measured.mq7Raw?.minimum??'Unavailable'),String(measured.mq7Raw?.maximum??'Unavailable'),String(measured.mq7Raw?.average?.toFixed?.(2)??'Unavailable'),'raw counts · uncalibrated'],
      ['MQ-7 voltage',String(measured.mq7Voltage?.count??0),String(measured.mq7Voltage?.minimum??'Unavailable'),String(measured.mq7Voltage?.maximum??'Unavailable'),String(measured.mq7Voltage?.average?.toFixed?.(3)??'Unavailable'),'V'],
      ['MQ-9 combustible-gas-related response',String(measured.mq9Raw?.count??0),String(measured.mq9Raw?.minimum??'Unavailable'),String(measured.mq9Raw?.maximum??'Unavailable'),String(measured.mq9Raw?.average?.toFixed?.(2)??'Unavailable'),'raw counts · uncalibrated'],
      ['MQ-9 voltage',String(measured.mq9Voltage?.count??0),String(measured.mq9Voltage?.minimum??'Unavailable'),String(measured.mq9Voltage?.maximum??'Unavailable'),String(measured.mq9Voltage?.average?.toFixed?.(3)??'Unavailable'),'V']
    ];
    const columnWidths=[76,36,62,62,62,62];
    for(let rowIndex=0;rowIndex<tableRows.length;rowIndex++){
      ensureSpace(18);
      let x=margin;
      pdf.setFont('helvetica',rowIndex===0?'bold':'normal');
      pdf.setFillColor(rowIndex===0?236:255,rowIndex===0?242:255,rowIndex===0?251:255);
      pdf.rect(margin,y-10,columnWidths.reduce((sum,value)=>sum+value,0),18,'F');
      tableRows[rowIndex].forEach((value,columnIndex)=>{
        const text=pdf.splitTextToSize(String(value),columnWidths[columnIndex]-6)[0]||'';
        pdf.text(text,x+3,y,x===margin?undefined:undefined);
        x+=columnWidths[columnIndex];
      });
      y+=18;
    }

    const timeSeries=Array.isArray(report.measured?.timeSeries)?report.measured.timeSeries:[];
    if(timeSeries.length>1){
      ensureSpace(170);
      pdf.setFont('helvetica','bold');
      pdf.setFontSize(12);
      pdf.text('Historical temperature and humidity',margin,y); y+=12;
      const chartX=margin;
      const chartY=y;
      const chartWidth=width;
      const chartHeight=120;
      pdf.setDrawColor(205);pdf.rect(chartX,chartY,chartWidth,chartHeight);
      const temperaturePoints=timeSeries.filter(item=>typeof item.temperature==='number').map(item=>({time:new Date(item.timestamp).getTime(),value:item.temperature}));
      const humidityPoints=timeSeries.filter(item=>typeof item.humidity==='number').map(item=>({time:new Date(item.timestamp).getTime(),value:item.humidity}));
      const drawSeries=(points,color,min,max)=>{
        if(points.length<2)return;
        const times=points.map(point=>point.time);
        const minTime=Math.min(...times),maxTime=Math.max(...times);
        const range=maxTime===minTime?1:maxTime-minTime;
        pdf.setDrawColor(...color);
        for(let index=1;index<points.length;index++){
          const previous=points[index-1],current=points[index];
          const x1=chartX+((previous.time-minTime)/range)*chartWidth;
          const x2=chartX+((current.time-minTime)/range)*chartWidth;
          const y1=chartY+chartHeight-((previous.value-min)/(max-min||1))*chartHeight;
          const y2=chartY+chartHeight-((current.value-min)/(max-min||1))*chartHeight;
          pdf.line(x1,y1,x2,y2);
        }
      };
      if(temperaturePoints.length)drawSeries(temperaturePoints,[220,120,58],-40,80);
      if(humidityPoints.length)drawSeries(humidityPoints,[57,112,199],0,100);
      y+=chartHeight+16;
      pdf.setFont('helvetica','normal');pdf.setFontSize(8);
      pdf.setTextColor(220,120,58);pdf.text('Temperature (°C)',margin,y);
      pdf.setTextColor(57,112,199);pdf.text('Humidity (%)',margin+100,y);pdf.setTextColor(20);y+=16;
    }

    ensureSpace(80);
    pdf.setFont('helvetica','bold');pdf.setFontSize(12);pdf.text('Complete AI report',margin,y);y+=16;
    pdf.setFont('helvetica','normal');pdf.setFontSize(9);
    const content=report.content||'No AI interpretation is stored for this report.';
    const plain=pdfData.content||content;
    for(const line of pdf.splitTextToSize(plain,width)){
      ensureSpace(12);
      pdf.text(line,margin,y);y+=12;
    }

    ensureSpace(90);
    pdf.setFont('helvetica','bold');pdf.setFontSize(11);pdf.text('Data quality and scientific limitations',margin,y);y+=16;
    pdf.setFont('helvetica','normal');pdf.setFontSize(9);
    const data=report.measured?.dataQuality;
    const disclosure=data
      ? `${data.readingCount} timestamped readings across ${data.moduleCount} module(s). ${data.missingTimestampCount} readings lacked usable timestamps. Missing data is not interpolated or invented.`
      : 'No data-quality summary was stored.';
    for(const line of pdf.splitTextToSize(`${disclosure} ${pdfData.disclaimer} Temperature and humidity alone do not establish indoor safety. Forecasts are only valid when the report content supports sufficient historical coverage.`,width)){
      ensureSpace(12);pdf.text(line,margin,y);y+=12;
    }
    addFooter();
    pdf.save(`smartair-report-${report.id}.pdf`);
  };

  return <>
    <div className="toolbar"><div><h2>AI Reports</h2><p>Measured Firestore data and server-side AI interpretation</p></div></div>
    <div className="panel report-form">
      <h3>Generate report</h3>
      <div className="filter-row">
        <select aria-label="Report scope" value={scopeId?`${scopeType}:${scopeId}`:scopeType} onChange={event=>{const [type,id]=event.target.value.split(':');setScopeType(type||event.target.value);setScopeId(id||'')}}>
          <option value="all-locations">All locations</option>
          {locations.map(location=><option key={location.id} value={`location:${location.id}`}>Location: {location.name}</option>)}
          <option value="all-modules">All modules</option>
          {modules.map(module=><option key={module.id} value={`module:${module.id}`}>Module: {module.name}</option>)}
        </select>
        <select aria-label="Report period" value={period} onChange={event=>setPeriod(event.target.value)}>
          <option value="24h">Last 24 hours</option>
          <option value="7d">Last 7 days</option>
          <option value="30d">Last 30 days</option>
        </select>
        <button type="button" className="primary-button" onClick={generate} disabled={generating||!user?.uid||((scopeType==='module'||scopeType==='location')&&!scopeId)}>{generating?'Generating…':'Generate report'}</button>
      </div>
      <small className="phase-note">Reports use only stored readings. Predictions are omitted or limited when data is insufficient. The backend must have SMARTAIR_AI_PROVIDER=gemini, SMARTAIR_AI_API_KEY and SMARTAIR_AI_MODEL configured.</small>
    </div>
    {error&&<div className="form-error" role="alert">{error}</div>}
    {success&&<div className="auth-message" role="status">{success}</div>}
    {loading?<div className="panel report-output"><div className="empty-state"><div className="spinner"/><h3>Loading saved reports…</h3></div></div>:
     !reports.length?<div className="panel report-output"><div className="empty-state"><FileText size={38}/><h3>No saved reports</h3><p>Generate a report to save the first record in your Firestore account.</p></div></div>:
     <>
       <section className="panel latest-report-panel">
         <div className="panel-header"><div><h3>Latest report</h3><p>Most recently generated saved report</p></div><div className="report-badge">LATEST</div></div>
         <article className="latest-report-card">
           <h3>{reports[0].title||'Untitled report'}</h3>
           <div className="report-meta-grid">
             <span><small>Location</small><strong>{reportScopeLabel(reports[0])}</strong></span>
             <span><small>Module</small><strong>{reportModuleLabel(reports[0])}</strong></span>
             <span><small>Generated</small><strong>{formatReadingTimestamp(reports[0].createdAt)}</strong></span>
             <span><small>Reporting period</small><strong>{reportPeriodLabel(reports[0])}</strong></span>
           </div>
           <div className="report-card-actions">
             <button type="button" className="primary-button" onClick={()=>setSelectedReport(reports[0])}>View full report</button>
             <button type="button" className="secondary-button" onClick={()=>downloadPdf(reports[0])}>Download PDF</button>
           </div>
         </article>
       </section>
       <section className="panel previous-reports-panel">
         <div className="panel-header"><div><h3>Previous reports</h3><p>{Math.max(reports.length-1,0)} older saved report(s)</p></div></div>
         {reports.length>1?<div className="report-history-list">
           {reports.slice(1).map(report=><article className="report-history-row" key={report.id}>
             <div className="report-history-main">
               <h4>{report.title||'Untitled report'}</h4>
               <span>{reportScopeLabel(report)} · {reportModuleLabel(report)}</span>
             </div>
             <div className="report-history-dates">
               <span>{formatReadingTimestamp(report.createdAt)}</span>
               <small>{reportPeriodLabel(report)}</small>
             </div>
             <div className="report-history-actions">
               <button type="button" className="text-button" onClick={()=>setSelectedReport(report)}>View</button>
               <button type="button" className="text-button" onClick={()=>downloadPdf(report)}>PDF</button>
             </div>
           </article>)}
         </div>:<div className="empty-state report-history-empty"><h3>No previous reports</h3><p>Older generated reports will appear here.</p></div>}
         {hasMore&&<div className="report-load-more"><button type="button" className="secondary-button" onClick={loadMore} disabled={loadingMore}>{loadingMore?'Loading…':'Load more reports'}</button></div>}
       </section>
     </>}
    <Modal open={Boolean(selectedReport)} onClose={()=>setSelectedReport(null)} title={selectedReport?.title||'Report details'} subtitle={selectedReport?`${reportScopeLabel(selectedReport)} · ${reportModuleLabel(selectedReport)} · ${reportPeriodLabel(selectedReport)}`:''} className="smartair-report-modal">
      {selectedReport&&<>
        <div className="smartair-report-detail">
          <div className="report-detail-meta"><span>Generated {formatReadingTimestamp(selectedReport.createdAt)}</span><span>{reportPeriodLabel(selectedReport)}</span></div>
          {selectedReport.content&&<ReportMarkdown content={selectedReport.content}/>}
          {selectedReport.measured?.dataQuality&&<section><h4>Data quality and limitations</h4><p>{selectedReport.measured.dataQuality.readingCount} timestamped readings across {selectedReport.measured.dataQuality.moduleCount} modules. {selectedReport.measured.dataQuality.missingTimestampCount} readings lacked usable timestamps. MQ-7 and MQ-9 values are raw counts/voltage and are not calibrated ppm.</p></section>}
        </div>
        <div className="smartair-modal-footer"><button type="button" className="secondary-button" onClick={()=>setSelectedReport(null)}>Close</button><button type="button" className="primary-button" onClick={()=>downloadPdf(selectedReport)}>Download PDF</button></div>
      </>}
    </Modal>
  </>;
}

function Alerts() {
  const {modules,locations}=useData();
  const {user,firebaseConfigured}=useAuth();
  const setNotificationCount=useContext(AlertNotificationContext);
  const [alerts,setAlerts]=useState([]);
  const [rules,setRules]=useState([]);
  const [summary,setSummary]=useState({active:0,critical:0,acknowledged:0,resolved:0,unread:0});
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [ruleError,setRuleError]=useState('');
  const [severity,setSeverity]=useState('all');
  const [status,setStatus]=useState('all');
  const [moduleFilter,setModuleFilter]=useState('all');
  const [locationFilter,setLocationFilter]=useState('all');
  const [ruleOpen,setRuleOpen]=useState(false);
  const [editingRule,setEditingRule]=useState(null);
  const [actionId,setActionId]=useState('');
  const [hasMore,setHasMore]=useState(false);
  const [nextCursor,setNextCursor]=useState(null);
  const [reload,setReload]=useState(0);
  const [ruleForm,setRuleForm]=useState({
    name:'',
    type:'threshold',
    sensor:'temperature',
    operator:'above',
    threshold:'',
    moduleScope:'all',
    moduleId:'',
    locationScope:'all',
    locationId:'',
    severity:'high',
    persistenceCount:'2',
    cooldownMinutes:'5'
  });
  const thresholdSensors=[
    ['temperature','Temperature','°C'],
    ['humidity','Humidity','%'],
    ['mq7Raw','MQ-7 CO-related response','raw counts · uncalibrated'],
    ['mq7Voltage','MQ-7 voltage','V'],
    ['mq9Raw','MQ-9 combustible-gas-related response','raw counts · uncalibrated'],
    ['mq9Voltage','MQ-9 voltage','V']
  ];
  const healthSensors=[
    ['temperature','DHT22 temperature'],
    ['humidity','DHT22 humidity'],
    ['ads1115','ADS1115'],
    ['mq7','MQ-7'],
    ['mq9','MQ-9']
  ];

  useEffect(()=>{
    setAlerts([]);
    setRules([]);
    if(!firebaseConfigured){setError('Firebase is not configured. Alerts and rules cannot be loaded.');setLoading(false);return undefined}
    if(!user?.uid){setError('Sign in to load alerts and rules.');setLoading(false);return undefined}
    setError('');
    setLoading(true);
    let active=true;
    const load=async()=>{
      try{
        const [page,ruleItems,counts]=await Promise.all([
          listAlerts(user,{
            limit:50,
            severity,
            status,
            moduleId:moduleFilter,
            locationId:locationFilter
          }),
          listAlertRules(user),
          getAlertSummary(user)
        ]);
        if(!active)return;
        setAlerts(page.alerts);
        setHasMore(page.hasMore);
        setNextCursor(page.nextCursor);
        setRules(ruleItems);
        setSummary(counts);
        setNotificationCount(counts.unread);
      }catch(loadError){
        if(active)setError(`Alerts could not be loaded from the SmartAir API: ${loadError.message}`);
      }finally{
        if(active)setLoading(false);
      }
    };
    void load();
    return()=>{active=false};
  },[user?.uid,firebaseConfigured,severity,status,moduleFilter,locationFilter,reload]);

  const markRead=async id=>{
    setActionId(id);
    try{await markAlertRead(id,user);setReload(value=>value+1)}catch(actionError){setError(`Alert could not be marked as read: ${actionError.message}`)}
    finally{setActionId('')}
  };
  const markAll=async()=>{
    const unread=alerts.filter(item=>!item.isRead);
    try{
      await Promise.all(unread.map(item=>markAlertRead(item.id,user)));
      setReload(value=>value+1);
    }catch(actionError){setError(`Alerts could not be marked as read: ${actionError.message}`)}
  };
  const toggleRule=async rule=>{
    try{await updateAlertRule(rule.id,{enabled:!rule.enabled},user);setReload(value=>value+1)}catch(actionError){setError(`Alert rule could not be updated: ${actionError.message}`)}
  };
  const archiveRule=async rule=>{
    if(!window.confirm(`Archive "${rule.name}"?`))return;
    try{await archiveAlertRule(rule.id,user);setReload(value=>value+1)}catch(actionError){setError(`Alert rule could not be archived: ${actionError.message}`)}
  };
  const editRule=rule=>{
    setEditingRule(rule);
    setRuleForm({
      name:rule.name||'',
      type:rule.type||'threshold',
      sensor:rule.sensor||'temperature',
      operator:rule.operator||'above',
      threshold:rule.threshold==null?'':String(rule.threshold),
      moduleScope:rule.moduleScope||'all',
      moduleId:rule.moduleId||'',
      locationScope:rule.locationScope||'all',
      locationId:rule.locationId||'',
      severity:rule.severity||'medium',
      persistenceCount:String(rule.persistenceCount||2),
      cooldownMinutes:String(Math.floor((rule.cooldownMs||0)/60_000))
    });
    setRuleError('');
    setRuleOpen(true);
  };
  const runAlertAction=async(action,id)=>{
    setActionId(id);
    try{
      if(action==='acknowledge')await acknowledgeAlert(id,user);
      else await resolveAlert(id,user);
      setReload(value=>value+1);
    }catch(actionError){setError(`Alert could not be ${action}d: ${actionError.message}`)}
    finally{setActionId('')}
  };
  const createRule=async event=>{
    event.preventDefault();
    const isThreshold=ruleForm.type==='threshold';
    const isHealth=ruleForm.type==='sensor_health';
    const selectedThreshold=thresholdSensors.find(([key])=>key===ruleForm.sensor);
    const threshold=Number(ruleForm.threshold);
    if(isThreshold&&(!Number.isFinite(threshold)||ruleForm.threshold==='')){setRuleError('Enter a valid numeric threshold.');return}
    if(ruleForm.moduleScope==='module'&&!modules.some(module=>module.id===ruleForm.moduleId)){
      setRuleError('Select a module from your Firestore account.');
      return;
    }
    if(ruleForm.locationScope==='location'&&!locations.some(location=>location.id===ruleForm.locationId)){
      setRuleError('Select a location from your Firestore account.');
      return;
    }
    const sensorLabel=isThreshold
      ? selectedThreshold?.[1]
      : isHealth?healthSensors.find(([key])=>key===ruleForm.sensor)?.[1]:'Device';
    const operator=isThreshold?ruleForm.operator:isHealth?'unhealthy':'offline';
    const unit=isThreshold?selectedThreshold?.[2]:null;
    const thresholdValue=isThreshold?threshold:null;
    setSaving(true);
    setRuleError('');
    try{
      const rulePayload={
        name:ruleForm.name.trim()||(isThreshold
          ?`${sensorLabel} ${operator} ${thresholdValue} ${unit}`
          :isHealth?`${sensorLabel} health alert`:'Module offline alert'),
        type:ruleForm.type,
        sensor:ruleForm.type==='device_offline'?'device':ruleForm.sensor,
        moduleScope:ruleForm.moduleScope,
        moduleId:ruleForm.moduleScope==='module'?ruleForm.moduleId:null,
        locationScope:ruleForm.locationScope,
        locationId:ruleForm.locationScope==='location'?ruleForm.locationId:null,
        operator,
        threshold:thresholdValue,
        unit,
        severity:ruleForm.severity,
        enabled:editingRule?editingRule.enabled:true,
        persistenceCount:ruleForm.type==='device_offline'?1:Math.max(2,Number(ruleForm.persistenceCount)||2),
        cooldownMs:Math.max(0,Number(ruleForm.cooldownMinutes)||0)*60_000
      };
      if(editingRule)await updateAlertRule(editingRule.id,rulePayload,user);
      else await createAlertRule(rulePayload,user);
      setRuleOpen(false);
      setEditingRule(null);
      setRuleForm(current=>({...current,threshold:''}));
      setReload(value=>value+1);
    }catch(saveError){setRuleError(`Alert rule could not be ${editingRule?'updated':'saved'}: ${saveError.message}`)}
    finally{setSaving(false)}
  };
  const loadMore=async()=>{
    if(!nextCursor)return;
    try{
      const page=await listAlerts(user,{
        limit:50,
        cursor:nextCursor,
        severity,
        status,
        moduleId:moduleFilter,
        locationId:locationFilter
      });
      setAlerts(current=>[...current,...page.alerts]);
      setHasMore(page.hasMore);
      setNextCursor(page.nextCursor);
    }catch(loadError){setError(`More alerts could not be loaded: ${loadError.message}`)}
  };
  const unreadCount=summary.unread;
  return <>
    <div className="toolbar"><div><h2>Alerts</h2><p>Persistent alerts evaluated from authenticated readings and device status</p></div><button className="primary-button" onClick={()=>{setEditingRule(null);setRuleForm({name:'',type:'threshold',sensor:'temperature',operator:'above',threshold:'',moduleScope:'all',moduleId:'',locationScope:'all',locationId:'',severity:'high',persistenceCount:'2',cooldownMinutes:'5'});setError('');setRuleError('');setRuleOpen(true)}} disabled={!user}><Plus size={18}/>Configure rule</button></div>
    {error&&<div className="form-error" role="alert">{error}</div>}
    <div className="alert-summary-grid">
      <div className="panel"><span>Active</span><strong>{summary.active}</strong></div>
      <div className="panel"><span>Critical</span><strong>{summary.critical}</strong></div>
      <div className="panel"><span>Acknowledged</span><strong>{summary.acknowledged}</strong></div>
      <div className="panel"><span>Unread</span><strong>{summary.unread}</strong></div>
    </div>
    <div className="filter-row alert-filters">
      <select aria-label="Alert status" value={status} onChange={event=>setStatus(event.target.value)}><option value="all">All statuses</option><option value="active">Active</option><option value="acknowledged">Acknowledged</option><option value="resolved">Resolved</option></select>
      <select aria-label="Alert severity" value={severity} onChange={event=>setSeverity(event.target.value)}><option value="all">All severity</option><option value="critical">Critical</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select>
      <select aria-label="Alert module" value={moduleFilter} onChange={event=>setModuleFilter(event.target.value)}><option value="all">All modules</option>{modules.map(module=><option key={module.id} value={module.id}>{module.name}</option>)}</select>
      <select aria-label="Alert location" value={locationFilter} onChange={event=>setLocationFilter(event.target.value)}><option value="all">All locations</option>{locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</select>
      <button className="secondary-button" onClick={markAll} disabled={!unreadCount||loading}>Mark visible read</button>
    </div>
    {loading?<div className="empty-state"><div className="spinner"/><h3>Loading alerts…</h3></div>:<div className="alert-layout">
      <div className="panel"><div className="panel-header"><div><h3>Recent alerts</h3><p>{unreadCount} unread across your account</p></div></div>
        <div className="alert-list">{alerts.length?alerts.map(item=>{
          const module=modules.find(candidate=>candidate.id===item.moduleId);
          const location=locations.find(candidate=>candidate.id===item.locationId);
          const level=String(item.severity||'').toLowerCase();
          return <div className={item.isRead?'alert-row':'alert-row unread'} key={item.id}>
            <div className={`alert-severity ${level}`}><AlertTriangle size={18}/></div>
            <div className="alert-main"><div><strong>{item.title||item.sensor||'Alert'}</strong><span className={`severity-pill ${level}`}>{item.severity||'Unspecified'}</span><span className={`alert-status ${item.status}`}>{item.status}</span></div>
              <p>{module?.name||item.deviceId||'Module unavailable'} · {location?.name||'Location unavailable'}</p>
              <small>{item.message||'No additional alert details.'} · {formatReadingTimestamp(item.lastTriggeredAt||item.createdAt)}</small>
            </div>
            <div className="alert-actions">
              {!item.isRead&&<button className="text-button" disabled={actionId===item.id} onClick={()=>markRead(item.id)}>Mark read</button>}
              {item.status==='active'&&<button className="text-button" disabled={actionId===item.id} onClick={()=>runAlertAction('acknowledge',item.id)}>Acknowledge</button>}
              {item.status!=='resolved'&&<button className="text-button" disabled={actionId===item.id} onClick={()=>runAlertAction('resolve',item.id)}>Resolve</button>}
            </div>
          </div>;
        }):<div className="empty-state"><h3>No matching alerts</h3><p>{status==='active'?'No active alert records match these filters.':'No alert records match these filters.'}</p></div>}
          {hasMore&&<div className="load-more"><button className="secondary-button" onClick={loadMore}>Load more</button></div>}
        </div>
      </div>
      <div className="panel rules-panel"><div className="panel-header"><div><h3>Alert rules</h3><p>Thresholds, sensor health and offline status</p></div></div>{rules.length?rules.map(rule=><div className="rule-row" key={rule.id}>
        <span>{rule.name||'Unnamed rule'}<small>{rule.type?.replace('_',' ')||'threshold'}{rule.moduleId?` · ${modules.find(module=>module.id===rule.moduleId)?.name||'Module unavailable'}`:''}</small></span>
        <div className="rule-actions"><label className="toggle"><input aria-label={`Enable ${rule.name||'alert rule'}`} type="checkbox" checked={Boolean(rule.enabled)} onChange={()=>toggleRule(rule)}/><i /></label><button className="text-button" onClick={()=>editRule(rule)}>Edit</button><button className="text-button" onClick={()=>archiveRule(rule)}>Archive</button></div>
      </div>):<div className="empty-state"><p>No alert rules configured.</p></div>}</div>
    </div>}
    <Modal open={ruleOpen} onClose={()=>{setRuleOpen(false);setEditingRule(null)}} title={editingRule?'Edit alert rule':'Configure alert rule'} subtitle="Rules are evaluated from authenticated readings and authoritative module status." className="smartair-small-modal">
      <form onSubmit={createRule}>
        <div className="form-grid">
          <label>Rule name<input aria-label="Rule name" value={ruleForm.name} maxLength="120" onChange={event=>setRuleForm(current=>({...current,name:event.target.value}))} placeholder="Optional descriptive name"/></label>
          <label>Alert type<select aria-label="Alert type" value={ruleForm.type} onChange={event=>setRuleForm(current=>({...current,type:event.target.value,sensor:event.target.value==='sensor_health'?'ads1115':event.target.value==='threshold'?'temperature':current.sensor}))}><option value="threshold">Measurement threshold</option><option value="sensor_health">Sensor health</option><option value="device_offline">Module offline</option></select></label>
          {ruleForm.type==='threshold'&&<><label>Measurement<select aria-label="Measurement" value={ruleForm.sensor} onChange={event=>setRuleForm(current=>({...current,sensor:event.target.value}))}>{thresholdSensors.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><label>Condition<select value={ruleForm.operator} onChange={event=>setRuleForm(current=>({...current,operator:event.target.value}))}><option value="above">Above</option><option value="below">Below</option></select></label><label>Threshold ({thresholdSensors.find(([key])=>key===ruleForm.sensor)?.[2]})<input type="number" step="any" value={ruleForm.threshold} onChange={event=>setRuleForm(current=>({...current,threshold:event.target.value}))} required /></label></>}
          {ruleForm.type==='sensor_health'&&<label>Sensor<select aria-label="Sensor health condition" value={ruleForm.sensor} onChange={event=>setRuleForm(current=>({...current,sensor:event.target.value}))}>{healthSensors.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>}
          <label>Severity<select value={ruleForm.severity} onChange={event=>setRuleForm(current=>({...current,severity:event.target.value}))}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option></select></label>
          {ruleForm.type!=='device_offline'&&<label>Consecutive observations<input aria-label="Consecutive observations" type="number" min="2" max="10" value={ruleForm.persistenceCount} onChange={event=>setRuleForm(current=>({...current,persistenceCount:event.target.value}))} required /></label>}
          <label>Cooldown (minutes)<input aria-label="Cooldown minutes" type="number" min="0" max="1440" value={ruleForm.cooldownMinutes} onChange={event=>setRuleForm(current=>({...current,cooldownMinutes:event.target.value}))}/></label>
          <label>Module scope<select aria-label="Module scope" value={ruleForm.moduleScope} onChange={event=>setRuleForm(current=>({...current,moduleScope:event.target.value,moduleId:''}))}><option value="all">All modules</option><option value="module">One module</option></select></label>
          {ruleForm.moduleScope==='module'&&<label>Module<select aria-label="Rule module" value={ruleForm.moduleId} onChange={event=>setRuleForm(current=>({...current,moduleId:event.target.value}))} required><option value="">Select module</option>{modules.filter(module=>!module.archived&&!module.disabled).map(module=><option key={module.id} value={module.id}>{module.name}</option>)}</select></label>}
          <label>Location scope<select aria-label="Location scope" value={ruleForm.locationScope} onChange={event=>setRuleForm(current=>({...current,locationScope:event.target.value,locationId:''}))}><option value="all">All locations</option><option value="location">One location</option></select></label>
          {ruleForm.locationScope==='location'&&<label>Location<select aria-label="Rule location" value={ruleForm.locationId} onChange={event=>setRuleForm(current=>({...current,locationId:event.target.value}))} required><option value="">Select location</option>{locations.filter(location=>!location.archived).map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label>}
        </div>
        {ruleError&&<div className="form-error" role="alert">{ruleError}</div>}
        <div className="smartair-modal-footer"><button type="button" className="secondary-button" onClick={()=>{setRuleOpen(false);setEditingRule(null)}}>Cancel</button><button className="primary-button" type="submit" disabled={saving}>{saving?'Saving…':editingRule?'Save changes':'Save rule'}</button></div>
      </form>
    </Modal>
  </>;
}

function Settings() {
  const {user,updateAccountProfile,firebaseConfigured}=useAuth();
  const usagePolicy=useFirestoreUsagePolicy();
  const [serverUsage,setServerUsage]=useState(null);
  const [serverUsageError,setServerUsageError]=useState('');
  const [displayName,setDisplayName]=useState(user?.displayName||'');
  const [dark,setDark]=useState(()=>localStorage.getItem('smartair_theme')==='dark');
  const [prefs,setPrefs]=useState(null);
  const [prefsSaved,setPrefsSaved]=useState(false);
  const [prefsLoading,setPrefsLoading]=useState(true);
  const [prefsError,setPrefsError]=useState('');
  const [profileError,setProfileError]=useState('');
  const [message,setMessage]=useState('');
  const refreshServerUsage=usePollingTask(async({signal,isActive})=>{
    try{
      const estimate=await getFirestoreUsageEstimate(user,{signal});
      if(isActive()){setServerUsage(estimate);setServerUsageError('')}
    }catch(error){
      if(error?.name!=='AbortError'&&isActive())setServerUsageError(error.message);
    }
  },user?.uid||'',{enabled:Boolean(user?.uid),intervalMs:0});
  const setTheme=value=>{setDark(value);localStorage.setItem('smartair_theme',value?'dark':'light');document.querySelector('.app')?.classList.toggle('dark',value);window.dispatchEvent(new CustomEvent('smartair-theme-change',{detail:value?'dark':'light'}))};
  useEffect(()=>{
    setDisplayName(user?.displayName||'');
    if(!firebaseConfigured){setPrefsError('Firebase is not configured. Preferences cannot be loaded.');setPrefsLoading(false);return undefined}
    if(!user?.uid){setPrefsError('Sign in to load your preferences.');setPrefsLoading(false);return undefined}
    setPrefsError('');
    setPrefsLoading(true);
    return subscribeUserPreferences(user.uid,value=>{
      setPrefs({email:true,alerts:true,reading:true,retention:'12 months',...value});
      setPrefsSaved(Boolean(value));
      setPrefsLoading(false);
    },loadError=>{
      setPrefsError(`Preferences could not be loaded from Firestore: ${loadError.message}`);
      setPrefsLoading(false);
    });
  },[user?.uid,firebaseConfigured]);
  const saveProfile=async()=>{
    setProfileError('');
    setMessage('');
    if(!displayName.trim()){setProfileError('Display name is required.');return}
    try{await updateAccountProfile(displayName.trim());setMessage('Profile updated in Firebase Authentication.')}
    catch(saveError){setProfileError(`Profile could not be updated: ${saveError.message}`)}
  };
  const savePrefs=async()=>{
    setPrefsError('');
    setMessage('');
    if(!prefs||!user?.uid){setPrefsError('Sign in before saving preferences.');return}
    try{await saveUserPreferences(user.uid,prefs);setPrefsSaved(true);setMessage('Preferences saved to Firestore.')}
    catch(saveError){setPrefsError(`Preferences could not be saved: ${saveError.message}`)}
  };
  const initials=(displayName||user?.email||'U').split(/[ @]/).filter(Boolean).map(part=>part[0]).join('').slice(0,2).toUpperCase();
  return <>
    <div className="toolbar"><div><h2>Settings</h2><p>Firebase account and saved preferences</p></div></div>
    {message&&<div className="form-success" role="status">{message}</div>}
    <div className="settings-grid">
      <div className="panel settings-card"><h3>Firebase profile</h3><div className="profile-edit"><div className="avatar large">{initials}</div><div><strong>{displayName||'No display name set'}</strong><p>{user?.email||'Unavailable'}</p></div></div>
        <label>Display name<input value={displayName} onChange={event=>setDisplayName(event.target.value)}/></label>
        <label>Email<input type="email" value={user?.email||''} readOnly /></label>
        {profileError&&<div className="form-error" role="alert">{profileError}</div>}
        <button className="primary-button" onClick={saveProfile} disabled={!user}>Save profile</button>
      </div>
      <div className="panel settings-card"><h3>Preferences</h3>
        <div className="rule-row"><span>Dark theme <small>Stored in this browser</small></span><label className="toggle"><input aria-label="Dark theme" type="checkbox" checked={dark} onChange={event=>setTheme(event.target.checked)} /><i /></label></div>
        {prefsLoading?<p>Loading saved preferences…</p>:prefsError?<div className="form-error" role="alert">{prefsError}</div>:prefs&&<>
          <p className="preference-status">{prefsSaved?'Saved in Firestore':'Default values; save to create your Firestore preferences.'}</p>
          <div className="rule-row"><span>Email notification preference <small>Email delivery is not configured</small></span><label className="toggle"><input aria-label="Email notifications preference" type="checkbox" checked={Boolean(prefs.email)} onChange={event=>setPrefs({...prefs,email:event.target.checked})}/><i /></label></div>
          <div className="rule-row"><span>Alert notifications</span><label className="toggle"><input aria-label="Alert notifications" type="checkbox" checked={Boolean(prefs.alerts)} onChange={event=>setPrefs({...prefs,alerts:event.target.checked})}/><i /></label></div>
          <div className="rule-row"><span>Reading update preference</span><label className="toggle"><input aria-label="Reading update preference" type="checkbox" checked={Boolean(prefs.reading)} onChange={event=>setPrefs({...prefs,reading:event.target.checked})}/><i /></label></div>
          <label>Data retention<select value={prefs.retention} onChange={event=>setPrefs({...prefs,retention:event.target.value})}><option>12 months</option><option>24 months</option><option>Indefinite</option></select></label>
          <button className="primary-button" style={{marginTop:14}} onClick={savePrefs}>Save preferences</button>
        </>}
      </div>
    </div>
    <div className="panel settings-card usage-estimate-panel">
      <div className="panel-header"><div><h3>Firestore usage estimates</h3><p>Application-side estimates only; Firebase Console remains the billing source of truth.</p></div><button type="button" className="secondary-button" onClick={refreshServerUsage} disabled={!user}><RefreshCw size={15}/>Refresh estimate</button></div>
      <div className="usage-estimate-grid">
        <div><strong>Browser tab</strong><small>Resets at UTC day boundary; does not include backend API operations.</small><span>{usagePolicy.documentReadsEstimated.toLocaleString()} estimated reads · {usagePolicy.documentWritesEstimated.toLocaleString()} writes · {usagePolicy.documentDeletesEstimated.toLocaleString()} deletes</span><span>{usagePolicy.queryExecutions.toLocaleString()} query executions · {usagePolicy.percentUsed}% of configured estimate limit · {usagePolicy.level.replace(/_/g,' ')}</span></div>
        <div><strong>Backend process</strong><small>{serverUsage?.source||'Not loaded'} · in-memory counter; process restart resets it.</small>{serverUsageError?<span className="form-error" role="alert">{serverUsageError}</span>:serverUsage?<><span>{serverUsage.documentReadsEstimated.toLocaleString()} estimated reads · {serverUsage.documentWritesEstimated.toLocaleString()} writes · {serverUsage.documentDeletesEstimated.toLocaleString()} deletes</span><span>{serverUsage.queryExecutions.toLocaleString()} query executions · {serverUsage.queriesWithoutReadEstimate.toLocaleString()} queries without a document-read estimate · {serverUsage.percentUsed}% · {serverUsage.level.replace(/_/g,' ')}</span></>:<span>Loading backend estimate…</span>}</div>
      </div>
      <p className="history-notice">Query executions are not equivalent to billed reads. These partial application-side counters may differ from actual Firebase billing metrics.</p>
    </div>
  </>;
}

export function AuthPage() {
  const {login,register,resetPassword}=useAuth();
  const [mode,setMode]=useState('login');
  const [email,setEmail]=useState('');
  const [password,setPassword]=useState('');
  const [showPassword,setShowPassword]=useState(false);
  const [message,setMessage]=useState('');
  const changeMode=nextMode=>{setMode(nextMode);setShowPassword(false);setMessage('')};
  const submit=async e=>{
    e.preventDefault();setMessage('');
    try{
      if(mode==='reset'){await resetPassword(email);setMessage('Password reset email requested.')}
      else if(mode==='register'){await register(email,password);setMessage('Account created.')}
      else await login(email,password);
    }catch(error){setMessage(error.message)}
  };
  return <div className="auth-page"><form className="auth-card" onSubmit={submit}><div className="brand auth-brand"><div className="brand-mark"><Wind size={21}/></div><span>Smart<span>Air</span></span></div><h2>{mode==='register'?'Create account':mode==='reset'?'Reset password':'Sign in'}</h2>{message&&<div className="auth-message">{message}</div>}<div className="auth-field"><label htmlFor="auth-email">Email</label><input id="auth-email" type="email" required value={email} onChange={e=>setEmail(e.target.value)} /></div>{mode!=='reset'&&<div className="auth-field"><label htmlFor="auth-password">Password</label><div className="auth-password-field"><input id="auth-password" type={showPassword?'text':'password'} autoComplete={mode==='register'?'new-password':'current-password'} required minLength={6} value={password} onChange={e=>setPassword(e.target.value)} /><button className="auth-password-toggle" type="button" aria-label={showPassword?'Hide password':'Show password'} aria-pressed={showPassword} onClick={()=>setShowPassword(visible=>!visible)}>{showPassword?<EyeOff size={18}/>:<Eye size={18}/>}</button></div></div>}<button className="primary-button full-button" type="submit">{mode==='register'?'Create account':mode==='reset'?'Send reset link':'Sign in'}</button><div className="auth-links">{mode==='login'?<><button type="button" onClick={()=>changeMode('register')}>Create account</button><button type="button" onClick={()=>changeMode('reset')}>Forgot password</button></>:<button type="button" onClick={()=>changeMode('login')}>Back to sign in</button>}</div></form></div>;
}

function ProtectedApp(){
  const {user,loading,firebaseConfigured}=useAuth();
  if(loading)return <div className="empty-state auth-loading"><div className="spinner"/></div>;
  if(firebaseConfigured&&!user)return <AuthPage/>;
  return <BrowserRouter><Shell><Routes><Route path="/" element={<Dashboard/>}/><Route path="/modules" element={<Modules/>}/><Route path="/locations" element={<Locations/>}/><Route path="/live" element={<Live/>}/><Route path="/analytics" element={<Analytics/>}/><Route path="/reports" element={<Reports/>}/><Route path="/alerts" element={<Alerts/>}/><Route path="/settings" element={<Settings/>}/><Route path="*" element={<Navigate to="/" replace/>}/></Routes></Shell></BrowserRouter>;
}

export default function App() {
  return <AuthProvider><DataProvider><ProtectedApp/></DataProvider></AuthProvider>;
}
