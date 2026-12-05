import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { FINANCING_STATES, isOverdue, nextStates, transition } from '../src/index.js';

describe('financing lifecycle', () => {
  test('happy path from eligible to settled', () => {
    const path = [
      'eligible',
      'requested',
      'pending_lender_decision',
      'approved',
      'advance_disbursed',
      'awaiting_buyer_payment',
      'payment_received',
      'settlement_processing',
      'settled',
    ];
    for (let i = 1; i < path.length; i += 1) {
      assert.equal(transition(path[i - 1], path[i]), path[i]);
    }
  });

  test('referred by the lender, then approved or declined', () => {
    assert.equal(transition('pending_lender_decision', 'referred'), 'referred');
    assert.equal(transition('referred', 'approved'), 'approved');
    assert.equal(transition('referred', 'declined'), 'declined');
  });

  test('approval is not disbursement: approved cannot jump to settled', () => {
    assert.throws(() => transition('approved', 'settled'), { code: 'INVALID_TRANSITION' });
  });

  test('payment received is not settlement: it cannot jump to settled', () => {
    assert.throws(() => transition('payment_received', 'settled'), { code: 'INVALID_TRANSITION' });
  });

  test('settled, declined and failed are final', () => {
    for (const state of ['settled', 'declined', 'failed']) {
      assert.deepEqual(nextStates(state), []);
    }
  });

  test('a failed disbursement ends the request', () => {
    assert.equal(transition('approved', 'failed'), 'failed');
  });

  test('a lender that never answers ends the request as failed', () => {
    assert.equal(transition('pending_lender_decision', 'failed'), 'failed');
    assert.throws(() => transition('referred', 'failed'), { code: 'INVALID_TRANSITION' });
  });

  test('overdue, then the buyer pays late', () => {
    assert.equal(transition('awaiting_buyer_payment', 'overdue'), 'overdue');
    assert.equal(transition('overdue', 'payment_received'), 'payment_received');
  });

  test('every open state can be put on hold', () => {
    for (const state of FINANCING_STATES) {
      const canHold = !['eligible', 'on_hold', 'settled', 'declined', 'failed'].includes(state);
      assert.equal(nextStates(state).includes('on_hold'), canHold, state);
    }
  });

  test('a hold is lifted by going back to the state it came from', () => {
    assert.equal(transition('awaiting_buyer_payment', 'on_hold'), 'on_hold');
    const options = { held_from: 'awaiting_buyer_payment' };
    assert.equal(transition('on_hold', 'awaiting_buyer_payment', options), 'awaiting_buyer_payment');
    assert.throws(() => transition('on_hold', 'settlement_processing', options), { code: 'INVALID_TRANSITION' });
  });

  test('a hold can always go to a person for review', () => {
    assert.equal(transition('on_hold', 'under_review'), 'under_review');
    assert.throws(() => transition('on_hold', 'awaiting_buyer_payment'), { code: 'INVALID_TRANSITION' });
  });

  test('refuses a hold "from" a state that cannot be held', () => {
    assert.throws(() => nextStates('on_hold', { held_from: 'settled' }), { code: 'INVALID_HELD_FROM' });
  });

  test('refuses unknown states', () => {
    assert.throws(() => transition('made_up', 'requested'), { code: 'UNKNOWN_STATE' });
    assert.throws(() => transition('requested', 'made_up'), { code: 'UNKNOWN_STATE' });
  });
});

describe('isOverdue', () => {
  const due = '2027-01-31';

  test('not overdue on the due date', () => {
    assert.equal(isOverdue({ due_date: due, today: '2027-01-31', fully_paid: false }), false);
  });

  test('overdue the day after, if not paid in full', () => {
    assert.equal(isOverdue({ due_date: due, today: '2027-02-01', fully_paid: false }), true);
  });

  test('never overdue once paid in full', () => {
    assert.equal(isOverdue({ due_date: due, today: '2027-03-01', fully_paid: true }), false);
  });

  test('refuses dates that are not ISO dates', () => {
    assert.throws(() => isOverdue({ due_date: '31/01/2027', today: '2027-02-01', fully_paid: false }), {
      code: 'INVALID_DATE',
    });
  });
});
