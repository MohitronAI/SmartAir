const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase/app');
const {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  deleteUser,
  getAuth,
  signInWithEmailAndPassword,
  signOut
} = require('firebase/auth');
const {
  collection,
  connectFirestoreEmulator,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where
} = require('firebase/firestore');

const app = initializeApp({
  apiKey: 'emulator-only-api-key',
  authDomain: 'localhost',
  projectId: 'demo-smartair'
});
const auth = getAuth(app);
const db = getFirestore(app);
const authEmulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9199';
const firestoreEmulatorAddress = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8788';
const [firestoreEmulatorHost, firestoreEmulatorPort] = firestoreEmulatorAddress.split(':');
connectAuthEmulator(auth, `http://${authEmulatorHost}`, { disableWarnings: true });
connectFirestoreEmulator(db, firestoreEmulatorHost, Number(firestoreEmulatorPort));

const suffix = randomUUID();
const password = randomBytes(24).toString('base64url');
const accounts = [
  { email: `smartair-integration-a-${suffix}@example.test`, password, user: null },
  { email: `smartair-integration-b-${suffix}@example.test`, password, user: null }
];
const locationRef = doc(db, 'locations', `integration-location-${suffix}`);
const invalidLocationRef = doc(db, 'locations', `invalid-location-${suffix}`);
const moduleRef = doc(db, 'modules', `integration-module-${suffix}`);
const alertRef = doc(db, 'alerts', `integration-alert-${suffix}`);
const alertRuleRef = doc(db, 'alertRules', `integration-alert-rule-${suffix}`);
const results = [];
let locationDocExists = false;
let moduleDocExists = false;

async function check(name, run) {
  try {
    await run();
    results.push({ name, result: 'PASS' });
    console.log(`PASS ${name}`);
    return true;
  } catch (error) {
    results.push({ name, result: 'FAIL', code: error.code || error.name || 'Error' });
    console.log(`FAIL ${name} (${error.code || error.name || 'Error'})`);
    return false;
  }
}

async function signIn(account) {
  if (auth.currentUser) await signOut(auth);
  return (await signInWithEmailAndPassword(auth, account.email, account.password)).user;
}

async function cleanup() {
  const cleanupFailures = [];
  try {
    const owner = accounts[0];
    if (owner.user) {
      await signIn(owner);
      if (moduleDocExists) await deleteDoc(moduleRef);
      if (locationDocExists) await deleteDoc(locationRef);
    }
  } catch (error) {
    cleanupFailures.push(error.code || error.name || 'Error');
  }

  for (const account of accounts.slice().reverse()) {
    if (!account.user) continue;
    try {
      const user = await signIn(account);
      await deleteUser(user);
      console.log('PASS cleanup test authentication account');
    } catch (error) {
      cleanupFailures.push(error.code || error.name || 'Error');
    }
  }
  if (auth.currentUser) await signOut(auth);
  if (cleanupFailures.length) {
    console.log(`FAIL cleanup (${cleanupFailures.join(', ')})`);
  }
  return cleanupFailures.length === 0;
}

async function main() {
  const ownerCreated = await check('create normal Firebase Auth test account', async () => {
    const credential = await createUserWithEmailAndPassword(auth, accounts[0].email, accounts[0].password);
    accounts[0].user = credential.user;
  });
  if (!ownerCreated) return;

  const signedIn = await check('sign in and obtain Firebase ID token', async () => {
    const user = await signIn(accounts[0]);
    accounts[0].user = user;
    const token = await user.getIdToken();
    assert.equal(typeof token, 'string');
    assert.ok(token.length > 0);
    const tokenResult = await user.getIdTokenResult();
    assert.equal(tokenResult.claims.user_id, user.uid);
  });
  if (!signedIn) return;
  const ownerUid = accounts[0].user.uid;

  await check('reject location with invalid coordinate type', async () => {
    let unexpectedlyCreated = false;
    try {
      await setDoc(invalidLocationRef, {
        name: 'Invalid Location',
        address: 'Malformed emulator test record',
        latitude: 'north',
        longitude: null,
        userId: ownerUid,
        status: 'Normal',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        archived: false
      });
      unexpectedlyCreated = true;
    } catch (error) {
      assert.equal(error.code, 'permission-denied');
    }
    if (unexpectedlyCreated) {
      await deleteDoc(invalidLocationRef);
      assert.fail('Rules accepted a location with a non-numeric latitude');
    }
  });

  const locationCreated = await check('create Firestore location as authenticated owner', async () => {
    await setDoc(locationRef, {
      name: 'Firebase Test Location',
      address: 'Emulator-only integration record',
      latitude: null,
      longitude: null,
      userId: ownerUid,
      status: 'Normal',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      archived: false
    });
    locationDocExists = true;
  });
  if (!locationCreated) return;

  const locationRead = await check('read location and verify authenticated UID ownership', async () => {
    const snapshot = await getDoc(locationRef);
    assert.equal(snapshot.exists(), true);
    assert.equal(snapshot.data().name, 'Firebase Test Location');
    assert.equal(snapshot.data().userId, ownerUid);
  });
  if (!locationRead) return;

  const locationUpdated = await check('update and re-read location', async () => {
    await updateDoc(locationRef, { address: 'Updated emulator test address', updatedAt: serverTimestamp() });
    const snapshot = await getDoc(locationRef);
    assert.equal(snapshot.data().address, 'Updated emulator test address');
    assert.equal(snapshot.data().userId, ownerUid);
  });
  if (!locationUpdated) return;

  const moduleCreated = await check('create Firestore module assigned to owner location', async () => {
    await setDoc(moduleRef, {
      name: 'Firebase Test Module',
      deviceId: `TEST-${suffix}`,
      locationId: locationRef.id,
      hardwareVersion: 'ESP8266 v1',
      description: 'Emulator-only integration record',
      userId: ownerUid,
      sensors: ['DHT22'],
      status: 'never_connected',
      lastSeen: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      archived: false
    });
    moduleDocExists = true;
  });
  if (!moduleCreated) return;

  const moduleRead = await check('read module and verify UID and location ownership', async () => {
    const snapshot = await getDoc(moduleRef);
    assert.equal(snapshot.exists(), true);
    assert.equal(snapshot.data().name, 'Firebase Test Module');
    assert.equal(snapshot.data().userId, ownerUid);
    assert.equal(snapshot.data().locationId, locationRef.id);
  });
  if (!moduleRead) return;

  const moduleUpdated = await check('update and re-read module', async () => {
    await updateDoc(moduleRef, { description: 'Updated emulator test module', updatedAt: serverTimestamp() });
    const snapshot = await getDoc(moduleRef);
    assert.equal(snapshot.data().description, 'Updated emulator test module');
    assert.equal(snapshot.data().userId, ownerUid);
  });
  if (!moduleUpdated) return;

  await check('deny direct client access to generated alerts and rules', async () => {
    await assert.rejects(getDoc(alertRef), error => error.code === 'permission-denied');
    await assert.rejects(getDoc(alertRuleRef), error => error.code === 'permission-denied');
    await assert.rejects(setDoc(alertRuleRef, {
      userId: ownerUid,
      enabled: true
    }), error => error.code === 'permission-denied');
  });

  const otherCreated = await check('create second normal Auth account for isolation checks', async () => {
    const credential = await createUserWithEmailAndPassword(auth, accounts[1].email, accounts[1].password);
    accounts[1].user = credential.user;
  });
  if (!otherCreated) return;

  await check('deny other user direct read of owner location', async () => {
    await signIn(accounts[1]);
    await assert.rejects(getDoc(locationRef), error => error.code === 'permission-denied');
  });

  await check('isolate location query to the second user UID', async () => {
    const snapshot = await getDocs(query(collection(db, 'locations'), where('userId', '==', accounts[1].user.uid)));
    assert.equal(snapshot.docs.some(item => item.id === locationRef.id), false);
  });

  await check('deny other user update and delete of owner documents', async () => {
    await assert.rejects(updateDoc(moduleRef, { name: 'Unauthorized' }), error => error.code === 'permission-denied');
    await assert.rejects(deleteDoc(locationRef), error => error.code === 'permission-denied');
  });

  const ownerRestored = await check('restore owner authentication for cleanup', async () => {
    await signIn(accounts[0]);
    assert.equal(auth.currentUser.uid, ownerUid);
  });
  if (!ownerRestored) return;

  await check('delete owner module and location and verify absence', async () => {
    await deleteDoc(moduleRef);
    moduleDocExists = false;
    await deleteDoc(locationRef);
    locationDocExists = false;
    const [modules, locations] = await Promise.all([
      getDocs(query(collection(db, 'modules'), where('userId', '==', ownerUid))),
      getDocs(query(collection(db, 'locations'), where('userId', '==', ownerUid)))
    ]);
    assert.equal(modules.docs.some(item => item.id === moduleRef.id), false);
    assert.equal(locations.docs.some(item => item.id === locationRef.id), false);
  });
}

main()
  .catch(error => {
    results.push({ name: 'integration runner', result: 'FAIL', code: error.code || error.name || 'Error' });
    console.log(`FAIL integration runner (${error.code || error.name || 'Error'})`);
  })
  .finally(async () => {
    const clean = await cleanup();
    await deleteApp(app);
    const passed = results.filter(result => result.result === 'PASS').length;
    const failed = results.filter(result => result.result === 'FAIL').length + (clean ? 0 : 1);
    console.log(`RESULT ${passed} passed; ${failed} failed`);
    if (failed) process.exitCode = 1;
  });
