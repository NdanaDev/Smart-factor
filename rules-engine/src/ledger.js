import { RulesError, toKwacha, toNgwee } from './money.js';
import { settle } from './settle.js';

// Settlement ledger: turns buyer payments into the Zamtel escrow into payout
// legs, safely. Pure functions: each takes a ledger and returns a new one.
// Field names match the settlement_legs table (docs/financing-design.md section 4).
//
// Idempotency: every collection carries Zamtel's unique provider_ref. A
// reference seen before is a duplicate and creates no new payout. The database
// enforces the same thing (collections.provider_ref and
// settlement_legs.idempotency_key are UNIQUE), so two callbacks arriving at
// once can't both pass.

const LEGS = { lender_repayment: 'to_lender', supplier_residual: 'to_supplier' };
const LEG_STATES = ['pending', 'completed', 'failed'];
const LEG_MOVES = { pending: ['completed', 'failed'], failed: ['pending'], completed: [] };

export function createLedger() {
  return { collected_amount: '0.00', provider_refs: [], legs: [] };
}

/**
 * Records one buyer payment (Zamtel `collection.received` callback).
 *
 * @param invoice    the verified invoice
 * @param quote      the accepted quote (after the lender's decision)
 * @param ledger     current ledger (createLedger() at first)
 * @param collection { provider_ref, amount }: Zamtel's reference and this payment's amount
 * @returns {{ duplicate: boolean, ledger, new_legs: object[] }}
 *   new_legs are the payouts to send now (empty for a duplicate). Each leg's
 *   idempotency_key is also sent to Zamtel, so a retried payout never moves money twice.
 */
export function recordCollection(invoice, quote, ledger, collection) {
  const ref = collection?.provider_ref;
  if (typeof ref !== 'string' || ref.trim() === '') {
    throw new RulesError('MISSING_REFERENCE', 'Every buyer payment needs the Zamtel provider_ref');
  }
  if (ledger.provider_refs.includes(ref)) {
    return { duplicate: true, ledger, new_legs: [] };
  }
  const amount = toNgwee(collection.amount);
  if (amount <= 0n) throw new RulesError('INVALID_PAYMENT', 'Payment amount must be greater than zero');

  const collected = toNgwee(ledger.collected_amount) + amount;
  const split = settle(invoice, quote, toKwacha(collected)); // throws OVERPAYMENT

  // Pay out only the difference between the cumulative split and what was already instructed.
  const newLegs = [];
  for (const [leg, field] of Object.entries(LEGS)) {
    const owed = toNgwee(split[field]) - sumLegs(ledger.legs.filter((l) => l.leg === leg));
    if (owed > 0n) {
      newLegs.push({
        idempotency_key: `${ref}:${leg}`,
        collection_ref: ref,
        leg,
        amount: toKwacha(owed),
        state: 'pending',
        attempts: 1,
      });
    }
  }

  return {
    duplicate: false,
    new_legs: newLegs,
    ledger: {
      collected_amount: toKwacha(collected),
      provider_refs: [...ledger.provider_refs, ref],
      legs: [...ledger.legs, ...newLegs],
    },
  };
}

/**
 * Updates a payout leg from Zamtel's `payout.completed` / `payout.failed`.
 * A failed leg stays owed: set it back to "pending" to retry with the same
 * idempotency key. Nothing is created or lost. A repeated callback is a no-op.
 */
export function updateLeg(ledger, idempotencyKey, state) {
  if (!LEG_STATES.includes(state)) throw new RulesError('INVALID_LEG_STATE', `Unknown leg state ${state}`);
  const leg = ledger.legs.find((l) => l.idempotency_key === idempotencyKey);
  if (!leg) throw new RulesError('LEG_NOT_FOUND', `No payout leg ${idempotencyKey}`);
  if (leg.state === state) return ledger;
  if (!LEG_MOVES[leg.state].includes(state)) {
    throw new RulesError('INVALID_LEG_TRANSITION', `Payout leg cannot go from ${leg.state} to ${state}`);
  }
  const retry = leg.state === 'failed' && state === 'pending';
  return {
    ...ledger,
    legs: ledger.legs.map((l) =>
      l.idempotency_key === idempotencyKey ? { ...l, state, attempts: l.attempts + (retry ? 1 : 0) } : l,
    ),
  };
}

/**
 * Settled only when the buyer has paid in full AND every payout leg is
 * completed. A failed or pending leg keeps the financing in settlement_processing.
 */
export function settlementStatus(invoice, quote, ledger) {
  const split = settle(invoice, quote, ledger.collected_amount);
  const keys = (state) => ledger.legs.filter((l) => l.state === state).map((l) => l.idempotency_key);
  const completed = (leg) => sumLegs(ledger.legs.filter((l) => l.leg === leg && l.state === 'completed'));
  const failed = keys('failed');
  const pending = keys('pending');
  return {
    settled: split.fully_paid && failed.length === 0 && pending.length === 0,
    fully_paid: split.fully_paid,
    collected_amount: ledger.collected_amount,
    completed_to_lender: toKwacha(completed('lender_repayment')),
    completed_to_supplier: toKwacha(completed('supplier_residual')),
    pending_legs: pending,
    failed_legs: failed,
  };
}

const sumLegs = (legs) => legs.reduce((total, l) => total + toNgwee(l.amount), 0n);
