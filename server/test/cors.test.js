const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cors = require('cors');
const { once } = require('node:events');
const { createCorsOptions } = require('../config/cors');

async function createCorsServer(options) {
  const app = express();
  app.use(cors(options));
  app.get('/private', (req, res) => {
    res.sendStatus(req.get('Authorization') === 'Bearer test-token' ? 200 : 401);
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}/private`,
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    })
  };
}

test('development CORS allows authenticated requests from localhost:3001 and preserves localhost:3000', async t => {
  const local = await createCorsServer(createCorsOptions({
    nodeEnv: 'development',
    clientOrigin: 'http://localhost:3000'
  }));
  t.after(local.close);

  for (const origin of ['http://localhost:3000', 'http://localhost:3001']) {
    const preflight = await fetch(local.url, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization'
      }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/i);

    const response = await fetch(local.url, {
      headers: { Origin: origin, Authorization: 'Bearer test-token' }
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
  }
});

test('CORS rejects unapproved development and production origins without wildcard access', async t => {
  const development = await createCorsServer(createCorsOptions({ nodeEnv: 'development' }));
  const production = await createCorsServer(createCorsOptions({
    nodeEnv: 'production',
    clientOrigin: 'https://app.smartair.example'
  }));
  t.after(async () => {
    await Promise.all([development.close(), production.close()]);
  });

  const unapproved = await fetch(development.url, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://unapproved.example',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'authorization'
    }
  });
  assert.equal(unapproved.headers.get('access-control-allow-origin'), null);

  const productionAllowed = await fetch(production.url, {
    method: 'OPTIONS',
    headers: { Origin: 'https://app.smartair.example', 'Access-Control-Request-Method': 'GET' }
  });
  assert.equal(productionAllowed.headers.get('access-control-allow-origin'), 'https://app.smartair.example');

  const productionLocalhost = await fetch(production.url, {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:3001', 'Access-Control-Request-Method': 'GET' }
  });
  assert.equal(productionLocalhost.headers.get('access-control-allow-origin'), null);
  assert.throws(
    () => createCorsOptions({ nodeEnv: 'production', clientOrigin: '*' }),
    /wildcard origins are not allowed/
  );
});
