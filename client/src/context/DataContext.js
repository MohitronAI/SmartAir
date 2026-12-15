import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useAuth } from './AuthContext';
import { firebaseConfigured } from '../services/firebase';
import { createModule as createApiModule, getDeviceStatusConfig, updateModule as updateApiModule } from '../services/backendApi';
import { DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS, formatLastSeen, getModuleDeviceStatus, timestampToMillis } from '../services/deviceStatus';
import {
  createLocation as createFirestoreLocation,
  subscribeUserLocations,
  subscribeUserModules,
  updateLocation as updateFirestoreLocation
} from '../services/firestoreService';

const DataContext=createContext(null);

export function normalizeModule(module,now=Date.now(),offlineTimeoutMs=DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS){
  const safeModule={...module};
  delete safeModule.deviceSecretHash;
  delete safeModule.deviceSecret;
  const status=getModuleDeviceStatus(safeModule,now,offlineTimeoutMs);
  const lastSeenValue=safeModule.lastSeenAt??safeModule.lastSeen;
  const lastSeen=formatLastSeen(lastSeenValue);
  return {...safeModule,lastSeenAt:lastSeenValue,status,disabled:Boolean(safeModule.disabled===true||(safeModule.disabled==null&&status==='disabled')),lastSeen};
}

export function DataProvider({children}){
  const {user}=useAuth();
  const [sourceModules,setSourceModules]=useState([]);
  const [locations,setLocations]=useState([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [offlineTimeoutMs,setOfflineTimeoutMs]=useState(DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS);
  const [statusConfigError,setStatusConfigError]=useState('');
  const [now,setNow]=useState(Date.now);
  const modules=useMemo(()=>sourceModules.filter(item=>!item.archived).map(item=>normalizeModule(item,now,offlineTimeoutMs)),[sourceModules,now,offlineTimeoutMs]);

  useEffect(()=>{
    setError('');
    setLoading(true);
    setSourceModules([]);
    setLocations([]);
    setOfflineTimeoutMs(DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS);
    setNow(Date.now());
    if(!firebaseConfigured){
      setLoading(false);
      setError('Firebase is not configured. Add the Firebase Web SDK values to client/.env.local and restart the app.');
      return undefined;
    }
    if(!user?.uid){
      setLoading(false);
      return undefined;
    }
    let active=true;
    setStatusConfigError('');
    if(typeof user.getIdToken==='function'){
      getDeviceStatusConfig(user).then(config=>{
        if(active)setOfflineTimeoutMs(config.offlineTimeoutMs);
      }).catch(configError=>{
        if(active){
          setOfflineTimeoutMs(DEFAULT_DEVICE_OFFLINE_TIMEOUT_MS);
          setStatusConfigError(`Device status configuration is unavailable; using the 360-second default. ${configError.message}`);
        }
      });
    }
    let modulesReady=false,locationsReady=false;
    const ready=()=>{if(modulesReady&&locationsReady)setLoading(false)};
    const handleError=label=>err=>{
      setError(`${label} could not be loaded from Firestore: ${err.message}`);
      setLoading(false);
    };
    let unsubscribeModules,unsubscribeLocations;
    try{
      unsubscribeModules=subscribeUserModules(user.uid,items=>{setSourceModules(items);modulesReady=true;ready()},handleError('Modules'));
      unsubscribeLocations=subscribeUserLocations(user.uid,items=>{setLocations(items.filter(item=>!item.archived));locationsReady=true;ready()},handleError('Locations'));
    }catch(err){
      setError(`Firestore subscriptions could not start: ${err.message}`);
      setSourceModules([]);setLocations([]);setLoading(false);
    }
    return()=>{active=false;unsubscribeModules?.();unsubscribeLocations?.()};
  },[user?.uid]);

  useEffect(()=>{
    const updateNow=()=>setNow(Date.now());
    const deadlines=modules
      .filter(module=>module.status==='online')
      .map(module=>timestampToMillis(module.lastSeenAt??module.lastSeen))
      .filter(Number.isFinite)
      .map(lastSeen=>lastSeen+offlineTimeoutMs+1)
      .filter(deadline=>deadline>now);
    if(!deadlines.length)return undefined;
    const timer=window.setTimeout(updateNow,Math.min(Math.min(...deadlines)-now,2_147_483_647));
    window.addEventListener('focus',updateNow);
    document.addEventListener('visibilitychange',updateNow);
    return()=>{
      window.clearTimeout(timer);
      window.removeEventListener('focus',updateNow);
      document.removeEventListener('visibilitychange',updateNow);
    };
  },[modules,now,offlineTimeoutMs]);

  const saveModule=useCallback(async(data,id)=>{
    setError('');
    try{
      if(!user?.uid)throw new Error('You must be signed in to save a module to Firestore.');
      if(id)await updateApiModule(id,data,user);
      else await createApiModule(data,user);
    }catch(err){setError(err.message);throw err}
  },[user]);

  const archiveModule=useCallback(async module=>{
    setError('');
    try{
      if(!user?.uid)throw new Error('You must be signed in to archive a Firestore module.');
      await updateApiModule(module.id,{archived:true,disabled:true},user);
    }catch(err){setError(err.message);throw err}
  },[user]);

  const createLocation=useCallback(async data=>{
    setError('');
    try{
      if(!user?.uid)throw new Error('You must be signed in to save a location to Firestore.');
      await createFirestoreLocation(user.uid,data);
    }catch(err){setError(err.message);throw err}
  },[user]);

  const updateLocation=useCallback(async(id,data)=>{
    setError('');
    try{
      if(!user?.uid)throw new Error('You must be signed in to update a Firestore location.');
      await updateFirestoreLocation(id,data);
    }catch(err){setError(err.message);throw err}
  },[user]);

  const archiveLocation=useCallback(async id=>{
    const assigned=modules.some(module=>module.locationId===id&&!module.disabled);
    if(assigned)throw new Error('Move or archive its assigned modules before archiving this location.');
    await updateLocation(id,{archived:true});
  },[modules,updateLocation]);

  const value=useMemo(()=>({modules,locations,loading,error,statusConfigError,offlineTimeoutMs,setError,saveModule,archiveModule,createLocation,updateLocation,archiveLocation}),[modules,locations,loading,error,statusConfigError,offlineTimeoutMs,saveModule,archiveModule,createLocation,updateLocation,archiveLocation]);
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export const useData=()=>useContext(DataContext);
