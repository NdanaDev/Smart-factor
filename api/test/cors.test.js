// CORS for the web screens: listed origins (and local dev servers outside
// production) get headers and preflight answers; everyone else gets none.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { startApp, testConfig, tokenFor, TEST_SECRET } from './helpers.js';

const ADMIN = 'https://admin.smart-factor.test';

const preflight = (api, origin, method = 'POST', headers = 'authorization, content-type') => fetch(`${api.base}/api/v1/invoices`, {
  method: 'OPTIONS',
  headers: { Origin: origin, 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': headers },
});

describe('CORS', () => {
  let api;
  before(async () => {
    api = await startApp({
      config: testConfig({ cors: { origins: [ADMIN], allowLocal: true } }),
      mount: (router) => router.get('/whoami', (req, res) => res.json({ role: req.user.role })),
    });
  });
  after(async () => { await api?.close(); });

  test('a listed origin gets a preflight answer without needing a token', async () => {
    const res = await preflight(api, ADMIN);
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), ADMIN);
    assert.match(res.headers.get('access-control-allow-headers'), /Authorization/);
    assert.match(res.headers.get('access-control-allow-headers'), /Idempotency-Key/);
    assert.match(res.headers.get('access-control-allow-methods'), /PATCH/);
    assert.equal(res.headers.get('access-control-allow-credentials'), null);
  });

  test('the real request carries the origin and exposes the request id', async () => {
    const res = await api.request('GET', '/api/v1/whoami', { token: tokenFor('zamtel_admin'), headers: { Origin: ADMIN } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), ADMIN);
    assert.equal(res.headers.get('access-control-expose-headers'), 'X-Request-Id');
    assert.match(res.headers.get('vary'), /Origin/);
  });

  test('errors carry the headers too, so the screen can read them', async () => {
    const res = await api.request('GET', '/api/v1/whoami', { headers: { Origin: ADMIN } });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('access-control-allow-origin'), ADMIN);
  });

  test('a local dev server on any port is allowed when allowLocal is on', async () => {
    for (const origin of ['http://localhost:53121', 'http://127.0.0.1:8080', 'http://localhost']) {
      assert.equal((await preflight(api, origin)).headers.get('access-control-allow-origin'), origin, origin);
    }
  });

  test('other origins get no CORS headers and no preflight answer', async () => {
    for (const origin of ['https://evil.test', 'http://localhost.evil.test', 'https://localhost:3000', `${ADMIN}.evil.test`]) {
      const res = await preflight(api, origin);
      assert.equal(res.headers.get('access-control-allow-origin'), null, origin);
      assert.notEqual(res.status, 204, origin);
    }
  });

  test('requests without an Origin (apps, curl) are unchanged', async () => {
    const res = await api.request('GET', '/api/v1/whoami', { token: tokenFor('buyer') });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });

  test('with allowLocal off (production), local origins are refused', async () => {
    const prod = await startApp({ config: testConfig({ cors: { origins: [ADMIN], allowLocal: false } }) });
    try {
      assert.equal((await preflight(prod, 'http://localhost:53121')).headers.get('access-control-allow-origin'), null);
      assert.equal((await preflight(prod, ADMIN)).headers.get('access-control-allow-origin'), ADMIN);
    } finally {
      await prod.close();
    }
  });
});

describe('CORS_ORIGINS', () => {
  const base = { JWT_SECRET: TEST_SECRET };

  test('a comma-separated list of origins; local origins allowed outside production', () => {
    const c = loadConfig({ ...base, CORS_ORIGINS: `${ADMIN}, https://zra.smart-factor.test` });
    assert.deepEqual([...c.cors.origins], [ADMIN, 'https://zra.smart-factor.test']);
    assert.equal(c.cors.allowLocal, true);
    assert.equal(loadConfig({ ...base, NODE_ENV: 'production' }).cors.allowLocal, false);
    assert.deepEqual([...loadConfig(base).cors.origins], []);
  });

  test('anything that is not a plain origin is refused at start-up', () => {
    for (const bad of ['*', 'admin.smart-factor.test', `${ADMIN}/`, `${ADMIN}/screens`, 'ftp://files.test']) {
      assert.throws(() => loadConfig({ ...base, CORS_ORIGINS: bad }), /CORS_ORIGINS/, bad);
    }
  });
});
