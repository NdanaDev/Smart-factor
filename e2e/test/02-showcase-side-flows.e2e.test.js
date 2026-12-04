// The two side flows the demo shows (docs/flows.md, "Build order" step 2):
// double financing blocked, and a credit note after financing (frozen,
// recalculated, alerted, reviewed by the ZRA-Admin, settled on the new amount).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { skipExternal as skip, startStack } from '../src/stack.js';
import { FIXTURE, client, day } from '../src/client.js';

const { invoice, expected } = FIXTURE;
const MARK = invoice.mark_id;

describe('showcase side flows', { skip }, () => {
  let stack, c, as, financingId;

  before(async () => {
    stack = await startStack();
    c = client(stack);
    as = {
      supplier: (await c.signUp('supplier', 'kafue', '1000000001')).token,
      other: (await c.signUp('supplier', 'ndola', '1000000003')).token,
      buyer: (await c.signUp('buyer', 'lusaka', '1000000002')).token,
      zra: await c.admin('zra.admin@smart-factor.test'),
    };
    await c.committedInvoice(as.supplier, as.buyer, MARK, invoice.buyer_tpin, invoice.gross_amount, day(60));
  });
  after(async () => { await stack?.close(); });

  describe('double financing blocked', () => {
    test('another supplier cannot register the same Mark ID', async () => {
      const res = await c.call('POST', '/invoices', { token: as.other, body: { mark_id: MARK, buyer_tpin: invoice.buyer_tpin, gross_amount: invoice.gross_amount } });
      assert.deepEqual([res.status, res.body.error.code], [409, 'DUPLICATE_MARK_ID']);
    });

    test('the same supplier asking twice gets the same financing, not a second one', async () => {
      const first = await c.ok('POST', '/financing', 201, { token: as.supplier, body: { mark_id: MARK, accept: true, consent: true } });
      const again = await c.ok('POST', '/financing', 200, { token: as.supplier, body: { mark_id: MARK, accept: true, consent: true } });
      financingId = first.financing_id;
      assert.equal(again.financing_id, financingId);
      assert.equal((await c.ok('GET', '/financing', 200, { token: as.supplier })).items.length, 1);
    });

    test('once financed, a new quote is refused: ALREADY_FINANCED', async () => {
      await c.untilState(as.supplier, financingId, 'awaiting_buyer_payment');
      const q = await c.call('POST', '/financing/quote', { token: as.supplier, body: { mark_id: MARK } });
      assert.equal(q.status, 422);
      assert.ok(q.body.error.details.reasons.includes('ALREADY_FINANCED'), JSON.stringify(q.body));
    });
  });

  describe('credit note after financing', () => {
    test('the supplier issues a K10,000 + K1,600 credit note in ZRA after the advance', async () => {
      const note = await c.issueCreditNote(MARK, '10000.00', '1600.00');
      assert.equal(note.original_mark_id, MARK);
    });

    test('the check finds it: frozen, on hold, exposure recalculated, the ZRA-Admin alerted', async () => {
      const run = await c.ok('POST', '/admin/zra/credit-note-check', 200, { token: as.zra });
      const [found] = run.flagged;
      assert.deepEqual([found.mark_id, found.invoice_frozen, found.financing_on_hold], [MARK, true, true]);
      // K116,000 - K11,600 = K104,400; the advance is K8,000 above 80% of the new K90,000 net; K1,600 of VAT not needed.
      assert.deepEqual([found.impact.adjusted_gross_amount, found.impact.over_advanced_amount, found.impact.vat_wallet_excess],
        ['104400.00', '8000.00', '1600.00']);

      assert.equal((await c.ok('GET', `/invoices/${MARK}`, 200, { token: as.supplier })).status, 'frozen');
      assert.equal((await c.financing(as.supplier, financingId)).state, 'on_hold');
      const flags = await c.ok('GET', '/flags?rule_code=CREDIT_NOTE_AFTER_ADVANCE', 200, { token: as.zra });
      assert.deepEqual(flags.items.map((f) => [f.mark_id, f.status]), [[MARK, 'open']]);
    });

    test('money already paid is not reversed: the wallets are untouched', async () => {
      const w = await c.ok('GET', '/wallets', 200, { token: as.supplier });
      assert.deepEqual([w.operating.balance, w.vat.balance], [expected.quote.operating_wallet_amount, expected.quote.vat_wallet_amount]);
    });

    test('the ZRA-Admin reviews it and agrees the buyer pays the reduced K104,400', async () => {
      const list = await c.ok('GET', '/admin/zra/credit-note-reviews', 200, { token: as.zra });
      assert.deepEqual(list.items.map((r) => r.mark_id), [MARK]);
      const decided = await c.ok('POST', `/admin/zra/credit-note-reviews/${MARK}`, 200, {
        token: as.zra, body: { outcome: 'adjust', reason: 'Part of the goods returned; confirmed with both parties' },
      });
      assert.deepEqual([decided.payable, decided.financing.state, decided.financing.adjusted], ['104400.00', 'awaiting_buyer_payment', true]);
      assert.equal((await c.ok('GET', `/invoices/${MARK}`, 200, { token: as.supplier })).status, 'financed');
      const flags = await c.ok('GET', '/flags?rule_code=CREDIT_NOTE_AFTER_ADVANCE', 200, { token: as.zra });
      assert.equal(flags.items[0].status, 'resolved');
    });

    test('the buyer pays K104,400: the lender still gets K81,600 first, the supplier K22,800; settled', async () => {
      const pay = await c.ok('POST', `/invoices/${MARK}/payment`, 202, {
        token: as.buyer, body: { payer_wallet: 'ZM-WAL-260970000002' }, headers: { 'Idempotency-Key': `pay-${c.stamp}` },
      });
      assert.equal(pay.amount, '104400.00');
      const f = await c.untilState(as.supplier, financingId, 'settled');
      const legs = Object.fromEntries(f.payouts.map((p) => [p.leg, p.amount]));
      assert.deepEqual([legs.lender_repayment, legs.supplier_residual], [expected.quote.repayment_amount, '22800.00']);
      assert.deepEqual([f.payable, f.collected, f.outstanding, f.reconciliation.balanced], ['104400.00', '104400.00', '0.00', true]);
    });
  });
});
