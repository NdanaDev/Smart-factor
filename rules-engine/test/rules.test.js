import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCreditNotes,
  applyLenderDecision,
  checkEligibility,
  quoteAdvance,
  reconcile,
  settle,
} from '../src/index.js';
import { CREDIT_NOTE, DATES, FIXTURE, WITH_CREDIT_NOTE, WORKED_EXAMPLE, ZERO_RATED } from '../fixtures/samples.js';

// Numbers in comments refer to the "Unit tests to write" table in
// docs/financing-design.md section 7.

describe('quoteAdvance', () => {
  test('#1 matches the shared worked example exactly', () => {
    assert.deepEqual(quoteAdvance(WORKED_EXAMPLE, DATES), FIXTURE.expected.quote);
  });

  test('#9 zero-rated invoice sets aside no VAT', () => {
    const quote = quoteAdvance(ZERO_RATED, DATES);
    assert.equal(quote.advance_amount, '40000.00');
    assert.equal(quote.interest_amount, '800.00');
    assert.equal(quote.vat_wallet_amount, '0.00');
    assert.equal(quote.operating_wallet_amount, '40000.00');
    assert.equal(quote.repayment_amount, '40800.00');
  });

  test('#15 terms are passed in, not constants (BR-05): 75% and 3%', () => {
    const quote = quoteAdvance(WORKED_EXAMPLE, DATES, { advance_rate: '0.75', interest_rate: '0.03' });
    assert.equal(quote.advance_amount, '75000.00');
    assert.equal(quote.interest_amount, '2250.00');
    assert.equal(quote.operating_wallet_amount, '59000.00');
    assert.equal(quote.repayment_amount, '77250.00');
  });

  test('#4 rounds to the ngwee: net 33,333.33 at 80%', () => {
    const invoice = { net_amount: '33333.33', vat_amount: '5333.33', gross_amount: '38666.66' };
    const quote = quoteAdvance(invoice, DATES);
    assert.equal(quote.advance_amount, '26666.66'); // 2,666,666.4 ngwee
    assert.equal(quote.interest_amount, '533.33'); // 53,333.32 ngwee
    assert.equal(quote.operating_wallet_amount, '21333.33');
    assert.equal(quote.repayment_amount, '27199.99');
  });

  test('#5 an exact half ngwee rounds up', () => {
    // advance 75 ngwee, 2% = 1.5 ngwee -> 2 ngwee
    const invoice = { net_amount: '1.00', vat_amount: '0.00', gross_amount: '1.00' };
    const quote = quoteAdvance(invoice, DATES, { advance_rate: '0.75' });
    assert.equal(quote.advance_amount, '0.75');
    assert.equal(quote.interest_amount, '0.02');
  });

  test('#10 VAT larger than the advance: the whole advance is set aside', () => {
    const quote = quoteAdvance(WORKED_EXAMPLE, DATES, { advance_rate: '0.10' });
    assert.equal(quote.advance_amount, '10000.00');
    assert.equal(quote.vat_wallet_amount, '10000.00');
    assert.equal(quote.operating_wallet_amount, '0.00');
  });

  test('#12 due date exactly 90 days away is allowed', () => {
    const quote = quoteAdvance(WORKED_EXAMPLE, { today: '2026-12-02', due_date: '2027-03-02' });
    assert.equal(quote.term_days, 90);
  });

  test('#11 due date 91 days away is refused', () => {
    assert.throws(() => quoteAdvance(WORKED_EXAMPLE, { today: '2026-12-02', due_date: '2027-03-03' }), {
      code: 'TERM_TOO_LONG',
    });
  });

  test('due date today or in the past is refused', () => {
    assert.throws(() => quoteAdvance(WORKED_EXAMPLE, { today: '2027-01-31', due_date: '2027-01-31' }), {
      code: 'DUE_DATE_PASSED',
    });
  });

  test('a date that does not exist is refused', () => {
    assert.throws(() => quoteAdvance(WORKED_EXAMPLE, { today: '2026-12-02', due_date: '2027-02-30' }), {
      code: 'INVALID_DATE',
    });
  });

  test('refuses terms where the lender would get more than the invoice', () => {
    assert.throws(() => quoteAdvance(ZERO_RATED, DATES, { advance_rate: '1', interest_rate: '0.10' }), {
      code: 'REPAYMENT_EXCEEDS_INVOICE',
    });
  });

  test('#14 refuses rates outside 0..1 and a bad maximum term', () => {
    assert.throws(() => quoteAdvance(WORKED_EXAMPLE, DATES, { advance_rate: '1.20' }), { code: 'INVALID_RATE' });
    assert.throws(() => quoteAdvance(WORKED_EXAMPLE, DATES, { interest_rate: '-0.02' }), { code: 'INVALID_RATE' });
    assert.throws(() => quoteAdvance(WORKED_EXAMPLE, DATES, { max_term_days: 0 }), { code: 'INVALID_TERMS' });
  });

  test('refuses an invoice whose total does not add up', () => {
    assert.throws(() => quoteAdvance({ ...WORKED_EXAMPLE, gross_amount: '120000.00' }, DATES), {
      code: 'INVOICE_TOTAL_MISMATCH',
    });
  });

  test('#13 refuses typed numbers instead of contract decimal strings', () => {
    assert.throws(() => quoteAdvance({ ...WORKED_EXAMPLE, net_amount: 100000 }, DATES), {
      code: 'INVALID_AMOUNT',
    });
  });

  test('#14 refuses a zero or negative net amount', () => {
    for (const net of ['0.00', '-1.00']) {
      assert.throws(() => quoteAdvance({ net_amount: net, vat_amount: '0.00', gross_amount: net }, DATES), {
        code: 'INVALID_INVOICE',
      });
    }
  });
});

describe('applyLenderDecision', () => {
  const quote = quoteAdvance(WORKED_EXAMPLE, DATES);

  test('full approval with matching figures keeps the offer', () => {
    assert.deepEqual(applyLenderDecision(WORKED_EXAMPLE, quote, FIXTURE.expected.lender_response), quote);
  });

  test('#16 lender approves less: everything recalculated from the approved amount', () => {
    const result = applyLenderDecision(WORKED_EXAMPLE, quote, { decision: 'approved', approved_amount: '70000.00' });
    assert.equal(result.advance_amount, '70000.00');
    assert.equal(result.interest_amount, '1400.00');
    assert.equal(result.vat_wallet_amount, '16000.00');
    assert.equal(result.operating_wallet_amount, '54000.00');
    assert.equal(result.repayment_amount, '71400.00');
  });

  test('refuses an approval above what was requested', () => {
    assert.throws(
      () => applyLenderDecision(WORKED_EXAMPLE, quote, { decision: 'approved', approved_amount: '90000.00' }),
      { code: 'APPROVED_ABOVE_REQUESTED' },
    );
  });

  test("refuses lender figures that don't match ours", () => {
    const response = { ...FIXTURE.expected.lender_response, interest_amount: '2000.00' };
    assert.throws(() => applyLenderDecision(WORKED_EXAMPLE, quote, response), { code: 'LENDER_TERMS_MISMATCH' });
  });

  test('a declined or referred request gives no quote', () => {
    for (const decision of ['declined', 'referred']) {
      assert.throws(() => applyLenderDecision(WORKED_EXAMPLE, quote, { decision }), { code: 'LENDER_NOT_APPROVED' });
    }
  });
});

describe('settle', () => {
  const quote = quoteAdvance(WORKED_EXAMPLE, DATES);

  test('#2 Day 60: buyer pays in full, lender then supplier', () => {
    assert.deepEqual(settle(WORKED_EXAMPLE, quote), FIXTURE.expected.settlement);
  });

  test('the same payment total twice gives the same split, not double', () => {
    assert.deepEqual(settle(WORKED_EXAMPLE, quote, '116000.00'), settle(WORKED_EXAMPLE, quote, '116000.00'));
  });

  test('#6 part payment repays the lender first', () => {
    const result = settle(WORKED_EXAMPLE, quote, '50000.00');
    assert.equal(result.to_lender, '50000.00');
    assert.equal(result.to_supplier, '0.00');
    assert.equal(result.lender_outstanding, '31600.00');
    assert.equal(result.buyer_outstanding, '66000.00');
    assert.equal(result.fully_paid, false);
  });

  test('#7 payment covering the repayment exactly: supplier gets nothing yet', () => {
    const result = settle(WORKED_EXAMPLE, quote, '81600.00');
    assert.equal(result.to_lender, '81600.00');
    assert.equal(result.to_supplier, '0.00');
  });

  test('part payment above the repayment pays the supplier the rest', () => {
    const result = settle(WORKED_EXAMPLE, quote, '100000.00');
    assert.equal(result.to_lender, '81600.00');
    assert.equal(result.to_supplier, '18400.00');
    assert.equal(result.buyer_outstanding, '16000.00');
  });

  test('#8 overpayment is refused: no extra payout', () => {
    assert.throws(() => settle(WORKED_EXAMPLE, quote, '120000.00'), { code: 'OVERPAYMENT' });
  });

  test('refuses a negative payment', () => {
    assert.throws(() => settle(WORKED_EXAMPLE, quote, '-1.00'), { code: 'INVALID_PAYMENT' });
  });
});

describe('applyCreditNotes (#18)', () => {
  const quote = quoteAdvance(WITH_CREDIT_NOTE, DATES);

  test('quote for the credit-note sample invoice', () => {
    assert.equal(quote.advance_amount, '48000.00');
    assert.equal(quote.repayment_amount, '48960.00');
  });

  test('freezes and recalculates after a credit note (mock VSDC sample)', () => {
    assert.deepEqual(applyCreditNotes(WITH_CREDIT_NOTE, quote, [CREDIT_NOTE]), {
      action: 'freeze_and_review',
      credited_net_amount: '10000.00',
      credited_vat_amount: '1600.00',
      adjusted_net_amount: '50000.00',
      adjusted_vat_amount: '8000.00',
      adjusted_gross_amount: '58000.00',
      expected_to_lender: '48960.00',
      expected_to_supplier: '9040.00',
      lender_shortfall: '0.00',
      over_advanced_amount: '8000.00',
      vat_wallet_excess: '1600.00',
    });
  });

  test('a credit note bigger than the repayment leaves a lender shortfall', () => {
    const big = { ...CREDIT_NOTE, net_amount: '20000.00', vat_amount: '3200.00' };
    const result = applyCreditNotes(WITH_CREDIT_NOTE, quote, [CREDIT_NOTE, big]);
    // 69,600 − 34,800 = 34,800 left, repayment is 48,960
    assert.equal(result.adjusted_gross_amount, '34800.00');
    assert.equal(result.expected_to_lender, '34800.00');
    assert.equal(result.expected_to_supplier, '0.00');
    assert.equal(result.lender_shortfall, '14160.00');
  });

  test('no credit notes means no action', () => {
    const result = applyCreditNotes(WITH_CREDIT_NOTE, quote, []);
    assert.equal(result.action, 'none');
    assert.equal(result.adjusted_gross_amount, '69600.00');
    assert.equal(result.over_advanced_amount, '0.00');
  });

  test('refuses a credit note for another invoice', () => {
    assert.throws(
      () => applyCreditNotes(WITH_CREDIT_NOTE, quote, [{ ...CREDIT_NOTE, original_mark_id: 'ZRA-MK-000123' }]),
      { code: 'CREDIT_NOTE_MISMATCH' },
    );
  });

  test('refuses credit notes larger than the invoice', () => {
    const huge = { ...CREDIT_NOTE, net_amount: '60000.01' };
    assert.throws(() => applyCreditNotes(WITH_CREDIT_NOTE, quote, [huge]), {
      code: 'CREDIT_NOTE_EXCEEDS_INVOICE',
    });
  });
});

describe('checkEligibility', () => {
  const ok = { status: 'buyer_confirmed', commitment: 'committed', supplier_compliance: 'compliant', ...DATES };

  test('verified, buyer-committed, compliant, within 90 days: eligible', () => {
    assert.deepEqual(checkEligibility(ok), { eligible: true, reasons: [] });
  });

  const blocked = [
    [{ status: 'submitted' }, ['NOT_VERIFIED']],
    [{ status: 'verification_failed', commitment: 'none' }, ['NOT_VERIFIED', 'NO_PAYMENT_COMMITMENT']],
    [{ status: 'verified', commitment: 'none' }, ['BUYER_NOT_CONFIRMED', 'NO_PAYMENT_COMMITMENT']],
    [{ commitment: 'none' }, ['NO_PAYMENT_COMMITMENT']],
    [{ status: 'financed' }, ['ALREADY_FINANCED']],
    [{ status: 'settled' }, ['ALREADY_FINANCED']],
    [{ status: 'disputed', commitment: 'none' }, ['BUYER_DISPUTED', 'NO_PAYMENT_COMMITMENT']],
    [{ status: 'frozen' }, ['INVOICE_FROZEN']],
    [{ status: 'overdue' }, ['INVOICE_OVERDUE']],
    [{ status: 'made_up' }, ['UNKNOWN_STATUS']],
    [{ supplier_compliance: 'non_compliant' }, ['SUPPLIER_NON_COMPLIANT']],
    [{ due_date: '2027-03-03' }, ['TERM_TOO_LONG']],
    [{ due_date: undefined }, ['INVALID_DATE']],
  ];
  for (const [change, reasons] of blocked) {
    test(`${JSON.stringify(change)} is blocked: ${reasons.join(', ')}`, () => {
      assert.deepEqual(checkEligibility({ ...ok, ...change }), { eligible: false, reasons });
    });
  }
});

describe('reconcile', () => {
  const quote = quoteAdvance(WORKED_EXAMPLE, DATES);

  test('#3 worked example balances end to end, with where the money went', () => {
    assert.deepEqual(reconcile(WORKED_EXAMPLE, quote, settle(WORKED_EXAMPLE, quote)), {
      balanced: true,
      mismatches: [],
      breakdown: FIXTURE.expected.breakdown,
    });
  });

  test('quote alone balances before settlement', () => {
    assert.deepEqual(reconcile(WORKED_EXAMPLE, quote), { balanced: true, mismatches: [] });
  });

  test('#17 flags a tampered supplier payout', () => {
    const settlement = { ...settle(WORKED_EXAMPLE, quote), to_supplier: '35000.00' };
    const result = reconcile(WORKED_EXAMPLE, quote, settlement);
    assert.equal(result.balanced, false);
    assert.deepEqual(
      result.mismatches.map((m) => m.check),
      ['payout_legs_equal_payment', 'everyone_adds_up_to_invoice'],
    );
  });

  test('flags a quote whose wallets do not add up to the advance', () => {
    const result = reconcile(WORKED_EXAMPLE, { ...quote, operating_wallet_amount: '65000.00' });
    assert.deepEqual(result.mismatches, [
      { check: 'operating_plus_vat_equals_advance', expected: '80000.00', actual: '81000.00' },
    ]);
  });
});
