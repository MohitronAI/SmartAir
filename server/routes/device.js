const express = require('express');
const crypto = require('node:crypto');
const admin = require('../config/firebase');
const {
  isValidDeviceId,
  getSensorPayloadValidationError,
  normalizeSensorPayload,
  verifyDeviceSecret
} = require('../services/deviceSecurity');
const {
  addReadingToMetrics,
  getBucketId,
  getBucketStart,
  timestampMillis
} = require('../services/readingAggregates');
const {calculateDeviceStatus,publishDeviceStatusChange}=require('../services/deviceStatus');
const {createAlertEvaluationJob,safeErrorDetails}=require('../services/alertEngine');
const {recordFirestoreUsage}=require('../services/firestoreUsage');

const router = express.Router();

router.post('/readings', async (req, res) => {
  const deviceId = req.get('X-Device-ID');
  const deviceSecret = req.get('X-Device-Secret');
  const requestTimestamp = new Date().toISOString();
  const firebaseProjectId =
    admin.app.options.projectId
    || process.env.FIREBASE_PROJECT_ID
    || 'unknown';

  console.info('[device/readings] upload received', {
    timestamp: requestTimestamp,
    deviceId: typeof deviceId === 'string' ? deviceId : null,
    firebaseProjectId
  });

  if (!isValidDeviceId(deviceId) || typeof deviceSecret !== 'string' || deviceSecret.length > 256) {
    return res.status(401).json({ error: 'Invalid device credentials.' });
  }

  try {
    const matches = await admin.firestore
      .collection('modules')
      .where('deviceId', '==', deviceId)
      .limit(2)
      .get();
    recordFirestoreUsage({
      documentReads: matches.size,
      queryExecutions: 1,
      operation: 'device.authenticate'
    });

    if (matches.size !== 1) return res.status(401).json({ error: 'Invalid device credentials.' });

    const moduleRef = matches.docs[0].ref;
    const module = matches.docs[0].data();
    const targetCollectionPath = `${moduleRef.path}/readings`;
    console.info('[device/readings] module resolved', {
      timestamp: new Date().toISOString(),
      deviceId,
      firebaseProjectId,
      moduleDocumentId: moduleRef.id,
      targetCollectionPath
    });
    if (
      module.archived
      || module.disabled
      || module.status === 'disabled'
      || !verifyDeviceSecret(deviceSecret, module.deviceSecretHash)
    ) {
      return res.status(401).json({ error: 'Invalid device credentials.' });
    }

    const validationError = getSensorPayloadValidationError(req.body, deviceId);
    if (validationError) {
      console.warn('[device/readings] payload rejected', {
        field: validationError.field,
        reason: validationError.reason
      });
      return res.status(400).json({ error: validationError.reason });
    }

    const sensorData = normalizeSensorPayload(req.body);
    const readingRef = sensorData.hasValidSensorReading
      ? moduleRef.collection('readings').doc()
      : null;
    const uploadFingerprint = sensorData.uploadSequence == null
      ? null
      : crypto.createHash('sha256').update(JSON.stringify({
        uploadId: sensorData.uploadId,
        uploadGeneration: sensorData.uploadGeneration,
        uploadSequence: sensorData.uploadSequence,
        readings: sensorData.readings,
        diagnostics: sensorData.diagnostics
      })).digest('hex');

    let transition=null;
    console.info('[device/readings] Firestore write start', {
      timestamp: new Date().toISOString(),
      deviceId,
      firebaseProjectId,
      moduleDocumentId: moduleRef.id,
      targetCollectionPath,
      readingDocumentId: readingRef?.id || null
    });
    const stored = await admin.firestore.runTransaction(async transaction => {
      transition=null;
      const currentModuleSnapshot = await transaction.get(moduleRef);
      if (!currentModuleSnapshot.exists) return { unauthorized: true };
      const currentModule = currentModuleSnapshot.data();
      const lastUploadGeneration = Number.isSafeInteger(currentModule.lastUploadGeneration)
        ? currentModule.lastUploadGeneration
        : 0;
      const lastUploadSequence = Number.isSafeInteger(currentModule.lastUploadSequence)
        ? currentModule.lastUploadSequence
        : 0;
      if (
        currentModule.deviceId !== deviceId
        || currentModule.archived
        || currentModule.disabled
        || currentModule.status === 'disabled'
        || !verifyDeviceSecret(deviceSecret, currentModule.deviceSecretHash)
      ) {
        return { unauthorized: true };
      }

      const timestamp = admin.Timestamp.now();
      if (currentModule.replayProtectionEnabled === true && sensorData.uploadId == null) {
        return {
          unauthorized: false,
          replayConflict: true,
          replayConflictReason: 'missing_upload_id',
          lastUploadGeneration,
          lastUploadSequence
        };
      }
      if (sensorData.uploadId != null) {
        if (sensorData.uploadGeneration == null || sensorData.uploadSequence == null) {
          return {
            unauthorized: false,
            replayConflict: true,
            replayConflictReason: 'invalid_upload_identity',
            lastUploadGeneration,
            lastUploadSequence
          };
        }
        const expectedUploadId = `${deviceId}-${sensorData.uploadGeneration}-${sensorData.uploadSequence}`;
        if (sensorData.uploadId !== expectedUploadId) {
          return {
            unauthorized: false,
            replayConflict: true,
            replayConflictReason: 'invalid_upload_identity',
            lastUploadGeneration,
            lastUploadSequence
          };
        }
        const previousGeneration = lastUploadGeneration;
        const previousSequence = lastUploadSequence;
        const staleGeneration =
          sensorData.uploadGeneration < previousGeneration
          || (
            sensorData.uploadGeneration === previousGeneration
            && sensorData.uploadSequence <= previousSequence
          );
        if (staleGeneration) {
          if (
            sensorData.uploadId === currentModule.lastUploadId
            && sensorData.uploadGeneration === previousGeneration
            && sensorData.uploadSequence === previousSequence
            && typeof currentModule.lastUploadFingerprint === 'string'
            && currentModule.lastUploadFingerprint === uploadFingerprint
            && (!sensorData.hasValidSensorReading
              || typeof currentModule.lastReadingId === 'string')
          ) {
            return {
              unauthorized: false,
              diagnosticsOnly: !sensorData.hasValidSensorReading,
              duplicate: true,
              duplicateReadingId: currentModule.lastReadingId
            };
          }
          return {
            unauthorized: false,
            replayConflict: true,
            replayConflictReason: 'stale_or_conflicting_upload',
            lastUploadGeneration,
            lastUploadSequence
          };
        }
      } else if (sensorData.uploadSequence != null) {
        const previousSequence = lastUploadSequence;
        if (sensorData.uploadSequence <= previousSequence) {
          if (
            sensorData.uploadSequence === previousSequence
            && typeof currentModule.lastUploadFingerprint === 'string'
            && currentModule.lastUploadFingerprint === uploadFingerprint
            && (!sensorData.hasValidSensorReading
              || typeof currentModule.lastReadingId === 'string')
          ) {
            return {
              unauthorized: false,
              diagnosticsOnly: !sensorData.hasValidSensorReading,
              duplicate: true,
              duplicateReadingId: currentModule.lastReadingId
            };
          }
          return {
            unauthorized: false,
            replayConflict: true,
            replayConflictReason: 'stale_or_conflicting_upload',
            lastUploadGeneration,
            lastUploadSequence
          };
        }
      }
      const moduleUpdate = {
        updatedAt: admin.FieldValue.serverTimestamp()
      };
      if (sensorData.diagnostics) {
        moduleUpdate.sensorDiagnostics = sensorData.diagnostics;
        moduleUpdate.sensorDiagnosticsAt = admin.FieldValue.serverTimestamp();
      }
      if (sensorData.uploadSequence != null) {
        moduleUpdate.lastUploadSequence = sensorData.uploadSequence;
        moduleUpdate.lastUploadFingerprint = uploadFingerprint;
      }
      if (sensorData.uploadId != null) {
        moduleUpdate.lastUploadId = sensorData.uploadId;
        moduleUpdate.lastUploadGeneration = sensorData.uploadGeneration;
      }

      if (!sensorData.hasValidSensorReading) {
        transaction.update(moduleRef, moduleUpdate);
        if (sensorData.diagnostics) {
          createAlertEvaluationJob(transaction, {
            kind: 'diagnostics',
            userId: currentModule.userId,
            moduleId: currentModuleSnapshot.id,
            eventAt: timestamp
          });
        }
        return { unauthorized: false, diagnosticsOnly: true };
      }

      const previousStatus=calculateDeviceStatus(currentModule,timestamp);
      const hourStart = getBucketStart(timestamp, 'hour');
      const dayStart = getBucketStart(timestamp, 'day');
      const hourRef = moduleRef.collection('hourlyAggregates').doc(getBucketId(timestamp, 'hour'));
      const dayRef = moduleRef.collection('dailyAggregates').doc(getBucketId(timestamp, 'day'));
      const [hourSnapshot, daySnapshot] = await Promise.all([
        transaction.get(hourRef),
        transaction.get(dayRef)
      ]);
      const cutoff = currentModule.historyAggregationStartedAt;
      const isBackfillRange = cutoff && timestampMillis(timestamp) < timestampMillis(cutoff);
      const metricField = isBackfillRange ? 'backfillMetrics' : 'liveMetrics';
      const hourData = hourSnapshot.exists ? hourSnapshot.data() : {};
      const dayData = daySnapshot.exists ? daySnapshot.data() : {};
      const reading = {
        ...sensorData.readings,
        deviceId,
        timestamp,
        ...(sensorData.uploadId != null
          ? { uploadId: sensorData.uploadId }
          : {}),
        ...(sensorData.uploadGeneration != null
          ? { uploadGeneration: sensorData.uploadGeneration }
          : {}),
        ...(sensorData.uploadSequence != null
          ? { uploadSequence: sensorData.uploadSequence }
          : {}),
        ...(sensorData.diagnostics ? { diagnostics: sensorData.diagnostics } : {})
      };

      transaction.set(readingRef, reading);
      createAlertEvaluationJob(transaction, {
        kind: 'reading',
        userId: currentModule.userId,
        moduleId: currentModuleSnapshot.id,
        readingId: readingRef.id,
        eventAt: timestamp
      });
      transaction.set(hourRef, {
        bucketStart: admin.Timestamp.fromDate(hourStart),
        [metricField]: addReadingToMetrics(hourData[metricField] || {}, sensorData.readings, timestamp),
        updatedAt: admin.FieldValue.serverTimestamp()
      }, { merge: true });
      transaction.set(dayRef, {
        bucketStart: admin.Timestamp.fromDate(dayStart),
        [metricField]: addReadingToMetrics(dayData[metricField] || {}, sensorData.readings, timestamp),
        updatedAt: admin.FieldValue.serverTimestamp()
      }, { merge: true });

      Object.assign(moduleUpdate, {
        status: 'online',
        lastSeen: admin.FieldValue.serverTimestamp(),
        lastSeenAt: admin.FieldValue.serverTimestamp()
      });
      if (sensorData.uploadSequence != null) {
        moduleUpdate.lastReadingId = readingRef.id;
      }
      if (!cutoff) {
        moduleUpdate.historyAggregationStartedAt = timestamp;
        if (!currentModule.historyBackfillStatus) moduleUpdate.historyBackfillStatus = 'pending';
      }
      transaction.update(moduleRef, moduleUpdate);
      transition={
        moduleId:currentModuleSnapshot.id,
        userId:currentModule.userId,
        previousStatus,
        status:'online',
        lastSeenAt:timestamp.toMillis()
      };
      return { unauthorized: false, diagnosticsOnly: false };
    });

    if (stored.unauthorized) return res.status(401).json({ error: 'Invalid device credentials.' });
    if (stored.replayConflict) {
      const reason = stored.replayConflictReason || 'stale_or_conflicting_upload';
      return res.status(409).json({
        error: 'Upload identity was already used or is stale.',
        reason,
        lastUploadGeneration: stored.lastUploadGeneration || 0,
        lastUploadSequence: stored.lastUploadSequence || 0
      });
    }
    if (stored.duplicate) {
      recordFirestoreUsage({
        documentReads: 1,
        documentWrites: 0,
        operation: 'device.reading.duplicate'
      });
      if (stored.diagnosticsOnly) {
        return res.status(202).json({ success: true, diagnosticsOnly: true, duplicate: true });
      }
      return res.status(201).json({
        success: true,
        readingId: stored.duplicateReadingId,
        duplicate: true
      });
    }
    console.info('[device/readings] Firestore write completion', {
      timestamp: new Date().toISOString(),
      deviceId,
      firebaseProjectId,
      moduleDocumentId: moduleRef.id,
      targetCollectionPath,
      readingDocumentId: sensorData.hasValidSensorReading ? readingRef.id : null,
      diagnosticsOnly: stored.diagnosticsOnly
    });
    recordFirestoreUsage({
      documentReads: sensorData.hasValidSensorReading ? 3 : 1,
      documentWrites: sensorData.hasValidSensorReading ? 5 : sensorData.diagnostics ? 2 : 1,
      backgroundWorkerOperations: sensorData.diagnostics || sensorData.hasValidSensorReading ? 1 : 0,
      operation: sensorData.hasValidSensorReading ? 'device.reading.store' : 'device.diagnostics.store'
    });
    if (stored.diagnosticsOnly) {
      return res.status(202).json({ success: true, diagnosticsOnly: true });
    }
    if(transition)publishDeviceStatusChange(transition);
    return res.status(201).json({ success: true, readingId: readingRef.id });
  } catch (error) {
    console.error('[device/readings] Firestore write error', {
      timestamp: new Date().toISOString(),
      deviceId,
      firebaseProjectId,
      ...safeErrorDetails(error, 'device_write_failed')
    });
    return res.status(500).json({ error: 'Unable to store the sensor reading.' });
  }
});

module.exports = router;
