import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity, AlertTriangle, BarChart3, Bell, ChevronDown, Cpu, FileText, Gauge, LayoutDashboard,
  MapPin, Menu, Moon, Plus, Search, Settings as SettingsIcon, Sun, Thermometer, Droplets, Wind, X, Eye, EyeOff
} from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { AuthProvider, useAuth } from './context/AuthContext';
import { DataProvider, useData } from './context/DataContext';
import DeviceProvisioning from './components/DeviceProvisioning';
import { getModuleHistory, getModuleReadings, getModuleReadingsInRange } from './services/backendApi';
import {
  createUserAlertRule,
  markUserAlertRead,
  saveUserPreferences,
  subscribeUserAlerts,
  subscribeUserAlertRules,
  subscribeUserPreferences,
  subscribeUserReports,
  updateUserAlertRule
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
  const {user,logout}=useAuth();
  const title = navItems.find(([, path]) => path === location.pathname)?.[0] || 'SmartAir';
  const setTheme = value => { setDark(value); localStorage.setItem('smartair_theme', value ? 'dark' : 'light'); };
  useEffect(() => { const sync=e=>setDark(e.detail==='dark');window.addEventListener('smartair-theme-change',sync);return()=>window.removeEventListener('smartair-theme-change',sync)},[]);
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
            <button className="icon-button notification" aria-label="Alerts" onClick={() => navigate('/alerts')}><Bell size={18} /></button>
            <div className="profile-wrap"><button className="profile" onClick={() => setProfileOpen(!profileOpen)}><div className="avatar">{user?.email?.slice(0,2).toUpperCase()||'U'}</div><div><strong>{user?.displayName||user?.email||'Signed-in user'}</strong><small>Firebase account</small></div><ChevronDown size={14} /></button>{profileOpen && <div className="profile-menu"><button onClick={() => { setProfileOpen(false); navigate('/settings'); }}>Profile & settings</button>{user&&<button onClick={async()=>{setProfileOpen(false);await logout()}}>Sign out</button>}</div>}</div>
          </div>
        </header>
        <main>{error&&<div className="firebase-error" role="alert"><strong>Firebase data unavailable</strong><span>{error}</span></div>}{statusConfigError&&<div className="history-notice" role="status">{statusConfigError}</div>}{children}</main>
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
    { key: 'mq7', name: 'MQ-7' },
    { key: 'mq9', name: 'MQ-9' },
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
  const [scope, setScope] = useState('all');
  const [latestReadings,setLatestReadings]=useState({});
  const [latestErrors,setLatestErrors]=useState([]);
  const [latestLoading,setLatestLoading]=useState(false);
  const [history,setHistory]=useState({entries:[],range:null,error:'',backfillComplete:true});
  const [historyLoading,setHistoryLoading]=useState(false);
  const moduleIds=modules.map(module=>module.id).join('|');
  const selectedModules=scope==='all'?modules:modules.filter(module=>module.id===scope);
  const selectedIds=selectedModules.map(module=>module.id).join('|');

  useEffect(()=>{
    if(!user?.uid||loading||!moduleIds){
      setLatestReadings({});
      setLatestErrors([]);
      setLatestLoading(Boolean(user?.uid&&loading));
      return undefined;
    }
    let active=true;
    const refresh=async()=>{
      const results=await Promise.all(moduleIds.split('|').map(async moduleId=>{
        try{
          const readings=await getModuleReadings(moduleId,user,1);
          return {moduleId,reading:readings[0]||null,error:''};
        }catch(error){
          return {moduleId,reading:null,error:error.message};
        }
      }));
      if(active){
        setLatestReadings(Object.fromEntries(results.filter(item=>item.reading).map(item=>[item.moduleId,item.reading])));
        setLatestErrors(results.filter(item=>item.error).map(item=>item.error));
        setLatestLoading(false);
      }
    };
    setLatestLoading(true);
    refresh();
    const interval=window.setInterval(refresh,10000);
    return()=>{active=false;window.clearInterval(interval)};
  },[user,loading,moduleIds]);

  useEffect(()=>{
    if(!user?.uid||loading){
      setHistory({entries:[],range:null,error:'',backfillComplete:true});
      setHistoryLoading(false);
      return undefined;
    }
    if(!selectedIds){
      setHistory({entries:[],range:null,error:'',backfillComplete:true});
      setHistoryLoading(false);
      return undefined;
    }
    let active=true;
    let firstLoad=true;
    const refresh=async()=>{
      const end=new Date();
      const range=getHistoryRange('24h','','',end);
      if(firstLoad)setHistoryLoading(true);
      const results=await Promise.all(selectedIds.split('|').map(async moduleId=>{
        try{
          const data=await getModuleHistory(moduleId,user,range);
          return {moduleId,history:data};
        }catch(error){
          return {moduleId,error:error.message};
        }
      }));
      if(!active)return;
      const entries=results.filter(item=>item.history);
      const failures=results.filter(item=>item.error);
      setHistory({
        entries,
        range,
        error:failures.length?`${failures.length} module history request(s) failed: ${failures.map(item=>item.error).join('; ')}`:'',
        backfillComplete:entries.every(item=>item.history.backfillComplete)
      });
      setHistoryLoading(false);
      firstLoad=false;
    };
    refresh();
    const interval=window.setInterval(refresh,60000);
    return()=>{active=false;window.clearInterval(interval)};
  },[user,loading,selectedIds]);

  const historyEntries=history.entries.map(entry=>({
    ...entry,
    module:modules.find(module=>module.id===entry.moduleId)||{id:entry.moduleId,name:entry.moduleId}
  }));
  const historyView=history.range?buildHistoryView(historyEntries,'temperature',history.range):null;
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
        <div className="panel-header"><div><h3>Temperature trend</h3><p>Actual Firestore readings · Temperature (°C) · Last 24 hours · {chartScope}</p></div><NavLink className="text-button" to="/analytics">View analytics</NavLink></div>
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
      <div className="panel readings-panel"><div className="panel-header"><div><h3>Latest readings</h3><p>Across active modules</p></div></div>
        <div className="reading-list">
          <div><span className="reading-dot orange"><Thermometer size={16} /></span><p>Temperature<strong>{average('temperature') ?? 'Unavailable'} °C</strong></p></div>
          <div><span className="reading-dot blue"><Droplets size={16} /></span><p>Humidity<strong>{average('humidity') ?? 'Unavailable'} %</strong></p></div>
          <div><span className="reading-dot purple"><Gauge size={16} /></span><p>MQ-7 raw reading<strong>{average('mq7Raw') ?? 'Unavailable'} raw</strong></p></div>
          <div><span className="reading-dot teal"><Gauge size={16} /></span><p>MQ-9 raw reading<strong>{average('mq9Raw') ?? 'Unavailable'} raw</strong></p></div>
        </div>
        {latestLoading&&<p className="history-notice">Loading latest readings…</p>}
        {latestErrors.length>0&&<div className="form-error" role="alert">{latestErrors.join('; ')}</div>}
      </div>
    </section>
    <section className="panel"><div className="panel-header"><div><h3>Monitoring modules</h3><p>{modules.length} registered devices · Firestore</p></div></div>{error?<div className="empty-state dashboard-empty" role="alert"><h3>Unable to load modules</h3><p>{error}</p></div>:loading?<div className="empty-state dashboard-empty"><h3>Loading modules…</h3></div>:modules.length?<div className="module-grid">{modules.map(m => <ModuleCard key={m.id} module={m} reading={latestReadings[m.id]} status={moduleStatus(m)} />)}</div>:<div className="empty-state dashboard-empty"><h3>No modules registered</h3><p>Register a module and connect its device to begin monitoring.</p></div>}</section>
  </>;
}

function ModuleCard({ module: m, reading, status }) {
  const {locations}=useData();
  const loc = locations.find(l => l.id === m.locationId);
  const lastData=formatReadingTimestamp(reading?.timestamp||m.lastSeenAt);
  const temperature=reading?.temperature==null?'Unavailable':`${reading.temperature} °C`;
  return <article className="module-card"><div className="module-card-head"><div className="device-icon"><Cpu size={21} /></div><StatusBadge status={status||m.status} /></div><h3>{m.name}</h3><span className="device-id">{m.deviceId}</span><p><MapPin size={14} />{loc?.name || 'Unassigned location'}</p><div className="module-meta"><span>Last reading<strong>{lastData}</strong></span><span>{readingDisplayLabel(status||m.status,'Temperature')}<strong>{temperature}</strong></span></div><div className="sensor-pills">{(m.sensors||[]).length?m.sensors.map(s => <span key={s}>{s}</span>):<span>No sensors configured</span>}</div><SensorHealthPanel diagnostics={m.sensorDiagnostics} compact/></article>;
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
  const selected=scope==='all'?modules:modules.filter(module=>module.id===scope);
  const selectedIds=selected.map(module=>module.id).join('|');

  useEffect(()=>{
    if(!user?.uid||modulesLoading||!selectedIds){
      setReadings({});
      setReadingErrors({});
      setReadingsLoading(false);
      return undefined;
    }
    let active=true;
    let firstLoad=true;
    const refresh=async()=>{
      if(firstLoad)setReadingsLoading(true);
      const results=await Promise.all(selectedIds.split('|').map(async moduleId=>{
        try{
          const items=await getModuleReadings(moduleId,user,1);
          return [moduleId,{reading:items[0]||null,error:''}];
        }catch(error){
          return [moduleId,{reading:null,error:error.message}];
        }
      }));
      if(active){
        setReadings(Object.fromEntries(results.map(([moduleId,result])=>[moduleId,result.reading])));
        setReadingErrors(Object.fromEntries(results.filter(([,result])=>result.error).map(([moduleId,result])=>[moduleId,result.error])));
        setReadingsLoading(false);
        firstLoad=false;
      }
    };
    refresh();
    const interval=window.setInterval(refresh,10000);
    return()=>{active=false;window.clearInterval(interval)};
  },[user,modulesLoading,selectedIds]);

  return <>
    <div className="toolbar"><div><h2>Live monitoring</h2><p>Actual readings from registered modules</p></div><div className="filter-row"><select aria-label="Live module" className="scope-select" value={scope} onChange={event=>setScope(event.target.value)}><option value="all">All modules</option>{modules.map(module=><option key={module.id} value={module.id}>{module.name} · {module.status==='never_connected'?'Never connected':module.status}</option>)}</select></div></div>
    <div className="panel">
      <div className="panel-header"><div><h3>Authenticated device readings</h3><p>Actual uploads only · refreshes every 10 seconds</p></div></div>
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
         return <section className="live-module" key={module.id}>
          <div className="live-empty-row"><div><strong>{module.name}</strong><span>{location?.name||'Unassigned location'} · {module.deviceId}</span></div><div><span>Last successful communication: {lastReceived}</span><StatusBadge status={status}/></div></div>
           {readingErrors[module.id]&&<div className="form-error" role="alert">{readingErrors[module.id]}</div>}
          {historical&&<p className="history-notice" role="status">The module is {status==='disabled'?'disabled':status==='never_connected'?'never connected':'offline'}. The most recent reading below is historical, not a current live value.</p>}
          {status==='offline'&&!reading&&<p className="history-notice" role="status">This module is offline. Its last successful communication was {lastReceived}; there is no current live reading.</p>}
          <SensorHealthPanel diagnostics={reading?.diagnostics||module.sensorDiagnostics}/>
          {reading?<div className="stats-grid live-grid">
            <MetricCard icon={Thermometer} label={readingDisplayLabel(status,'Temperature')} value={reading.temperature} unit="°C" tone="orange"/>
            <MetricCard icon={Droplets} label={readingDisplayLabel(status,'Humidity')} value={reading.humidity} unit="%" tone="blue"/>
            <MetricCard icon={Activity} label={readingDisplayLabel(status,'MQ-7 raw reading')} value={reading.mq7Raw} unit="raw" tone="amber" detail={reading.mq7Voltage==null?'Sensor unavailable':`${reading.mq7Voltage} V · not calibrated to ppm`}/>
            <MetricCard icon={Activity} label={readingDisplayLabel(status,'MQ-9 raw reading')} value={reading.mq9Raw} unit="raw" tone="amber" detail={reading.mq9Voltage==null?'Sensor unavailable':`${reading.mq9Voltage} V · not calibrated to ppm`}/>
           </div>:<div className="empty-state live-empty-state"><Activity size={30}/><h3>{readingErrors[module.id]?'Unable to load readings':status==='never_connected'?'Device has not uploaded its first valid reading':'No readings available'}</h3><p>{status==='never_connected'?'Provision and connect the registered device to receive its first valid sensor reading.':'Missing sensors are shown as unavailable; no sample values are substituted.'}</p></div>}
         </section>;
       })}
    </div>
  </>;
}

function Analytics() {
  const {locations,modules,error:modulesError}=useData();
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

  useEffect(()=>{
    const requestRange=getHistoryRange(period,customStart,customEnd);
    if(requestRange.error||!SENSOR_PARAMETERS[parameter]?.available||!user?.uid||!selectedIds){
      setRemoteHistory({entries:[],range:requestRange.error?null:requestRange,loading:false,error:''});
      return undefined;
    }
    let active=true;
    setRemoteHistory(current=>({...current,loading:true,error:''}));
    Promise.all(selectedIds.split('|').map(async moduleId=>{
      try{
        const [history,readings]=await Promise.all([
          getModuleHistory(moduleId,user,requestRange),
          getModuleReadingsInRange(moduleId,user,requestRange)
        ]);
        return {moduleId,history,readings};
      }catch(error){
        return {moduleId,error:error.message};
      }
    })).then(results=>{
      if(!active)return;
      const entries=results.filter(item=>item.history);
      const failures=results.filter(item=>item.error);
      setRemoteHistory({
        entries,
        range:requestRange,
        loading:false,
        error:failures.length?`${failures.length} module history request(s) failed: ${failures.map(item=>item.error).join('; ')}`:''
      });
    });
    return()=>{active=false};
  },[user,parameter,period,customStart,customEnd,selectedIds]);

  const historyEntries=remoteHistory.entries.map(entry=>({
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
  const metricValue=(key)=>{
    if(!Number.isFinite(stats?.[key]))return null;
    if(parameter==='mq7'||parameter==='mq9')return key==='average'?stats[key].toFixed(1):String(Math.round(stats[key]));
    return stats[key].toFixed(1);
  };
  return <>
    <div className="toolbar"><div><h2>Analytics</h2><p>Historical trends and statistical summaries</p></div><div className="filter-row"><select aria-label="Analytics scope" value={scopeId?`${scopeType}:${scopeId}`:scopeType} onChange={e=>{const [type,id]=e.target.value.split(':');setScopeType(type||e.target.value);setScopeId(id||'')}}><option value="all-locations">All locations</option>{locations.map(l=><option key={l.id} value={`location:${l.id}`}>Location: {l.name}</option>)}<option value="all-modules">All modules</option>{modules.map(m=><option key={m.id} value={`module:${m.id}`}>Module: {m.name} · {m.status==='never_connected'?'Never connected':m.status} · {m.lastSeen}</option>)}</select><select aria-label="Analytics parameter" value={parameter} onChange={e=>setParameter(e.target.value)}><option value="temperature">Temperature</option><option value="humidity">Humidity</option><option value="mq7">MQ-7</option><option value="mq9">MQ-9</option><option value="pm1">PM1.0</option><option value="pm25">PM2.5</option><option value="pm10">PM10</option></select><select aria-label="Analytics date range" value={period} onChange={e=>setPeriod(e.target.value)}><option value="24h">Last 24 hours</option><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="custom">Custom range</option></select></div></div>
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

function Reports() {
  const {user,firebaseConfigured}=useAuth();
  const [reports,setReports]=useState([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  useEffect(()=>{
    setReports([]);
    if(!firebaseConfigured){setError('Firebase is not configured. Reports cannot be loaded.');setLoading(false);return undefined}
    if(!user?.uid){setError('Sign in to load saved reports.');setLoading(false);return undefined}
    setError('');
    setLoading(true);
    return subscribeUserReports(user.uid,items=>{
      setReports(items.filter(report=>report.mode!=='demo'&&report.isDemo!==true));
      setLoading(false);
    },loadError=>{
      setReports([]);
      setError(`Saved reports could not be loaded from Firestore: ${loadError.message}`);
      setLoading(false);
    });
  },[user?.uid,firebaseConfigured]);
  return <>
    <div className="toolbar"><div><h2>AI Reports</h2><p>Saved reports from Firestore</p></div></div>
    {error&&<div className="form-error" role="alert">{error}</div>}
    <div className="panel report-output">
      {loading?<div className="empty-state"><div className="spinner"/><h3>Loading saved reports…</h3></div>:
       reports.length?<div className="report-list">{reports.map(report=><article className="report-content" key={report.id}>
         <div className="report-badge">SAVED FIRESTORE REPORT</div>
         <h3>{report.title||'Untitled report'}</h3>
         <span>{formatReadingTimestamp(report.createdAt)}{report.period?` · ${report.period}`:''}</span>
         {report.summary&&<><h4>Summary</h4><p>{report.summary}</p></>}
         {report.forecast&&<><h4>Forecast</h4><p>{report.forecast}</p></>}
         {report.limitations&&<><h4>Limitations</h4><p>{report.limitations}</p></>}
       </article>)}</div>:
       <div className="empty-state"><FileText size={38}/><h3>No saved reports</h3><p>There are no report records in your Firestore account. AI report generation is not configured.</p></div>}
    </div>
  </>;
}

function Alerts() {
  const {modules,locations}=useData();
  const {user,firebaseConfigured}=useAuth();
  const [alerts,setAlerts]=useState([]);
  const [rules,setRules]=useState([]);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [ruleError,setRuleError]=useState('');
  const [severity,setSeverity]=useState('all');
  const [moduleFilter,setModuleFilter]=useState('all');
  const [locationFilter,setLocationFilter]=useState('all');
  const [ruleOpen,setRuleOpen]=useState(false);
  const [ruleForm,setRuleForm]=useState({parameter:'temperature',operator:'above',threshold:'',moduleId:'all'});
  const parameters=[
    {key:'temperature',label:'Temperature',unit:'°C'},
    {key:'humidity',label:'Humidity',unit:'%'},
    {key:'mq7Raw',label:'MQ-7 raw reading',unit:'raw counts'},
    {key:'mq9Raw',label:'MQ-9 raw reading',unit:'raw counts'}
  ];

  useEffect(()=>{
    setAlerts([]);
    setRules([]);
    if(!firebaseConfigured){setError('Firebase is not configured. Alerts and rules cannot be loaded.');setLoading(false);return undefined}
    if(!user?.uid){setError('Sign in to load alerts and rules.');setLoading(false);return undefined}
    setError('');
    setLoading(true);
    let active=true;
    let readyCount=0;
    const ready=()=>{readyCount+=1;if(readyCount===2)setLoading(false)};
    const handleError=label=>loadError=>{
      if(!active)return;
      setError(`${label} could not be loaded from Firestore: ${loadError.message}`);
      setLoading(false);
    };
    let unsubscribeAlerts;
    let unsubscribeRules;
    try{
      unsubscribeAlerts=subscribeUserAlerts(user.uid,items=>{if(active){setAlerts(items);ready()}},handleError('Alerts'));
      unsubscribeRules=subscribeUserAlertRules(user.uid,items=>{if(active){setRules(items);ready()}},handleError('Alert rules'));
    }catch(loadError){
      setError(`Alerts could not be loaded from Firestore: ${loadError.message}`);
      setLoading(false);
    }
    return()=>{active=false;unsubscribeAlerts?.();unsubscribeRules?.()};
  },[user?.uid,firebaseConfigured]);

  const markRead=async id=>{
    try{await markUserAlertRead(id)}catch(actionError){setError(`Alert could not be marked as read: ${actionError.message}`)}
  };
  const markAll=async()=>{
    try{await Promise.all(alerts.filter(item=>!item.isRead).map(item=>markUserAlertRead(item.id)))}catch(actionError){setError(`Alerts could not be marked as read: ${actionError.message}`)}
  };
  const toggleRule=async rule=>{
    try{await updateUserAlertRule(rule.id,{enabled:!rule.enabled})}catch(actionError){setError(`Alert rule could not be updated: ${actionError.message}`)}
  };
  const createRule=async event=>{
    event.preventDefault();
    const threshold=Number(ruleForm.threshold);
    if(!Number.isFinite(threshold)){setRuleError('Enter a valid numeric threshold.');return}
    if(ruleForm.moduleId!=='all'&&!modules.some(module=>module.id===ruleForm.moduleId)){
      setRuleError('Select a module from your Firestore account.');
      return;
    }
    const parameter=parameters.find(item=>item.key===ruleForm.parameter);
    setSaving(true);
    setRuleError('');
    try{
      await createUserAlertRule(user.uid,{
        name:`${parameter.label} ${ruleForm.operator} ${threshold} ${parameter.unit}`,
        parameter:parameter.key,
        operator:ruleForm.operator,
        threshold,
        moduleId:ruleForm.moduleId==='all'?null:ruleForm.moduleId,
        enabled:true
      });
      setRuleOpen(false);
      setRuleForm(current=>({...current,threshold:''}));
    }catch(saveError){setRuleError(`Alert rule could not be saved: ${saveError.message}`)}
    finally{setSaving(false)}
  };
  const visible=alerts.filter(item=>
    (severity==='all'||String(item.severity||'').toLowerCase()===severity.toLowerCase())
    &&(moduleFilter==='all'||item.moduleId===moduleFilter)
    &&(locationFilter==='all'||item.locationId===locationFilter)
  );
  const unreadCount=alerts.filter(item=>!item.isRead).length;
  return <>
    <div className="toolbar"><div><h2>Alerts</h2><p>Alert records and rules from Firestore</p></div><button className="primary-button" onClick={()=>{setError('');setRuleError('');setRuleOpen(true)}} disabled={!user}><Plus size={18}/>Configure rule</button></div>
    {error&&<div className="form-error" role="alert">{error}</div>}
    {loading?<div className="empty-state"><div className="spinner"/><h3>Loading alerts…</h3></div>:<div className="filter-row alert-filters">
      <select aria-label="Alert severity" value={severity} onChange={event=>setSeverity(event.target.value)}><option value="all">All severity</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select>
      <select aria-label="Alert module" value={moduleFilter} onChange={event=>setModuleFilter(event.target.value)}><option value="all">All modules</option>{modules.map(module=><option key={module.id} value={module.id}>{module.name}</option>)}</select>
      <select aria-label="Alert location" value={locationFilter} onChange={event=>setLocationFilter(event.target.value)}><option value="all">All locations</option>{locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</select>
      <button className="secondary-button" onClick={markAll} disabled={!unreadCount}>Mark all read</button>
    </div>}
    {!loading&&<div className="alert-layout">
      <div className="panel"><div className="panel-header"><div><h3>Recent alerts</h3><p>{unreadCount} unread</p></div></div>
        <div className="alert-list">{visible.length?visible.map(item=>{
          const module=modules.find(candidate=>candidate.id===item.moduleId);
          const location=locations.find(candidate=>candidate.id===item.locationId);
          const level=String(item.severity||'').toLowerCase();
          return <div className={item.isRead?'alert-row':'alert-row unread'} key={item.id}>
            <div className={`alert-severity ${level}`}><AlertTriangle size={18}/></div>
            <div className="alert-main"><div><strong>{item.parameter||'Alert'}</strong><span className={`severity-pill ${level}`}>{item.severity||'Unspecified'}</span></div>
              <p>{module?.name||'Module unavailable'} · {location?.name||'Location unavailable'}</p>
              <small>Observed: {item.observedValue??'Unavailable'} · Threshold: {item.threshold??'Unavailable'} · {formatReadingTimestamp(item.createdAt)}</small>
            </div>
            {!item.isRead&&<button className="text-button" onClick={()=>markRead(item.id)}>Mark read</button>}
          </div>;
        }):<div className="empty-state"><h3>{alerts.length?'No matching alerts':'No alerts recorded'}</h3><p>{alerts.length?'Change the filters to see other alert records.':'No alert records are stored in Firestore for this account.'}</p></div>}</div>
      </div>
      <div className="panel rules-panel"><h3>Alert rules</h3>{rules.length?rules.map(rule=><div className="rule-row" key={rule.id}>
        <span>{rule.name||'Unnamed rule'}{rule.moduleId&&<small>{modules.find(module=>module.id===rule.moduleId)?.name||'Module unavailable'}</small>}</span>
        <label className="toggle"><input aria-label={`Enable ${rule.name||'alert rule'}`} type="checkbox" checked={Boolean(rule.enabled)} onChange={()=>toggleRule(rule)}/><i /></label>
      </div>):<div className="empty-state"><p>No alert rules configured.</p></div>}</div>
    </div>}
    <Modal open={ruleOpen} onClose={()=>setRuleOpen(false)} title="Configure alert rule" subtitle="Rules are saved to your authenticated Firestore account." className="smartair-small-modal">
      <form onSubmit={createRule}>
        <div className="form-grid">
          <label>Sensor parameter<select value={ruleForm.parameter} onChange={event=>setRuleForm(current=>({...current,parameter:event.target.value}))}>{parameters.map(parameter=><option key={parameter.key} value={parameter.key}>{parameter.label}</option>)}</select></label>
          <label>Condition<select value={ruleForm.operator} onChange={event=>setRuleForm(current=>({...current,operator:event.target.value}))}><option value="above">Above</option><option value="below">Below</option></select></label>
          <label>Threshold<input type="number" step="any" value={ruleForm.threshold} onChange={event=>setRuleForm(current=>({...current,threshold:event.target.value}))} required /></label>
          <label>Module<select value={ruleForm.moduleId} onChange={event=>setRuleForm(current=>({...current,moduleId:event.target.value}))}><option value="all">All modules</option>{modules.map(module=><option key={module.id} value={module.id}>{module.name}</option>)}</select></label>
        </div>
        {ruleError&&<div className="form-error" role="alert">{ruleError}</div>}
        <div className="smartair-modal-footer"><button type="button" className="secondary-button" onClick={()=>setRuleOpen(false)}>Cancel</button><button className="primary-button" type="submit" disabled={saving}>{saving?'Saving…':'Save rule'}</button></div>
      </form>
    </Modal>
  </>;
}

function Settings() {
  const {user,updateAccountProfile,firebaseConfigured}=useAuth();
  const [displayName,setDisplayName]=useState(user?.displayName||'');
  const [dark,setDark]=useState(()=>localStorage.getItem('smartair_theme')==='dark');
  const [prefs,setPrefs]=useState(null);
  const [prefsSaved,setPrefsSaved]=useState(false);
  const [prefsLoading,setPrefsLoading]=useState(true);
  const [prefsError,setPrefsError]=useState('');
  const [profileError,setProfileError]=useState('');
  const [message,setMessage]=useState('');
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
