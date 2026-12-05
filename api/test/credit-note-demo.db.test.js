// "Credit note after financing", live: ZRA-MK-000123 is financed through the API,
// then the supplier issues a credit note in the mock VSDC (its demo endpoint),
// and the ZRA-Admin runs the credit-note check now. PostgreSQL with the mocks.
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

describe('credit note after financing, live (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, db, sql, api, mocks, as;
  let zamtelQueue = [];
  const runZamtel = async () => {
    while (zamtelQueue.length) {
      const jobs = zamtelQueue;
      zamtelQueue = [];
      for (const job of jobs) await job();
    }
  };
  const call = (method, path, token, body) => api.request(method, `/api/v1${path}`, { token, body });
  const state = async () => (await sql(
    'SELECT i.status, f.state, f.held_from FROM invoices i JOIN financing_requests f ON f.invoice_id = i.id WHERE i.mark_id = $1', [MARK])).rows[0];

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
      kafue: await user('supplier', 'kafue@cnd.test', '1000000001', '+260970000001'),
      lusaka: await user('buyer', 'lusaka@cnd.test', '1000000002', '+260970000002'),
    };
    for (const [key, role] of [['zra', 'zra_admin'], ['zamtel', 'zamtel_admin']]) {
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
  });

  after(async () => {
    await api?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  test('ZRA-MK-000123 is financed and paid out on Day 1', async () => {
    assert.equal((await call('POST', '/invoices', as.kafue, { mark_id: MARK, buyer_tpin: '1000000002', gross_amount: '116000.00' })).status, 201);
    assert.equal((await call('POST', `/invoices/${MARK}/decision`, as.lusaka, { decision: 'confirmed', delivery_confirmed: true })).status, 200);
    assert.equal((await call('POST', `/invoices/${MARK}/commitment`, as.lusaka, { due_date: DUE })).status, 200);
    assert.equal((await call('POST', '/financing', as.kafue, { mark_id: MARK, accept: true, consent: true })).body.state, 'approved');
    await runZamtel();
    assert.deepEqual(await state(), { status: 'financed', state: 'awaiting_buyer_payment', held_from: null });
  });

  test('the check finds nothing yet', async () => {
    const res = await call('POST', '/admin/zra/credit-note-check', as.zra);
    assert.equal(res.status, 200);
    assert.deepEqual([res.body.checked, res.body.flagged], [1, []]);
  });

  test('the supplier issues a credit note in ZRA (mock VSDC demo endpoint)', async () => {
    const res = await fetch(`${mocks.vsdc.url}/vsdc/demo/credit-notes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ original_mark_id: MARK, net_amount: '10000.00', vat_amount: '1600.00' }),
    });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).credit_note_id, 'ZRA-CN-000601');
  });

  test('the ZRA-Admin runs the check now: frozen, on hold, recalculated, flagged', async () => {
    const res = await call('POST', '/admin/zra/credit-note-check', as.zra);
    assert.equal(res.status, 200);
    const [found] = res.body.flagged;
    assert.deepEqual([found.mark_id, found.credit_notes, found.invoice_frozen, found.financing_on_hold], [MARK, ['ZRA-CN-000601'], true, true]);
    // K116,000 less K11,600 = K104,400; 80% of the new K90,000 net is K72,000, so K8,000 was over-advanced.
    assert.deepEqual([found.impact.adjusted_gross_amount, found.impact.over_advanced_amount, found.impact.vat_wallet_excess],
      ['104400.00', '8000.00', '1600.00']);
    assert.deepEqual(await state(), { status: 'frozen', state: 'on_hold', held_from: 'awaiting_buyer_payment' });

    const flags = (await call('GET', '/flags?rule_code=CREDIT_NOTE_AFTER_ADVANCE', as.zra)).body.items;
    assert.deepEqual(flags.map((f) => [f.mark_id, f.status, f.assigned_role]), [[MARK, 'open', 'zra_admin']]);
  });

  test('running it again changes nothing; only the ZRA-Admin can run it', async () => {
    assert.deepEqual((await call('POST', '/admin/zra/credit-note-check', as.zra)).body.flagged, []);
    for (const token of [as.zamtel, as.kafue]) assert.equal((await call('POST', '/admin/zra/credit-note-check', token)).status, 403);
    assert.deepEqual((await sql('SELECT * FROM audit_first_break()')).rows, []);
  });
});
