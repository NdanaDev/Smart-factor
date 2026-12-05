import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createLedger, quoteAdvance, recordCollection, settlementStatus, updateLeg } from '../src/index.js';
import { DATES, FIXTURE, WORKED_EXAMPLE } from '../fixtures/samples.js';

const quote = quoteAdvance(WORKED_EXAMPLE, DATES);
const pay = (ledger, provider_ref, amount) => recordCollection(WORKED_EXAMPLE, quote, ledger, { provider_ref, amount });

describe('recordCollection', () => {
  test('full payment creates the two legs from the worked example', () => {
    const { duplicate, new_legs } = pay(createLedger(), 'ZMT-77C0D4', '116000.00');
    assert.equal(duplicate, false);
    assert.deepEqual(
      new_legs.map(({ idempotency_key, leg, amount }) => ({ idempotency_key, leg, amount })),
      FIXTURE.expected.legs,
    );
    assert.ok(new_legs.every((l) => l.state === 'pending' && l.attempts === 1));
  });

  test('the same provider_ref again creates no new payout', () => {
    const first = pay(createLedger(), 'ZMT-77C0D4', '116000.00');
    const again = pay(first.ledger, 'ZMT-77C0D4', '116000.00');
    assert.equal(again.duplicate, true);
    assert.deepEqual(again.new_legs, []);
    assert.equal(again.ledger, first.ledger);
  });

  test('two part payments: lender first, then the difference', () => {
    const first = pay(createLedger(), 'ZMT-A', '50000.00');
    assert.deepEqual(
      first.new_legs.map((l) => [l.leg, l.amount]),
      [['lender_repayment', '50000.00']],
    );
    const second = pay(first.ledger, 'ZMT-B', '66000.00');
    assert.deepEqual(
      second.new_legs.map((l) => [l.leg, l.amount]),
      [
        ['lender_repayment', '31600.00'],
        ['supplier_residual', '34400.00'],
      ],
    );
    assert.equal(second.ledger.collected_amount, '116000.00');
  });

  test('a payment that would exceed the invoice is refused', () => {
    const first = pay(createLedger(), 'ZMT-A', '116000.00');
    assert.throws(() => pay(first.ledger, 'ZMT-B', '0.01'), { code: 'OVERPAYMENT' });
  });

  test('refuses a payment without a provider_ref, or of zero', () => {
    assert.throws(() => pay(createLedger(), '', '100.00'), { code: 'MISSING_REFERENCE' });
    assert.throws(() => pay(createLedger(), 'ZMT-A', '0.00'), { code: 'INVALID_PAYMENT' });
  });
});

describe('payout legs and settlement', () => {
  const LENDER = 'ZMT-77C0D4:lender_repayment';
  const SUPPLIER = 'ZMT-77C0D4:supplier_residual';
  const paid = () => pay(createLedger(), 'ZMT-77C0D4', '116000.00').ledger;

  test('not settled while legs are pending', () => {
    const status = settlementStatus(WORKED_EXAMPLE, quote, paid());
    assert.equal(status.fully_paid, true);
    assert.equal(status.settled, false);
    assert.deepEqual(status.pending_legs, [LENDER, SUPPLIER]);
  });

  test('settled once both legs are completed', () => {
    let ledger = updateLeg(paid(), LENDER, 'completed');
    ledger = updateLeg(ledger, SUPPLIER, 'completed');
    const status = settlementStatus(WORKED_EXAMPLE, quote, ledger);
    assert.equal(status.settled, true);
    assert.equal(status.completed_to_lender, '81600.00');
    assert.equal(status.completed_to_supplier, '34400.00');
  });

  test('a failed leg keeps it unsettled; a retry uses the same key and settles', () => {
    let ledger = updateLeg(paid(), LENDER, 'completed');
    ledger = updateLeg(ledger, SUPPLIER, 'failed');
    let status = settlementStatus(WORKED_EXAMPLE, quote, ledger);
    assert.equal(status.settled, false);
    assert.deepEqual(status.failed_legs, [SUPPLIER]);

    ledger = updateLeg(ledger, SUPPLIER, 'pending');
    const retried = ledger.legs.find((l) => l.idempotency_key === SUPPLIER);
    assert.equal(retried.attempts, 2);
    assert.equal(ledger.legs.length, 2); // no new leg was created

    ledger = updateLeg(ledger, SUPPLIER, 'completed');
    status = settlementStatus(WORKED_EXAMPLE, quote, ledger);
    assert.equal(status.settled, true);
  });

  test('a repeated provider callback changes nothing', () => {
    const ledger = updateLeg(paid(), LENDER, 'completed');
    assert.equal(updateLeg(ledger, LENDER, 'completed'), ledger);
  });

  test('a completed leg cannot fail afterwards', () => {
    const ledger = updateLeg(paid(), LENDER, 'completed');
    assert.throws(() => updateLeg(ledger, LENDER, 'failed'), { code: 'INVALID_LEG_TRANSITION' });
  });

  test('refuses unknown legs and states', () => {
    assert.throws(() => updateLeg(paid(), 'nope', 'completed'), { code: 'LEG_NOT_FOUND' });
    assert.throws(() => updateLeg(paid(), LENDER, 'confirmed'), { code: 'INVALID_LEG_STATE' });
  });

  test('part payment: never settled until the buyer has paid in full', () => {
    const { ledger, new_legs } = pay(createLedger(), 'ZMT-A', '50000.00');
    const done = updateLeg(ledger, new_legs[0].idempotency_key, 'completed');
    assert.equal(settlementStatus(WORKED_EXAMPLE, quote, done).settled, false);
  });
});
