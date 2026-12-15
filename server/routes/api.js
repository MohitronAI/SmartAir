const express=require('express');
const crypto=require('node:crypto');
const authenticate=require('../middleware/auth');
const admin=require('../config/firebase');
const {generateDeviceSecret,hashDeviceSecret,isValidDeviceId}=require('../services/deviceSecurity');
const {InvalidHistoryRangeError,getModuleHistory,parseHistoryRange}=require('../services/readingHistory');
const {calculateDeviceStatus,getDeviceOfflineTimeoutMs,publishDeviceStatusChange,timestampToMillis}=require('../services/deviceStatus');
const {reconcileDeviceModule}=require('../services/deviceStatusMonitor');
const {createAlertEvaluationJob}=require('../services/alertEngine');
const {getFirestoreUsageEstimate,recordFirestoreUsage}=require('../services/firestoreUsage');
const {buildMeasuredAnalysis,generateWithConfiguredAi}=require('../services/reportService');
const {
  ReportReadingLimitError,
  validateReportDateRange,
  validateReportReadingCount
}=require('../services/reportGenerationPolicy');
const {
  FirestoreReportGenerationQuota,
  ReportQuotaError,
  ReportReservationLostError
}=require('../services/reportGenerationQuota');
const {getReportHistoryErrorDetails}=require('../services/reportHistoryErrors');
const alertsApi=require('./alerts');

const router=express.Router();
router.use(authenticate);
router.use(alertsApi);
const allowedSensors=new Set(['DHT22','MQ-7','MQ-9','PMS5003','PMS7003']);
const editableModuleFields=new Set(['name','deviceId','locationId','hardwareVersion','sensors','description','archived','disabled']);
const reportGenerationQuota=new FirestoreReportGenerationQuota(admin.firestore);

router.get('/users/me',(req,res)=>res.json({uid:req.user.uid,email:req.user.email}));

router.get('/device-status-config',(req,res)=>{
  try{return res.json({offlineTimeoutMs:getDeviceOfflineTimeoutMs()});}
  catch(error){return res.status(500).json({error:'Device status configuration is invalid.'});}
});

router.get('/reports',async(req,res)=>{
  try{
    const requestedLimit=Number.parseInt(req.query.limit,10);
    const limit=Number.isInteger(requestedLimit)?Math.min(Math.max(requestedLimit,1),50):10;
    const cursor=typeof req.query.cursor==='string'?req.query.cursor:'';
    if(cursor.length>150||cursor.includes('/'))return res.status(400).json({error:'Invalid report history cursor.'});
    let query=admin.firestore.collection('reports')
      .where('userId','==',req.user.uid)
      .orderBy('createdAt','desc');
    if(cursor){
      const cursorRef=admin.firestore.collection('reports').doc(cursor);
      const cursorSnapshot=await cursorRef.get();
      recordFirestoreUsage({documentReads:1,operation:'api.reports.cursor'});
      if(!cursorSnapshot.exists||cursorSnapshot.data().userId!==req.user.uid)return res.status(400).json({error:'Invalid report history cursor.'});
      query=query.startAfter(cursorSnapshot);
    }
    const snapshot=await query.limit(limit+1).get();
    recordFirestoreUsage({documentReads:snapshot.size,queryExecutions:1,operation:'api.reports.list'});
    const hasMore=snapshot.docs.length>limit;
    const pageDocs=snapshot.docs.slice(0,limit);
    const reports=pageDocs.map(doc=>{
      const data=doc.data();
      return {id:doc.id,...data,createdAt:timestampToMillis(data.createdAt)==null?null:new Date(timestampToMillis(data.createdAt)).toISOString()};
    }).sort((left,right)=>{
      const leftTime=left.createdAt?Date.parse(left.createdAt):0;
      const rightTime=right.createdAt?Date.parse(right.createdAt):0;
      return rightTime-leftTime;
    });
    return res.json({
      success:true,
      reports,
      hasMore,
      nextCursor:hasMore?pageDocs[pageDocs.length-1].id:null
    });
  }catch(error){
    const details=getReportHistoryErrorDetails(error);
    console.error('[reports] history query failed',details);
    if(details.missingIndex)return res.status(500).json({error:'Report history query requires a Firestore index.'});
    return res.status(500).json({error:'Unable to load report history.'});
  }
});

router.get('/reports/:reportId',async(req,res)=>{
  try{
    const ref=admin.firestore.collection('reports').doc(req.params.reportId);
    const snapshot=await ref.get();
    recordFirestoreUsage({documentReads:1,operation:'api.reports.get'});
    if(!snapshot.exists||snapshot.data().userId!==req.user.uid)return res.status(404).json({error:'Report not found.'});
    const data=snapshot.data();
    return res.json({success:true,report:{id:snapshot.id,...data,createdAt:timestampToMillis(data.createdAt)==null?null:new Date(timestampToMillis(data.createdAt)).toISOString()}});
  }catch(error){return res.status(500).json({error:'Unable to load the report.'});}
});

router.post('/reports/generate',async(req,res)=>{
  const body=req.body||{};
  const scopeType=typeof body.scopeType==='string'?body.scopeType:'all-locations';
  const scopeId=typeof body.scopeId==='string'?body.scopeId:'';
  const startAt=new Date(body.startAt);
  const endAt=new Date(body.endAt);
  const requestId=typeof body.requestId==='string'?body.requestId.slice(0,128):'';

  if(!Number.isFinite(startAt.getTime())||!Number.isFinite(endAt.getTime())||startAt>=endAt){
    return res.status(400).json({error:'A valid start and end time is required.'});
  }
  try{
    validateReportDateRange(startAt,endAt);
  }catch(error){
    return res.status(400).json({error:error.message});
  }
  if(!['all-locations','location','all-modules','module'].includes(scopeType)){
    return res.status(400).json({error:'A valid report scope is required.'});
  }
  if((scopeType==='location'||scopeType==='module')&&!scopeId){
    return res.status(400).json({error:'Select a module or location for the report scope.'});
  }

  const idSeed=requestId||crypto.randomUUID();
  const reportId=crypto.createHash('sha256').update(`${req.user.uid}\0${idSeed}`).digest('hex').slice(0,32);
  const reportRef=admin.firestore.collection('reports').doc(reportId);
  let reservation=null;
  let reservationCompleted=false;
  try{
    const existing=await reportRef.get();
    recordFirestoreUsage({documentReads:1,operation:'api.reports.deduplicate'});
    if(existing.exists){
      if(existing.data().userId!==req.user.uid)return res.status(409).json({error:'Unable to save this report.'});
      return res.status(200).json({
        success:true,
        duplicate:true,
        report:{id:existing.id,...existing.data(),createdAt:timestampToMillis(existing.data().createdAt)==null?null:new Date(timestampToMillis(existing.data().createdAt)).toISOString()}
      });
    }

    reservation=await reportGenerationQuota.reserve(req.user.uid,reportId);
    recordFirestoreUsage({documentReads:1,documentWrites:1,queryExecutions:1,operation:'api.reports.quota_reserve'});

    let moduleSnapshots=[];
    if(scopeType==='module'){
      const snapshot=await admin.firestore.collection('modules').doc(scopeId).get();
      recordFirestoreUsage({documentReads:1,operation:'api.reports.module_scope'});
      if(!snapshot.exists||snapshot.data().userId!==req.user.uid||snapshot.data().archived)return res.status(404).json({error:'Module not found.'});
      moduleSnapshots=[snapshot];
    }else if(scopeType==='location'){
      const locationRef=admin.firestore.collection('locations').doc(scopeId);
      const locationSnapshot=await locationRef.get();
      recordFirestoreUsage({documentReads:1,operation:'api.reports.location_scope'});
      if(!locationSnapshot.exists||locationSnapshot.data().userId!==req.user.uid||locationSnapshot.data().archived)return res.status(404).json({error:'Location not found.'});
      const modulesSnapshot=await admin.firestore.collection('modules').where('userId','==',req.user.uid).where('locationId','==',scopeId).get();
      recordFirestoreUsage({documentReads:modulesSnapshot.size,queryExecutions:1,operation:'api.reports.location_modules'});
      moduleSnapshots=modulesSnapshot.docs.filter(doc=>!doc.data().archived);
    }else{
      const modulesSnapshot=await admin.firestore.collection('modules').where('userId','==',req.user.uid).get();
      recordFirestoreUsage({documentReads:modulesSnapshot.size,queryExecutions:1,operation:'api.reports.modules_scope'});
      moduleSnapshots=modulesSnapshot.docs.filter(doc=>!doc.data().archived);
    }

    const moduleIds=new Set(moduleSnapshots.map(doc=>doc.id));
    const locationIds=new Set(moduleSnapshots.map(doc=>doc.data().locationId).filter(Boolean));
    const locationsSnapshot=locationIds.size
      ? await Promise.all([...locationIds].map(id=>admin.firestore.collection('locations').doc(id).get()))
      : [];
    recordFirestoreUsage({documentReads:locationsSnapshot.length,operation:'api.reports.locations'});
    const locations=locationsSnapshot.filter(doc=>doc.exists&&doc.data().userId===req.user.uid&&!doc.data().archived).map(doc=>({id:doc.id,...doc.data()}));

    const readings=[];
    for(const moduleSnapshot of moduleSnapshots){
      let cursor=null;
      while(true){
        let query=moduleSnapshot.ref.collection('readings')
          .where('timestamp','>=',admin.Timestamp.fromDate(startAt))
          .where('timestamp','<',admin.Timestamp.fromDate(endAt))
          .orderBy('timestamp','asc')
          .limit(500);
        if(cursor)query=query.startAfter(cursor);
        const snapshot=await query.get();
        recordFirestoreUsage({documentReads:snapshot.size,queryExecutions:1,operation:'api.reports.readings'});
        for(const doc of snapshot.docs){
          const data=doc.data();
          const timestamp=data.timestamp?.toDate?data.timestamp.toDate().toISOString():null;
          readings.push({moduleId:moduleSnapshot.id,id:doc.id,...data,timestamp});
          validateReportReadingCount(readings.length);
        }
        if(snapshot.size<500)break;
        cursor=snapshot.docs[snapshot.docs.length-1];
      }
    }

    const modules=moduleSnapshots.map(doc=>({id:doc.id,...doc.data()}));
    const measured=buildMeasuredAnalysis({readings,modules,locations,startAt:startAt.toISOString(),endAt:endAt.toISOString()});
    const reservationRenewed=await reportGenerationQuota.renew(reservation);
    recordFirestoreUsage({documentReads:1,documentWrites:1,queryExecutions:1,operation:'api.reports.quota_renew'});
    if(!reservationRenewed){
      throw new ReportReservationLostError();
    }
    const result=await generateWithConfiguredAi(measured);
    if(!result.configured||result.error){
      return res.status(result.configured?502:503).json({error:result.error||'Real AI report generation is unavailable.',measuredDataSummary:measured});
    }
    const reportData={
      userId:req.user.uid,
      title:`SmartAir ${scopeType==='location'||scopeType==='module'?locations[0]?.name||modules[0]?.name||'Scoped':'Multi-location'} report`,
      status:'completed',
      mode:'ai',
      isDemo:false,
      scope:{type:scopeType,id:scopeId||null,moduleIds:[...moduleIds]},
      period:{startAt:startAt.toISOString(),endAt:endAt.toISOString()},
      measured,
      content:result.content,
      providerModel:result.providerModel,
      createdAt:admin.FieldValue.serverTimestamp(),
      updatedAt:admin.FieldValue.serverTimestamp()
    };
    const completed=await reportGenerationQuota.completeWithReport(reservation,reportRef,reportData);
    reservationCompleted=true;
    if(completed.duplicate){
      return res.status(200).json({
        success:true,
        duplicate:true,
        report:{id:reportId,...completed.report,createdAt:timestampToMillis(completed.report.createdAt)==null?null:new Date(timestampToMillis(completed.report.createdAt)).toISOString()}
      });
    }
    recordFirestoreUsage({documentReads:2,documentWrites:2,queryExecutions:1,operation:'api.reports.create'});
    const completedAt=new Date().toISOString();
    return res.status(201).json({
      success:true,
      report:{id:reportId,...reportData,createdAt:completedAt,updatedAt:completedAt}
    });
  }catch(error){
    if(error instanceof ReportQuotaError){
      if(error.code==='REPORT_IN_FLIGHT')return res.status(409).json({error:error.message});
      if(error.code==='REPORT_COOLDOWN'||error.code==='REPORT_DAILY_LIMIT')return res.status(429).json({error:error.message});
      if(error.code==='REPORT_CONFLICT')return res.status(409).json({error:error.message});
      return res.status(503).json({error:'Unable to enforce report generation limits.'});
    }
    if(error instanceof ReportReservationLostError)return res.status(409).json({error:error.message});
    if(error instanceof ReportReadingLimitError){
      return res.status(400).json({error:error.message});
    }
    return res.status(500).json({error:'Unable to generate the report.'});
  }finally{
    if(reservation&&!reservationCompleted){
      try{
        await reportGenerationQuota.release(reservation);
        recordFirestoreUsage({documentReads:1,documentWrites:1,queryExecutions:1,operation:'api.reports.quota_release'});
      }catch{
        console.error('[reports] quota reservation release failed; lease expiry will permit recovery.');
      }
    }
  }
});

router.get('/firestore-usage-estimate',(req,res)=>res.json(getFirestoreUsageEstimate()));

router.get('/modules',async(req,res)=>{
  try{const snap=await admin.firestore.collection('modules').where('userId','==',req.user.uid).get();recordFirestoreUsage({documentReads:snap.size,queryExecutions:1,operation:'api.modules.list'});res.json(snap.docs.map(d=>{const data=d.data();delete data.deviceSecretHash;delete data.deviceSecret;return{id:d.id,...data,status:calculateDeviceStatus(data)}}));}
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
    recordFirestoreUsage({documentReads:matches.size,queryExecutions:1,operation:'api.modules.provision_lookup'});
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
    recordFirestoreUsage({documentWrites:1,operation:'api.modules.provision'});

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
    recordFirestoreUsage({documentReads:1,operation:'api.module_history.owner_check'});
    if(!moduleDoc.exists||moduleDoc.data().userId!==req.user.uid)return res.status(404).json({error:'Module not found.'});
    const history=await getModuleHistory(moduleRef,moduleDoc.data(),range);
    return res.json({success:true,moduleId:moduleDoc.id,...history});
  }catch(error){return res.status(500).json({error:'Unable to load module history.'});}
});

router.get('/modules/:moduleId/status',async(req,res)=>{
  try{
    const moduleRef=admin.firestore.collection('modules').doc(req.params.moduleId);
    const result=await reconcileDeviceModule(moduleRef,{ownerUid:req.user.uid,operationLabel:'api.module_status.reconcile'});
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
    recordFirestoreUsage({documentReads:1,operation:'api.module_readings.owner_check'});
    if(!moduleDoc.exists||moduleDoc.data().userId!==req.user.uid)return res.status(404).json({error:'Module not found.'});
    let query=moduleRef.collection('readings');
    if(startAt)query=query.where('timestamp','>=',admin.Timestamp.fromDate(startAt));
    if(endAt)query=query.where('timestamp','<',admin.Timestamp.fromDate(endAt));
    query=query.orderBy('timestamp','desc');
    if(cursor){
      const cursorDoc=await moduleRef.collection('readings').doc(cursor).get();
      recordFirestoreUsage({documentReads:1,operation:'api.module_readings.cursor'});
      if(!cursorDoc.exists)return res.status(400).json({error:'Invalid reading cursor.'});
      query=query.startAfter(cursorDoc);
    }
    const snapshot=await query.limit(limit+1).get();
    recordFirestoreUsage({documentReads:snapshot.size,queryExecutions:1,operation:'api.module_readings.page'});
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
    recordFirestoreUsage({documentReads:duplicate.size+1,queryExecutions:1,operation:'api.modules.create_validation'});
    if(!duplicate.empty)return res.status(409).json({error:'Device ID is already registered.'});
    if(!location.exists||location.data().userId!==req.user.uid||location.data().archived)return res.status(404).json({error:'Location not found.'});
    const ref=await admin.firestore.collection('modules').add({userId:req.user.uid,deviceId:normalizedDeviceId,name:name.trim(),locationId,hardwareVersion:typeof hardwareVersion==='string'?hardwareVersion.slice(0,80):'',sensors,description:typeof description==='string'?description.slice(0,1000):'',status:'never_connected',lastSeen:null,archived:false,historyBackfillStatus:'complete',createdAt:admin.FieldValue.serverTimestamp(),updatedAt:admin.FieldValue.serverTimestamp()});
    recordFirestoreUsage({documentWrites:1,operation:'api.modules.create'});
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
    let transition=null;
    await admin.firestore.runTransaction(async transaction=>{
      const currentSnapshot=await transaction.get(moduleRef);
      if(!currentSnapshot.exists||currentSnapshot.data().userId!==req.user.uid)throw new Error('module_not_found');
      const currentModule=currentSnapshot.data();
      const previousStatus=calculateDeviceStatus(currentModule);
      const status=calculateDeviceStatus({...currentModule,...updates});
      const transactionUpdates={
        ...updates,
        status,
        updatedAt:admin.FieldValue.serverTimestamp()
      };
      transaction.update(moduleRef,transactionUpdates);
      const metadataChanged=
        (Object.prototype.hasOwnProperty.call(updates,'archived')&&updates.archived!==currentModule.archived)
        ||(Object.prototype.hasOwnProperty.call(updates,'disabled')&&updates.disabled!==currentModule.disabled)
        ||(Object.prototype.hasOwnProperty.call(updates,'locationId')&&updates.locationId!==currentModule.locationId);
      if(metadataChanged){
        createAlertEvaluationJob(transaction,{
          kind:'module',
          userId:req.user.uid,
          moduleId:moduleRef.id,
          eventAt:admin.Timestamp.now()
        });
      }
      if(previousStatus!==status){
        createAlertEvaluationJob(transaction,{
          kind:'status',
          userId:req.user.uid,
          moduleId:moduleRef.id,
          deviceStatus:status,
          eventAt:admin.Timestamp.now()
        });
        transition={
          moduleId:currentSnapshot.id,
          userId:req.user.uid,
          previousStatus,
          status,
          lastSeenAt:timestampToMillis(currentModule.lastSeenAt)
        };
      }
    });
    if(transition)publishDeviceStatusChange(transition);
    return res.json({success:true});
  }catch(error){return res.status(500).json({error:'Unable to update module.'});}
});

router.get('/locations',async(req,res)=>{
  try{const snap=await admin.firestore.collection('locations').where('userId','==',req.user.uid).get();recordFirestoreUsage({documentReads:snap.size,queryExecutions:1,operation:'api.locations.list'});res.json(snap.docs.map(d=>({id:d.id,...d.data()})));}
  catch(error){res.status(500).json({error:'Unable to list locations'});}
});

router.post('/locations',async(req,res)=>{
  const {name,address,latitude,longitude}=req.body||{};
  if(!name?.trim())return res.status(400).json({error:'Location name is required'});
  try{const ref=await admin.firestore.collection('locations').add({userId:req.user.uid,name:name.trim(),address:address||'',latitude:latitude??null,longitude:longitude??null,archived:false,createdAt:admin.FieldValue.serverTimestamp(),updatedAt:admin.FieldValue.serverTimestamp()});recordFirestoreUsage({documentWrites:1,operation:'api.locations.create'});res.status(201).json({id:ref.id});}
  catch(error){res.status(500).json({error:'Unable to create location'});}
});

module.exports=router;
