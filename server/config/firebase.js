const {getApps,initializeApp,cert,applicationDefault}=require('firebase-admin/app');
const {getAuth}=require('firebase-admin/auth');
const {getFirestore,FieldValue,Timestamp}=require('firebase-admin/firestore');
const path=require('path');
const fs=require('fs');

function initializeFirebase(){
  const existingApps=getApps();
  if(existingApps.length){
    const app=existingApps[0];
    return {app,auth:getAuth(app),firestore:getFirestore(app),FieldValue,Timestamp};
  }
  const usingFirebaseEmulators = Boolean(
    process.env.FIRESTORE_EMULATOR_HOST
    && process.env.FIREBASE_AUTH_EMULATOR_HOST
  );
  const serviceAccountPath = usingFirebaseEmulators ? '' : process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  const isCloudRun = Boolean(process.env.K_SERVICE || process.env.K_REVISION);
  let app;
  if(isCloudRun){
    app=initializeApp({
      credential:applicationDefault(),
      projectId:process.env.FIREBASE_PROJECT_ID
    });
  }else if(serviceAccountPath){
    const resolvedPath=path.resolve(__dirname,'..',serviceAccountPath);
    if(!fs.existsSync(resolvedPath))throw new Error('Firebase service-account file does not exist at FIREBASE_SERVICE_ACCOUNT_PATH');
    const credentials=JSON.parse(fs.readFileSync(resolvedPath,'utf8'));
    const expectedProjectId=process.env.FIREBASE_PROJECT_ID;
    if(!credentials.project_id)throw new Error('Firebase service-account file is missing project_id');
    if(expectedProjectId&&credentials.project_id!==expectedProjectId)throw new Error('Firebase service-account project_id does not match FIREBASE_PROJECT_ID');
    app=initializeApp({credential:cert(credentials),projectId:expectedProjectId||credentials.project_id});
  }else{
    app=initializeApp({projectId:process.env.FIREBASE_PROJECT_ID});
  }
  return {app,auth:getAuth(app),firestore:getFirestore(app),FieldValue,Timestamp};
}

module.exports=initializeFirebase();
