// Slice 3 end to end: the buyer confirms, disputes or questions an invoice and
// commits to pay; Module 3's canFinance() sees the result. Runs only when
// TEST_DATABASE_URL is set (see api/README.md, "Database tests").
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startInvoiceWorld } from './invoice-world.js';

const url = process.env.TEST_DATABASE_URL;

describe('buyer decisions and commitments (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let world, as, api;

  const decide = (token, mark, body) => api.request('POST', `/api/v1/invoices/${mark}/decision`, { token, body });
  const commit = (token, mark, body = {}) => api.request('POST', `/api/v1/invoices/${mark}/commitment`, { token, body });
  const confirm = (token, mark) => decide(token, mark, { decision: 'confirmed', delivery_confirmed: true });
  const canFinance = (mark) => world.services.buyer.canFinance(mark);

  before(async () => {
    world = await startInvoiceWorld(url);
    ({ as, api } = world);
    const add = async (token, mark_id, buyer_tpin, gross_amount) =>
      assert.equal((await world.submit(token, { mark_id, buyer_tpin, gross_amount })).status, 201, mark_id);
    await add(as.kafue, 'ZRA-MK-000123', '1000000002', '116000.00');
    await add(as.kafue, 'ZRA-MK-000125', '1000000002', '50000.00');
    await add(as.kafue, 'ZRA-MK-000126', '1000000002', '69600.00');
    await add(as.kafue, 'ZRA-MK-000127', '1000000002', '1044000.00');
    await add(as.ndola, 'ZRA-MK-000124', '1000000004', '29000.00');
  });

  after(async () => {
    await world?.close();
  });

  describe('who may act', () => {
    test('only the buyer named on the invoice', async () => {
      const other = await confirm(as.kitwe, 'ZRA-MK-000123');
      assert.equal(other.status, 403);
      assert.equal(other.body.error.code, 'NOT_INVOICE_BUYER');
      assert.equal((await confirm(as.kafue, 'ZRA-MK-000123')).status, 403);   // a supplier
      assert.equal((await commit(as.kitwe, 'ZRA-MK-000123')).body.error.code, 'NOT_INVOICE_BUYER');
      assert.equal((await confirm(as.lusaka, 'ZRA-MK-999999')).status, 404);
    });

    test('bad decisions are refused before anything is stored', async () => {
      const unknown = await decide(as.lusaka, 'ZRA-MK-000123', { decision: 'maybe' });
      assert.equal(unknown.body.error.code, 'INVALID_DECISION');
      const noReason = await decide(as.lusaka, 'ZRA-MK-000123', { decision: 'disputed', reason: '  ' });
      assert.equal(noReason.body.error.code, 'REASON_REQUIRED');
      const noDelivery = await decide(as.lusaka, 'ZRA-MK-000123', { decision: 'confirmed' });
      assert.equal(noDelivery.body.error.code, 'DELIVERY_NOT_CONFIRMED');
      assert.equal(await world.count('SELECT count(*)::int AS n FROM buyer_decisions'), 0);
    });
  });

  describe('the main path: question, confirm, commit', () => {
    test('committing before confirming is refused', async () => {
      const res = await commit(as.lusaka, 'ZRA-MK-000123');
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'NOT_CONFIRMED');
    });

    test('a question keeps the invoice verified and shows the reason to the supplier', async () => {
      const res = await decide(as.lusaka, 'zra-mk-000123', { decision: 'clarification_requested', reason: 'Which delivery note is this?' });
      assert.equal(res.status, 200);
      assert.equal(res.body.status, 'verified');
      assert.equal(res.body.buyer_decision.decision, 'clarification_requested');
      const supplierView = await api.request('GET', '/api/v1/invoices/ZRA-MK-000123', { token: as.kafue });
      assert.equal(supplierView.body.buyer_decision.reason, 'Which delivery note is this?');
    });

    test('confirming records the decision; the invoice waits for the commitment', async () => {
      const res = await confirm(as.lusaka, 'ZRA-MK-000123');
      assert.equal(res.status, 200);
      assert.equal(res.body.status, 'verified');
      assert.equal(res.body.buyer_decision.decision, 'confirmed');
      assert.deepEqual(await canFinance('ZRA-MK-000123'), { allowed: false, reason: 'NOT_COMMITTED' });
    });

    test('a due date in the past is refused', async () => {
      const res = await commit(as.lusaka, 'ZRA-MK-000123', { due_date: '2020-01-31' });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'INVALID_DUE_DATE');
      assert.equal((await commit(as.lusaka, 'ZRA-MK-000123', { due_date: '2027-02-30' })).status, 400);
    });

    test('committing locks in the ZRA total and due date and makes the invoice financeable', async () => {
      const res = await commit(as.lusaka, 'ZRA-MK-000123');
      assert.equal(res.status, 200);
      assert.equal(res.body.status, 'buyer_confirmed');
      assert.deepEqual(
        { status: res.body.commitment.status, amount: res.body.commitment.amount, due_date: res.body.commitment.due_date },
        { status: 'committed', amount: '116000.00', due_date: '2027-01-31' },
      );
      assert.deepEqual(res.body.timeline.map((t) => t.status), ['submitted', 'verified', 'buyer_confirmed']);
      assert.deepEqual(await canFinance('ZRA-MK-000123'), { allowed: true, reason: null });

      const events = (await world.sql(
        "SELECT event_type FROM audit_events WHERE mark_id = 'ZRA-MK-000123' ORDER BY event_id")).rows.map((e) => e.event_type);
      assert.deepEqual(events, ['invoice_submitted', 'invoice_verified', 'buyer_clarification_requested', 'buyer_confirmed', 'buyer_committed']);
      assert.deepEqual((await world.sql('SELECT * FROM audit_first_break()')).rows, []);
    });

    test('after committing, nothing more can change', async () => {
      assert.equal((await commit(as.lusaka, 'ZRA-MK-000123')).body.error.code, 'ALREADY_COMMITTED');
      const dispute = await decide(as.lusaka, 'ZRA-MK-000123', { decision: 'disputed', reason: 'Changed my mind' });
      assert.equal(dispute.status, 409);
      assert.equal(dispute.body.error.code, 'ALREADY_COMMITTED');
    });
  });

  describe('disputes', () => {
    test('a dispute moves the invoice to disputed and is final', async () => {
      const res = await decide(as.lusaka, 'ZRA-MK-000125', { decision: 'disputed', reason: 'Only half was delivered' });
      assert.equal(res.status, 200);
      assert.equal(res.body.status, 'disputed');
      assert.equal(res.body.timeline.at(-1).reason, 'Only half was delivered');
      const again = await confirm(as.lusaka, 'ZRA-MK-000125');
      assert.equal(again.status, 409);
      assert.equal(again.body.error.code, 'DECISION_NOT_ALLOWED');
      assert.equal((await commit(as.lusaka, 'ZRA-MK-000125')).body.error.code, 'NOT_CONFIRMED');
      assert.deepEqual(await canFinance('ZRA-MK-000125'), { allowed: false, reason: 'NOT_CONFIRMED' });
    });

    test('a confirmation can still become a dispute before committing', async () => {
      assert.equal((await confirm(as.lusaka, 'ZRA-MK-000126')).status, 200);
      const res = await decide(as.lusaka, 'ZRA-MK-000126', { decision: 'disputed', reason: 'Credit note issued' });
      assert.equal(res.body.status, 'disputed');
    });
  });

  describe('commitments and payments due', () => {
    test('two commit taps at once commit once', async () => {
      assert.equal((await confirm(as.lusaka, 'ZRA-MK-000127')).status, 200);
      const results = await Promise.all([
        commit(as.lusaka, 'ZRA-MK-000127', { due_date: '2027-02-15' }),
        commit(as.lusaka, 'ZRA-MK-000127', { due_date: '2027-02-15' }),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      assert.equal(await world.count(
        "SELECT count(*)::int AS n FROM buyer_commitments c JOIN invoices i ON i.id = c.invoice_id WHERE i.mark_id = 'ZRA-MK-000127'"), 1);
    });

    test('payments due lists committed invoices, soonest first, for that buyer only', async () => {
      const res = await api.request('GET', '/api/v1/buyer/payments-due', { token: as.lusaka });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.items.map((i) => [i.mark_id, i.amount, i.due_date, i.supplier.name]), [
        ['ZRA-MK-000123', '116000.00', '2027-01-31', 'Kafue Demo Supplies Ltd'],
        ['ZRA-MK-000127', '1044000.00', '2027-02-15', 'Kafue Demo Supplies Ltd'],
      ]);
      assert.equal(typeof res.body.items[0].days_left, 'number');
      assert.equal(res.body.items[0].overdue, false);
      assert.deepEqual((await api.request('GET', '/api/v1/buyer/payments-due', { token: as.kitwe })).body.items, []);
      assert.equal((await api.request('GET', '/api/v1/buyer/payments-due', { token: as.kafue })).status, 403);
    });

    test("the buyer's list shows each invoice's decision and commitment, like the detail", async () => {
      const res = await api.request('GET', '/api/v1/invoices', { token: as.lusaka });
      const byMark = Object.fromEntries(res.body.items.map((i) => [i.mark_id, i]));
      assert.equal(byMark['ZRA-MK-000123'].commitment.status, 'committed');
      assert.equal(byMark['ZRA-MK-000123'].commitment.amount, '116000.00');
      assert.equal(byMark['ZRA-MK-000123'].buyer_decision.decision, 'confirmed');
      assert.equal(byMark['ZRA-MK-000125'].buyer_decision.decision, 'disputed');
      assert.equal(byMark['ZRA-MK-000125'].buyer_decision.reason, 'Only half was delivered');
      assert.deepEqual(byMark['ZRA-MK-000125'].commitment, { status: 'none' });
      const detail = await api.request('GET', '/api/v1/invoices/ZRA-MK-000123', { token: as.lusaka });
      assert.deepEqual(byMark['ZRA-MK-000123'].commitment, detail.body.commitment);
      assert.deepEqual(byMark['ZRA-MK-000123'].buyer_decision, detail.body.buyer_decision);
    });

    test('canFinance on an unknown Mark ID', async () => {
      assert.deepEqual(await canFinance('ZRA-MK-999999'), { allowed: false, reason: 'INVOICE_NOT_VERIFIED' });
    });
  });
});
