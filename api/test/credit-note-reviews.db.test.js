// The ZRA-Admin's credit-note review end to end (docs/flows.md "Credit note after
// financing"): the daily check freezes ZRA-MK-000126 (K60,000 + K9,600) after
// the mock VSDC's credit note ZRA-CN-000501 (K10,000 + K1,600); the ZRA-Admin
// decides; the invoice unfreezes and settles. PostgreSQL with the three mocks.
// The mock's credit note exists from the start, so the financing is written
// straight into the tables (as in credit-notes.db.test.js), with figures from
// the rules engine.
// Runs only when TEST_DATABASE_URL is set (see api/README.md, "Database tests").
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp as createVsdcMock } from '../../mock-services/vsdc/src/app.js';
import { createApp as createLenderMock } from '../../mock-services/lender/src/app.js';
import { createApp as createZamtelMock } from '../../mock-services/zamtel/src/app.js';
import { quoteAdvance } from '../../rules-engine/src/quote.js';
import { toNgwee } from '../../rules-engine/src/money.js';
import { createDb } from '../src/lib/db.js';
import { buildServices, mountProtectedRoutes, mountPublicRoutes } from '../src/routes/index.js';
import { startApp, testConfig, tokenFor } from './helpers.js';

const url = process.env.TEST_DATABASE_URL;
const SECRET = 'zamtel-test-secret';
const TODAY = new Date().toISOString().slice(0, 10);
const DUE = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
const MARK = 'ZRA-MK-000126';

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

/** A fresh database, the mocks and the API; ZRA-MK-000126 financed, paid out on Day 1 and frozen by the daily check. */
async function startWorld() {
  process.env.DATABASE_URL = url;
  const { freshDatabase } = await import('../../database/support/fresh-db.js');
  const fresh = await freshDatabase();
  const sql = (text, params) => fresh.client.query(text, params);
  const freshUrl = new URL(url);
  freshUrl.pathname = `/${(await sql('SELECT current_database() AS d')).rows[0].d}`;

  const user = async (role, email, tpin, phone) => {
    const { rows: [u] } = await sql(
      `INSERT INTO users (role, email, phone, business_id, email_verified_at, phone_verified_at, pin_hash, status)
       VALUES ($1, $2, $3, (SELECT id FROM businesses WHERE tpin = $4), now(), now(), 'x', 'active')
       RETURNING id, business_id`, [role, email, phone, tpin]);
    return tokenFor(role, { sub: u.id, bid: u.business_id });
  };
  const as = {
    kafue: await user('supplier', 'kafue@cnr.test', '1000000001', '+260970000001'),
    lusaka: await user('buyer', 'lusaka@cnr.test', '1000000002', '+260970000002'),
  };
  for (const [key, role] of [['zra', 'zra_admin'], ['zamtel', 'zamtel_admin']]) {
    const { rows: [a] } = await sql('SELECT id FROM users WHERE role = $1 LIMIT 1', [role]);
    as[key] = tokenFor(role, { sub: a.id, bid: null });
  }

  let queue = [];
  const payouts = [];
  let apiBase;
  const mocks = {
    vsdc: await listen(createVsdcMock()),
    lender: await listen(createLenderMock()),
    zamtel: await listen(createZamtelMock({
      secret: SECRET,
      schedule: (fn) => queue.push(fn),
      deliver: async (_url, init) => {
        const event = JSON.parse(init.body);
        if (event.event === 'payout.completed') payouts.push(event);
        return fetch(`${apiBase}/api/v1/callbacks/zamtel`, init);
      },
    })),
  };
  const db = createDb({ connectionString: freshUrl.toString() });
  const config = {
    ...testConfig({ databaseUrl: 'set', serviceTimeoutMs: 2000 }),
    services: { vsdc: mocks.vsdc.url, lender: mocks.lender.url, zamtel: mocks.zamtel.url },
    zamtelCallbackSecret: SECRET,
  };
  const services = buildServices({ db, config });
  const api = await startApp({
    config, db,
    mountPublic: (router) => mountPublicRoutes(router, { services, config }),
    mount: (router) => mountProtectedRoutes(router, { services }),
  });
  apiBase = api.base;
  const call = (method, path, token, body, headers) => api.request(method, `/api/v1${path}`, { token, body, headers });
  const runZamtel = async () => {
    while (queue.length) {
      const jobs = queue;
      queue = [];
      for (const job of jobs) await job();
    }
  };

  // ZRA-MK-000123 financed through the API first: it creates the supplier's wallets.
  for (const [mark, gross] of [['ZRA-MK-000123', '116000.00'], [MARK, '69600.00']]) {
    assert.equal((await call('POST', '/invoices', as.kafue, { mark_id: mark, buyer_tpin: '1000000002', gross_amount: gross })).status, 201);
    assert.equal((await call('POST', `/invoices/${mark}/decision`, as.lusaka, { decision: 'confirmed', delivery_confirmed: true })).status, 200);
    assert.equal((await call('POST', `/invoices/${mark}/commitment`, as.lusaka, { due_date: DUE })).status, 200);
  }
  assert.equal((await call('POST', '/financing', as.kafue, { mark_id: 'ZRA-MK-000123', accept: true, consent: true })).body.state, 'approved');
  await runZamtel();

  // ZRA-MK-000126: a financing as if made before the credit note (the quote would refuse it now).
  const quote = quoteAdvance({ mark_id: MARK, net_amount: '60000.00', vat_amount: '9600.00', gross_amount: '69600.00' }, { today: TODAY, due_date: DUE });
  const n = (amount) => toNgwee(amount).toString();
  const { rows: [f] } = await sql(
    `WITH i AS (SELECT id, supplier_business_id, submitted_by FROM invoices WHERE mark_id = $1),
          c AS (INSERT INTO consents (business_id, user_id, invoice_id, purpose, wording)
                SELECT supplier_business_id, submitted_by, id, 'share_invoice_with_lender', 'I agree' FROM i RETURNING id)
     INSERT INTO financing_requests (invoice_id, supplier_business_id, requested_by, consent_id, advance_rate_bp, interest_rate_bp,
            max_term_days, advance_ngwee, interest_ngwee, vat_setaside_ngwee, operating_ngwee, repayment_ngwee, due_date)
     SELECT i.id, i.supplier_business_id, i.submitted_by, c.id, 8000, 200, 90, $2, $3, $4, $5, $6, $7 FROM i, c RETURNING id`,
    [MARK, n(quote.advance_amount), n(quote.interest_amount), n(quote.vat_wallet_amount), n(quote.operating_wallet_amount), n(quote.repayment_amount), DUE]);
  await sql("UPDATE financing_requests SET state = 'awaiting_buyer_payment' WHERE id = $1", [f.id]);
  await sql(`UPDATE invoices SET status = 'financed' WHERE mark_id = $1`, [MARK]);

  // The daily check finds ZRA-CN-000501: frozen, on hold, flagged.
  const run = await services.jobs.creditNotes.run();
  assert.deepEqual(run.flagged.map((x) => x.mark_id), [MARK]);

  return {
    as, call, sql, runZamtel, payouts, services, financingId: f.id,
    state: async () => (await sql(
      'SELECT i.status, f.state FROM invoices i JOIN financing_requests f ON f.invoice_id = i.id WHERE i.mark_id = $1', [MARK])).rows[0],
    async close() {
      await api.close();
      await db.close();
      for (const m of Object.values(mocks)) await new Promise((resolve) => m.server.close(resolve));
      await fresh.drop();
    },
  };
}

describe('credit-note review (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  describe('adjust: the buyer pays the reduced amount', () => {
    let w;
    before(async () => { w = await startWorld(); });
    after(async () => { await w?.close(); });

    test('the frozen invoice waits for the ZRA-Admin, with the credit note and the recalculation', async () => {
      assert.deepEqual(await w.state(), { status: 'frozen', state: 'on_hold' });
      const { status, body } = await w.call('GET', '/admin/zra/credit-note-reviews', w.as.zra);
      assert.equal(status, 200);
      assert.equal(body.items.length, 1);
      const r = body.items[0];
      assert.deepEqual([r.mark_id, r.invoice_total, r.financing.state, r.financing.held_from, r.paid_into_escrow],
        [MARK, '69600.00', 'on_hold', 'awaiting_buyer_payment', '0.00']);
      assert.deepEqual(r.credit_notes.map((c) => [c.credit_note_id, c.net_amount, c.vat_amount]), [['ZRA-CN-000501', '10000.00', '1600.00']]);
      assert.deepEqual([r.impact.adjusted_gross_amount, r.impact.over_advanced_amount, r.impact.vat_wallet_excess], ['58000.00', '8000.00', '1600.00']);
      assert.match(r.options.adjust, /K58000\.00/);
    });

    test('only the ZRA-Admin decides, with a reason and a known outcome', async () => {
      assert.equal((await w.call('GET', '/admin/zra/credit-note-reviews', w.as.zamtel)).status, 403);
      assert.equal((await w.call('POST', `/admin/zra/credit-note-reviews/${MARK}`, w.as.kafue, { outcome: 'continue', reason: 'mine' })).status, 403);
      assert.equal((await w.call('POST', `/admin/zra/credit-note-reviews/${MARK}`, w.as.zra, { outcome: 'forgive', reason: 'x y z' })).status, 400);
      assert.equal((await w.call('POST', `/admin/zra/credit-note-reviews/${MARK}`, w.as.zra, { outcome: 'adjust' })).status, 400);
      assert.equal((await w.call('POST', '/admin/zra/credit-note-reviews/ZRA-MK-000123', w.as.zra, { outcome: 'adjust', reason: 'Not frozen' })).body.error.code, 'NOT_FROZEN');
    });

    test('adjust: unfrozen, the financing resumes, the buyer owes K58,000, the flag is closed', async () => {
      const res = await w.call('POST', `/admin/zra/credit-note-reviews/${MARK}`, w.as.zra,
        { outcome: 'adjust', reason: 'Returned goods confirmed with both parties' });
      assert.equal(res.status, 200);
      assert.deepEqual([res.body.outcome, res.body.payable, res.body.payouts_sent], ['adjust', '58000.00', []]);
      assert.deepEqual([res.body.financing.state, res.body.financing.payable, res.body.financing.adjusted, res.body.financing.outstanding],
        ['awaiting_buyer_payment', '58000.00', true, '58000.00']);
      assert.deepEqual(await w.state(), { status: 'financed', state: 'awaiting_buyer_payment' });

      const { rows: [flag] } = await w.sql("SELECT status, outcome, notes FROM flags WHERE rule_code = 'CREDIT_NOTE_AFTER_ADVANCE'");
      assert.deepEqual(flag, { status: 'resolved', outcome: 'Adjusted: the buyer pays K58000.00', notes: 'Returned goods confirmed with both parties' });
      assert.equal((await w.call('GET', '/admin/zra/credit-note-reviews', w.as.zra)).body.items.length, 0);

      // One notice each: the supplier hears the hold is over, the buyer hears they now pay less.
      const notices = (await w.sql(
        `SELECT b.tpin, n.kind, n.title, n.body FROM notifications n JOIN businesses b ON b.id = n.recipient_business
          WHERE n.kind IN ('invoice_released', 'invoice_adjusted') ORDER BY n.kind`)).rows;
      assert.deepEqual(notices.map((n) => [n.tpin, n.kind]), [['1000000002', 'invoice_adjusted'], ['1000000001', 'invoice_released']]);
      assert.match(notices[0].body, /^You now pay .+ K58,000\.00 instead of K69,600\.00\.$/);
      assert.equal(notices[1].body, 'ZRA reviewed the credit note. The buyer now pays K58,000.00 instead of K69,600.00.');
      assert.equal((await w.sql("SELECT count(*)::int AS n FROM notifications WHERE kind = 'invoice_released'")).rows[0].n, 1);
      assert.equal((await w.call('POST', `/admin/zra/credit-note-reviews/${MARK}`, w.as.zra, { outcome: 'continue', reason: 'again' })).body.error.code, 'NOT_FROZEN');
    });

    test('overdue after the adjustment: the flag says the buyer owes the adjusted K58,000, not the invoice total', async () => {
      const asOf = new Date(Date.now() + 61 * 86400000).toISOString().slice(0, 10);
      const summary = await w.services.jobs.overdue.run({ asOf });
      assert.ok(summary.overdue.includes(MARK));
      const { rows: [flag] } = await w.sql("SELECT details FROM flags WHERE rule_code = 'BUYER_PAYMENT_OVERDUE' AND mark_id = $1", [MARK]);
      assert.equal(flag.details.owed, '58000.00');
    });

    test('the buyer pays K58,000: the financing partner gets K48,960 first, the supplier K9,040, settled', async () => {
      const pay = await w.call('POST', `/invoices/${MARK}/payment`, w.as.lusaka, { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-126' });
      assert.equal(pay.status, 202);
      assert.equal(pay.body.amount, '58000.00');
      await w.runZamtel();
      assert.deepEqual(await w.state(), { status: 'settled', state: 'settled' });
      const f = (await w.call('GET', `/financing/${w.financingId}`, w.as.kafue)).body;
      assert.deepEqual(f.payouts.map((p) => [p.leg, p.amount, p.state]),
        [['lender_repayment', '48960.00', 'completed'], ['supplier_residual', '9040.00', 'completed']]);
      assert.equal(f.reconciliation.balanced, true);
      assert.equal(f.outstanding, '0.00');
    });

    test('everything is audited and the chain is intact', async () => {
      const events = (await w.sql("SELECT event_type FROM audit_events WHERE mark_id = $1 ORDER BY event_id", [MARK])).rows.map((r) => r.event_type);
      for (const e of ['credit_note_detected', 'invoice_frozen', 'financing_on_hold', 'invoice_unfrozen', 'financing_resumed', 'flag_resolved', 'credit_note_review_decided', 'settled']) {
        assert.ok(events.includes(e), e);
      }
      assert.deepEqual((await w.sql('SELECT * FROM audit_first_break()')).rows, []);
    });
  });

  describe('continue: the buyer already paid in full while it was frozen', () => {
    let w;
    before(async () => { w = await startWorld(); });
    after(async () => { await w?.close(); });

    test('the payment waits in escrow while the invoice is frozen', async () => {
      const pay = await w.call('POST', `/invoices/${MARK}/payment`, w.as.lusaka, { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-126' });
      assert.equal(pay.status, 202);
      assert.equal(pay.body.amount, '69600.00');
      await w.runZamtel();
      assert.deepEqual(await w.state(), { status: 'frozen', state: 'on_hold' });
      assert.ok(!w.payouts.some((p) => p.idempotency_key?.endsWith(':lender_repayment') && p.amount === '48960.00'));
      assert.equal((await w.call('GET', '/admin/zra/credit-note-reviews', w.as.zra)).body.items[0].paid_into_escrow, '69600.00');
    });

    test('adjusting below what was already paid is refused', async () => {
      const res = await w.call('POST', `/admin/zra/credit-note-reviews/${MARK}`, w.as.zra, { outcome: 'adjust', reason: 'Too late' });
      assert.equal(res.body.error.code, 'PAID_MORE_THAN_ADJUSTED');
      assert.deepEqual(await w.state(), { status: 'frozen', state: 'on_hold' });   // nothing changed
    });

    test('continue: unfrozen, and the money in escrow settles at once', async () => {
      const res = await w.call('POST', `/admin/zra/credit-note-reviews/${MARK}`, w.as.zra,
        { outcome: 'continue', reason: 'Credit note was issued in error; ZRA will cancel it' });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.payouts_sent, [{ leg: 'lender_repayment', amount: '48960.00' }, { leg: 'supplier_residual', amount: '20640.00' }]);
      assert.equal(res.body.financing.state, 'settlement_processing');
      await w.runZamtel();
      assert.deepEqual(await w.state(), { status: 'settled', state: 'settled' });
      const { rows: [flag] } = await w.sql("SELECT outcome FROM flags WHERE rule_code = 'CREDIT_NOTE_AFTER_ADVANCE'");
      assert.equal(flag.outcome, 'Continue as invoiced');
      // Nothing changes for the buyer, so only the supplier is told.
      assert.deepEqual((await w.sql(
        "SELECT kind, body FROM notifications WHERE kind IN ('invoice_released', 'invoice_adjusted')")).rows,
        [{ kind: 'invoice_released', body: 'ZRA reviewed the credit note. Financing continues as invoiced.' }]);
      assert.deepEqual((await w.sql('SELECT * FROM audit_first_break()')).rows, []);
    });
  });
  describe('continue after two partial payments while frozen', () => {
    let w;
    before(async () => { w = await startWorld(); });
    after(async () => { await w?.close(); });

    test('the escrow money settles: each payout leg fits inside a collection', async () => {
      // The buyer paid K30,000 twice while the financing was on hold (nothing is paid out then).
      for (const [ref, at] of [['ZM-COL-PART-1', '2026-01-01T10:00:00Z'], ['ZM-COL-PART-2', '2026-01-02T10:00:00Z']]) {
        await w.sql(
          `INSERT INTO collections (invoice_id, financing_id, payer_tpin, amount_ngwee, provider_ref, received_at)
           SELECT invoice_id, id, '1000000002', 3000000, $2, $3 FROM financing_requests WHERE id = $1`, [w.financingId, ref, at]);
      }
      const res = await w.call('POST', `/admin/zra/credit-note-reviews/${MARK}`, w.as.zra, { outcome: 'continue', reason: 'Credit note issued in error' });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const total = (leg) => res.body.payouts_sent.filter((x) => x.leg === leg).reduce((n, x) => n + Math.round(Number(x.amount) * 100), 0);
      assert.deepEqual([total('lender_repayment'), total('supplier_residual')], [4896000, 1104000]);
      assert.equal(res.body.financing.state, 'settlement_processing');
      const { rows } = await w.sql(
        `SELECT c.provider_ref, sum(l.amount_ngwee)::bigint <= c.amount_ngwee AS fits FROM settlement_legs l JOIN collections c ON c.id = l.collection_id GROUP BY c.id`);
      assert.ok(rows.every((r) => r.fits), JSON.stringify(rows));
    });
  });
});
