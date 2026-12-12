const express=require('express');
const authenticate=require('../middleware/auth');
const admin=require('../config/firebase');
const {generateDeviceSecret,hashDeviceSecret,isValidDeviceId}=require('../services/deviceSecurity');
const {InvalidHistoryRangeError,getModuleHistory,parseHistoryRange}=require('../services/readingHistory');
const {calculateDeviceStatus,getDeviceOfflineTimeoutMs,publishDeviceStatusChange,timestampToMillis}=require('../services/deviceStatus');
const {reconcileDeviceModule}=require('../services/deviceStatusMonitor');

const router=express.Router();
router.use(authenticate);
const allowedSensors=new Set(['DHT22','MQ-7','MQ-9','PMS5003','PMS7003']);
const editableModuleFields=new Set(['name','deviceId','locationId','hardwareVersion','sensors','description','archived','disabled']);

router.get('/users/me',(req,res)=>res.json({uid:req.user.uid,email:req.user.email}));

router.get('/device-status-config',(req,res)=>{
  try{return res.json({offlineTimeoutMs:getDeviceOfflineTimeoutMs()});}
  catch(error){return res.status(500).json({error:'Device status configuration is invalid.'});}
});

router.get('/modules',async(req,res)=>{
  try{const snap=await admin.firestore.collection('modules').where('userId','==',req.user.uid).get();res.json(snap.docs.map(d=>{const data=d.data();delete data.deviceSecretHash;delete data.deviceSecret;return{id:d.id,...data,status:calculateDeviceStatus(data)}}));}
  catch(error){res.status(500).json({error:'Unable to list modules'});}
});

router.post('/modules/:deviceId/provision', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const deviceId = String(req.params.deviceId || '').trim();
  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({ error: 'A valid device ID is required.' });
  }

  try {
    const matches = await admin.firestore
      .collection('modules')
      .where('deviceId', '==', deviceId)
      .limit(2)
      .get();
    if (matches.empty) return res.status(404).json({ error: 'Module not found.' });
    if (matches.size !== 1) {
      return res.status(409).json({ error: 'Device ID is not unique. Resolve duplicate registrations before provisioning.' });
    }

    const moduleDoc = matches.docs[0];
    const module = moduleDoc.data();
    if (module.userId !== req.user.uid) {
      return res.status(404).json({ error: 'Module not found.' });
    }
    if (module.archived || module.disabled || module.status === 'disabled') {
      return res.status(409).json({ error: 'Archived or disabled modules cannot be provisioned.' });
    }

    const deviceSecret = generateDeviceSecret();
    await moduleDoc.ref.update({
      deviceSecretHash: hashDeviceSecret(deviceSecret),
      updatedAt: admin.FieldValue.serverTimestamp()
    });

    return res.status(200).json({
      success: true,
      deviceId,
      deviceSecret,
      warning: 'Save this secret now. It is shown only once and cannot be retrieved later.'
    });
  } catch (error) {
    return res.status(500).json({ error: 'Unable to provision this module.' });
  }
});

router.get('/modules/:moduleId/history',async(req,res)=>{
  let range;
  try{
    range=parseHistoryRange(req.query.startAt,req.query.endAt,req.query.resolution);
  }catch(error){
    if(error instanceof InvalidHistoryRangeError)return res.status(400).json({error:error.message});
    return res.status(400).json({error:'Invalid history range.'});
  }
  try{
    const moduleRef=admin.firestore.collection('modules').doc(req.params.moduleId);
    const moduleDoc=await moduleRef.get();
    if(!moduleDoc.exists||moduleDoc.data().userId!==req.user.uid)return res.status(404).json({error:'Module not found.'});
    const history=await getModuleHistory(moduleRef,moduleDoc.data(),range);
    return res.json({success:true,moduleId:moduleDoc.id,...history});
  }catch(error){return res.status(500).json({error:'Unable to load module history.'});}
});

router.get('/modules/:moduleId/status',async(req,res)=>{
  try{
    const moduleRef=admin.firestore.collection('modules').doc(req.params.moduleId);
    const result=await reconcileDeviceModule(moduleRef,{ownerUid:req.user.uid});
    if(result.notFound)return res.status(404).json({error:'Module not found.'});
    if(result.transition)publishDeviceStatusChange(result.transition);
    return res.json({
      success:true,
      moduleId:result.moduleId,
      status:result.status,
      lastSeenAt:result.lastSeenAt==null?null:new Date(result.lastSeenAt).toISOString(),
      invalidLastSeenAt:result.invalidLastSeenAt,
      offlineTimeoutMs:result.offlineTimeoutMs
    });
  }catch(error){return res.status(500).json({error:'Unable to load module status.'});}
});

router.get('/modules/:moduleId/readings',async(req,res)=>{
  const requestedLimit=Number.parseInt(req.query.limit,10);
  const limit=Number.isInteger(requestedLimit)?Math.min(Math.max(requestedLimit,1),100):50;
  const cursor=typeof req.query.cursor==='string'?req.query.cursor:'';
  if(cursor.length>150||cursor.includes('/'))return res.status(400).json({error:'Invalid reading cursor.'});
  let startAt=null;
  let endAt=null;
  if(req.query.startAt!==undefined){
    startAt=new Date(req.query.startAt);
    if(typeof req.query.startAt!=='string'||!Number.isFinite(startAt.getTime()))return res.status(400).json({error:'Invalid startAt timestamp.'});
  }
  if(req.query.endAt!==undefined){
    endAt=new Date(req.query.endAt);
    if(typeof req.query.endAt!=='string'||!Number.isFinite(endAt.getTime()))return res.status(400).json({error:'Invalid endAt timestamp.'});
  }
  if(startAt&&endAt&&startAt>=endAt)return res.status(400).json({error:'endAt must be after startAt.'});
  try{
    const moduleRef=admin.firestore.collection('modules').doc(req.params.moduleId);
    const moduleDoc=await moduleRef.get();
    if(!moduleDoc.exists||moduleDoc.data().userId!==req.user.uid)return res.status(404).json({error:'Module not found.'});
    let query=moduleRef.collection('readings');
    if(startAt)query=query.where('timestamp','>=',admin.Timestamp.fromDate(startAt));
    if(endAt)query=query.where('timestamp','<',admin.Timestamp.fromDate(endAt));
    query=query.orderBy('timestamp','desc');
    if(cursor){
      const cursorDoc=await moduleRef.collection('readings').doc(cursor).get();
      if(!cursorDoc.exists)return res.status(400).json({error:'Invalid reading cursor.'});
      query=query.startAfter(cursorDoc);
    }
    const snapshot=await query.limit(limit+1).get();
    const hasMore=snapshot.docs.length>limit;
    const pageDocs=snapshot.docs.slice(0,limit);
    const readings=pageDocs.map(doc=>{
      const data=doc.data();
      return {...data,id:doc.id,timestamp:data.timestamp?.toDate?data.timestamp.toDate().toISOString():null};
    });
    return res.json({
      success:true,
      readings,
      hasMore,
      nextCursor:hasMore?pageDocs[pageDocs.length-1].id:null
    });
  }catch(error){return res.status(500).json({error:'Unable to load module readings.'});}
});

router.post('/modules',async(req,res)=>{
  const {deviceId,name,locationId,hardwareVersion,sensors,description}=req.body||{};
  const normalizedDeviceId=typeof deviceId==='string'?deviceId.trim().toUpperCase():'';
  if(!isValidDeviceId(normalizedDeviceId)||typeof name!=='string'||!name.trim()||!locationId)return res.status(400).json({error:'A valid deviceId, name and locationId are required.'});
  if(name.trim().length>120||!Array.isArray(sensors)||sensors.some(sensor=>!allowedSensors.has(sensor))||sensors.length>5)return res.status(400).json({error:'Module details are invalid.'});
  try{
    const [duplicate,location]=await Promise.all([
      admin.firestore.collection('modules').where('deviceId','==',normalizedDeviceId).limit(1).get(),
      admin.firestore.collection('locations').doc(String(locationId)).get()
    ]);
    if(!duplicate.empty)return res.status(409).json({error:'Device ID is already registered.'});
    if(!location.exists||location.data().userId!==req.user.uid||location.data().archived)return res.status(404).json({error:'Location not found.'});
    const ref=await admin.firestore.collection('modules').add({userId:req.user.uid,deviceId:normalizedDeviceId,name:name.trim(),locationId,hardwareVersion:typeof hardwareVersion==='string'?hardwareVersion.slice(0,80):'',sensors,description:typeof description==='string'?description.slice(0,1000):'',status:'never_connected',lastSeen:null,archived:false,historyBackfillStatus:'complete',createdAt:admin.FieldValue.serverTimestamp(),updatedAt:admin.FieldValue.serverTimestamp()});
    res.status(201).json({id:ref.id,status:'never_connected'});
  }catch(error){res.status(500).json({error:'Unable to create module'});}
});

router.patch('/modules/:moduleId',async(req,res)=>{
  const body=req.body||{};
  const updates={};
  for(const field of editableModuleFields){
    if(Object.prototype.hasOwnProperty.call(body,field))updates[field]=body[field];
  }
  if(!Object.keys(updates).length)return res.status(400).json({error:'No editable module fields were provided.'});
  if(Object.prototype.hasOwnProperty.call(updates,'name')&&(typeof updates.name!=='string'||!updates.name.trim()||updates.name.trim().length>120))return res.status(400).json({error:'Module name is invalid.'});
  if(Object.prototype.hasOwnProperty.call(updates,'deviceId')){
    if(typeof updates.deviceId!=='string'||!isValidDeviceId(updates.deviceId.trim().toUpperCase()))return res.status(400).json({error:'Device ID is invalid.'});
    updates.deviceId=updates.deviceId.trim().toUpperCase();
  }
  if(Object.prototype.hasOwnProperty.call(updates,'sensors')&&(!Array.isArray(updates.sensors)||updates.sensors.length>5||updates.sensors.some(sensor=>!allowedSensors.has(sensor))))return res.status(400).json({error:'Sensor configuration is invalid.'});
  if(Object.prototype.hasOwnProperty.call(updates,'hardwareVersion')&&(typeof updates.hardwareVersion!=='string'||updates.hardwareVersion.length>80))return res.status(400).json({error:'Hardware version is invalid.'});
  if(Object.prototype.hasOwnProperty.call(updates,'description')&&(typeof updates.description!=='string'||updates.description.length>1000))return res.status(400).json({error:'Description is invalid.'});
  if(Object.prototype.hasOwnProperty.call(updates,'locationId')&&(typeof updates.locationId!=='string'||!updates.locationId))return res.status(400).json({error:'Location ID is invalid.'});
  if(Object.prototype.hasOwnProperty.call(updates,'archived')&&typeof updates.archived!=='boolean')return res.status(400).json({error:'Archived must be a boolean.'});
  if(Object.prototype.hasOwnProperty.call(updates,'disabled')&&typeof updates.disabled!=='boolean')return res.status(400).json({error:'Disabled must be a boolean.'});
  if(Object.prototype.hasOwnProperty.call(body,'status'))return res.status(400).json({error:'Module status is managed from authenticated device readings.'});

  try{
    const moduleRef=admin.firestore.collection('modules').doc(req.params.moduleId);
    const moduleDoc=await moduleRef.get();
    if(!moduleDoc.exists||moduleDoc.data().userId!==req.user.uid)return res.status(404).json({error:'Module not found.'});
    const current=moduleDoc.data();
    if(updates.deviceId&&updates.deviceId!==current.deviceId){
      const duplicate=await admin.firestore.collection('modules').where('deviceId','==',updates.deviceId).limit(1).get();
      if(!duplicate.empty)return res.status(409).json({error:'Device ID is already registered.'});
    }
    if(updates.locationId){
      const location=await admin.firestore.collection('locations').doc(updates.locationId).get();
      if(!location.exists||location.data().userId!==req.user.uid||location.data().archived)return res.status(404).json({error:'Location not found.'});
    }
    if(updates.name)updates.name=updates.name.trim();
    const previousStatus=calculateDeviceStatus(current);
    const status=calculateDeviceStatus({...current,...updates});
    updates.status=status;
    updates.updatedAt=admin.FieldValue.serverTimestamp();
    await moduleRef.update(updates);
    publishDeviceStatusChange({
      moduleId:moduleDoc.id,
      userId:current.userId,
      previousStatus,
      status,
      lastSeenAt:timestampToMillis(current.lastSeenAt)
    });
    return res.json({success:true});
  }catch(error){return res.status(500).json({error:'Unable to update module.'});}
});

router.get('/locations',async(req,res)=>{
  try{const snap=await admin.firestore.collection('locations').where('userId','==',req.user.uid).get();res.json(snap.docs.map(d=>({id:d.id,...d.data()})));}
  catch(error){res.status(500).json({error:'Unable to list locations'});}
});

router.post('/locations',async(req,res)=>{
  const {name,address,latitude,longitude}=req.body||{};
  if(!name?.trim())return res.status(400).json({error:'Location name is required'});
  try{const ref=await admin.firestore.collection('locations').add({userId:req.user.uid,name:name.trim(),address:address||'',latitude:latitude??null,longitude:longitude??null,archived:false,createdAt:admin.FieldValue.serverTimestamp(),updatedAt:admin.FieldValue.serverTimestamp()});res.status(201).json({id:ref.id});}
  catch(error){res.status(500).json({error:'Unable to create location'});}
});

module.exports=router;
