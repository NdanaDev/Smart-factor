// In-app notifications end to end: made from audit events as the K116,000
// worked example goes from invoice to settled, plus a flag for the
// Zamtel-Admin and the VAT reminder. PostgreSQL with the three mocks.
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
const MARK = 'ZRA-MK-000123';

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

describe('notifications (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, db, sql, api, mocks, as, services;
  let zamtelQueue = [];
  const texts = [];
  const runZamtel = async () => {
    while (zamtelQueue.length) {
      const jobs = zamtelQueue;
      zamtelQueue = [];
      for (const job of jobs) await job();
    }
  };
  const call = (method, path, token, body, headers) => api.request(method, `/api/v1${path}`, { token, body, headers });
  const inbox = async (token, query = '') => (await call('GET', `/notifications${query}`, token)).body;
  const kinds = async (token) => (await inbox(token, '?limit=100')).items.map((n) => n.kind);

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
      kafue: await user('supplier', 'kafue@ntf.test', '1000000001', '+260970000001'),
      ndola: await user('supplier', 'ndola@ntf.test', '1000000003', '+260970000003'),
      lusaka: await user('buyer', 'lusaka@ntf.test', '1000000002', '+260970000002'),
    };
    const admin = async (role, email) => {
      const { rows: [a] } = email
        ? await sql(`INSERT INTO users (role, email, email_verified_at, pin_hash, status) VALUES ($1, $2, now(), 'x', 'active') RETURNING id`, [role, email])
        : await sql('SELECT id FROM users WHERE role = $1 LIMIT 1', [role]);
      return tokenFor(role, { sub: a.id, bid: null });
    };
    as.zamtel = await admin('zamtel_admin');
    as.zamtel2 = await admin('zamtel_admin', 'zamtel2@ntf.test');
    as.zra = await admin('zra_admin');

    let apiBase;
    mocks = {
      vsdc: await listen(createVsdcMock()),
      lender: await listen(createLenderMock()),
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
      payoutHoldDays: 90,   // the 60-day due date is inside the hold window
    };
    const sms = { send: async (m) => { texts.push(m); return { transport: 'console' }; } };
    services = buildServices({ db, config, overrides: { sms } });
    api = await startApp({
      config, db,
      mountPublic: (router) => mountPublicRoutes(router, { services, config }),
      mount: (router) => mountProtectedRoutes(router, { services }),
    });
    apiBase = api.base;
  });

  after(async () => {
    await api?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  describe('from invoice to settled', () => {
    test('a verified invoice tells the buyer, not the supplier', async () => {
      assert.equal((await call('POST', '/invoices', as.kafue, { mark_id: MARK, buyer_tpin: '1000000002', gross_amount: '116000.00' })).status, 201);
      const box = await inbox(as.lusaka);
      assert.equal(box.unread_count, 1);
      const [n] = box.items;
      assert.equal(n.kind, 'invoice_to_review');
      assert.match(n.title, /^Kafue Demo Supplies Ltd sent invoice /);
      assert.equal(n.body, 'K116,000.00. Review it and confirm delivery.');
      assert.deepEqual([n.mark_id, n.read], [MARK, false]);
      assert.deepEqual(await kinds(as.kafue), []);
    });

    test('the buyer confirms and commits: the supplier hears both', async () => {
      await call('POST', `/invoices/${MARK}/decision`, as.lusaka, { decision: 'confirmed', delivery_confirmed: true });
      await call('POST', `/invoices/${MARK}/commitment`, as.lusaka, { due_date: DUE });
      assert.deepEqual(await kinds(as.kafue), ['buyer_committed', 'buyer_confirmed']);
      const [committed] = (await inbox(as.kafue)).items;
      assert.match(committed.title, /^Lusaka Demo Holdings Plc committed to pay /);
      assert.match(committed.body, new RegExp(`Committed to pay by ${DUE}`));
    });

    test('approval and the Day 1 payout, with amounts and no lender name', async () => {
      assert.equal((await call('POST', '/financing', as.kafue, { mark_id: MARK, accept: true, consent: true })).body.state, 'approved');
      await runZamtel();
      const items = (await inbox(as.kafue)).items;
      assert.deepEqual(items.slice(0, 2).map((n) => n.kind), ['advance_paid', 'financing_approved']);
      assert.equal(items[0].title.startsWith('K80,000.00 paid for '), true);
      assert.equal(items[0].body, 'K64,000.00 to your operating wallet, K16,000.00 to your VAT wallet.');
      assert.doesNotMatch(JSON.stringify(items), /LND-|LENDER|lender/i);
    });

    test('payment and settlement reach both sides', async () => {
      const pay = await call('POST', `/invoices/${MARK}/payment`, as.lusaka, { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-1' });
      assert.equal(pay.status, 202);
      await runZamtel();
      assert.deepEqual((await kinds(as.kafue)).slice(0, 2), ['settled', 'buyer_paid']);
      assert.deepEqual((await kinds(as.lusaka)).slice(0, 1), ['settled']);
      // Nobody else hears about it.
      assert.deepEqual(await kinds(as.ndola), []);
      assert.deepEqual(await kinds(as.zra), []);
    });
  });

  describe('flags reach the admin role they are assigned to', () => {
    test('a payout wallet changed close to settlement: every Zamtel-Admin is told, not the ZRA-Admin', async () => {
      assert.equal((await call('POST', '/invoices', as.kafue, { mark_id: 'ZRA-MK-000125', buyer_tpin: '1000000002', gross_amount: '50000.00' })).status, 201);
      await call('POST', '/invoices/ZRA-MK-000125/decision', as.lusaka, { decision: 'confirmed', delivery_confirmed: true });
      await call('POST', '/invoices/ZRA-MK-000125/commitment', as.lusaka, { due_date: DUE });
      await call('POST', '/financing', as.kafue, { mark_id: 'ZRA-MK-000125', accept: true, consent: true });
      await runZamtel();

      assert.equal((await call('POST', '/wallets/payout/code', as.kafue)).status, 202);
      const otp = /code is (\d{6})/.exec(texts.at(-1).message)[1];
      assert.equal((await call('PUT', '/wallets/payout', as.kafue, { wallet_number: '0957000001', otp })).body.payout_hold, true);

      for (const token of [as.zamtel, as.zamtel2]) {
        const [n] = (await inbox(token)).items;
        assert.deepEqual([n.kind, n.title, n.mark_id], ['flag_raised', 'New review flag: WALLET_CHANGED_BEFORE_SETTLEMENT', 'ZRA-MK-000125']);
      }
      assert.deepEqual(await kinds(as.zra), []);
    });

    test('read state is per user', async () => {
      const [n] = (await inbox(as.zamtel)).items;
      const res = await call('POST', `/notifications/${n.id}/read`, as.zamtel);
      assert.deepEqual([res.status, res.body.read, res.body.unread_count], [200, true, 0]);
      assert.equal((await inbox(as.zamtel)).items[0].read, true);
      assert.equal((await inbox(as.zamtel2)).unread_count, 1);
      // Someone else's notification is not found, and reading it changes nothing.
      assert.equal((await call('POST', `/notifications/${n.id}/read`, as.kafue)).status, 404);
    });
  });

  describe('reading', () => {
    test('unread filter, paging and read-all', async () => {
      const box = await inbox(as.kafue, '?unread=true&limit=2');
      assert.equal(box.items.length, 2);
      assert.ok(box.next_cursor);
      const rest = await inbox(as.kafue, `?unread=true&limit=50&cursor=${box.next_cursor}`);
      assert.equal(box.items.length + rest.items.length, box.unread_count);

      const all = await call('POST', '/notifications/read-all', as.kafue);
      assert.deepEqual([all.body.marked, all.body.unread_count], [box.unread_count, 0]);
      assert.equal((await inbox(as.kafue, '?unread=true')).items.length, 0);
      assert.equal((await call('GET', '/notifications?unread=maybe', as.kafue)).status, 400);
    });
  });

  describe('VAT reminder', () => {
    const day = (dd) => `${new Date().toISOString().slice(0, 7)}-${dd}`;

    test('from the 15th, to suppliers with VAT available, once a month', async () => {
      const job = services.jobs.vatReminder;
      assert.deepEqual((await job.run({ asOf: day('14') })).reminded, []);
      const first = await job.run({ asOf: day('15') });
      assert.deepEqual(first.reminded, ['Kafue Demo Supplies Ltd']);
      assert.deepEqual((await job.run({ asOf: day('15') })).reminded, []);

      const [n] = (await inbox(as.kafue)).items;
      assert.deepEqual([n.kind, n.title, n.read], ['vat_reminder', 'Pay your VAT before the 18th', false]);
      assert.match(n.body, /^K16,000\.00 is set aside in your VAT wallet/);
      assert.deepEqual(await kinds(as.ndola), []);   // no VAT wallet
    });
  });

  describe('VAT reminder after a missed 15th', () => {
    test('a run on the 16th still reminds (once for that month); after the 17th it does not', async () => {
      const job = services.jobs.vatReminder;
      assert.deepEqual((await job.run({ asOf: '2020-03-18' })).reminded, []);   // too late: the deadline is the 18th
      assert.deepEqual((await job.run({ asOf: '2020-03-16' })).reminded, ['Kafue Demo Supplies Ltd']);
      assert.deepEqual((await job.run({ asOf: '2020-03-17' })).reminded, []);   // already reminded
    });
  });

  test('every notification made from an event links to it, and the audit chain is intact', async () => {
    const { rows: [r] } = await sql(
      `SELECT count(*) FILTER (WHERE event_id IS NOT NULL)::int AS linked, count(*) FILTER (WHERE kind = 'vat_reminder')::int AS reminders,
              count(*)::int AS total FROM notifications`);
    assert.equal(r.linked + r.reminders, r.total);
    assert.deepEqual((await sql('SELECT * FROM audit_first_break()')).rows, []);
  });
});
