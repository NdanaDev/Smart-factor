// The ZRA-Admin's oversight dashboard on PostgreSQL with the VSDC, lender and
// Zamtel mocks: two financed invoices, VAT set aside on Day 1, VAT payments.
// Runs only when TEST_DATABASE_URL is set (see api/README.md, "Database tests").
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp as createVsdcMock } from '../../mock-services/vsdc/src/app.js';
import { createApp as createLenderMock } from '../../mock-services/lender/src/app.js';
import { createApp as createZamtelMock } from '../../mock-services/zamtel/src/app.js';
import { createDb } from '../src/lib/db.js';
import { buildServices, mountProtectedRoutes, mountPublicRoutes } from '../src/routes/index.js';
import { vatDueBy } from '../src/services/oversight.js';
import { startApp, testConfig, tokenFor } from './helpers.js';

const url = process.env.TEST_DATABASE_URL;
const SECRET = 'zamtel-test-secret';
const today = () => new Date().toISOString().slice(0, 10);
const DUE = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
const dayAfter = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

describe('oversight (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, db, sql, api, mocks, as;
  let zamtelQueue = [];
  const runZamtel = async () => {
    while (zamtelQueue.length) {
      const jobs = zamtelQueue;
      zamtelQueue = [];
      for (const job of jobs) await job();
    }
  };
  const call = (method, path, token, body, headers) => api.request(method, `/api/v1${path}`, { token, body, headers });
  const vat = async (query = '') => (await call('GET', `/oversight/vat${query}`, as.zra)).body;
  const byName = (body, start) => body.items.find((i) => i.name.startsWith(start));

  async function financed(supplier, buyer, mark_id, buyer_tpin, gross_amount) {
    assert.equal((await call('POST', '/invoices', supplier, { mark_id, buyer_tpin, gross_amount })).status, 201);
    assert.equal((await call('POST', `/invoices/${mark_id}/decision`, buyer, { decision: 'confirmed', delivery_confirmed: true })).status, 200);
    assert.equal((await call('POST', `/invoices/${mark_id}/commitment`, buyer, { due_date: DUE })).status, 200);
    assert.equal((await call('POST', '/financing', supplier, { mark_id, accept: true, consent: true })).body.state, 'approved');
    await runZamtel();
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
      kafue: await user('supplier', 'kafue@ovr.test', '1000000001', '+260970000001'),
      ndola: await user('supplier', 'ndola@ovr.test', '1000000003', '+260970000003'),
      lusaka: await user('buyer', 'lusaka@ovr.test', '1000000002', '+260970000002'),
      kitwe: await user('buyer', 'kitwe@ovr.test', '1000000004', '+260970000004'),
    };
    const admin = async (role) => {
      const { rows: [a] } = await sql('SELECT id FROM users WHERE role = $1 LIMIT 1', [role]);
      return tokenFor(role, { sub: a.id, bid: null });
    };
    as.zra = await admin('zra_admin');
    as.zamtel = await admin('zamtel_admin');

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
    };
    const services = buildServices({ db, config });
    api = await startApp({
      config, db,
      mountPublic: (router) => mountPublicRoutes(router, { services, config }),
      mount: (router) => mountProtectedRoutes(router, { services }),
    });
    apiBase = api.base;

    await financed(as.kafue, as.lusaka, 'ZRA-MK-000123', '1000000002', '116000.00');   // K16,000 VAT set aside
    await financed(as.ndola, as.kitwe, 'ZRA-MK-000124', '1000000004', '29000.00');     // K4,000 VAT set aside
    const paid = await call('POST', '/vat/payments', as.kafue, { amount: '9000.00' }, { 'Idempotency-Key': 'vat-1' });
    assert.equal(paid.status, 202);
    await runZamtel();
  });

  after(async () => {
    await api?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  describe('VAT per supplier', () => {
    test('set aside, paid and outstanding, with when the oldest unpaid VAT is due', async () => {
      const body = await vat();
      assert.equal(body.as_of, today());
      assert.equal(body.due_day, 18);
      const kafue = byName(body, 'Kafue');
      assert.deepEqual(
        [kafue.vat_allocated, kafue.vat_paid, kafue.vat_pending, kafue.vat_balance, kafue.outstanding],
        ['16000.00', '9000.00', '0.00', '7000.00', '7000.00']);
      assert.deepEqual(kafue.oldest_unpaid, { on_date: today(), due_by: vatDueBy(today()), mark_id: 'ZRA-MK-000123', amount: '7000.00' });
      assert.equal(kafue.late, false);
      assert.ok(kafue.last_paid_at);
      assert.equal(byName(body, 'Ndola').outstanding, '4000.00');
      assert.deepEqual(body.totals, {
        suppliers: 2, suppliers_late: 0, vat_allocated: '20000.00', vat_paid: '9000.00', vat_pending: '0.00', outstanding: '11000.00',
      });
    });

    test('after the 18th: both late, most outstanding first, and the late filter', async () => {
      const after18 = dayAfter(vatDueBy(today()));
      const body = await vat(`?as_of=${after18}`);
      assert.deepEqual(body.items.map((i) => [i.name.split(' ')[0], i.late]), [['Kafue', true], ['Ndola', true]]);
      assert.equal(body.totals.suppliers_late, 2);
      assert.equal((await vat(`?as_of=${after18}&late=false`)).items.length, 0);
      assert.equal((await vat(`?as_of=${vatDueBy(today())}`)).totals.suppliers_late, 0);   // on the 18th itself: not late yet
    });

    test('a VAT payment on its way counts: the supplier is no longer late', async () => {
      const res = await call('POST', '/vat/payments', as.kafue, { amount: '7000.00' }, { 'Idempotency-Key': 'vat-2' });
      assert.equal(res.status, 202);
      const after18 = dayAfter(vatDueBy(today()));
      const kafue = byName(await vat(`?as_of=${after18}`), 'Kafue');
      assert.deepEqual([kafue.vat_pending, kafue.outstanding, kafue.oldest_unpaid, kafue.late], ['7000.00', '0.00', null, false]);
      assert.deepEqual((await vat(`?as_of=${after18}&late=true`)).items.map((i) => i.tpin), ['1000000003']);
      await runZamtel();
      assert.equal(byName(await vat(), 'Kafue').vat_paid, '16000.00');
    });

    test('only the ZRA-Admin, and the date must be a date', async () => {
      for (const token of [as.zamtel, as.kafue, as.lusaka]) assert.equal((await call('GET', '/oversight/vat', token)).status, 403);
      assert.equal((await call('GET', '/oversight/vat?as_of=soon', as.zra)).status, 400);
      assert.equal((await call('GET', '/oversight/vat?late=maybe', as.zra)).status, 400);
    });
  });

  describe('overview', () => {
    test('totals across invoices, financing, VAT, compliance, flags and the audit log', async () => {
      const { status, body } = await call('GET', '/oversight', as.zra);
      assert.equal(status, 200);
      assert.deepEqual([body.invoices.registered, body.invoices.financed, body.invoices.registered_value, body.invoices.financed_value],
        [2, 2, '145000.00', '145000.00']);
      assert.deepEqual([body.financing.requested, body.financing.active, body.financing.settled], [2, 2, 0]);
      assert.deepEqual(body.vat, { allocated: '20000.00', paid: '16000.00', pending: '0.00', not_yet_paid: '4000.00', suppliers_late: 0 });
      assert.equal(body.compliance.non_compliant, 1);   // Kabwe Demo Traders, seeded non-compliant
      assert.deepEqual([body.flags.open, body.flags.open_by_rule], [0, []]);
      assert.ok(body.audit.events > 0);
    });

    test('open flags are counted by rule and role', async () => {
      await sql("INSERT INTO flags (rule_code, assigned_role, mark_id) VALUES ('UNUSUAL_VALUE', 'zra_admin', 'ZRA-MK-000123')");
      const { body } = await call('GET', '/oversight', as.zra);
      assert.deepEqual(body.flags.open_by_rule, [{ rule_code: 'UNUSUAL_VALUE', assigned_role: 'zra_admin', n: 1 }]);
      assert.equal(body.flags.raised_30_days, 1);
      assert.equal((await call('GET', '/oversight', as.zamtel)).status, 403);
    });
  });
});
