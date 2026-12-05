// Payout holds (FR-I-008) end to end with the three mocks: a payout wallet
// changed close to settlement is held; a Day 1 payout and a settlement leg wait;
// the Zamtel-Admin releases the hold and both go to the new wallet.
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
const NEW_WALLET = 'ZM-WAL-260957000001';

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

describe('payout holds (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, db, sql, api, mocks, as;
  let zamtelQueue = [];
  const texts = [];
  const payouts = [];
  const ids = {};
  const runZamtel = async () => {
    while (zamtelQueue.length) {
      const jobs = zamtelQueue;
      zamtelQueue = [];
      for (const job of jobs) await job();
    }
  };
  const call = (method, path, token, body, headers) => api.request(method, `/api/v1${path}`, { token, body, headers });
  const state = async (mark) => (await sql(
    'SELECT f.state FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id WHERE i.mark_id = $1', [mark])).rows[0].state;

  async function committed(mark_id, gross_amount) {
    assert.equal((await call('POST', '/invoices', as.kafue, { mark_id, buyer_tpin: '1000000002', gross_amount })).status, 201);
    assert.equal((await call('POST', `/invoices/${mark_id}/decision`, as.lusaka, { decision: 'confirmed', delivery_confirmed: true })).status, 200);
    assert.equal((await call('POST', `/invoices/${mark_id}/commitment`, as.lusaka, { due_date: DUE })).status, 200);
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
      return tokenFor(role, { sub: u.id, bid: u.business_id });
    };
    as = {
      kafue: await user('supplier', 'kafue@hold.test', '1000000001', '+260970000001'),
      lusaka: await user('buyer', 'lusaka@hold.test', '1000000002', '+260970000002'),
    };
    for (const [key, role] of [['zamtel', 'zamtel_admin'], ['zra', 'zra_admin']]) {
      const { rows: [a] } = await sql('SELECT id FROM users WHERE role = $1 LIMIT 1', [role]);
      as[key] = tokenFor(role, { sub: a.id, bid: null });
    }

    let apiBase;
    mocks = {
      vsdc: await listen(createVsdcMock()),
      lender: await listen(createLenderMock()),
      zamtel: await listen(createZamtelMock({
        secret: SECRET,
        schedule: (fn) => zamtelQueue.push(fn),
        deliver: async (_url, init) => {
          const event = JSON.parse(init.body);
          if (event.event?.startsWith('payout.')) payouts.push(event);
          return fetch(`${apiBase}/api/v1/callbacks/zamtel`, init);
        },
      })),
    };
    db = createDb({ connectionString: freshUrl.toString() });
    const config = {
      ...testConfig({ databaseUrl: 'set', serviceTimeoutMs: 2000 }),
      services: { vsdc: mocks.vsdc.url, lender: mocks.lender.url, zamtel: mocks.zamtel.url },
      zamtelCallbackSecret: SECRET,
      payoutHoldDays: 90,
    };
    const sms = { send: async (m) => { texts.push(m); return { transport: 'console' }; } };
    const services = buildServices({ db, config, overrides: { sms } });
    api = await startApp({
      config, db,
      mountPublic: (router) => mountPublicRoutes(router, { services, config }),
      mount: (router) => mountProtectedRoutes(router, { services }),
    });
    apiBase = api.base;

    // ZRA-MK-000123 financed and paid out on Day 1 to the original wallet.
    await committed('ZRA-MK-000123', '116000.00');
    assert.equal((await call('POST', '/financing', as.kafue, { mark_id: 'ZRA-MK-000123', accept: true, consent: true })).body.state, 'approved');
    await runZamtel();
    // ZRA-MK-000125 committed, not financed yet.
    await committed('ZRA-MK-000125', '50000.00');
  });

  after(async () => {
    await api?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  describe('while held', () => {
    test('a wallet change before settlement holds the wallet', async () => {
      assert.equal((await call('POST', '/wallets/payout/code', as.kafue)).status, 202);
      const otp = /code is (\d{6})/.exec(texts.at(-1).message)[1];
      const res = await call('PUT', '/wallets/payout', as.kafue, { wallet_number: '0957000001', otp });
      assert.deepEqual([res.body.wallet, res.body.status], [NEW_WALLET, 'held']);
    });

    test('a Day 1 payout and a settlement leg wait', async () => {
      assert.equal((await call('POST', '/financing', as.kafue, { mark_id: 'ZRA-MK-000125', accept: true, consent: true })).body.state, 'approved');
      await runZamtel();
      assert.equal(await state('ZRA-MK-000125'), 'approved');   // the operating payout was not sent

      const pay = await call('POST', '/invoices/ZRA-MK-000123/payment', as.lusaka, { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-123' });
      assert.equal(pay.status, 202);
      await runZamtel();
      assert.equal(await state('ZRA-MK-000123'), 'settlement_processing');
      assert.ok(!payouts.some((p) => p.purpose === 'supplier_residual'));
    });

    test('the Zamtel-Admin sees the held wallet, the change and what waits on it', async () => {
      const { status, body } = await call('GET', '/admin/payout-holds', as.zamtel);
      assert.equal(status, 200);
      assert.equal(body.items.length, 1);
      const h = body.items[0];
      ids.wallet = h.wallet_id;
      assert.deepEqual([h.wallet, h.supplier.tpin, h.change.from, h.change.to, h.change.step_up],
        [NEW_WALLET, '1000000001', 'ZM-WAL-260970000001', NEW_WALLET, 'sms_code']);
      assert.deepEqual(h.waiting.settlement_legs.map((l) => [l.leg, l.state, l.mark_id, l.amount]),
        [['supplier_residual', 'pending', 'ZRA-MK-000123', '34400.00']]);
      assert.deepEqual(h.waiting.day_one.map((d) => [d.mark_id, d.amount]), [['ZRA-MK-000125', '40000.00']]);
    });

    test('only the Zamtel-Admin releases, with a reason', async () => {
      assert.equal((await call('GET', '/admin/payout-holds', as.zra)).status, 403);
      assert.equal((await call('POST', `/admin/payout-holds/${ids.wallet}/release`, as.kafue, { reason: 'mine' })).status, 403);
      assert.equal((await call('POST', `/admin/payout-holds/${ids.wallet}/release`, as.zamtel, {})).status, 400);
      assert.equal((await call('POST', '/admin/payout-holds/00000000-0000-0000-0000-000000000000/release', as.zamtel, { reason: 'Checked' })).status, 404);
    });
  });

  describe('release', () => {
    test('the wallet is active, the flag closed, and both waiting payouts go to the new wallet', async () => {
      const res = await call('POST', `/admin/payout-holds/${ids.wallet}/release`, as.zamtel, { reason: 'Called the supplier; change confirmed' });
      assert.equal(res.status, 200);
      assert.equal(res.body.status, 'active');
      assert.deepEqual(res.body.sent.map((s) => [s.kind, s.mark_id, s.amount]),
        [['day_one', 'ZRA-MK-000125', '40000.00'], ['settlement_leg', 'ZRA-MK-000123', '34400.00']]);
      assert.deepEqual([res.body.needs_reissue, res.body.not_sent], [[], []]);

      const { rows: [flag] } = await sql("SELECT status, outcome, notes FROM flags WHERE rule_code = 'WALLET_CHANGED_BEFORE_SETTLEMENT'");
      assert.deepEqual(flag, { status: 'resolved', outcome: 'Payout hold released', notes: 'Called the supplier; change confirmed' });

      await runZamtel();
      assert.equal(await state('ZRA-MK-000123'), 'settled');
      assert.equal(await state('ZRA-MK-000125'), 'awaiting_buyer_payment');
      assert.deepEqual(payouts.filter((p) => p.event === 'payout.completed' && ['supplier_residual', 'advance_operating'].includes(p.purpose))
        .map((p) => p.purpose).sort(), ['advance_operating', 'advance_operating', 'supplier_residual']);
      // K64,000 on Day 1 + K34,400 at settlement + K40,000 for the second invoice.
      assert.equal((await call('GET', '/wallets', as.kafue)).body.operating.balance, '138400.00');
      assert.equal((await call('GET', '/supplier/dashboard', as.kafue)).body.payout_hold, false);
    });

    test('the supplier is told their new payout wallet is confirmed', async () => {
      const { items } = (await call('GET', '/notifications?limit=100', as.kafue)).body;
      const released = items.filter((n) => n.kind === 'payout_hold_released');
      assert.equal(released.length, 1);
      assert.equal(released[0].title, 'Your new payout wallet is confirmed');
      assert.match(released[0].body, /^Payouts to ZM-WAL-\d+ go ahead now/);
    });

    test('released once; nothing is held any more', async () => {
      assert.equal((await call('POST', `/admin/payout-holds/${ids.wallet}/release`, as.zamtel, { reason: 'again' })).body.error.code, 'NOT_HELD');
      assert.deepEqual((await call('GET', '/admin/payout-holds', as.zamtel)).body.items, []);
    });

    test('the release is audited and the chain is intact', async () => {
      const { rows } = await sql("SELECT actor, payload FROM audit_events WHERE event_type = 'payout_hold_released'");
      assert.equal(rows.length, 1);
      assert.equal(rows[0].payload.reason, 'Called the supplier; change confirmed');
      assert.deepEqual((await sql('SELECT * FROM audit_first_break()')).rows, []);
    });
  });
});
