// The supplier's payout wallet (FR-I-008 hold), VAT payments and dashboard,
// through the real API, PostgreSQL and the mocks (VSDC, lender, Zamtel).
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
const MARK = 'ZRA-MK-000123';

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

describe('supplier wallets, VAT payments and dashboard (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, db, sql, api, strictApi, mocks, as;
  let zamtelQueue = [];
  const payouts = [];   // every payout callback Zamtel sent
  const texts = [];     // every SMS the API sent

  const runZamtel = async () => {
    while (zamtelQueue.length) {
      const jobs = zamtelQueue;
      zamtelQueue = [];
      for (const job of jobs) await job();
    }
  };
  const call = (method, path, token, body, headers, client = api) => client.request(method, `/api/v1${path}`, { token, body, headers });
  const one = async (text, params) => (await sql(text, params)).rows[0];
  const events = async (type) => (await sql('SELECT payload FROM audit_events WHERE event_type = $1 ORDER BY event_id', [type])).rows.map((r) => r.payload);
  const pay = (amount, key, token = as.kafue) => call('POST', '/vat/payments', token, { amount }, key ? { 'Idempotency-Key': key } : {});
  const vatBalance = async () => (await call('GET', '/wallets', as.kafue)).body.vat.balance;

  /** Sends a step-up code and returns it, as read from the (console) SMS. */
  async function stepUpCode(client = api) {
    const res = await call('POST', '/wallets/payout/code', as.kafue, undefined, undefined, client);
    assert.equal(res.status, 202);
    return /code is (\d{6})/.exec(texts.at(-1).message)[1];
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
      kafue: await user('supplier', 'kafue@wal.test', '1000000001', '+260970000001'),
      ndola: await user('supplier', 'ndola@wal.test', '1000000003', '+260970000003'),
      lusaka: await user('buyer', 'lusaka@wal.test', '1000000002', '+260970000002'),
    };
    const { rows: [admin] } = await sql("SELECT id FROM users WHERE role = 'zamtel_admin' LIMIT 1");
    as.zamtelAdmin = tokenFor('zamtel_admin', { sub: admin.id, bid: null });

    let apiBase;
    mocks = {
      vsdc: await listen(createVsdcMock()),
      lender: await listen(createLenderMock({ referralMs: 60_000 })),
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
    const sms = { send: async (m) => { texts.push(m); return { transport: 'console' }; } };
    const start = async (payoutHoldDays) => {
      const config = {
        ...testConfig({ databaseUrl: 'set', serviceTimeoutMs: 2000 }),
        services: { vsdc: mocks.vsdc.url, lender: mocks.lender.url, zamtel: mocks.zamtel.url },
        zamtelCallbackSecret: SECRET,
        payoutHoldDays,
      };
      const services = buildServices({ db, config, overrides: { sms } });
      const app = await startApp({
        config, db,
        mountPublic: (router) => mountPublicRoutes(router, { services, config }),
        mount: (router) => mountProtectedRoutes(router, { services }),
      });
      return { ...app, services };
    };
    api = await start(14);         // the due date (60 days) is outside the hold window
    strictApi = await start(90);   // ... and inside this one
    apiBase = api.base;

    // ZRA-MK-000123 (K116,000) financed and paid out on Day 1: K64,000 operating, K16,000 VAT.
    assert.equal((await call('POST', '/invoices', as.kafue, { mark_id: MARK, buyer_tpin: '1000000002', gross_amount: '116000.00' })).status, 201);
    assert.equal((await call('POST', `/invoices/${MARK}/decision`, as.lusaka, { decision: 'confirmed', delivery_confirmed: true })).status, 200);
    assert.equal((await call('POST', `/invoices/${MARK}/commitment`, as.lusaka, { due_date: DUE })).status, 200);
    assert.equal((await call('POST', '/financing', as.kafue, { mark_id: MARK, accept: true, consent: true })).body.state, 'approved');
    await runZamtel();
    // ZRA-MK-000125 only verified: waiting for the buyer.
    assert.equal((await call('POST', '/invoices', as.kafue, { mark_id: 'ZRA-MK-000125', buyer_tpin: '1000000002', gross_amount: '50000.00' })).status, 201);
  });

  after(async () => {
    await api?.close();
    await strictApi?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  describe('dashboard', () => {
    test('balances, invoice counts and the next buyer payment', async () => {
      const { status, body } = await call('GET', '/supplier/dashboard', as.kafue);
      assert.equal(status, 200);
      assert.equal(body.operating_balance, '64000.00');
      assert.equal(body.vat_balance, '16000.00');
      assert.equal(body.payout_hold, false);
      assert.deepEqual(body.invoices, { verified: 2, awaiting_buyer: 1, financed: 1, overdue: 0, disputed: 0, settled: 0 });
      assert.deepEqual(body.next_payment, {
        mark_id: MARK, amount: '116000.00', due_date: DUE, buyer_name: body.next_payment.buyer_name, financed: true,
      });
      assert.ok(body.next_payment.buyer_name);
    });

    test('only suppliers, and a supplier with nothing gets zeros', async () => {
      assert.equal((await call('GET', '/supplier/dashboard', as.lusaka)).status, 403);
      const { body } = await call('GET', '/supplier/dashboard', as.ndola);
      assert.equal(body.operating_balance, '0.00');
      assert.equal(body.next_payment, null);
    });
  });

  describe('VAT payments', () => {
    test('need an Idempotency-Key and a valid amount', async () => {
      assert.equal((await pay('100.00')).body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
      assert.equal((await pay('100', 'vat-bad')).status, 400);
      assert.equal((await pay('0.00', 'vat-zero')).status, 400);
    });

    test('more than the VAT wallet holds is refused', async () => {
      const res = await pay('16000.01', 'vat-too-much');
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'INSUFFICIENT_VAT_BALANCE');
    });

    test('a supplier with no VAT wallet is refused', async () => {
      assert.equal((await pay('1.00', 'vat-ndola', as.ndola)).body.error.code, 'INSUFFICIENT_VAT_BALANCE');
    });

    test('two payments at once can not both spend the same VAT', async () => {
      const both = await Promise.all([pay('9000.00', 'vat-a'), pay('9000.00', 'vat-b')]);
      assert.deepEqual(both.map((r) => r.status).sort(), [202, 422]);
      const ok = both.find((r) => r.status === 202).body;
      assert.equal(ok.status, 'pending');
      assert.equal(ok.simulated, true);
      // Promised but not yet paid: still in the balance, not available.
      assert.equal(await vatBalance(), '16000.00');
      assert.equal((await pay('7000.01', 'vat-c')).body.error.code, 'INSUFFICIENT_VAT_BALANCE');
    });

    test('Zamtel completes it: one ledger debit, vat_paid audited, balance down', async () => {
      await runZamtel();
      assert.equal(await vatBalance(), '7000.00');
      const line = await one("SELECT direction, amount_ngwee::text AS a FROM wallet_transactions WHERE purpose = 'vat_payment'");
      assert.deepEqual(line, { direction: 'debit', a: '900000' });
      const [paid] = await events('vat_paid');
      assert.equal(paid.amount, '9000.00');
      assert.equal(paid.to, 'ZRA-VAT-001');
      const list = (await call('GET', '/vat/payments', as.kafue)).body.items;
      assert.equal(list.length, 1);
      assert.equal(list[0].status, 'completed');
      assert.ok(list[0].reference);
    });

    test('the same key again returns the same payment and moves nothing', async () => {
      const key = (await one("SELECT idempotency_key AS k FROM vat_payments WHERE status = 'completed'")).k;
      const sent = payouts.length;
      const again = await pay('9000.00', key);
      assert.equal(again.status, 202);
      assert.equal(again.body.status, 'completed');
      await runZamtel();
      assert.equal(payouts.length, sent);
      assert.equal(await vatBalance(), '7000.00');
      assert.equal((await pay('1.00', key)).body.error.code, 'IDEMPOTENCY_CONFLICT');
    });

    test('a replayed completion callback changes nothing', async () => {
      const done = payouts.find((p) => p.purpose === 'vat_payment');
      const body = JSON.stringify(done);
      const { signCallback } = await import('../../mock-services/zamtel/src/app.js');
      const res = await api.request('POST', '/api/v1/callbacks/zamtel', { rawBody: body, headers: { 'X-Zamtel-Signature': signCallback(body, SECRET) } });
      assert.equal(res.status, 200);
      assert.equal(res.body.duplicate, true);
      assert.equal(await vatBalance(), '7000.00');
    });
  });

  describe('changing the payout wallet', () => {
    test('needs the step-up code', async () => {
      const res = await call('PUT', '/wallets/payout', as.kafue, { wallet_number: '0957000001', otp: '123456' });
      assert.equal(res.status, 401);
      assert.equal((await one("SELECT provider_wallet_ref AS r FROM wallets WHERE kind = 'supplier_operating'")).r, 'ZM-WAL-260970000001');
    });

    test('far from the due date: changed at once, no hold', async () => {
      const otp = await stepUpCode();
      const res = await call('PUT', '/wallets/payout', as.kafue, { wallet_number: '0957000001', otp });
      assert.equal(res.status, 200);
      assert.deepEqual([res.body.wallet, res.body.status, res.body.payout_hold], ['ZM-WAL-260957000001', 'active', false]);
      // The balance stays with the wallet.
      assert.equal((await call('GET', '/wallets', as.kafue)).body.operating.balance, '64000.00');
      const [changed] = await events('payout_wallet_changed');
      assert.deepEqual([changed.from, changed.to, changed.held], ['ZM-WAL-260970000001', 'ZM-WAL-260957000001', false]);
      // A code works once.
      assert.equal((await call('PUT', '/wallets/payout', as.kafue, { wallet_number: '0957000002', otp })).status, 401);
    });

    test('the same wallet again is refused', async () => {
      const otp = await stepUpCode();
      assert.equal((await call('PUT', '/wallets/payout', as.kafue, { wallet_number: '+260957000001', otp })).body.error.code, 'SAME_WALLET');
    });

    test('close to settlement: the wallet is held and the Zamtel-Admin is flagged', async () => {
      const otp = await stepUpCode(strictApi);
      const res = await call('PUT', '/wallets/payout', as.kafue, { wallet_number: '0957000003', otp }, undefined, strictApi);
      assert.equal(res.status, 200);
      assert.deepEqual([res.body.status, res.body.payout_hold], ['held', true]);

      const flags = (await call('GET', '/flags?rule_code=WALLET_CHANGED_BEFORE_SETTLEMENT', as.zamtelAdmin)).body.items;
      assert.equal(flags.length, 1);
      assert.equal(flags[0].mark_id, MARK);
      assert.equal(flags[0].assigned_role, 'zamtel_admin');
      assert.equal(flags[0].details.to, 'ZM-WAL-260957000003');
      assert.equal((await call('GET', '/supplier/dashboard', as.kafue)).body.payout_hold, true);
    });

    test('a held wallet stays held after another change, and the flag is updated', async () => {
      const otp = await stepUpCode();   // the normal window, but only the Zamtel-Admin lifts a hold
      const res = await call('PUT', '/wallets/payout', as.kafue, { wallet_number: '0957000004', otp });
      assert.equal(res.body.status, 'held');
      const flags = (await call('GET', '/flags?rule_code=WALLET_CHANGED_BEFORE_SETTLEMENT', as.zamtelAdmin)).body.items;
      assert.equal(flags.length, 1);
      assert.equal(flags[0].details.to, 'ZM-WAL-260957000004');
    });

    test('while held, the buyer can pay: the lender is repaid, the supplier payout waits', async () => {
      const paid = await call('POST', `/invoices/${MARK}/payment`, as.lusaka, { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-held' });
      assert.equal(paid.status, 202);
      await runZamtel();
      const legs = (await sql(
        'SELECT l.leg, l.state FROM settlement_legs l ORDER BY l.leg')).rows.map((l) => `${l.leg}:${l.state}`);
      assert.deepEqual(legs, ['lender_repayment:completed', 'supplier_residual:pending']);
      assert.equal(payouts.filter((p) => p.purpose === 'supplier_residual').length, 0);
      const f = (await call('GET', '/financing', as.kafue)).body.items[0];
      assert.equal(f.state, 'settlement_processing');
    });

    test('a buyer can not change a payout wallet', async () => {
      assert.equal((await call('POST', '/wallets/payout/code', as.lusaka)).status, 403);
    });
  });

  test('the audit chain is intact', async () => {
    assert.deepEqual((await sql('SELECT * FROM audit_first_break()')).rows, []);
  });
});
