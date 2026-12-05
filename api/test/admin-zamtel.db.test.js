// The Zamtel-Admin routes through the real API, PostgreSQL and the mocks
// (VSDC, lender, Zamtel): dashboard, lending queue, escrow, a failed payout
// retried, and accounts.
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
const DUE = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

describe('Zamtel-Admin (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, db, sql, api, mocks, as;
  let zamtelQueue = [];
  const mails = [];
  const ids = {};

  const runZamtel = async () => {
    while (zamtelQueue.length) {
      const jobs = zamtelQueue;
      zamtelQueue = [];
      for (const job of jobs) await job();
    }
  };
  // Runs one queued Zamtel job, so a test can put something between two payouts.
  const step = async () => { const job = zamtelQueue.shift(); await job(); };
  const mockPayout = async (body) => {
    const res = await fetch(`${mocks.zamtel.url}/zamtel/payouts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.status, 202);
  };
  const call = (method, path, token, body, headers) => api.request(method, `/api/v1${path}`, { token, body, headers });
  const one = async (text, params) => (await sql(text, params)).rows[0];

  async function financed(supplier, buyer, mark_id, buyer_tpin, gross_amount) {
    assert.equal((await call('POST', '/invoices', supplier, { mark_id, buyer_tpin, gross_amount })).status, 201);
    assert.equal((await call('POST', `/invoices/${mark_id}/decision`, buyer, { decision: 'confirmed', delivery_confirmed: true })).status, 200);
    assert.equal((await call('POST', `/invoices/${mark_id}/commitment`, buyer, { due_date: DUE })).status, 200);
    const { body } = await call('POST', '/financing', supplier, { mark_id, accept: true, consent: true });
    assert.equal(body.state, 'approved');
    await runZamtel();
    return body.financing_id;
  }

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
      ids[email] = u.id;
      return tokenFor(role, { sub: u.id, bid: u.business_id });
    };
    as = {
      kafue: await user('supplier', 'kafue@adm.test', '1000000001', '+260970000001'),
      ndola: await user('supplier', 'ndola@adm.test', '1000000003', '+260970000003'),
      lusaka: await user('buyer', 'lusaka@adm.test', '1000000002', '+260970000002'),
      kitwe: await user('buyer', 'kitwe@adm.test', '1000000004', '+260970000004'),
    };
    const admin = async (role) => {
      const { rows: [a] } = await sql('SELECT id FROM users WHERE role = $1 LIMIT 1', [role]);
      ids[role] = a.id;
      return tokenFor(role, { sub: a.id, bid: null });
    };
    as.zamtel = await admin('zamtel_admin');
    as.zra = await admin('zra_admin');

    let apiBase;
    mocks = {
      vsdc: await listen(createVsdcMock()),
      lender: await listen(createLenderMock({ referralMs: 60_000 })),
      zamtel: await listen(createZamtelMock({
        secret: SECRET,
        schedule: (fn) => zamtelQueue.push(fn),
        deliver: (_url, init) => fetch(`${apiBase}/api/v1/callbacks/zamtel`, init),
      })),
    };
    db = createDb({ connectionString: freshUrl.toString() });
    const config = {
      ...testConfig({ databaseUrl: 'set', serviceTimeoutMs: 2000 }),
      services: { vsdc: mocks.vsdc.url, lender: mocks.lender.url, zamtel: mocks.zamtel.url },
      zamtelCallbackSecret: SECRET,
    };
    const mailer = { send: async (m) => { mails.push(m); return { transport: 'console' }; } };
    const services = buildServices({ db, config, overrides: { mailer } });
    api = await startApp({
      config, db,
      mountPublic: (router) => mountPublicRoutes(router, { services, config }),
      mount: (router) => mountProtectedRoutes(router, { services }),
    });
    apiBase = api.base;

    ids.f123 = await financed(as.kafue, as.lusaka, 'ZRA-MK-000123', '1000000002', '116000.00');
    ids.f124 = await financed(as.ndola, as.kitwe, 'ZRA-MK-000124', '1000000004', '29000.00');
  });

  after(async () => {
    await api?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  describe('dashboard and lending queue', () => {
    test('the dashboard: advances out, interest due, escrow, what to act on', async () => {
      const { status, body } = await call('GET', '/admin/zamtel/dashboard', as.zamtel);
      assert.equal(status, 200);
      assert.equal(body.advances_outstanding, '100000.00');   // 80,000 + 20,000
      assert.equal(body.interest_due, '2000.00');             // 1,600 + 400
      assert.equal(body.financings_outstanding, 2);
      assert.equal(body.escrow_balance, '0.00');
      assert.equal(body.lending.active, 2);
      assert.deepEqual(body.act_on, { failed_payouts: 0, held_payouts: 0, overdue: 0, referred: 0, on_hold: 0, open_flags: 0 });
      assert.deepEqual(body.recent.map((f) => f.mark_id), ['ZRA-MK-000124', 'ZRA-MK-000123']);
    });

    test('only the Zamtel-Admin sees the dashboard', async () => {
      for (const token of [as.zra, as.kafue, as.lusaka]) assert.equal((await call('GET', '/admin/zamtel/dashboard', token)).status, 403);
    });

    test('the lending queue shows the decision, never the lender, and pages', async () => {
      const { body } = await call('GET', '/admin/lending-queue?tab=active', as.zamtel);
      assert.deepEqual(body.items.map((f) => f.mark_id), ['ZRA-MK-000124', 'ZRA-MK-000123']);
      const f = body.items[1];
      assert.deepEqual(f.supplier, { tpin: '1000000001', name: 'Kafue Demo Supplies Ltd' });
      assert.equal(f.buyer.tpin, '1000000002');
      assert.deepEqual([f.advance, f.interest, f.repayment, f.due_date], ['80000.00', '1600.00', '81600.00', DUE]);
      assert.equal(f.decision.outcome, 'approved');
      assert.doesNotMatch(JSON.stringify(body), /LND-|LENDER/);

      const first = (await call('GET', '/admin/lending-queue?limit=1', as.zra)).body;
      assert.equal(first.items.length, 1);
      const second = (await call('GET', `/admin/lending-queue?limit=1&cursor=${first.next_cursor}`, as.zra)).body;
      assert.equal(second.items[0].mark_id, 'ZRA-MK-000123');
      assert.equal((await call('GET', '/admin/lending-queue?tab=referred', as.zamtel)).body.items.length, 0);
      assert.equal((await call('GET', '/admin/lending-queue?tab=nope', as.zamtel)).status, 400);
      assert.equal((await call('GET', '/admin/lending-queue', as.kafue)).status, 403);
    });
  });

  describe('escrow and a failed payout', () => {
    test('a failed supplier leg shows in escrow and on the dashboard', async () => {
      // A short escrow shortfall at Zamtel: the lender's leg (K20,400) is paid, the supplier's (K8,600) fails.
      const pay = await call('POST', '/invoices/ZRA-MK-000124/payment', as.kitwe, { payer_wallet: 'ZM-WAL-260970000004' }, { 'Idempotency-Key': 'pay-124' });
      assert.equal(pay.status, 202);
      await step();   // the collection: escrow gets 29,000 and the API instructs both legs
      await step();   // the lender's leg
      await mockPayout({ idempotency_key: 'drain', source_account: 'ZM-ESCROW-001', destination_wallet: 'ZM-TEST-SINK', amount: '8600.00', purpose: 'supplier_residual' });
      zamtelQueue.unshift(zamtelQueue.pop());   // the drain runs before the supplier's leg
      await runZamtel();   // the drain's own callback is refused (unknown payout) and given up on

      const { body } = await call('GET', '/admin/escrow/collections', as.zamtel);
      assert.equal(body.items.length, 1);
      const c = body.items[0];
      assert.deepEqual([c.mark_id, c.amount, c.financing_state], ['ZRA-MK-000124', '29000.00', 'settlement_processing']);
      assert.deepEqual(c.legs.map((l) => [l.leg, l.state]), [['lender_repayment', 'completed'], ['supplier_residual', 'failed']]);
      ids.lenderLeg = c.legs[0].leg_id;
      ids.supplierLeg = c.legs[1].leg_id;
      assert.equal((await call('GET', '/admin/zamtel/dashboard', as.zamtel)).body.act_on.failed_payouts, 1);
    });

    test('only a failed leg can be retried, and not into a held wallet', async () => {
      assert.equal((await call('POST', `/admin/settlement-legs/${ids.lenderLeg}/retry`, as.zamtel)).body.error.code, 'LEG_NOT_FAILED');
      await sql("UPDATE wallets SET status = 'held' WHERE provider_wallet_ref = 'ZM-WAL-260970000003'");
      assert.equal((await call('POST', `/admin/settlement-legs/${ids.supplierLeg}/retry`, as.zamtel)).body.error.code, 'PAYOUT_HELD');
      await sql("UPDATE wallets SET status = 'active' WHERE provider_wallet_ref = 'ZM-WAL-260970000003'");
      assert.equal((await call('POST', `/admin/settlement-legs/${ids.supplierLeg}/retry`, as.zra)).status, 403);
    });

    test('retried once escrow has the money: the leg completes and the invoice settles', async () => {
      await mockPayout({ idempotency_key: 'refill', source_account: 'ZM-TEST-SINK', destination_wallet: 'ZM-ESCROW-001', amount: '8600.00', purpose: 'supplier_residual' });
      await runZamtel();
      const res = await call('POST', `/admin/settlement-legs/${ids.supplierLeg}/retry`, as.zamtel);
      assert.equal(res.status, 202);
      assert.equal(res.body.simulated, true);
      await runZamtel();

      const s = (await call('GET', `/admin/settlements/${ids.f124}`, as.zra)).body;
      assert.equal(s.state, 'settled');
      assert.deepEqual(s.collections[0].legs.map((l) => [l.leg, l.state, l.attempts]),
        [['lender_repayment', 'completed', 1], ['supplier_residual', 'completed', 2]]);
      const { n } = await one("SELECT count(*)::int AS n FROM audit_events WHERE event_type = 'settlement_leg_retry_requested'");
      assert.equal(n, 1);
      assert.equal((await call('GET', '/admin/settlements/00000000-0000-0000-0000-000000000000', as.zamtel)).status, 404);
    });
  });

  describe('accounts', () => {
    test('create a buyer account for a ZRA buyer TPIN', async () => {
      const res = await call('POST', '/admin/users', as.zamtel, { email: 'AP@Kitwe.test', tpin: '1000000004' });
      assert.equal(res.status, 201);
      assert.deepEqual([res.body.role, res.body.status, res.body.email], ['buyer', 'pending', 'ap@kitwe.test']);
      assert.deepEqual(res.body.business, { tpin: '1000000004', name: 'Kitwe Demo Mining Services Ltd' });
      ids.created = res.body.id;
    });

    test('the new buyer finishes sign-up themselves: email code, then phone, no TPIN step', async () => {
      assert.equal((await api.request('POST', '/api/v1/auth/email-code', { body: { email: 'ap@kitwe.test', role: 'buyer' } })).status, 202);
      const code = /code is (\d{6})/.exec(mails.at(-1).text)[1];
      const res = await api.request('POST', '/api/v1/auth/verify-email', { body: { email: 'ap@kitwe.test', code } });
      assert.equal(res.status, 200);
      assert.deepEqual([res.body.role, res.body.next_step], ['buyer', 'phone']);
      assert.equal((await one('SELECT business_id IS NOT NULL AS b FROM users WHERE id = $1', [ids.created])).b, true);
    });

    test('refused: a used email, a supplier TPIN, an unknown TPIN, other roles', async () => {
      assert.equal((await call('POST', '/admin/users', as.zamtel, { email: 'ap@kitwe.test', tpin: '1000000004' })).body.error.code, 'EMAIL_IN_USE');
      assert.equal((await call('POST', '/admin/users', as.zamtel, { email: 'x@kafue.test', tpin: '1000000001' })).body.error.code, 'ROLE_MISMATCH');
      assert.equal((await call('POST', '/admin/users', as.zamtel, { email: 'y@nowhere.test', tpin: '1000000099' })).status, 404);
      assert.equal((await call('POST', '/admin/users', as.zra, { email: 'z@kitwe.test', tpin: '1000000004' })).status, 403);
    });

    test('each admin adds a colleague with their own role; the new admin sets a PIN on the dashboard', async () => {
      const zamtel = await call('POST', '/admin/admins', as.zamtel, { email: 'Ops2@Zamtel.test' });
      assert.equal(zamtel.status, 201, JSON.stringify(zamtel.body));
      assert.deepEqual([zamtel.body.role, zamtel.body.status, zamtel.body.email, zamtel.body.business], ['zamtel_admin', 'pending', 'ops2@zamtel.test', null]);
      const zra = await call('POST', '/admin/admins', as.zra, { email: 'officer2@zra.test' });
      assert.deepEqual([zra.status, zra.body.role], [201, 'zra_admin']);

      // The dashboard's "First time here? Set your PIN": email code, then PIN; no phone or TPIN.
      const sent = await api.request('POST', '/api/v1/auth/email-code', { body: { email: 'ops2@zamtel.test', admin: true } });
      assert.equal(sent.status, 202);
      const code = /code is (\d{6})/.exec(mails.at(-1).text)[1];
      const verified = await api.request('POST', '/api/v1/auth/verify-email', { body: { email: 'ops2@zamtel.test', code } });
      assert.deepEqual([verified.body.role, verified.body.next_step], ['zamtel_admin', 'pin']);
      const done = await api.request('POST', '/api/v1/auth/pin', { body: { pin: '5813' }, token: verified.body.signup_token });
      assert.deepEqual([done.status, done.body.user.role], [201, 'zamtel_admin']);
      assert.equal((await call('GET', '/admin/zamtel/dashboard', done.body.access_token)).status, 200);

      const { rows } = await sql("SELECT payload ->> 'role' AS role, payload ->> 'email' AS email FROM audit_events WHERE event_type = 'account_created' AND payload ->> 'email' IN ('ops2@zamtel.test', 'officer2@zra.test') ORDER BY event_id");
      assert.deepEqual(rows, [{ role: 'zamtel_admin', email: 'ops2@zamtel.test' }, { role: 'zra_admin', email: 'officer2@zra.test' }]);
    });

    test('refused: a used email, and suppliers or buyers adding admins', async () => {
      assert.equal((await call('POST', '/admin/admins', as.zra, { email: 'ops2@zamtel.test' })).body.error.code, 'EMAIL_IN_USE');
      assert.equal((await call('POST', '/admin/admins', as.zamtel, { email: 'not-an-email' })).status, 400);
      assert.equal((await call('POST', '/admin/admins', as.kafue, { email: 'sneaky@kafue.test' })).status, 403);
    });

    test('lists accounts with filters', async () => {
      const buyers = (await call('GET', '/admin/users?role=buyer&status=pending', as.zra)).body.items;
      assert.deepEqual(buyers.map((u) => u.email), ['ap@kitwe.test']);
      assert.equal((await call('GET', '/admin/users?email=kafue', as.zamtel)).body.items[0].email, 'kafue@adm.test');
      assert.equal((await call('GET', '/admin/users', as.kafue)).status, 403);
    });

    test('suspend with a reason ends sessions; reactivate', async () => {
      await sql("INSERT INTO sessions (user_id, refresh_token_hash, expires_at) VALUES ($1, 'h-kafue', now() + interval '1 day')", [ids['kafue@adm.test']]);
      const id = ids['kafue@adm.test'];
      assert.equal((await call('PATCH', `/admin/users/${id}`, as.zamtel, { status: 'suspended' })).status, 400);
      const res = await call('PATCH', `/admin/users/${id}`, as.zamtel, { status: 'suspended', reason: 'Wallet fraud report' });
      assert.equal(res.status, 200);
      assert.equal(res.body.status, 'suspended');
      assert.equal((await one('SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL', [id])).n, 0);
      assert.equal((await call('PATCH', `/admin/users/${id}`, as.zamtel, { status: 'suspended', reason: 'again' })).body.error.code, 'NO_CHANGE');

      const back = await call('PATCH', `/admin/users/${id}`, as.zamtel, { status: 'active', reason: 'Cleared after review' });
      assert.equal(back.body.status, 'active');
      const events = (await sql("SELECT event_type, payload FROM audit_events WHERE event_type IN ('account_suspended', 'account_reactivated') ORDER BY event_id")).rows;
      assert.deepEqual(events.map((e) => [e.event_type, e.payload.reason]),
        [['account_suspended', 'Wallet fraud report'], ['account_reactivated', 'Cleared after review']]);

      // Both reach the account's business; the suspension notice says why.
      const notices = (await sql(
        `SELECT kind, title, body FROM notifications
          WHERE recipient_business = (SELECT business_id FROM users WHERE id = $1)
            AND kind IN ('account_suspended', 'account_reactivated') ORDER BY created_at, id`, [id])).rows;
      assert.deepEqual(notices.map((n) => [n.kind, n.title, n.body]), [
        ['account_suspended', 'Your account was suspended', 'Wallet fraud report'],
        ['account_reactivated', 'Your account is active again', 'You can sign in and use Smart-Factor as before.'],
      ]);
    });

    test('admins and unfinished sign-ups can not be changed here', async () => {
      assert.equal((await call('PATCH', `/admin/users/${ids.zra_admin}`, as.zamtel, { status: 'suspended', reason: 'test' })).status, 403);
      assert.equal((await call('PATCH', `/admin/users/${ids.created}`, as.zamtel, { status: 'active', reason: 'skip sign-up' })).body.error.code, 'NOT_SUSPENDED');
      assert.equal((await call('PATCH', `/admin/users/${ids.created}`, as.zra, { status: 'suspended', reason: 'test' })).status, 403);
    });
  });

  test('the audit chain is intact', async () => {
    assert.deepEqual((await sql('SELECT * FROM audit_first_break()')).rows, []);
  });
});
