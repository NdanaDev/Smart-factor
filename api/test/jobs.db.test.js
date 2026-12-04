// The background jobs (docs/backend-design.md §5) end to end on PostgreSQL with
// the VSDC, lender and Zamtel mocks: lender follow-up, payout retry, overdue
// check and audit chain check.
// Runs only when TEST_DATABASE_URL is set (see api/README.md, "Database tests").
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
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const DUE = day(60);

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

describe('background jobs (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, db, sql, api, deadApi, mocks, as;
  let zamtelQueue = [];
  let lenderClockShift = 0;   // moves the lender mock's clock, so a referral's review time can pass

  const runZamtel = async () => {
    while (zamtelQueue.length) {
      const jobs = zamtelQueue;
      zamtelQueue = [];
      for (const job of jobs) await job();
    }
  };
  const step = async () => { const job = zamtelQueue.shift(); await job(); };
  const mockPayout = async (body) => {
    const res = await fetch(`${mocks.zamtel.url}/zamtel/payouts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.status, 202);
  };
  const call = (method, path, token, body, headers, client = api) => client.request(method, `/api/v1${path}`, { token, body, headers });
  const one = async (text, params) => (await sql(text, params)).rows[0];
  const stateOf = async (mark) => (await one(
    'SELECT f.state, i.status FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id WHERE i.mark_id = $1 ORDER BY f.created_at DESC LIMIT 1', [mark]));
  const legs = async (mark) => (await sql(
    `SELECT l.leg, l.state, l.attempts FROM settlement_legs l JOIN collections c ON c.id = l.collection_id
       JOIN invoices i ON i.id = c.invoice_id WHERE i.mark_id = $1 ORDER BY l.leg`, [mark])).rows.map((l) => [l.leg, l.state, l.attempts]);
  const openFlags = async (rule) => (await sql("SELECT mark_id, details FROM flags WHERE rule_code = $1 AND status = 'open'", [rule])).rows;

  async function committed(supplier, buyer, mark_id, buyer_tpin, gross_amount) {
    assert.equal((await call('POST', '/invoices', supplier, { mark_id, buyer_tpin, gross_amount })).status, 201);
    assert.equal((await call('POST', `/invoices/${mark_id}/decision`, buyer, { decision: 'confirmed', delivery_confirmed: true })).status, 200);
    assert.equal((await call('POST', `/invoices/${mark_id}/commitment`, buyer, { due_date: DUE })).status, 200);
  }
  const request = async (token, mark_id, client = api) =>
    (await call('POST', '/financing', token, { mark_id, accept: true, consent: true }, undefined, client)).body;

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
      kafue: await user('supplier', 'kafue@job.test', '1000000001', '+260970000001'),
      ndola: await user('supplier', 'ndola@job.test', '1000000003', '+260970000003'),
      lusaka: await user('buyer', 'lusaka@job.test', '1000000002', '+260970000002'),
      kitwe: await user('buyer', 'kitwe@job.test', '1000000004', '+260970000004'),
    };

    let apiBase;
    mocks = {
      vsdc: await listen(createVsdcMock()),
      lender: await listen(createLenderMock({ referralMs: 60_000, now: () => new Date(Date.now() + lenderClockShift) })),
      zamtel: await listen(createZamtelMock({
        secret: SECRET,
        schedule: (fn) => zamtelQueue.push(fn),
        deliver: (_url, init) => fetch(`${apiBase}/api/v1/callbacks/zamtel`, init),
      })),
    };
    db = createDb({ connectionString: freshUrl.toString() });
    const start = async (lenderUrl, jobs) => {
      const config = {
        ...testConfig({ databaseUrl: 'set', serviceTimeoutMs: 2000 }),
        services: { vsdc: mocks.vsdc.url, lender: lenderUrl, zamtel: mocks.zamtel.url },
        zamtelCallbackSecret: SECRET,
        jobs,
      };
      const services = buildServices({ db, config });
      const app = await startApp({
        config, db,
        mountPublic: (router) => mountPublicRoutes(router, { services, config }),
        mount: (router) => mountProtectedRoutes(router, { services }),
      });
      return { ...app, services };
    };
    api = await start(mocks.lender.url, { maxPayoutAttempts: 3 });
    // The lender is down for this one, and it gives up on the lender at once.
    deadApi = await start('http://127.0.0.1:9', { lenderTimeoutMinutes: 0 });
    apiBase = api.base;

    await committed(as.kafue, as.lusaka, 'ZRA-MK-000123', '1000000002', '116000.00');
    await committed(as.kafue, as.lusaka, 'ZRA-MK-000125', '1000000002', '50000.00');
    await committed(as.kafue, as.lusaka, 'ZRA-MK-000127', '1000000002', '1044000.00');
    await committed(as.ndola, as.kitwe, 'ZRA-MK-000124', '1000000004', '29000.00');
  });

  after(async () => {
    await api?.close();
    await deadApi?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  const jobs = () => api.services.jobs;

  describe('lender follow-up', () => {
    test('a request the lender never got an answer for is asked again and decided', async () => {
      assert.equal((await request(as.kafue, 'ZRA-MK-000125', deadApi)).state, 'pending_lender_decision');
      const summary = await jobs().lenderFollowUp.run();
      assert.deepEqual(summary.decided, [{ mark_id: 'ZRA-MK-000125', state: 'approved' }]);
      await runZamtel();
      assert.equal((await stateOf('ZRA-MK-000125')).state, 'awaiting_buyer_payment');
    });

    test('a referred request is followed until the lender decides', async () => {
      assert.equal((await request(as.kafue, 'ZRA-MK-000127')).state, 'referred');
      assert.deepEqual((await jobs().lenderFollowUp.run()).waiting, ['ZRA-MK-000127']);
      lenderClockShift = 2 * 60_000;   // the lender's review time passes
      const summary = await jobs().lenderFollowUp.run();
      assert.equal(summary.decided[0].mark_id, 'ZRA-MK-000127');
      assert.notEqual((await stateOf('ZRA-MK-000127')).state, 'referred');
      await runZamtel();
    });

    test('no answer within the time limit: failed, never approved', async () => {
      assert.equal((await request(as.ndola, 'ZRA-MK-000124', deadApi)).state, 'pending_lender_decision');
      const summary = await deadApi.services.jobs.lenderFollowUp.run();
      assert.deepEqual(summary.failed, ['ZRA-MK-000124']);
      assert.equal((await stateOf('ZRA-MK-000124')).state, 'failed');
      const { reason } = await one("SELECT reason FROM status_transitions WHERE to_state = 'failed' AND entity_type = 'financing'");
      assert.match(reason, /did not answer within 0 minutes/);
      // A failed request can be made again, and this time the lender answers.
      assert.equal((await request(as.ndola, 'ZRA-MK-000124')).state, 'approved');
      await runZamtel();
    });
  });

  describe('payout retry', () => {
    test('a leg that failed for a passing reason is retried with its key and settles', async () => {
      assert.equal((await request(as.kafue, 'ZRA-MK-000123')).state, 'approved');
      await runZamtel();
      // A short escrow shortfall at Zamtel: the lender's leg (K81,600) is paid, the supplier's (K34,400) fails.
      const pay = await call('POST', '/invoices/ZRA-MK-000123/payment', as.lusaka, { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-123' });
      assert.equal(pay.status, 202);
      await step();
      await step();
      await mockPayout({ idempotency_key: 'drain', source_account: 'ZM-ESCROW-001', destination_wallet: 'ZM-TEST-SINK', amount: '34400.00', purpose: 'supplier_residual' });
      zamtelQueue.unshift(zamtelQueue.pop());
      await runZamtel();
      assert.deepEqual(await legs('ZRA-MK-000123'), [['lender_repayment', 'completed', 1], ['supplier_residual', 'failed', 1]]);

      await mockPayout({ idempotency_key: 'refill', source_account: 'ZM-TEST-SINK', destination_wallet: 'ZM-ESCROW-001', amount: '34400.00', purpose: 'supplier_residual' });
      await runZamtel();
      const summary = await jobs().payoutRetry.run();
      assert.deepEqual(summary.retried, [{ mark_id: 'ZRA-MK-000123', leg: 'supplier_residual' }]);
      assert.deepEqual(await legs('ZRA-MK-000123'), [['lender_repayment', 'completed', 1], ['supplier_residual', 'pending', 2]]);
      await runZamtel();
      assert.deepEqual(await legs('ZRA-MK-000123'), [['lender_repayment', 'completed', 1], ['supplier_residual', 'completed', 2]]);
      assert.deepEqual(await stateOf('ZRA-MK-000123'), { state: 'settled', status: 'settled' });
    });

    test('a leg that keeps failing stops after the last attempt and flags the Zamtel-Admin once', async () => {
      // The supplier's wallet is unreachable for good (the mock fails wallets containing FAIL).
      await sql("UPDATE wallets SET provider_wallet_ref = 'ZM-WAL-FAIL-0003' WHERE provider_wallet_ref = 'ZM-WAL-260970000003'");
      const pay = await call('POST', '/invoices/ZRA-MK-000124/payment', as.kitwe, { payer_wallet: 'ZM-WAL-260970000004' }, { 'Idempotency-Key': 'pay-124' });
      assert.equal(pay.status, 202);
      await runZamtel();
      for (let i = 0; i < 2; i += 1) {
        assert.equal((await jobs().payoutRetry.run()).retried.length, 1);
        await runZamtel();
      }
      assert.deepEqual(await legs('ZRA-MK-000124'), [['lender_repayment', 'completed', 1], ['supplier_residual', 'failed', 3]]);

      for (let i = 0; i < 2; i += 1) {
        const summary = await jobs().payoutRetry.run();
        assert.deepEqual([summary.retried, summary.gave_up], [[], ['ZRA-MK-000124']]);
      }
      const flags = await openFlags('PAYOUT_FAILED');
      assert.equal(flags.length, 1);
      assert.deepEqual([flags[0].mark_id, flags[0].details.leg, flags[0].details.attempts], ['ZRA-MK-000124', 'supplier_residual', 3]);
      assert.equal((await one("SELECT count(*)::int AS n FROM audit_events WHERE event_type = 'flag_raised' AND payload ->> 'rule_code' = 'PAYOUT_FAILED'")).n, 1);
    });

    test('a leg into a held wallet is left for the Zamtel-Admin', async () => {
      await sql("UPDATE wallets SET status = 'held' WHERE provider_wallet_ref = 'ZM-WAL-FAIL-0003'");
      const summary = await jobs().payoutRetry.run();
      assert.deepEqual([summary.retried, summary.held], [[], ['ZRA-MK-000124']]);
      await sql("UPDATE wallets SET status = 'active' WHERE provider_wallet_ref = 'ZM-WAL-FAIL-0003'");
    });
  });

  describe('overdue check', () => {
    test('nothing is overdue before the due date', async () => {
      assert.deepEqual((await jobs().overdue.run()).overdue, []);
    });

    test('unpaid after the due date: financing and invoice overdue, the Zamtel-Admin flagged, once', async () => {
      const summary = await jobs().overdue.run({ asOf: day(61) });
      assert.ok(summary.overdue.includes('ZRA-MK-000125'));
      assert.deepEqual(summary.failed, []);
      assert.deepEqual(await stateOf('ZRA-MK-000125'), { state: 'overdue', status: 'overdue' });
      const flag = (await openFlags('BUYER_PAYMENT_OVERDUE')).find((f) => f.mark_id === 'ZRA-MK-000125');
      assert.deepEqual([flag.details.due_date, flag.details.owed], [DUE, '50000.00']);
      assert.deepEqual((await jobs().overdue.run({ asOf: day(62) })).overdue, []);
    });

    test('a late payment still settles', async () => {
      const pay = await call('POST', '/invoices/ZRA-MK-000125/payment', as.lusaka, { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-125' });
      assert.equal(pay.status, 202);
      await runZamtel();
      assert.deepEqual(await stateOf('ZRA-MK-000125'), { state: 'settled', status: 'settled' });
    });
  });

  describe('audit chain check', () => {
    test('an intact chain raises nothing', async () => {
      assert.deepEqual(await jobs().auditChain.run(), { valid: true, flagged: false });
    });

    test('a tampered event: one flag for the ZRA-Admin, not one a day', async () => {
      const { event_id } = await one("SELECT event_id FROM audit_events WHERE event_type = 'settled' LIMIT 1");
      await sql('ALTER TABLE audit_events DISABLE TRIGGER audit_events_append_only');
      await sql(`UPDATE audit_events SET payload = payload || '{"note": "edited"}' WHERE event_id = $1`, [event_id]);
      await sql('ALTER TABLE audit_events ENABLE TRIGGER audit_events_append_only');

      const first = await jobs().auditChain.run();
      assert.deepEqual([first.valid, first.flagged, first.first_break.event_id], [false, true, Number(event_id)]);
      assert.equal((await jobs().auditChain.run()).flagged, false);
      const flags = (await sql("SELECT assigned_role, details FROM flags WHERE rule_code = 'AUDIT_CHAIN_BROKEN'")).rows;
      assert.deepEqual(flags.map((f) => [f.assigned_role, f.details.event_id]), [['zra_admin', Number(event_id)]]);
    });
  });
});
