// #20: Zamtel is unreachable when the settlement payouts go out. The legs must not sit in
// pending forever: they fail, the payout-retry job sends them again with the same keys once
// Zamtel is back, and the financing settles. PostgreSQL with the three mocks; Zamtel sits
// behind a proxy the test switches off. Runs only when TEST_DATABASE_URL is set.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp as createVsdcMock } from '../../mock-services/vsdc/src/app.js';
import { createApp as createLenderMock } from '../../mock-services/lender/src/app.js';
import { createApp as createZamtelMock } from '../../mock-services/zamtel/src/app.js';
import { createDb } from '../src/lib/db.js';
import { buildServices, mountProtectedRoutes, mountPublicRoutes } from '../src/routes/index.js';
import { startApp, testConfig, tokenFor } from './helpers.js';

const url = process.env.TEST_DATABASE_URL;
const SECRET = 'zamtel-test-secret';
const DUE = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
const MARK = 'ZRA-MK-000123';

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

/** Forwards to `target` while up; answers 503 like an unreachable gateway while down. */
function switchableProxy(target) {
  const proxy = { up: true };
  proxy.handler = async (req, res) => {
    if (!proxy.up) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Zamtel is down (test)' } }));
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const upstream = await fetch(target() + req.url, {
      method: req.method, headers: { 'Content-Type': req.headers['content-type'] ?? 'application/json' },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
    });
    res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' });
    res.end(Buffer.from(await upstream.arrayBuffer()));
  };
  return proxy;
}

describe('settlement payouts when Zamtel is unreachable (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, sql, db, api, mocks, as, services, proxy;
  let queue = [];
  const runZamtel = async () => {
    while (queue.length) {
      const jobs = queue;
      queue = [];
      for (const job of jobs) await job();
    }
  };
  const call = (method, path, token, body, headers) => api.request(method, `/api/v1${path}`, { token, body, headers });
  const financing = async () => (await call('GET', '/financing', as.kafue)).body.items.find((f) => f.mark_id === MARK);

  before(async () => {
    process.env.DATABASE_URL = url;
    const { freshDatabase } = await import('../../database/support/fresh-db.js');
    fresh = await freshDatabase();
    sql = (text, params) => fresh.client.query(text, params);
    const freshUrl = new URL(url);
    freshUrl.pathname = `/${(await sql('SELECT current_database() AS d')).rows[0].d}`;

    const user = async (role, email, tpin, phone) => {
      const { rows: [u] } = await sql(
        `INSERT INTO users (role, email, phone, business_id, email_verified_at, phone_verified_at, pin_hash, status)
         VALUES ($1, $2, $3, (SELECT id FROM businesses WHERE tpin = $4), now(), now(), 'x', 'active')
         RETURNING id, business_id`, [role, email, phone, tpin]);
      return tokenFor(role, { sub: u.id, bid: u.business_id });
    };
    as = {
      kafue: await user('supplier', 'kafue@down.test', '1000000001', '+260970000001'),
      lusaka: await user('buyer', 'lusaka@down.test', '1000000002', '+260970000002'),
    };

    let apiBase;
    mocks = {
      vsdc: await listen(createVsdcMock()),
      lender: await listen(createLenderMock()),
      zamtel: await listen(createZamtelMock({
        secret: SECRET,
        schedule: (fn) => queue.push(fn),
        deliver: (_url, init) => fetch(`${apiBase}/api/v1/callbacks/zamtel`, init),
      })),
    };
    proxy = switchableProxy(() => mocks.zamtel.url);
    mocks.proxy = await listen(proxy.handler);

    db = createDb({ connectionString: freshUrl.toString() });
    const config = {
      ...testConfig({ databaseUrl: 'set', serviceTimeoutMs: 2000 }),
      services: { vsdc: mocks.vsdc.url, lender: mocks.lender.url, zamtel: mocks.proxy.url },
      zamtelCallbackSecret: SECRET,
    };
    services = buildServices({ db, config });
    api = await startApp({
      config, db,
      mountPublic: (router) => mountPublicRoutes(router, { services, config }),
      mount: (router) => mountProtectedRoutes(router, { services }),
    });
    apiBase = api.base;

    assert.equal((await call('POST', '/invoices', as.kafue, { mark_id: MARK, buyer_tpin: '1000000002', gross_amount: '116000.00' })).status, 201);
    assert.equal((await call('POST', `/invoices/${MARK}/decision`, as.lusaka, { decision: 'confirmed', delivery_confirmed: true })).status, 200);
    assert.equal((await call('POST', `/invoices/${MARK}/commitment`, as.lusaka, { due_date: DUE })).status, 200);
    assert.equal((await call('POST', '/financing', as.kafue, { mark_id: MARK, accept: true, consent: true })).body.state, 'approved');
    await runZamtel();
    assert.equal((await financing()).state, 'awaiting_buyer_payment');
  });

  after(async () => {
    await api?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  test('Zamtel goes down after taking the payment: both payout legs fail instead of hanging in pending', async () => {
    const pay = await call('POST', `/invoices/${MARK}/payment`, as.lusaka, { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-down' });
    assert.equal(pay.status, 202);
    proxy.up = false;
    await runZamtel();   // the payment lands in escrow; the API's payout requests get 503

    const f = await financing();
    assert.equal(f.state, 'settlement_processing');
    assert.deepEqual(f.payouts.map((p) => [p.leg, p.state]), [['lender_repayment', 'failed'], ['supplier_residual', 'failed']]);
    const { rows } = await sql("SELECT reason FROM status_transitions WHERE entity_type = 'settlement_leg' AND to_state = 'failed'");
    assert.equal(rows.length, 2);
    assert.match(rows[0].reason, /^Zamtel did not accept the payout: /);
  });

  test('while Zamtel is still down, the retry job tries again and the legs stay failed', async () => {
    await services.jobs.payoutRetry.run();
    const f = await financing();
    assert.deepEqual(f.payouts.map((p) => [p.state, p.attempts]), [['failed', 2], ['failed', 2]]);
  });

  test('Zamtel is back: the retry job sends both again with the same keys, and the financing settles', async () => {
    proxy.up = true;
    await services.jobs.payoutRetry.run();
    await runZamtel();
    const f = await financing();
    assert.equal(f.state, 'settled');
    assert.deepEqual(f.payouts.map((p) => [p.leg, p.amount, p.state]),
      [['lender_repayment', '81600.00', 'completed'], ['supplier_residual', '34400.00', 'completed']]);
    // Paid once each: one completion per leg in the ledger.
    const { rows: [{ n }] } = await sql("SELECT count(*)::int AS n FROM wallet_transactions WHERE purpose IN ('lender_repayment', 'supplier_residual') AND direction = 'credit'");
    assert.equal(n, 2);
    assert.deepEqual((await sql('SELECT * FROM audit_first_break()')).rows, []);
  });
});
