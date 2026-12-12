require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const api = require('./routes/api');
const deviceApi = require('./routes/device');
const { startDeviceStatusMonitor } = require('./services/deviceStatusMonitor');

const app = express();
app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_ORIGIN || 'http://localhost:3000' }));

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
  app.listen(port, () => {
    console.log(`SmartAir API listening on port ${port}`);
    startDeviceStatusMonitor();
  });
}

module.exports = app;
