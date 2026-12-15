const DEVELOPMENT_ORIGINS = ['http://localhost:3000', 'http://localhost:3001'];

function createCorsOptions({
  nodeEnv = process.env.NODE_ENV,
  clientOrigin = process.env.CLIENT_ORIGIN,
  clientOrigins = process.env.CLIENT_ORIGINS
} = {}) {
  const configuredOrigins = [
    clientOrigin,
    ...String(clientOrigins || '').split(',')
  ]
    .map(origin => typeof origin === 'string' ? origin.trim() : '')
    .filter(Boolean);

  if (configuredOrigins.includes('*')) {
    throw new Error('CORS origins must be explicit; wildcard origins are not allowed.');
  }

  const origins = new Set([
    ...(nodeEnv === 'production' ? [] : DEVELOPMENT_ORIGINS),
    ...configuredOrigins
  ]);

  return {
    origin(origin, callback) {
      callback(null, origin && origins.has(origin) ? origin : false);
    }
  };
}

module.exports = { createCorsOptions };
