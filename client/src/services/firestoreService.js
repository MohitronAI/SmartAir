import { db, firebaseConfigured } from './firebase';
import { collection, doc, getDocs, getDoc, addDoc, updateDoc, setDoc, query, where, serverTimestamp, onSnapshot } from 'firebase/firestore';

const ownQuery = (name, userId, extra = []) => query(collection(db,name),where('userId','==',userId),...extra);
const timestampValue = value => value?.toMillis ? value.toMillis() : value ? new Date(value).getTime() : 0;
const newestFirst = items => items.sort((a,b)=>timestampValue(b.createdAt)-timestampValue(a.createdAt));

export async function listLocations(userId) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  const snapshot=await getDocs(ownQuery('locations',userId));
  return newestFirst(snapshot.docs.map(d=>({id:d.id,...d.data()})));
}

export async function listModules(userId) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  const snapshot=await getDocs(ownQuery('modules',userId));
  return newestFirst(snapshot.docs.map(d=>({id:d.id,...d.data()})));
}

export function subscribeUserLocations(userId, onData, onError) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  return onSnapshot(ownQuery('locations',userId),snapshot=>onData(newestFirst(snapshot.docs.map(d=>({id:d.id,...d.data()})))),onError);
}

export function subscribeUserModules(userId, onData, onError) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  return onSnapshot(ownQuery('modules',userId),snapshot=>onData(newestFirst(snapshot.docs.map(d=>({id:d.id,...d.data()})))),onError);
}

function subscribeUserCollection(name,userId,onData,onError) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  return onSnapshot(
    ownQuery(name,userId),
    snapshot=>onData(newestFirst(snapshot.docs.map(d=>({id:d.id,...d.data()})))),
    onError
  );
}

export function subscribeUserAlerts(userId,onData,onError) {
  return subscribeUserCollection('alerts',userId,onData,onError);
}

export function subscribeUserAlertRules(userId,onData,onError) {
  return subscribeUserCollection('alertRules',userId,onData,onError);
}

export function subscribeUserReports(userId,onData,onError) {
  return subscribeUserCollection('reports',userId,onData,onError);
}

export function subscribeUserPreferences(userId,onData,onError) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  return onSnapshot(doc(db,'userPreferences',userId),snapshot=>onData(snapshot.exists()?snapshot.data():null),onError);
}

export function saveUserPreferences(userId,preferences) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  return setDoc(doc(db,'userPreferences',userId),{...preferences,updatedAt:serverTimestamp()},{merge:true});
}

export function createUserAlertRule(userId,rule) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  return addDoc(collection(db,'alertRules'),{
    ...rule,
    userId,
    createdAt:serverTimestamp(),
    updatedAt:serverTimestamp()
  });
}

export function updateUserAlertRule(ruleId,updates) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  const safeUpdates={...updates};
  delete safeUpdates.id;
  delete safeUpdates.userId;
  return updateDoc(doc(db,'alertRules',ruleId),{...safeUpdates,updatedAt:serverTimestamp()});
}

export function markUserAlertRead(alertId) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  return updateDoc(doc(db,'alerts',alertId),{isRead:true});
}

export async function createLocation(userId, data) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  return addDoc(collection(db,'locations'),{...data,userId,status:'Normal',createdAt:serverTimestamp(),updatedAt:serverTimestamp(),archived:false});
}

export async function updateLocation(locationId,data) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  return updateDoc(doc(db,'locations',locationId),{...data,updatedAt:serverTimestamp()});
}

export async function createModule(userId,data) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  const ownedModules=await getDocs(query(collection(db,'modules'),where('userId','==',userId)));
  if(ownedModules.docs.some(item=>String(item.data().deviceId||'').toLowerCase()===data.deviceId.trim().toLowerCase()))throw new Error('This device ID is already registered to your account.');
  const location=await getDoc(doc(db,'locations',data.locationId));
  if(!location.exists()||location.data().userId!==userId||location.data().archived)throw new Error('The selected location is not available in your account.');
  return addDoc(collection(db,'modules'),{...data,userId,status:'never_connected',lastSeen:null,historyBackfillStatus:'complete',createdAt:serverTimestamp(),updatedAt:serverTimestamp(),archived:false});
}

export async function updateModule(moduleId,data,userId) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  if(data.locationId){
    const location=await getDoc(doc(db,'locations',data.locationId));
    if(!location.exists()||location.data().userId!==userId||location.data().archived)throw new Error('The selected location is not available in your account.');
  }
  const moduleData={...data};
  delete moduleData.id;
  delete moduleData.userId;
  return updateDoc(doc(db,'modules',moduleId),{...moduleData,updatedAt:serverTimestamp()});
}
