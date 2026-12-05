import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { startApp, testConfig, TEST_SECRET } from './helpers.js';

describe('GET /api/v1/health', () => {
  test('works without a token and reports what is not configured', async () => {
    const api = await startApp();
    try {
      const res = await api.request('GET', '/api/v1/health');
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, {
        status: 'ok',
        database: 'not_configured',
        services: { vsdc: 'not_configured', lender: 'not_configured', zamtel: 'not_configured' },
      });
    } finally {
      await api.close();
    }
  });

  test('reports each database and mock as ok or unavailable', async () => {
    const fetch = async (url) => {
      if (String(url).startsWith('http://vsdc')) return { ok: true };
      if (String(url).startsWith('http://lender')) return { ok: false };
      throw new Error('connection refused');
    };
    const api = await startApp({
      config: testConfig({ services: { vsdc: 'http://vsdc:4001', lender: 'http://lender:4002', zamtel: 'http://zamtel:4003' } }),
      db: { ping: async () => { throw new Error('down'); } },
      fetch,
    });
    try {
      const res = await api.request('GET', '/api/v1/health');
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, {
        status: 'ok',
        database: 'unavailable',
        services: { vsdc: 'ok', lender: 'unavailable', zamtel: 'unavailable' },
      });
    } finally {
      await api.close();
    }
  });

  test('a working database is reported ok', async () => {
    const api = await startApp({ db: { ping: async () => {} } });
    try {
      assert.equal((await api.request('GET', '/api/v1/health')).body.database, 'ok');
    } finally {
      await api.close();
    }
  });
});

describe('loadConfig', () => {
  test('refuses to start without a strong JWT_SECRET', () => {
    assert.throws(() => loadConfig({}), /JWT_SECRET/);
    assert.throws(() => loadConfig({ JWT_SECRET: 'short' }), /JWT_SECRET/);
  });

  test('uses defaults for the optional settings', () => {
    const config = loadConfig({ JWT_SECRET: TEST_SECRET });
    assert.equal(config.port, 4000);
    assert.equal(config.databaseUrl, null);
    assert.equal(config.serviceTimeoutMs, 5000);
    assert.deepEqual({ ...config.services }, { vsdc: null, lender: null, zamtel: null });
  });

  test('reads the settings and rejects bad numbers', () => {
    const config = loadConfig({ JWT_SECRET: TEST_SECRET, PORT: '4100', VSDC_URL: 'http://localhost:4001', SERVICE_TIMEOUT_MS: '2000' });
    assert.equal(config.port, 4100);
    assert.equal(config.services.vsdc, 'http://localhost:4001');
    assert.equal(config.serviceTimeoutMs, 2000);
    assert.throws(() => loadConfig({ JWT_SECRET: TEST_SECRET, PORT: '99999' }), /PORT/);
    assert.throws(() => loadConfig({ JWT_SECRET: TEST_SECRET, SERVICE_TIMEOUT_MS: '-1' }), /positive integer/);
  });
});

describe('AUTH_DEV_ADMIN_CODES (BUG-001)', () => {
  const base = { JWT_SECRET: 'x'.repeat(40) };
  test('is off by default, even when AUTH_DEV_CODES is on', () => {
    assert.equal(loadConfig({ ...base, AUTH_DEV_CODES: 'true' }).devAdminCodes, false);
  });
  test('is on only when both flags are on', () => {
    assert.equal(loadConfig({ ...base, AUTH_DEV_CODES: 'true', AUTH_DEV_ADMIN_CODES: 'true' }).devAdminCodes, true);
  });
  test('refuses to start with admin dev codes but no dev codes, or in production', () => {
    assert.throws(() => loadConfig({ ...base, AUTH_DEV_ADMIN_CODES: 'true' }), /needs AUTH_DEV_CODES/);
    assert.throws(() => loadConfig({ ...base, AUTH_DEV_CODES: 'true', AUTH_DEV_ADMIN_CODES: 'true', NODE_ENV: 'production' }), /production/);
  });
});
