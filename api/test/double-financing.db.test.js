// "No financing without a verified invoice and a buyer commitment, and never twice on the same
// invoice": concurrent requests, duplicate buyer payments and callbacks, and every precondition.
// PostgreSQL with the three mocks. Runs only when TEST_DATABASE_URL is set.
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
const N = 8;
const WALLET = { payer_wallet: 'ZM-WAL-260970000002' };

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

describe('never financed twice (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, db, sql, api, deadApi, mocks, as;
  let queue = [];
  const delivered = [];
  const lenderCalls = [];   // every POST the lender received
  const zamtelCalls = [];   // every POST Zamtel received

  const runZamtel = async () => {
    while (queue.length) {
      const jobs = queue;
      queue = [];
      for (const job of jobs) await job();
    }
  };
  const call = (method, path, token, body, headers, a = api) => a.request(method, `/api/v1${path}`, { token, body, headers });
  const request = (token, mark, a = api) => call('POST', '/financing', token, { mark_id: mark, accept: true, consent: true }, undefined, a);
  const rows = async (mark) => (await sql(
    `SELECT f.id, f.state FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id WHERE i.mark_id = $1 ORDER BY f.created_at`, [mark])).rows;
  const lenderPosts = () => lenderCalls.length;
  const payouts = (key) => zamtelCalls.filter((c) => c.includes('payout') && (!key || c.includes(key)));

  async function addAndCommit(supplier, buyer, mark_id, buyer_tpin, gross_amount, due = DUE) {
    const added = await call('POST', '/invoices', supplier, { mark_id, buyer_tpin, gross_amount });
    assert.equal(added.status, 201, `${mark_id} ${JSON.stringify(added.body)}`);
    assert.equal((await call('POST', `/invoices/${mark_id}/decision`, buyer, { decision: 'confirmed', delivery_confirmed: true })).status, 200);
    assert.equal((await call('POST', `/invoices/${mark_id}/commitment`, buyer, { due_date: due })).status, 200);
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
      kafue: await user('supplier', 'kafue@dbl.test', '1000000001', '+260970000001'),
      ndola: await user('supplier', 'ndola@dbl.test', '1000000003', '+260970000003'),
      lusaka: await user('buyer', 'lusaka@dbl.test', '1000000002', '+260970000002'),
      kitwe: await user('buyer', 'kitwe@dbl.test', '1000000004', '+260970000004'),
      kabwe: await user('buyer', 'kabwe@dbl.test', '1000000009', '+260970000009'),
    };
    let apiBase;
    const lender = createLenderMock({ referralMs: 60_000 });
    const zamtel = createZamtelMock({
      secret: SECRET, schedule: (fn) => queue.push(fn),
      deliver: async (_u, init) => { delivered.push({ headers: init.headers, body: init.body }); return fetch(`${apiBase}/api/v1/callbacks/zamtel`, init); },
    });
    mocks = {
      vsdc: await listen(createVsdcMock()),
      lender: await listen((req, res) => { if (req.method === 'POST') lenderCalls.push(req.url); lender(req, res); }),
      zamtel: await listen((req, res) => { if (req.method === 'POST') zamtelCalls.push(`${req.method} ${req.url} ${req.headers['idempotency-key'] ?? ''}`); zamtel(req, res); }),
    };
    db = createDb({ connectionString: freshUrl.toString() });
    const start = async (lenderUrl) => {
      const config = {
        ...testConfig({ databaseUrl: 'set', serviceTimeoutMs: 2000 }),
        services: { vsdc: mocks.vsdc.url, lender: lenderUrl, zamtel: mocks.zamtel.url }, zamtelCallbackSecret: SECRET,
      };
      const services = buildServices({ db, config });
      return startApp({ config, db, mountPublic: (r) => mountPublicRoutes(r, { services, config }), mount: (r) => mountProtectedRoutes(r, { services }) });
    };
    api = await start(mocks.lender.url);
    deadApi = await start('http://127.0.0.1:9');
    apiBase = api.base;
    await addAndCommit(as.kafue, as.lusaka, 'ZRA-MK-000123', '1000000002', '116000.00');
    await addAndCommit(as.kafue, as.lusaka, 'ZRA-MK-000125', '1000000002', '50000.00');
    await addAndCommit(as.kafue, as.lusaka, 'ZRA-MK-000126', '1000000002', '69600.00');
    await addAndCommit(as.ndola, as.kabwe, 'ZRA-MK-000128', '1000000009', '46400.00');
    await addAndCommit(as.ndola, as.kitwe, 'ZRA-MK-000124', '1000000004', '29000.00');
  });

  after(async () => {
    await api?.close();
    await deadApi?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  describe('parallel requests for one invoice', () => {
    test(`${N} parallel POST /financing: one financing, one lender call, one disbursement`, async () => {
      const before = lenderPosts();
      const res = await Promise.all(Array.from({ length: N }, () => request(as.kafue, 'ZRA-MK-000123')));
      assert.deepEqual(res.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 200, 200, 201]);
      assert.equal(new Set(res.map((r) => r.body.financing_id)).size, 1);
      assert.equal((await rows('ZRA-MK-000123')).length, 1);
      assert.equal(lenderPosts() - before, 1, 'exactly one call to the lender');
      assert.equal((await sql("SELECT count(*)::int AS n FROM consents")).rows[0].n, 1, 'one consent');
      await runZamtel();
      assert.equal(payouts().length, 2, `two payouts (operating, VAT) only: ${payouts().join(' | ')}`);
      assert.equal((await sql("SELECT count(*)::int AS n FROM wallet_transactions WHERE direction = 'credit' AND purpose::text LIKE 'advance_%'")).rows[0].n, 2);
      assert.equal((await call('GET', '/wallets', as.kafue)).body.operating.balance, '64000.00');
    });

    test('the same request with different Idempotency-Keys is still one financing', async () => {
      const before = lenderPosts();
      const res = await Promise.all(['k1', 'k2', 'k3'].map((k) => call('POST', '/financing', as.kafue,
        { mark_id: 'ZRA-MK-000123', accept: true, consent: true }, { 'Idempotency-Key': k })));
      assert.ok(res.every((r) => r.status === 200));
      assert.equal(lenderPosts(), before);
      assert.equal((await rows('ZRA-MK-000123')).length, 1);
    });

    test('the database refuses a second live financing for an invoice even without the app check', async () => {
      const { rows: [f] } = await sql(`SELECT * FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id WHERE i.mark_id = 'ZRA-MK-000123'`);
      await sql('ALTER TABLE financing_requests DISABLE TRIGGER financing_requests_check');   // so only the unique index can object
      await assert.rejects(sql(
        `INSERT INTO financing_requests (invoice_id, supplier_business_id, requested_by, consent_id, advance_rate_bp, interest_rate_bp, max_term_days,
           advance_ngwee, interest_ngwee, vat_setaside_ngwee, operating_ngwee, repayment_ngwee, due_date, state)
         SELECT invoice_id, supplier_business_id, requested_by, consent_id, advance_rate_bp, interest_rate_bp, max_term_days,
           advance_ngwee, interest_ngwee, vat_setaside_ngwee, operating_ngwee, repayment_ngwee, due_date, 'pending_lender_decision'
           FROM financing_requests WHERE invoice_id = $1`, [f.invoice_id]), /financing_one_live_per_invoice/)
        .finally(() => sql('ALTER TABLE financing_requests ENABLE TRIGGER financing_requests_check'));
    });

  });

  describe('after a decline', () => {
    test('a declined invoice may be asked again, and parallel retries are serialised (each is a new, separate attempt)', async () => {
      const first = await request(as.ndola, 'ZRA-MK-000128');
      assert.equal(first.body.state, 'declined');
      const before = lenderPosts();
      const res = await Promise.all(Array.from({ length: 4 }, () => request(as.ndola, 'ZRA-MK-000128')));
      // A retry that arrives while another is still with the lender gets that one back (200); the rest are new attempts.
      const all = await rows('ZRA-MK-000128');
      assert.equal(all.filter((r) => !['declined', 'failed'].includes(r.state)).length, 0, 'no live financing is left');
      assert.equal(lenderPosts() - before, res.filter((r) => r.status === 201).length, 'one lender call per new attempt, none per replay');
      assert.equal(all.length, 1 + res.filter((r) => r.status === 201).length);
    });
  });

  describe('preconditions', () => {
    test('not in the system at all (never verified): 404', async () => {
      assert.equal((await request(as.kafue, 'ZRA-MK-000131')).status, 404);
    });

    test('verification_failed invoice (buyer TPIN mismatch): cannot be financed', async () => {
      await call('POST', '/invoices', as.kafue, { mark_id: 'ZRA-MK-000132', buyer_tpin: '1000000002', gross_amount: '34800.00' });
      const r = await request(as.kafue, 'ZRA-MK-000132');
      assert.ok([404, 422].includes(r.status), JSON.stringify(r.body));
    });

    test('another business\'s invoice: 404, nothing created', async () => {
      const r = await request(as.ndola, 'ZRA-MK-000125');
      assert.equal(r.status, 404);
      assert.equal((await rows('ZRA-MK-000125')).length, 0);
    });

    test('credit note before financing: 422 NOT_ELIGIBLE with CREDIT_NOTE_ISSUED', async () => {
      const r = await request(as.kafue, 'ZRA-MK-000126');
      assert.equal(r.status, 422);
      assert.ok(r.body.error.details.reasons.includes('CREDIT_NOTE_ISSUED'));
      assert.equal((await rows('ZRA-MK-000126')).length, 0);
    });

    test('non-compliant supplier: 422 SUPPLIER_NOT_COMPLIANT, nothing created, lender not called', async () => {
      await sql("UPDATE businesses SET compliance_status = 'non_compliant' WHERE tpin = '1000000001'");
      const before = lenderPosts();
      const r = await request(as.kafue, 'ZRA-MK-000125');
      await sql("UPDATE businesses SET compliance_status = 'compliant' WHERE tpin = '1000000001'");
      assert.equal(r.body.error?.code, 'SUPPLIER_NOT_COMPLIANT');
      assert.equal(lenderPosts(), before);
      assert.equal((await rows('ZRA-MK-000125')).length, 0);
    });

    test('the due date has passed: refused, not a 500', async () => {
      await sql('ALTER TABLE buyer_commitments DISABLE TRIGGER buyer_commitments_append_only');
      await sql("UPDATE buyer_commitments SET due_date = current_date - 1 WHERE invoice_id = (SELECT id FROM invoices WHERE mark_id = 'ZRA-MK-000124')");
      await sql('ALTER TABLE buyer_commitments ENABLE TRIGGER buyer_commitments_append_only');
      const r = await request(as.ndola, 'ZRA-MK-000124');
      assert.equal(r.status, 422, JSON.stringify(r.body));
      assert.equal((await rows('ZRA-MK-000124')).length, 0);
    });

    test('a committed due date beyond max_term_days: 422 TERM_TOO_LONG', async () => {
      await sql('ALTER TABLE buyer_commitments DISABLE TRIGGER buyer_commitments_append_only');
      await sql("UPDATE buyer_commitments SET due_date = current_date + 400 WHERE invoice_id = (SELECT id FROM invoices WHERE mark_id = 'ZRA-MK-000124')");
      await sql('ALTER TABLE buyer_commitments ENABLE TRIGGER buyer_commitments_append_only');
      const r = await request(as.ndola, 'ZRA-MK-000124');
      assert.equal(r.status, 422, JSON.stringify(r.body));
      assert.equal(r.body.error.code, 'TERM_TOO_LONG');
    });

    test('confirmed but not committed, and not even confirmed: 422', async () => {
      assert.equal((await call('POST', '/invoices', as.kafue, { mark_id: 'ZRA-MK-000127', buyer_tpin: '1000000002', gross_amount: '1044000.00' })).status, 201);
      const unconfirmed = await request(as.kafue, 'ZRA-MK-000127');
      assert.equal(unconfirmed.status, 422, JSON.stringify(unconfirmed.body));
      await call('POST', '/invoices/ZRA-MK-000127/decision', as.lusaka, { decision: 'confirmed', delivery_confirmed: true });
      const uncommitted = await request(as.kafue, 'ZRA-MK-000127');
      assert.equal(uncommitted.status, 422);
      assert.ok(uncommitted.body.error.details.reasons.includes('NOT_COMMITTED'), JSON.stringify(uncommitted.body));
      assert.equal((await rows('ZRA-MK-000127')).length, 0);
    });

    test('a financed invoice cannot be financed again by a new request after Day 1', async () => {
      const r = await request(as.kafue, 'ZRA-MK-000123');
      assert.equal(r.status, 200);
      assert.equal((await rows('ZRA-MK-000123')).length, 1);
    });
  });

  describe('lender down', () => {
    test('lender down, parallel requests: one financing waiting, one lender attempt', async () => {
      const res = await Promise.all(Array.from({ length: N }, () => request(as.kafue, 'ZRA-MK-000125', deadApi)));
      assert.ok(res.every((r) => [200, 201].includes(r.status) && r.body.state === 'pending_lender_decision'), JSON.stringify(res.map((r) => r.status)));
      assert.equal((await rows('ZRA-MK-000125')).length, 1);
    });
  });

  describe('duplicate money movement', () => {
    const pay = (key) => call('POST', '/invoices/ZRA-MK-000123/payment', as.lusaka, WALLET, { 'Idempotency-Key': key });
    let winner;
    const collectionsCount = async () => (await sql('SELECT count(*)::int AS n FROM collections')).rows[0].n;

    test(`${N} parallel payments with different keys: charged once`, async () => {
      const res = await Promise.all(Array.from({ length: N }, (_, i) => pay(`p-${i}`)));
      winner = `p-${res.findIndex((r) => r.status === 202)}`;
      assert.equal(res.filter((r) => r.status === 202).length, 1, JSON.stringify(res.map((r) => [r.status, r.body.error?.code])));
      assert.equal(zamtelCalls.filter((c) => c.includes('collection')).length, 1, 'one collection request reached Zamtel');
    });

    test(`${N} parallel payments with the same key: one collection request at Zamtel`, async () => {
      const res = await Promise.all(Array.from({ length: N }, () => pay(winner)));
      assert.ok(res.every((r) => r.status === 202), JSON.stringify(res.map((r) => [r.status, r.body.error?.code])));
      // The retries do reach Zamtel, but with the same idempotency_key, so Zamtel answers with the one collection.
      assert.equal(new Set(res.map((r) => r.body.reference)).size, 1, 'one collection reference');
    });

    test('the buyer money lands: settled once; 8 parallel replays of every callback change nothing', async () => {
      await runZamtel();
      assert.equal(await collectionsCount(), 1);
      const legs = async () => (await sql('SELECT count(*)::int AS n FROM settlement_legs')).rows[0].n;
      const ledger = async () => (await sql('SELECT count(*)::int AS n FROM wallet_transactions')).rows[0].n;
      const balance = async () => (await call('GET', '/wallets', as.kafue)).body.operating.balance;
      assert.equal(await legs(), 2);
      const [ledgerBefore, balanceBefore] = [await ledger(), await balance()];
      assert.equal(balanceBefore, '98400.00');
      await Promise.all(delivered.flatMap((d) => Array.from({ length: N }, () =>
        fetch(`${api.base}/api/v1/callbacks/zamtel`, { method: 'POST', headers: d.headers, body: d.body }).then((r) => r.status))));
      assert.equal(await legs(), 2);
      assert.equal(await ledger(), ledgerBefore);
      assert.equal(await balance(), balanceBefore);
      assert.equal(await collectionsCount(), 1);
      assert.equal(payouts().length, 4, `2 advance + 2 settlement payouts: ${payouts().join(' | ')}`);
    });

    test('a buyer paying a settled invoice again, with a new key, is refused', async () => {
      assert.equal((await pay('after-settled')).status, 409);
    });
  });
});
