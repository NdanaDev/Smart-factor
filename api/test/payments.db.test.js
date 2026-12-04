// Buyer payments that must not go wrong (FR-G-008, FR-M-002): a second tap can't charge the
// buyer twice while Zamtel is still collecting, and money Zamtel took that the platform
// can't apply is kept and flagged for the Zamtel-Admin instead of being refused and lost.
// PostgreSQL with the three mocks. Runs only when TEST_DATABASE_URL is set.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp as createVsdcMock } from '../../mock-services/vsdc/src/app.js';
import { createApp as createLenderMock } from '../../mock-services/lender/src/app.js';
import { createApp as createZamtelMock, signCallback } from '../../mock-services/zamtel/src/app.js';
import { createDb } from '../src/lib/db.js';
import { buildServices, mountProtectedRoutes, mountPublicRoutes } from '../src/routes/index.js';
import { startApp, testConfig, tokenFor } from './helpers.js';

const url = process.env.TEST_DATABASE_URL;
const SECRET = 'zamtel-test-secret';
const DUE = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
const BUYER_WALLET = { payer_wallet: 'ZM-WAL-260970000002' };

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

describe('buyer payments (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, sql, db, api, mocks, as;
  let queue = [];
  const runZamtel = async () => {
    while (queue.length) {
      const jobs = queue;
      queue = [];
      for (const job of jobs) await job();
    }
  };
  const call = (method, path, token, body, headers) => api.request(method, `/api/v1${path}`, { token, body, headers });
  const pay = (mark, key) => call('POST', `/invoices/${mark}/payment`, as.lusaka, BUYER_WALLET, { 'Idempotency-Key': key });
  const state = async (mark) => (await sql(
    'SELECT f.state FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id WHERE i.mark_id = $1', [mark])).rows[0].state;
  const requests = async (mark) => (await sql(
    `SELECT r.idempotency_key AS key, r.status FROM payment_requests r
       JOIN financing_requests f ON f.id = r.financing_id JOIN invoices i ON i.id = f.invoice_id
      WHERE i.mark_id = $1 ORDER BY r.created_at`, [mark])).rows;
  const collections = async (mark) => (await sql(
    'SELECT count(*)::int AS n FROM collections c JOIN invoices i ON i.id = c.invoice_id WHERE i.mark_id = $1', [mark])).rows[0].n;
  // A collection callback as Zamtel would send it, signed with the shared secret.
  const zamtelSays = async (event) => {
    const body = JSON.stringify({ event: 'collection.received', occurred_at: new Date().toISOString(), ...event });
    const res = await fetch(`${api.base}/api/v1/callbacks/zamtel`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zamtel-Signature': signCallback(body, SECRET) }, body,
    });
    return { status: res.status, body: await res.json() };
  };
  const unmatchedFlags = async () => (await call('GET', '/flags?rule_code=UNMATCHED_PAYMENT', as.zamtel)).body.items;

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
      kafue: await user('supplier', 'kafue@pay.test', '1000000001', '+260970000001'),
      lusaka: await user('buyer', 'lusaka@pay.test', '1000000002', '+260970000002'),
    };
    const { rows: [admin] } = await sql("SELECT id FROM users WHERE role = 'zamtel_admin' LIMIT 1");
    as.zamtel = tokenFor('zamtel_admin', { sub: admin.id, bid: null });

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
    db = createDb({ connectionString: freshUrl.toString() });
    const config = {
      ...testConfig({ databaseUrl: 'set', serviceTimeoutMs: 2000 }),
      services: { vsdc: mocks.vsdc.url, lender: mocks.lender.url, zamtel: mocks.zamtel.url },
      zamtelCallbackSecret: SECRET,
    };
    const services = buildServices({ db, config });
    api = await startApp({
      config, db,
      mountPublic: (router) => mountPublicRoutes(router, { services, config }),
      mount: (router) => mountProtectedRoutes(router, { services }),
    });
    apiBase = api.base;

    for (const [mark, gross] of [['ZRA-MK-000123', '116000.00'], ['ZRA-MK-000125', '50000.00']]) {
      assert.equal((await call('POST', '/invoices', as.kafue, { mark_id: mark, buyer_tpin: '1000000002', gross_amount: gross })).status, 201);
      assert.equal((await call('POST', `/invoices/${mark}/decision`, as.lusaka, { decision: 'confirmed', delivery_confirmed: true })).status, 200);
      assert.equal((await call('POST', `/invoices/${mark}/commitment`, as.lusaka, { due_date: DUE })).status, 200);
      const f = await call('POST', '/financing', as.kafue, { mark_id: mark, accept: true, consent: true });
      assert.equal(f.body.state, 'approved', JSON.stringify(f.body));
    }
    await runZamtel();
    assert.equal(await state('ZRA-MK-000123'), 'awaiting_buyer_payment');
    assert.equal(await state('ZRA-MK-000125'), 'awaiting_buyer_payment');
  });

  after(async () => {
    await api?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  describe('money Zamtel took that the platform cannot apply', () => {
    test('a payer who is not the buyer: kept, flagged for the Zamtel-Admin, and nothing is settled', async () => {
      const res = await zamtelSays({ provider_ref: 'ZMT-STRANGER-1', mark_id: 'ZRA-MK-000123', payer_tpin: '1000000004', amount: '1000.00' });
      assert.deepEqual([res.status, res.body.duplicate], [200, false]);   // 200: Zamtel stops retrying
      assert.equal(await collections('ZRA-MK-000123'), 0);
      assert.equal(await state('ZRA-MK-000123'), 'awaiting_buyer_payment');

      const [flag] = await unmatchedFlags();
      assert.deepEqual([flag.assigned_role, flag.mark_id, flag.details.reason, flag.details.amount, flag.details.payer_tpin],
        ['zamtel_admin', 'ZRA-MK-000123', 'NOT_INVOICE_BUYER', '1000.00', '1000000004']);
      const inbox = (await call('GET', '/notifications', as.zamtel)).body.items;
      assert.ok(inbox.some((n) => n.title === 'New review flag: UNMATCHED_PAYMENT'));
    });

    test('a Mark ID with no financing: kept and flagged; a repeated callback adds nothing', async () => {
      const event = { provider_ref: 'ZMT-NOWHERE-1', mark_id: 'ZRA-MK-000999', payer_tpin: '1000000002', amount: '500.00' };
      assert.deepEqual((await zamtelSays(event)).body.duplicate, false);
      assert.deepEqual((await zamtelSays(event)).body.duplicate, true);
      const { rows } = await sql("SELECT reason, amount_ngwee::text AS amount, financing_id FROM unmatched_collections WHERE provider_ref = 'ZMT-NOWHERE-1'");
      assert.deepEqual(rows, [{ reason: 'NOT_FINANCED', amount: '50000', financing_id: null }]);
      const flags = (await unmatchedFlags()).filter((f) => f.details.reason === 'NOT_FINANCED');
      assert.equal(flags.length, 1);
      assert.equal(flags[0].mark_id, null);
    });

    test('every unmatched payment is in the audit log, and the chain is intact', async () => {
      const { rows } = await sql("SELECT payload ->> 'reason' AS reason FROM audit_events WHERE event_type = 'collection_unmatched' ORDER BY event_id");
      assert.deepEqual(rows.map((r) => r.reason), ['NOT_INVOICE_BUYER', 'NOT_FINANCED']);
      assert.deepEqual((await sql('SELECT * FROM audit_first_break()')).rows, []);
    });
  });

  describe('one payment at a time', () => {
    test('a second tap with a new key is refused while the first is being collected; the same key is a replay', async () => {
      const first = await pay('ZRA-MK-000123', 'tap-1');
      assert.deepEqual([first.status, first.body.amount], [202, '116000.00']);

      const second = await pay('ZRA-MK-000123', 'tap-2');
      assert.deepEqual([second.status, second.body.error.code], [409, 'PAYMENT_IN_PROGRESS']);
      assert.equal(second.body.error.details.reference, first.body.reference);

      const again = await pay('ZRA-MK-000123', 'tap-1');
      assert.deepEqual([again.status, again.body.reference], [202, first.body.reference]);

      await runZamtel();
      assert.equal(await state('ZRA-MK-000123'), 'settled');
      assert.equal(await collections('ZRA-MK-000123'), 1);   // charged once
      assert.deepEqual(await requests('ZRA-MK-000123'), [{ key: 'tap-1', status: 'received' }]);
    });

    test('once settled, neither a new key nor the old one starts another payment', async () => {
      assert.equal((await pay('ZRA-MK-000123', 'tap-3')).body.error.code, 'NOT_PAYABLE');
      assert.equal((await pay('ZRA-MK-000123', 'tap-1')).body.error.code, 'NOT_PAYABLE');
      assert.equal(await collections('ZRA-MK-000123'), 1);
    });

    test('a payment Zamtel never confirmed stops blocking after 10 minutes; if both arrive, the extra is kept and flagged', async () => {
      assert.equal((await pay('ZRA-MK-000125', 'late-1')).status, 202);
      await sql("UPDATE payment_requests SET created_at = now() - interval '11 minutes' WHERE idempotency_key = 'late-1'");
      assert.equal((await pay('ZRA-MK-000125', 'late-2')).status, 202);
      assert.deepEqual(await requests('ZRA-MK-000125'), [{ key: 'late-1', status: 'expired' }, { key: 'late-2', status: 'pending' }]);

      await runZamtel();   // both collections land: the first settles the invoice, the second would overpay
      assert.equal(await state('ZRA-MK-000125'), 'settled');
      assert.equal(await collections('ZRA-MK-000125'), 1);
      assert.deepEqual(await requests('ZRA-MK-000125'), [{ key: 'late-1', status: 'received' }, { key: 'late-2', status: 'received' }]);

      const extra = (await unmatchedFlags()).find((f) => f.mark_id === 'ZRA-MK-000125');
      assert.deepEqual([extra.details.reason, extra.details.amount, extra.details.owed], ['OVERPAYMENT', '50000.00', '0.00']);
    });

    test('only the buyer on the invoice can start a payment', async () => {
      assert.equal((await call('POST', '/invoices/ZRA-MK-000123/payment', as.kafue, BUYER_WALLET, { 'Idempotency-Key': 'x' })).status, 403);
    });
  });
});
