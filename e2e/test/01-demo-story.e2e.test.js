// The demo story end to end, over HTTP only (docs/flows.md main flow 2 → 3 → 4 → 5 → 7):
// sign-up → invoice verified → buyer confirms and commits → quote → lender approves →
// Day 1 payout → VAT paid → buyer pays into escrow → split settlement → admins see it.
// Every figure comes from the shared fixture rules-engine/fixtures/worked-example.json.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, startStack } from '../src/stack.js';
import { FIXTURE, client, day } from '../src/client.js';

const { invoice, expected } = FIXTURE;
const MARK = invoice.mark_id;

describe('the demo story, K116,000 from sign-up to settled', { skip }, () => {
  let stack, c, as;
  let financingId;
  const due = day(expected.quote.term_days);

  before(async () => {
    stack = await startStack();
    c = client(stack);
  });
  after(async () => { await stack?.close(); });

  test('1. sign-up: a supplier and a buyer sign up; both admins set a PIN', async () => {
    const supplier = await c.signUp('supplier', 'kafue', invoice.supplier_tpin);
    const buyer = await c.signUp('buyer', 'lusaka', invoice.buyer_tpin);
    as = {
      supplier: supplier.token, buyer: buyer.token,
      zamtel: await c.admin('zamtel.admin@smart-factor.test'),
      zra: await c.admin('zra.admin@smart-factor.test'),
    };
    const me = await c.ok('GET', '/me', 200, { token: as.supplier });
    assert.deepEqual([me.user.role, me.business.tpin, me.business.name], ['supplier', invoice.supplier_tpin, 'Kafue Demo Supplies Ltd']);
    // Sign in again with the email and PIN.
    assert.ok((await c.ok('POST', '/auth/login', 200, { body: { identifier: supplier.email, pin: '4829' } })).access_token);
  });

  test('2. the supplier adds the invoice; it is verified against the ZRA VSDC', async () => {
    const inv = await c.ok('POST', '/invoices', 201, {
      token: as.supplier, body: { mark_id: MARK, buyer_tpin: invoice.buyer_tpin, gross_amount: invoice.gross_amount },
    });
    assert.deepEqual(
      [inv.status, inv.invoice_number, inv.net_amount, inv.vat_amount, inv.gross_amount, inv.buyer.tpin],
      ['verified', invoice.invoice_number, invoice.net_amount, invoice.vat_amount, invoice.gross_amount, invoice.buyer_tpin]);
  });

  test('3. the buyer sees it, confirms delivery and commits to pay by the due date', async () => {
    const list = await c.ok('GET', '/invoices', 200, { token: as.buyer });
    assert.ok(list.items.some((i) => i.mark_id === MARK));
    await c.ok('POST', `/invoices/${MARK}/decision`, 200, { token: as.buyer, body: { decision: 'confirmed', delivery_confirmed: true } });
    const inv = await c.ok('POST', `/invoices/${MARK}/commitment`, 200, { token: as.buyer, body: { due_date: due } });
    assert.deepEqual([inv.status, inv.commitment.status, inv.commitment.amount, inv.commitment.due_date],
      ['buyer_confirmed', 'committed', invoice.gross_amount, due]);
    const dueList = await c.ok('GET', '/buyer/payments-due', 200, { token: as.buyer });
    assert.ok(dueList.items.some((i) => i.mark_id === MARK));
  });

  test('4. the quote matches the worked example', async () => {
    const q = await c.ok('POST', '/financing/quote', 200, { token: as.supplier, body: { mark_id: MARK } });
    const e = expected.quote;
    assert.deepEqual(
      [q.advance, q.interest, q.vat_set_aside, q.operating, q.repayment, q.term_days],
      [e.advance_amount, e.interest_amount, e.vat_wallet_amount, e.operating_wallet_amount, e.repayment_amount, e.term_days]);
    assert.equal(q.terms_note, 'Funded by a licensed financing partner.');
  });

  test('5. accept: the licensed lender approves, and is never named', async () => {
    const f = await c.ok('POST', '/financing', 201, { token: as.supplier, body: { mark_id: MARK, accept: true, consent: true } });
    financingId = f.financing_id;
    assert.deepEqual([f.state, f.decision.outcome, f.offer.repayment], ['approved', expected.lender_response.decision, expected.lender_response.repayment_amount]);
    assert.doesNotMatch(JSON.stringify(f), /LND-|LENDER/);
  });

  test('6. Day 1: Zamtel pays the operating and VAT wallets', async () => {
    await c.untilState(as.supplier, financingId, 'awaiting_buyer_payment');
    const w = await c.ok('GET', '/wallets', 200, { token: as.supplier });
    assert.deepEqual([w.operating.balance, w.vat.balance, w.vat.restricted], [expected.quote.operating_wallet_amount, expected.quote.vat_wallet_amount, true]);
    const inv = await c.ok('GET', `/invoices/${MARK}`, 200, { token: as.supplier });
    assert.equal(inv.status, 'financed');
  });

  test('7. the supplier pays the VAT set aside from the restricted VAT wallet', async () => {
    await c.ok('POST', '/vat/payments', 202, {
      token: as.supplier, body: { amount: expected.quote.vat_wallet_amount }, headers: { 'Idempotency-Key': `vat-${c.stamp}` },
    });
    const done = await c.until(() => c.ok('GET', '/vat/payments', 200, { token: as.supplier }),
      (r) => r.items[0]?.status === 'completed', 'the VAT payment to complete');
    assert.ok(done.items[0].reference);
    assert.equal((await c.ok('GET', '/wallets', 200, { token: as.supplier })).vat.balance, '0.00');
  });

  test('8. the buyer pays the full invoice into the Zamtel escrow', async () => {
    const pay = await c.ok('POST', `/invoices/${MARK}/payment`, 202, {
      token: as.buyer, body: { payer_wallet: 'ZM-WAL-260970000002' }, headers: { 'Idempotency-Key': `pay-${c.stamp}` },
    });
    assert.deepEqual([pay.status, pay.amount, pay.simulated], ['pending', expected.collection.amount, true]);
  });

  test('9. split settlement: the lender is repaid first, the supplier gets the rest; settled and reconciled', async () => {
    const f = await c.untilState(as.supplier, financingId, 'settled');
    const legs = Object.fromEntries(f.payouts.map((p) => [p.leg, p.amount]));
    for (const leg of expected.legs) assert.equal(legs[leg.leg], leg.amount, leg.leg);
    assert.deepEqual([f.collected, f.outstanding, f.reconciliation.balanced], [expected.settlement.received_amount, '0.00', true]);
    assert.equal(f.reconciliation.breakdown.supplier_total, expected.breakdown.supplier_total);
    // K64,000 on Day 1 + K34,400 at settlement.
    assert.equal((await c.ok('GET', '/wallets', 200, { token: as.supplier })).operating.balance, expected.breakdown.supplier_total);
    assert.equal((await c.ok('GET', `/invoices/${MARK}`, 200, { token: as.buyer })).status, 'settled');
  });

  test('10. the supplier dashboard shows the settled position', async () => {
    const d = await c.ok('GET', '/supplier/dashboard', 200, { token: as.supplier });
    assert.deepEqual([d.operating_balance, d.vat_balance, d.invoices.settled, d.next_payment], [expected.breakdown.supplier_total, '0.00', 1, null]);
  });

  test('11. the ZRA-Admin sees it in oversight and the VAT view', async () => {
    const o = await c.ok('GET', '/oversight', 200, { token: as.zra });
    assert.deepEqual([o.invoices.settled, o.financing.settled, o.vat.allocated, o.vat.paid], [1, 1, expected.breakdown.vat_allocated, expected.breakdown.vat_allocated]);
    const v = await c.ok('GET', '/oversight/vat', 200, { token: as.zra });
    const kafue = v.items.find((i) => i.tpin === invoice.supplier_tpin);
    assert.deepEqual([kafue.vat_allocated, kafue.vat_paid, kafue.outstanding, kafue.late], ['16000.00', '16000.00', '0.00', false]);
  });

  test('12. every step is in the audit log, and the hash chain is intact', async () => {
    const events = await c.ok('GET', `/audit?mark_id=${MARK}&limit=200`, 200, { token: as.zra });
    const types = events.items.map((e) => e.event_type);
    for (const e of ['invoice_verified', 'buyer_confirmed', 'buyer_committed', 'financing_approved', 'advance_paid', 'payment_received', 'settled']) {
      assert.ok(types.includes(e), e);
    }
    const verify = await c.ok('GET', '/audit/verify', 200, { token: as.zamtel });
    assert.equal(verify.valid, true);
    assert.ok(verify.checked >= events.items.length);
  });

  test('13. each role sees only its own screens', async () => {
    for (const [token, path] of [[as.supplier, '/oversight'], [as.buyer, '/flags'], [as.supplier, '/admin/zra/businesses'], [as.zamtel, '/oversight']]) {
      assert.equal((await c.call('GET', path, { token })).status, 403, path);
    }
    assert.equal((await c.call('POST', '/financing/quote', { token: as.buyer, body: { mark_id: MARK } })).status, 403);
    assert.equal((await c.call('GET', '/me')).status, 401);
  });
});
