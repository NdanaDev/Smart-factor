// The API keeps working when things around it fail.
//  #21: PostgreSQL drops the API's idle connections (as on a restart): the process stays up
//       and the next query reconnects. Needs TEST_DATABASE_URL.
//  #24: without a database, every protected route answers 503 DATABASE_UNAVAILABLE.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createDb } from '../src/lib/db.js';
import { mountProtectedRoutes, mountPublicRoutes, PROTECTED_PATHS } from '../src/routes/index.js';
import { startApp, testConfig, tokenFor } from './helpers.js';

const url = process.env.TEST_DATABASE_URL;

describe('a database restart', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  test('dropped idle connections are logged, and the next query reconnects', async () => {
    const logged = [];
    const db = createDb({ connectionString: url, log: (line) => logged.push(line) });
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    try {
      // Two idle connections in the pool, tagged so only they are dropped.
      await Promise.all([1, 2].map(() => db.withTransaction(async (c) => {
        await c.query("SET application_name = 'sf-reliability-test'");
        await c.query('SELECT pg_sleep(0.05)');
      })));
      const { rows: [{ n }] } = await admin.query(
        "SELECT count(pg_terminate_backend(pid))::int AS n FROM pg_stat_activity WHERE application_name = 'sf-reliability-test'");
      assert.ok(n >= 1, 'an idle connection was dropped');
      await new Promise((resolve) => setTimeout(resolve, 200));   // the pool sees the error event

      assert.ok(logged.some((l) => l.includes('idle client error')), JSON.stringify(logged));
      assert.equal((await db.query('SELECT 1 AS one')).rows[0].one, 1);   // still here, reconnected
    } finally {
      await admin.end();
      await db.close();
    }
  });
});

describe('without a database', () => {
  test('every protected route answers 503 DATABASE_UNAVAILABLE, including notifications and audit', async () => {
    const config = testConfig();
    const api = await startApp({
      config,
      mountPublic: (router) => mountPublicRoutes(router, { services: null, config }),
      mount: (router) => mountProtectedRoutes(router, { services: null }),
    });
    try {
      for (const path of PROTECTED_PATHS) {
        const res = await api.request('GET', `/api/v1${path}`, { token: tokenFor('zamtel_admin') });
        assert.deepEqual([res.status, res.body?.error?.code], [503, 'DATABASE_UNAVAILABLE'], path);
      }
      assert.ok(PROTECTED_PATHS.includes('/notifications') && PROTECTED_PATHS.includes('/audit'));
    } finally {
      await api.close();
    }
  });
});
