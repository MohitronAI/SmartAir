const express = require('express');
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

const router = express.Router();

router.post('/readings', async (req, res) => {
  const deviceId = req.get('X-Device-ID');
  const deviceSecret = req.get('X-Device-Secret');

  if (!isValidDeviceId(deviceId) || typeof deviceSecret !== 'string' || deviceSecret.length > 256) {
    return res.status(401).json({ error: 'Invalid device credentials.' });
  }

  try {
    const matches = await admin.firestore
      .collection('modules')
      .where('deviceId', '==', deviceId)
      .limit(2)
      .get();

    if (matches.size !== 1) return res.status(401).json({ error: 'Invalid device credentials.' });

    const moduleRef = matches.docs[0].ref;
    const module = matches.docs[0].data();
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

    let transition=null;
    const stored = await admin.firestore.runTransaction(async transaction => {
      transition=null;
      const currentModuleSnapshot = await transaction.get(moduleRef);
      if (!currentModuleSnapshot.exists) return { unauthorized: true };
      const currentModule = currentModuleSnapshot.data();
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
      const moduleUpdate = {
        updatedAt: admin.FieldValue.serverTimestamp()
      };
      if (sensorData.diagnostics) {
        moduleUpdate.sensorDiagnostics = sensorData.diagnostics;
        moduleUpdate.sensorDiagnosticsAt = admin.FieldValue.serverTimestamp();
      }

      if (!sensorData.hasValidSensorReading) {
        transaction.update(moduleRef, moduleUpdate);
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
        ...(sensorData.diagnostics ? { diagnostics: sensorData.diagnostics } : {})
      };

      transaction.set(readingRef, reading);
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
    if (stored.diagnosticsOnly) {
      return res.status(202).json({ success: true, diagnosticsOnly: true });
    }
    if(transition)publishDeviceStatusChange(transition);
    return res.status(201).json({ success: true, readingId: readingRef.id });
  } catch (error) {
    return res.status(500).json({ error: 'Unable to store the sensor reading.' });
  }
});

module.exports = router;
