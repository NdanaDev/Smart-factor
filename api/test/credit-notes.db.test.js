// The credit-note check job, end to end on PostgreSQL with the mock VSDC
// (docs/flows.md "Credit note after financing"). The mock has one credit note,
// ZRA-CN-000501 (K10,000 + K1,600) against ZRA-MK-000126 (K60,000 + K9,600).
// The financing API isn't built yet (Module 3), so the financing rows are
// written straight into the tables, with figures from the rules engine.
// Runs only when TEST_DATABASE_URL is set (see api/README.md, "Database tests").
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { quoteAdvance } from '../../rules-engine/src/quote.js';
import { toNgwee } from '../../rules-engine/src/money.js';
import { startInvoiceWorld } from './invoice-world.js';

const url = process.env.TEST_DATABASE_URL;
const today = () => new Date().toISOString().slice(0, 10);

describe('credit-note check job (PostgreSQL + mock VSDC)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let world, job;
  const financingId = {};

  const events = async (markId, type) =>
    (await world.sql('SELECT payload FROM audit_events WHERE mark_id = $1 AND event_type = $2 ORDER BY event_id', [markId, type])).rows.map((r) => r.payload);
  const state = async (markId) => (await world.sql(
    `SELECT i.status, f.state, f.held_from FROM invoices i LEFT JOIN financing_requests f ON f.invoice_id = i.id
      WHERE i.mark_id = $1`, [markId])).rows[0];

  /** An invoice taken through slices 2 and 3, then financed and paid out (by hand, until Module 3 exists). */
  async function financed(markId, grossAmount) {
    const { as, api } = world;
    assert.equal((await world.submit(as.kafue, { mark_id: markId, buyer_tpin: '1000000002', gross_amount: grossAmount })).status, 201);
    assert.equal((await api.request('POST', `/api/v1/invoices/${markId}/decision`, { token: as.lusaka, body: { decision: 'confirmed', delivery_confirmed: true } })).status, 200);
    const committed = await api.request('POST', `/api/v1/invoices/${markId}/commitment`, { token: as.lusaka, body: {} });
    assert.equal(committed.status, 200);

    const inv = committed.body;
    const quote = quoteAdvance(
      { mark_id: markId, net_amount: inv.net_amount, vat_amount: inv.vat_amount, gross_amount: inv.gross_amount },
      { today: today(), due_date: inv.commitment.due_date },
    );
    const ngwee = (amount) => toNgwee(amount).toString();
    const { rows: [f] } = await world.sql(
      `WITH i AS (SELECT id, supplier_business_id, submitted_by FROM invoices WHERE mark_id = $1),
            c AS (INSERT INTO consents (business_id, user_id, invoice_id, purpose, wording)
                  SELECT supplier_business_id, submitted_by, id, 'share_invoice_with_lender', 'I agree' FROM i RETURNING id)
       INSERT INTO financing_requests (invoice_id, supplier_business_id, requested_by, consent_id, advance_rate_bp, interest_rate_bp,
              max_term_days, advance_ngwee, interest_ngwee, vat_setaside_ngwee, operating_ngwee, repayment_ngwee, due_date)
       SELECT i.id, i.supplier_business_id, i.submitted_by, c.id, 8000, 200, 90, $2, $3, $4, $5, $6, $7 FROM i, c RETURNING id`,
      [markId, ngwee(quote.advance_amount), ngwee(quote.interest_amount), ngwee(quote.vat_wallet_amount),
        ngwee(quote.operating_wallet_amount), ngwee(quote.repayment_amount), inv.commitment.due_date]);
    // Stand-in for Module 3's lender decision and payout.
    await world.sql("UPDATE financing_requests SET state = 'awaiting_buyer_payment' WHERE id = $1", [f.id]);
    await world.sql("UPDATE invoices SET status = 'financed' WHERE mark_id = $1", [markId]);
    financingId[markId] = f.id;
  }

  before(async () => {
    world = await startInvoiceWorld(url);
    await financed('ZRA-MK-000126', '69600.00');   // has a credit note
    await financed('ZRA-MK-000123', '116000.00');  // has none
    job = world.services.jobs.creditNotes;
  });

  after(async () => {
    await world?.close();
  });

  test('a credit note freezes the invoice, holds the financing, recalculates and flags it, once even with two runs at once', async () => {
    const runs = await Promise.all([job.run(), job.run()]);
    for (const summary of runs) {
      assert.equal(summary.checked, 2);
      assert.deepEqual(summary.failed, []);
    }
    const flagged = runs.flatMap((r) => r.flagged);
    assert.equal(flagged.length, 1);
    const [done] = flagged;
    assert.equal(done.mark_id, 'ZRA-MK-000126');
    assert.deepEqual(done.credit_notes, ['ZRA-CN-000501']);
    assert.equal(done.invoice_frozen, true);
    assert.equal(done.financing_on_hold, true);

    assert.deepEqual(await state('ZRA-MK-000126'), { status: 'frozen', state: 'on_hold', held_from: 'awaiting_buyer_payment' });
    assert.deepEqual(await state('ZRA-MK-000123'), { status: 'financed', state: 'awaiting_buyer_payment', held_from: null });

    // The worked example in flows.md: 69,600 - 11,600 leaves 58,000.
    const [flag] = await events('ZRA-MK-000126', 'flag_raised');
    assert.equal(flag.rule_code, 'CREDIT_NOTE_AFTER_ADVANCE');
    assert.equal(flag.assigned_role, 'zra_admin');
    assert.equal(flag.financing_id, financingId['ZRA-MK-000126']);
    assert.equal(flag.details.impact.calculated, true);
    assert.equal(flag.details.impact.adjusted_gross_amount, '58000.00');
    assert.equal(flag.details.impact.over_advanced_amount, '8000.00');
    assert.equal(flag.details.impact.vat_wallet_excess, '1600.00');
    assert.equal(flag.details.impact.action, 'freeze_and_review');

    const [note] = await events('ZRA-MK-000126', 'credit_note_detected');
    assert.equal(note.credit_note_id, 'ZRA-CN-000501');
    assert.equal(note.simulated, true);
  });

  test('the supplier and buyer see the freeze in the timeline', async () => {
    const res = await world.api.request('GET', '/api/v1/invoices/ZRA-MK-000126', { token: world.as.kafue });
    assert.equal(res.body.status, 'frozen');
    assert.equal(res.body.financing.state, 'on_hold');
    const last = res.body.timeline.at(-1);
    assert.deepEqual([last.from, last.status, last.actor, last.reason], ['financed', 'frozen', 'system', 'Credit note ZRA-CN-000501']);
  });

  test('running again changes nothing and raises nothing new', async () => {
    const summary = await job.run();
    assert.equal(summary.flagged.length, 0);
    assert.equal((await events('ZRA-MK-000126', 'flag_raised')).length, 1);
    assert.equal((await events('ZRA-MK-000126', 'credit_note_detected')).length, 1);
    assert.deepEqual((await world.sql('SELECT * FROM audit_first_break()')).rows, []);
  });

  test('VSDC down: nothing is frozen, and the invoices are retried next run', async () => {
    const down = world.deadApi.services.jobs.creditNotes;   // the same job, with a VSDC that never answers
    const summary = await down.run();
    assert.equal(summary.flagged.length, 0);
    assert.deepEqual(summary.unavailable.map((u) => u.mark_id).sort(), ['ZRA-MK-000123', 'ZRA-MK-000126']);
    assert.equal((await state('ZRA-MK-000123')).status, 'financed');
  });
});
