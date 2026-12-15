require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { createCorsOptions } = require('./config/cors');
const api = require('./routes/api');
const deviceApi = require('./routes/device');
const { startDeviceStatusMonitor } = require('./services/deviceStatusMonitor');
const { startAlertEvaluationWorker } = require('./services/alertEngine');
const { attachTcpDiagnostics } = require('./services/tcpDiagnostics');
const admin = require('./config/firebase');

const app = express();
app.use((req, res, next) => {
  const startedAt = Date.now();
  const timestamp = new Date(startedAt).toISOString();
  res.once('finish', () => {
    console.info('[http]', {
      method: req.method,
      path: req.path,
      ip: req.ip,
      timestamp,
      status: res.statusCode,
      durationMs: Date.now() - startedAt
    });
  });
  next();
});
app.use(helmet());
app.use(cors(createCorsOptions()));

app.get('/healthz', (req, res) => res.status(200).json({ status: 'ok' }));

app.use(
  '/api/device',
  express.json({ limit: '8kb' }),
  rateLimit({ windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false }),
  deviceApi
);
app.use(express.json({ limit: '100kb' }));
app.use('/api', rateLimit({ windowMs: 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false }), api);
app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found.' }));

app.use((error, req, res, next) => {
  if (error?.type === 'entity.parse.failed') {
    if (req.originalUrl?.startsWith('/api/device/readings')) {
      console.warn('[device/readings] payload rejected', {
        field: 'body',
        reason: 'Invalid JSON payload.'
      });
    }
    return res.status(400).json({ error: 'Invalid JSON payload.' });
  }
  if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large.' });
  return res.status(500).json({ error: 'Internal server error.' });
});

if (require.main === module) {
  const port = process.env.PORT || 5000;
  const server = app.listen(port, () => {
    console.log(`SmartAir API listening on port ${port}`);
    const stopDeviceStatusMonitor = startDeviceStatusMonitor();
    const stopAlertEvaluationWorker = startAlertEvaluationWorker();
    let shuttingDown = false;
    const shutdown = signal => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.info(`SmartAir API received ${signal}; shutting down.`);
      stopDeviceStatusMonitor();
      stopAlertEvaluationWorker();

      const shutdownTimeout = setTimeout(() => {
        console.error('SmartAir API shutdown deadline reached.');
        server.closeAllConnections();
        process.exit(1);
      }, 8_000);
      shutdownTimeout.unref();

      server.close(async error => {
        clearTimeout(shutdownTimeout);
        try {
          await admin.app.delete();
          if (error) {
            console.error('SmartAir API shutdown encountered a server error.');
            process.exitCode = 1;
            return;
          }
          process.exitCode = 0;
        } catch {
          console.error('SmartAir API could not close Firebase Admin cleanly.');
          process.exitCode = 1;
        }
      });
    };
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    process.once('SIGINT', () => shutdown('SIGINT'));
  });
  attachTcpDiagnostics(server);
}

module.exports = app;
