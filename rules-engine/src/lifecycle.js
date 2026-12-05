import { RulesError } from './money.js';
import { isoDay } from './dates.js';

// Financing lifecycle: the one list of states every module uses, so nobody
// invents their own (docs/flows.md "Financing states", docs/financing-design.md
// section 5). Approval is not disbursement, and receiving the buyer's payment
// is not the same as completing the split settlement.

export const FINANCING_STATES = Object.freeze([
  'eligible', // invoice verified, buyer committed, supplier compliant
  'requested', // supplier accepted the offer
  'pending_lender_decision', // sent to the (mock) licensed lender
  'referred', // the lender is reviewing by hand; the supplier sees "Under review"
  'approved', // lender approved; money not moved yet
  'advance_disbursed', // operating + VAT wallet allocations recorded
  'awaiting_buyer_payment', // outstanding until collection
  'payment_received', // buyer payment recorded in the Zamtel escrow
  'settlement_processing', // lender and supplier payout legs in progress
  'settled', // every leg completed and reconciliation passes
  // exceptions
  'declined', // the lender said no
  'failed', // the lender never answered, or disbursement through Zamtel failed
  'overdue', // due date passed without full payment
  'on_hold', // frozen: credit note after financing, or payout wallet changed
  'under_review', // a ZRA-Admin or Zamtel-Admin is deciding
]);

const TERMINAL = ['settled', 'declined', 'failed'];
const OPEN = FINANCING_STATES.filter((s) => !TERMINAL.includes(s) && !['eligible', 'on_hold'].includes(s));

// Where each state may go next. Anything else is refused.
// Every open state may also go to on_hold (added below).
const TRANSITIONS = {
  eligible: ['requested'],
  requested: ['pending_lender_decision'],
  // failed: the lender never answers (flows.md flow 5; api/src/lib/transitions.js).
  pending_lender_decision: ['approved', 'declined', 'referred', 'failed'],
  referred: ['approved', 'declined'],
  approved: ['advance_disbursed', 'failed'],
  advance_disbursed: ['awaiting_buyer_payment'],
  awaiting_buyer_payment: ['payment_received', 'overdue'],
  payment_received: ['settlement_processing'],
  // A failed payout leg keeps the financing here until it is retried and completed.
  settlement_processing: ['settled'],
  overdue: ['payment_received', 'under_review'],
  // on_hold goes back to the state it came from, or to a person for review.
  on_hold: ['under_review'],
  under_review: ['awaiting_buyer_payment', 'settlement_processing', 'overdue'],
  settled: [],
  declined: [],
  failed: [],
};
for (const state of OPEN) TRANSITIONS[state].push('on_hold');
Object.freeze(TRANSITIONS);

/**
 * States reachable from `state`. For on_hold, pass { held_from } (the state it
 * was held from) to lift the hold by going back there; without it, on_hold can
 * only go to under_review.
 */
export function nextStates(state, { held_from } = {}) {
  if (!(state in TRANSITIONS)) throw new RulesError('UNKNOWN_STATE', `Unknown financing state ${state}`);
  if (state !== 'on_hold' || held_from === undefined) return [...TRANSITIONS[state]];
  if (!OPEN.includes(held_from)) {
    throw new RulesError('INVALID_HELD_FROM', `${held_from} is not an open state a financing can be held from`);
  }
  return [held_from, ...TRANSITIONS.on_hold];
}

/** Returns `to` if the move is allowed, otherwise throws INVALID_TRANSITION. */
export function transition(from, to, options) {
  if (!(to in TRANSITIONS)) throw new RulesError('UNKNOWN_STATE', `Unknown financing state ${to}`);
  if (!nextStates(from, options).includes(to)) {
    throw new RulesError('INVALID_TRANSITION', `A financing cannot move from ${from} to ${to}`);
  }
  return to;
}

/**
 * Overdue when the due date has passed and the buyer has not paid in full.
 * Prototype rule: mark overdue, notify the supplier, flag it for the
 * Zamtel-Admin and block further financing. No automatic supplier debit or
 * penalty: recourse is the lender's decision (DEC-03).
 *
 * @param {{ due_date: string, today: string, fully_paid: boolean }} args ISO dates (YYYY-MM-DD)
 */
export function isOverdue({ due_date, today, fully_paid }) {
  return !fully_paid && isoDay(today, 'today') > isoDay(due_date, 'due_date');
}
