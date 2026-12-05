// Module 3 end to end: the K116,000 worked example from quote to settled,
// through the real API, PostgreSQL and the three mocks (VSDC, lender, Zamtel).
// Runs only when TEST_DATABASE_URL is set (see api/README.md, "Database tests").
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
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const DUE = day(60);

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

describe('financing end to end (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, db, sql, api, deadLenderApi, mocks, as;
  let zamtelQueue = [];
  const delivered = [];   // every callback Zamtel sent: { headers, body }

  // Runs Zamtel's queued work (payouts, collections, callbacks) until nothing is left.
  const runZamtel = async () => {
    while (zamtelQueue.length) {
      const jobs = zamtelQueue;
      zamtelQueue = [];
      for (const job of jobs) await job();
    }
  };

  const call = (method, path, token, body, headers) => api.request(method, `/api/v1${path}`, { token, body, headers });
  const state = async (id) => (await call('GET', `/financing/${id}`, as.kafue)).body.state;
  const invoiceStatus = async (mark) => (await sql('SELECT status FROM invoices WHERE mark_id = $1', [mark])).rows[0].status;

  async function addAndCommit(supplier, buyer, mark_id, buyer_tpin, gross_amount) {
    assert.equal((await call('POST', '/invoices', supplier, { mark_id, buyer_tpin, gross_amount })).status, 201, mark_id);
    const decided = await call('POST', `/invoices/${mark_id}/decision`, buyer, { decision: 'confirmed', delivery_confirmed: true });
    assert.equal(decided.status, 200, `${mark_id} decision`);
    const committed = await call('POST', `/invoices/${mark_id}/commitment`, buyer, { due_date: DUE });
    assert.equal(committed.status, 200, `${mark_id} commitment`);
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
      kafue: await user('supplier', 'kafue@fin.test', '1000000001', '+260970000001'),
      ndola: await user('supplier', 'ndola@fin.test', '1000000003', '+260970000003'),
      lusaka: await user('buyer', 'lusaka@fin.test', '1000000002', '+260970000002'),
      kitwe: await user('buyer', 'kitwe@fin.test', '1000000004', '+260970000004'),
      kabwe: await user('buyer', 'kabwe@fin.test', '1000000009', '+260970000009'),
    };
    const { rows: [admin] } = await sql("SELECT id FROM users WHERE role = 'zamtel_admin' LIMIT 1");
    as.zamtelAdmin = tokenFor('zamtel_admin', { sub: admin.id, bid: null });

    let apiBase;
    mocks = {
      vsdc: await listen(createVsdcMock()),
      lender: await listen(createLenderMock({ referralMs: 60_000 })),
      zamtel: await listen(createZamtelMock({
        secret: SECRET,
        callbackUrl: 'set below',
        schedule: (fn) => zamtelQueue.push(fn),
        deliver: async (_url, init) => {
          delivered.push({ headers: init.headers, body: init.body });
          return fetch(`${apiBase}/api/v1/callbacks/zamtel`, init);
        },
      })),
    };

    db = createDb({ connectionString: freshUrl.toString() });
    const start = async (lenderUrl) => {
      const config = {
        ...testConfig({ databaseUrl: 'set', serviceTimeoutMs: 2000 }),
        services: { vsdc: mocks.vsdc.url, lender: lenderUrl, zamtel: mocks.zamtel.url },
        zamtelCallbackSecret: SECRET,
      };
      const services = buildServices({ db, config });
      const app = await startApp({
        config, db,
        mountPublic: (router) => mountPublicRoutes(router, { services, config }),
        mount: (router) => mountProtectedRoutes(router, { services }),
      });
      return { ...app, services };
    };
    api = await start(mocks.lender.url);
    deadLenderApi = await start('http://127.0.0.1:9');   // nothing listens there: the lender is down
    apiBase = api.base;

    await addAndCommit(as.kafue, as.lusaka, 'ZRA-MK-000123', '1000000002', '116000.00');
    await addAndCommit(as.kafue, as.lusaka, 'ZRA-MK-000125', '1000000002', '50000.00');
    await addAndCommit(as.kafue, as.lusaka, 'ZRA-MK-000126', '1000000002', '69600.00');
    await addAndCommit(as.kafue, as.lusaka, 'ZRA-MK-000127', '1000000002', '1044000.00');
    await addAndCommit(as.ndola, as.kabwe, 'ZRA-MK-000128', '1000000009', '46400.00');
    await addAndCommit(as.ndola, as.kitwe, 'ZRA-MK-000124', '1000000004', '29000.00');
  });

  after(async () => {
    await api?.close();
    await deadLenderApi?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  let financingId;

  describe('quote', () => {
    test('the worked example: 80,000 advance, 1,600 interest, 16,000 VAT, 64,000 to spend', async () => {
      const { status, body } = await call('POST', '/financing/quote', as.kafue, { mark_id: 'ZRA-MK-000123' });
      assert.equal(status, 200);
      assert.equal(body.advance, '80000.00');
      assert.equal(body.interest, '1600.00');
      assert.equal(body.vat_set_aside, '16000.00');
      assert.equal(body.operating, '64000.00');
      assert.equal(body.repayment, '81600.00');
      assert.equal(body.due_date, DUE);
      assert.equal(body.term_days, 60);
      assert.equal(body.terms_note, 'Funded by a licensed financing partner.');
    });

    test('a credit note issued before financing blocks the offer', async () => {
      const { status, body } = await call('POST', '/financing/quote', as.kafue, { mark_id: 'ZRA-MK-000126' });
      assert.equal(status, 422);
      assert.deepEqual(body.error.details.reasons, ['CREDIT_NOTE_ISSUED']);
    });

    test('a non-compliant supplier gets 422 SUPPLIER_NOT_COMPLIANT', async () => {
      await sql("UPDATE businesses SET compliance_status = 'non_compliant' WHERE tpin = '1000000001'");
      const { status, body } = await call('POST', '/financing/quote', as.kafue, { mark_id: 'ZRA-MK-000123' });
      await sql("UPDATE businesses SET compliance_status = 'compliant' WHERE tpin = '1000000001'");
      assert.equal(status, 422);
      assert.equal(body.error.code, 'SUPPLIER_NOT_COMPLIANT');
    });

    test('a supplier whose TPIN the ZRA-Admin rejected gets 422 TPIN_REJECTED', async () => {
      await sql("UPDATE businesses SET tpin_status = 'rejected' WHERE tpin = '1000000001'");
      const { status, body } = await call('POST', '/financing/quote', as.kafue, { mark_id: 'ZRA-MK-000123' });
      await sql("UPDATE businesses SET tpin_status = 'verified' WHERE tpin = '1000000001'");
      assert.equal(status, 422);
      assert.equal(body.error.code, 'TPIN_REJECTED');
    });

    test("another supplier's invoice is not found; buyers can't ask", async () => {
      assert.equal((await call('POST', '/financing/quote', as.ndola, { mark_id: 'ZRA-MK-000123' })).status, 404);
      assert.equal((await call('POST', '/financing/quote', as.lusaka, { mark_id: 'ZRA-MK-000123' })).status, 403);
    });
  });

  describe('request and the lender', () => {
    test('accepting needs consent', async () => {
      const { status, body } = await call('POST', '/financing', as.kafue, { mark_id: 'ZRA-MK-000123', accept: true, consent: false });
      assert.equal(status, 400);
      assert.equal(body.error.code, 'CONSENT_REQUIRED');
    });

    test('approved by the lender; the lender is never named', async () => {
      const { status, body } = await call('POST', '/financing', as.kafue, { mark_id: 'ZRA-MK-000123', accept: true, consent: true });
      assert.equal(status, 201);
      assert.equal(body.state, 'approved');
      assert.equal(body.decision.outcome, 'approved');
      assert.equal(body.offer.repayment, '81600.00');
      assert.doesNotMatch(JSON.stringify(body), /LND-|LENDER/);
      financingId = body.financing_id;
    });

    test('asking again returns the same financing and creates nothing', async () => {
      const { status, body } = await call('POST', '/financing', as.kafue, { mark_id: 'ZRA-MK-000123', accept: true, consent: true });
      assert.equal(status, 200);
      assert.equal(body.financing_id, financingId);
      assert.equal((await sql("SELECT count(*)::int AS n FROM financing_requests")).rows[0].n, 1);
    });

    test('ZRA-MK-000128 is declined with a reason', async () => {
      const { body } = await call('POST', '/financing', as.ndola, { mark_id: 'ZRA-MK-000128', accept: true, consent: true });
      assert.equal(body.state, 'declined');
      assert.equal(body.decision.reason, 'Buyer is not tax compliant');
    });

    test('ZRA-MK-000127 is referred for review', async () => {
      const { body } = await call('POST', '/financing', as.kafue, { mark_id: 'ZRA-MK-000127', accept: true, consent: true });
      assert.equal(body.state, 'referred');
    });

    test('lender down: the request waits as pending_lender_decision, never approved', async () => {
      const res = await deadLenderApi.request('POST', '/api/v1/financing', {
        token: as.kafue, body: { mark_id: 'ZRA-MK-000125', accept: true, consent: true },
      });
      assert.equal(res.status, 201);
      assert.equal(res.body.state, 'pending_lender_decision');
      assert.equal(res.body.decision, null);
    });
  });

  describe('Day 1', () => {
    test('Zamtel pays the advance: 64,000 operating, 16,000 VAT; the invoice is financed', async () => {
      await runZamtel();
      assert.equal(await state(financingId), 'awaiting_buyer_payment');
      assert.equal(await invoiceStatus('ZRA-MK-000123'), 'financed');
      const { body } = await call('GET', '/wallets', as.kafue);
      assert.equal(body.operating.balance, '64000.00');
      assert.equal(body.vat.balance, '16000.00');
      assert.equal(body.vat.restricted, true);
    });

    test('a repeated callback is answered 200 and changes nothing', async () => {
      const original = delivered.find((d) => JSON.parse(d.body).idempotency_key === `${financingId}:advance_operating`);
      const res = await fetch(`${api.base}/api/v1/callbacks/zamtel`, { method: 'POST', headers: original.headers, body: original.body });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).duplicate, true);
      assert.equal((await call('GET', '/wallets', as.kafue)).body.operating.balance, '64000.00');
    });

    test('a callback with a wrong signature is refused', async () => {
      const original = delivered[0];
      const res = await fetch(`${api.base}/api/v1/callbacks/zamtel`, {
        method: 'POST', headers: { ...original.headers, 'X-Zamtel-Signature': 'sha256=forged' }, body: original.body,
      });
      assert.equal(res.status, 401);
    });
  });

  describe('Day 60', () => {
    test('payment needs an Idempotency-Key, and only the buyer may pay', async () => {
      const body = { payer_wallet: 'ZM-WAL-260970000002' };
      assert.equal((await call('POST', '/invoices/ZRA-MK-000123/payment', as.lusaka, body)).body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
      const other = await call('POST', '/invoices/ZRA-MK-000123/payment', as.kitwe, body, { 'Idempotency-Key': 'pay-x' });
      assert.equal(other.status, 403);
    });

    test('the buyer pays 116,000 into escrow; lender 81,600 then supplier 34,400; settled', async () => {
      const pay = await call('POST', '/invoices/ZRA-MK-000123/payment', as.lusaka,
        { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-123' });
      assert.equal(pay.status, 202);
      assert.equal(pay.body.amount, '116000.00');
      assert.equal(pay.body.simulated, true);
      await runZamtel();

      const { body } = await call('GET', `/financing/${financingId}`, as.kafue);
      assert.equal(body.state, 'settled');
      assert.equal(body.collected, '116000.00');
      assert.equal(body.outstanding, '0.00');
      assert.deepEqual(body.payouts.map((p) => [p.leg, p.amount, p.state]), [
        ['lender_repayment', '81600.00', 'completed'],
        ['supplier_residual', '34400.00', 'completed'],
      ]);
      assert.equal(body.reconciliation.balanced, true);
      assert.deepEqual(body.reconciliation.breakdown, {
        supplier_total: '98400.00', vat_allocated: '16000.00', lender_principal: '80000.00', lender_interest: '1600.00',
      });
      assert.equal(await invoiceStatus('ZRA-MK-000123'), 'settled');
      assert.equal((await call('GET', '/wallets', as.kafue)).body.operating.balance, '98400.00');
    });

    test('a repeated buyer-payment callback pays nothing twice', async () => {
      const original = delivered.find((d) => JSON.parse(d.body).event === 'collection.received');
      const res = await fetch(`${api.base}/api/v1/callbacks/zamtel`, { method: 'POST', headers: original.headers, body: original.body });
      const answer = await res.json();
      assert.equal(res.status, 200, JSON.stringify(answer));
      assert.equal(answer.duplicate, true);
      assert.equal((await sql('SELECT count(*)::int AS n FROM settlement_legs')).rows[0].n, 2);
    });

    test('a settled invoice cannot be paid again', async () => {
      const res = await call('POST', '/invoices/ZRA-MK-000123/payment', as.lusaka,
        { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-again' });
      assert.equal(res.status, 409);
    });
  });

  describe('when things go wrong', () => {
    const financingOf = async (mark) =>
      (await sql('SELECT f.id FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id WHERE i.mark_id = $1', [mark])).rows[0].id;
    const flagsFor = async (mark) =>
      (await sql("SELECT payload ->> 'rule_code' AS r FROM audit_events WHERE event_type = 'flag_raised' AND mark_id = $1", [mark])).rows.map((r) => r.r);

    test("lender figures that don't match ours: on hold, flagged for the Zamtel-Admin", async () => {
      const id = await financingOf('ZRA-MK-000127');   // referred earlier
      const result = await api.services.financing.applyLenderAnswer(id, {
        advance_id: 'LND-ADV-X', decision: 'approved', approved_amount: '500000.00', interest_amount: '1.00', repayment_amount: '500001.00',
      });
      assert.equal(result, 'on_hold');
      assert.equal(await state(id), 'on_hold');
      // K1,044,000 from a supplier with no history is also flagged as unusual when verified (FR-I-006).
      assert.deepEqual(await flagsFor('ZRA-MK-000127'), ['UNUSUAL_VALUE', 'LENDER_TERMS_MISMATCH']);
    });

    test('zero-rated (000125): the lender answers later; Day 1 pays only the operating wallet', async () => {
      const id = await financingOf('ZRA-MK-000125');   // left pending when the lender was down
      assert.equal(await api.services.financing.askLender(id), 'approved');
      await runZamtel();
      assert.equal(await state(id), 'awaiting_buyer_payment');
      const parts = (await sql("SELECT purpose FROM wallet_transactions WHERE financing_id = $1 AND direction = 'credit'", [id])).rows;
      assert.deepEqual(parts.map((p) => p.purpose), ['advance_operating']);
    });

    test('on hold, the buyer can still pay: the money waits in escrow, nothing is paid out', async () => {
      const id = await financingOf('ZRA-MK-000125');
      await sql("UPDATE financing_requests SET state = 'on_hold', held_from = 'awaiting_buyer_payment' WHERE id = $1", [id]);
      const pay = await call('POST', '/invoices/ZRA-MK-000125/payment', as.lusaka,
        { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-125' });
      assert.equal(pay.status, 202);
      await runZamtel();
      const { body } = await call('GET', `/financing/${id}`, as.kafue);
      assert.equal(body.state, 'on_hold');
      assert.equal(body.collected, '50000.00');
      assert.deepEqual(body.payouts, []);
      const held = await sql("SELECT count(*)::int AS n FROM audit_events WHERE event_type = 'collection_held' AND mark_id = 'ZRA-MK-000125'");
      assert.equal(held.rows[0].n, 1);
    });

    test('a failed payout leg: the lender is paid, the supplier leg fails, and it is not settled', async () => {
      const { body: req } = await call('POST', '/financing', as.ndola, { mark_id: 'ZRA-MK-000124', accept: true, consent: true });
      assert.equal(req.state, 'approved');
      await runZamtel();
      assert.equal(req.state && (await call('GET', `/financing/${req.financing_id}`, as.ndola)).body.state, 'awaiting_buyer_payment');
      // The supplier's wallet becomes unreachable before settlement (the mock fails wallets containing FAIL).
      await sql("UPDATE wallets SET provider_wallet_ref = 'ZM-WAL-FAIL-0003' WHERE provider_wallet_ref = 'ZM-WAL-260970000003'");
      const pay = await call('POST', '/invoices/ZRA-MK-000124/payment', as.kitwe,
        { payer_wallet: 'ZM-WAL-260970000004' }, { 'Idempotency-Key': 'pay-124' });
      assert.equal(pay.status, 202);
      await runZamtel();
      const { body } = await call('GET', `/financing/${req.financing_id}`, as.ndola);
      assert.equal(body.state, 'settlement_processing');
      assert.deepEqual(body.payouts.map((p) => [p.leg, p.state]), [['lender_repayment', 'completed'], ['supplier_residual', 'failed']]);
      assert.equal(await invoiceStatus('ZRA-MK-000124'), 'financed');
    });

    test("records that don't add up: every leg paid, but not settled; flagged for the Zamtel-Admin", async () => {
      const id = await financingOf('ZRA-MK-000124');
      // The lender leg's record is changed after it was paid (K1 less), then Zamtel reports the supplier leg paid after all.
      // The database refuses that change, so its guard is switched off just for it: a record that slipped past.
      await sql('ALTER TABLE settlement_legs DISABLE TRIGGER settlement_legs_check');
      try {
        await sql(`UPDATE settlement_legs SET amount_ngwee = amount_ngwee - 100
                    WHERE leg = 'lender_repayment' AND collection_id IN (SELECT id FROM collections WHERE financing_id = $1)`, [id]);
      } finally {
        await sql('ALTER TABLE settlement_legs ENABLE TRIGGER settlement_legs_check');
      }
      const failed = delivered.map((d) => JSON.parse(d.body))
        .find((b) => b.event === 'payout.failed' && b.purpose === 'supplier_residual' && b.idempotency_key?.endsWith(':supplier_residual'));
      const body = JSON.stringify({ ...failed, event: 'payout.completed', status: 'completed', reason: undefined, provider_ref: 'ZM-PAY-LATE-124' });
      const res = await fetch(`${api.base}/api/v1/callbacks/zamtel`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zamtel-Signature': signCallback(body, SECRET) }, body,
      });
      assert.equal(res.status, 200, await res.text());

      const f = (await call('GET', `/financing/${id}`, as.ndola)).body;
      assert.deepEqual(f.payouts.map((p) => [p.leg, p.state]), [['lender_repayment', 'completed'], ['supplier_residual', 'completed']]);
      assert.equal(f.state, 'settlement_processing');
      assert.equal(await invoiceStatus('ZRA-MK-000124'), 'financed');
      assert.equal(f.reconciliation.balanced, false);

      assert.deepEqual(await flagsFor('ZRA-MK-000124'), ['RECONCILIATION_MISMATCH']);
      const { items: [flag] } = (await call('GET', '/flags?rule_code=RECONCILIATION_MISMATCH', as.zamtelAdmin)).body;
      assert.equal(flag.assigned_role, 'zamtel_admin');
      assert.equal(flag.financing_id, id);
      assert.deepEqual(flag.details.mismatches.map((m) => m.check), ['payout_legs_equal_payment', 'lender_repaid_in_full']);
      assert.deepEqual(flag.details.mismatches[0], { check: 'payout_legs_equal_payment', expected: '29000.00', actual: '28999.00' });
      const inbox = (await call('GET', '/notifications', as.zamtelAdmin)).body.items;
      assert.ok(inbox.some((n) => n.kind === 'flag_raised' && n.title === 'New review flag: RECONCILIATION_MISMATCH'));
    });
  });

  describe('views', () => {
    test('suppliers see only their own financing; the Zamtel-Admin sees all', async () => {
      assert.equal((await call('GET', `/financing/${financingId}`, as.ndola)).status, 404);
      const mine = (await call('GET', '/financing', as.kafue)).body.items.map((f) => f.mark_id).sort();
      assert.deepEqual(mine, ['ZRA-MK-000123', 'ZRA-MK-000125', 'ZRA-MK-000127']);
      assert.equal((await call('GET', '/financing', as.zamtelAdmin)).body.items.length, 5);
    });

    test('a list shows each financing exactly as its own page does', async () => {
      const { items } = (await call('GET', '/financing', as.zamtelAdmin)).body;
      for (const item of items) {
        assert.deepEqual(item, (await call('GET', `/financing/${item.financing_id}`, as.zamtelAdmin)).body, item.mark_id);
      }
    });

    test('the financing list and the wallets cost the same number of queries however many items there are (#25)', async () => {
      let queries = 0;
      const counting = { ...db, query: (text, params) => { queries += 1; return db.query(text, params); } };
      const config = { ...testConfig({ databaseUrl: 'set' }), services: { vsdc: null, lender: null, zamtel: null } };
      const { financing } = buildServices({ db: counting, config });

      const { items } = await financing.list({ role: 'zamtel_admin', businessId: null }, { limit: 20 });
      assert.equal(items.length, 5);
      assert.equal(queries, 2, 'the financings, then all their payout legs');

      const { rows: [kafue] } = await sql("SELECT id FROM businesses WHERE tpin = '1000000001'");
      queries = 0;
      const wallets = await financing.wallets({ role: 'supplier', businessId: kafue.id });
      assert.ok(wallets.operating.transactions.length > 0 && wallets.vat.transactions.length > 0);
      assert.equal(queries, 2, 'the wallets, then both wallets\' transactions');
    });

    test('every state change is in the audit chain, and the chain is intact', async () => {
      const { rows } = await sql("SELECT event_type FROM audit_events WHERE mark_id = 'ZRA-MK-000123' ORDER BY event_id");
      const events = rows.map((r) => r.event_type);
      for (const e of ['financing_requested', 'financing_approved', 'advance_paid', 'payment_received', 'settlement_leg_completed', 'settled']) {
        assert.ok(events.includes(e), e);
      }
      assert.equal((await sql('SELECT count(*)::int AS n FROM audit_first_break()')).rows[0].n, 0);
    });
  });
});
