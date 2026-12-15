import { db, firebaseConfigured } from './firebase';
import { collection, doc, getDocs, getDoc, addDoc, updateDoc, setDoc, query, where, serverTimestamp, onSnapshot } from 'firebase/firestore';
import { recordFirestoreUsage } from './firestoreUsage';

const ownQuery = (name, userId, extra = []) => query(collection(db,name),where('userId','==',userId),...extra);
const timestampValue = value => value?.toMillis ? value.toMillis() : value ? new Date(value).getTime() : 0;
const newestFirst = items => items.sort((a,b)=>timestampValue(b.createdAt)-timestampValue(a.createdAt));

function recordSnapshotChanges(snapshot, operation, firstSnapshot) {
  const documentReads = snapshot.docChanges()
    .filter(change => change.type === 'added' || change.type === 'modified' || change.type === 'removed')
    .length;
  recordFirestoreUsage({
    documentReads,
    queryExecutions: firstSnapshot ? 1 : 0,
    operation
  });
}

export async function listLocations(userId) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  const snapshot=await getDocs(ownQuery('locations',userId));
  recordFirestoreUsage({ documentReads: snapshot.size, queryExecutions: 1, operation: 'client.locations.list' });
  return newestFirst(snapshot.docs.map(d=>({id:d.id,...d.data()})));
}

export async function listModules(userId) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  const snapshot=await getDocs(ownQuery('modules',userId));
  recordFirestoreUsage({ documentReads: snapshot.size, queryExecutions: 1, operation: 'client.modules.list' });
  return newestFirst(snapshot.docs.map(d=>({id:d.id,...d.data()})));
}

export function subscribeUserLocations(userId, onData, onError) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  let firstSnapshot = true;
  return onSnapshot(ownQuery('locations',userId),snapshot=>{
    recordSnapshotChanges(snapshot,'client.locations.subscription',firstSnapshot);
    firstSnapshot=false;
    onData(newestFirst(snapshot.docs.map(d=>({id:d.id,...d.data()}))));
  },onError);
}

export function subscribeUserModules(userId, onData, onError) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  let firstSnapshot = true;
  return onSnapshot(ownQuery('modules',userId),snapshot=>{
    recordSnapshotChanges(snapshot,'client.modules.subscription',firstSnapshot);
    firstSnapshot=false;
    onData(newestFirst(snapshot.docs.map(d=>({id:d.id,...d.data()}))));
  },onError);
}

function subscribeUserCollection(name,userId,onData,onError) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  let firstSnapshot = true;
  return onSnapshot(
    ownQuery(name,userId),
    snapshot=>{
      recordSnapshotChanges(snapshot,`client.${name}.subscription`,firstSnapshot);
      firstSnapshot=false;
      onData(newestFirst(snapshot.docs.map(d=>({id:d.id,...d.data()}))));
    },
    onError
  );
}

export function subscribeUserReports(userId,onData,onError) {
  return subscribeUserCollection('reports',userId,onData,onError);
}

export function subscribeUserPreferences(userId,onData,onError) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  let firstSnapshot = true;
  return onSnapshot(doc(db,'userPreferences',userId),snapshot=>{
    recordFirestoreUsage({
      documentReads: 1,
      queryExecutions: firstSnapshot ? 1 : 0,
      operation: 'client.preferences.subscription'
    });
    firstSnapshot=false;
    onData(snapshot.exists()?snapshot.data():null);
  },onError);
}

export async function saveUserPreferences(userId,preferences) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  await setDoc(doc(db,'userPreferences',userId),{...preferences,updatedAt:serverTimestamp()},{merge:true});
  recordFirestoreUsage({ documentWrites: 1, operation: 'client.preferences.save' });
}

export async function createLocation(userId, data) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  const result=await addDoc(collection(db,'locations'),{...data,userId,status:'Normal',createdAt:serverTimestamp(),updatedAt:serverTimestamp(),archived:false});
  recordFirestoreUsage({ documentWrites: 1, operation: 'client.locations.create' });
  return result;
}

export async function updateLocation(locationId,data) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  await updateDoc(doc(db,'locations',locationId),{...data,updatedAt:serverTimestamp()});
  recordFirestoreUsage({ documentWrites: 1, operation: 'client.locations.update' });
}

export async function createModule(userId,data) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  const ownedModules=await getDocs(query(collection(db,'modules'),where('userId','==',userId)));
  recordFirestoreUsage({
    documentReads: ownedModules.size,
    queryExecutions: 1,
    operation: 'client.modules.duplicate_check'
  });
  if(ownedModules.docs.some(item=>String(item.data().deviceId||'').toLowerCase()===data.deviceId.trim().toLowerCase()))throw new Error('This device ID is already registered to your account.');
  const location=await getDoc(doc(db,'locations',data.locationId));
  recordFirestoreUsage({ documentReads: 1, operation: 'client.locations.validate' });
  if(!location.exists()||location.data().userId!==userId||location.data().archived)throw new Error('The selected location is not available in your account.');
  const result=await addDoc(collection(db,'modules'),{...data,userId,status:'never_connected',lastSeen:null,historyBackfillStatus:'complete',createdAt:serverTimestamp(),updatedAt:serverTimestamp(),archived:false});
  recordFirestoreUsage({ documentWrites: 1, operation: 'client.modules.create' });
  return result;
}

export async function updateModule(moduleId,data,userId) {
  if(!firebaseConfigured) throw new Error('Firebase is not configured');
  if(data.locationId){
    const location=await getDoc(doc(db,'locations',data.locationId));
    recordFirestoreUsage({ documentReads: 1, operation: 'client.locations.validate' });
    if(!location.exists()||location.data().userId!==userId||location.data().archived)throw new Error('The selected location is not available in your account.');
  }
  const moduleData={...data};
  delete moduleData.id;
  delete moduleData.userId;
  await updateDoc(doc(db,'modules',moduleId),{...moduleData,updatedAt:serverTimestamp()});
  recordFirestoreUsage({ documentWrites: 1, operation: 'client.modules.update' });
}
