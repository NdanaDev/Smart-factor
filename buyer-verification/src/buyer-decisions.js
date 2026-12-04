// Buyer review, decision and payment commitment (FR-D-002 to FR-D-005, FR-D-007).
//
// Only the buyer named on the verified invoice can act (FR-B-003, via checkBuyerTpin). Every decision and
// commitment is a frozen record kept per Mark ID, with who made it, when and why (FR-D-004).
// Calls return { ok: true, record } or { ok: false, error: { code, message } }, like the VSDC client.
import { randomUUID } from 'node:crypto';
import { checkBuyerTpin } from './buyer-check.js';
import { normalizeMarkId } from './mark-id.js';

// Status values agreed in issue #5 (point 7) and docs/api-contract.md ("Buyer decision and commitment").
export const DECISIONS = Object.freeze({
  PENDING: 'pending',
  CONFIRMED: 'confirmed', // invoice accepted and delivery confirmed
  DISPUTED: 'disputed',
  CLARIFICATION_REQUESTED: 'clarification_requested',
});

export const COMMITMENT = Object.freeze({ NONE: 'none', COMMITTED: 'committed' });

// Which decision can follow which. A dispute is final here; reopening it is an admin review (FR-H-006).
// A confirmation can still become a dispute until the buyer commits to pay.
const NEXT = Object.freeze({
  [DECISIONS.PENDING]: [DECISIONS.CONFIRMED, DECISIONS.DISPUTED, DECISIONS.CLARIFICATION_REQUESTED],
  [DECISIONS.CLARIFICATION_REQUESTED]: [DECISIONS.CONFIRMED, DECISIONS.DISPUTED, DECISIONS.CLARIFICATION_REQUESTED],
  [DECISIONS.CONFIRMED]: [DECISIONS.DISPUTED],
  [DECISIONS.DISPUTED]: [],
});

const NEEDS_REASON = new Set([DECISIONS.DISPUTED, DECISIONS.CLARIFICATION_REQUESTED]);

// The same rules for callers with their own store (the API keeps decisions in PostgreSQL).
export const canFollow = (current, decision) => (NEXT[current] ?? []).includes(decision);
export const needsReason = (decision) => NEEDS_REASON.has(decision);

// Event names for the audit log (module 4) and notifications. Only buyer_confirmed is in docs/api-contract.md;
// the others are proposals until the event list is agreed.
export const EVENTS = Object.freeze({
  [DECISIONS.CONFIRMED]: 'buyer_confirmed',
  [DECISIONS.DISPUTED]: 'buyer_disputed',
  [DECISIONS.CLARIFICATION_REQUESTED]: 'buyer_clarification_requested',
  COMMITTED: 'buyer_committed',
});

export function createBuyerDecisions({ verifications, onEvent = () => {} }) {
  const decisions = new Map(); // Mark ID -> decision records, oldest first
  const commitments = new Map(); // Mark ID -> commitment record (at most one)

  const latestDecision = (markId) => decisions.get(markId)?.at(-1) ?? null;

  function emit(eventType, record) {
    // A failing listener must not undo a decision that is already recorded.
    try {
      onEvent({ event_type: eventType, mark_id: record.mark_id, actor: record.user_id, payload: record, created_at: record.created_at });
    } catch { /* the caller's listener is responsible for its own errors */ }
  }

  return {
    // FR-D-003, FR-D-004: confirm, dispute or ask for clarification.
    decide({ markId, account, decision, reason = null, deliveryConfirmed = false, now = new Date(), id = randomUUID() }) {
      markId = normalizeMarkId(markId);
      const buyer = checkBuyerTpin({ markId, account, store: verifications });
      if (!buyer.passed) return fail(buyer.code, buyer.message);

      if (!NEXT[DECISIONS.PENDING].includes(decision)) return fail('INVALID_DECISION', `Unknown decision ${JSON.stringify(decision)}`);
      const current = latestDecision(markId)?.decision ?? DECISIONS.PENDING;
      if (commitments.has(markId)) return fail('ALREADY_COMMITTED', 'The buyer has already committed to pay this invoice');
      if (!NEXT[current].includes(decision)) return fail('DECISION_NOT_ALLOWED', `Cannot change a ${current} invoice to ${decision}`);

      const why = typeof reason === 'string' ? reason.trim() : '';
      if (NEEDS_REASON.has(decision) && !why) return fail('REASON_REQUIRED', 'Give a reason');
      if (decision === DECISIONS.CONFIRMED && deliveryConfirmed !== true) {
        return fail('DELIVERY_NOT_CONFIRMED', 'Confirm that the goods or services were delivered');
      }

      const record = deepFreeze({
        decision_id: id,
        mark_id: markId,
        decision,
        reason: why || null,
        delivery_confirmed: decision === DECISIONS.CONFIRMED,
        user_id: account.user_id,
        business_tpin: buyer.source.account_tpin,
        verification_id: buyer.source.verification_id,
        created_at: now.toISOString(),
      });
      decisions.set(markId, [...(decisions.get(markId) ?? []), record]);
      emit(EVENTS[decision], record);
      return { ok: true, record };
    },

    // FR-D-005: record the buyer's commitment to pay the ZRA total by the agreed due date.
    // The due date defaults to the one on the ZRA invoice.
    commit({ markId, account, dueDate, terms = null, now = new Date(), id = randomUUID() }) {
      markId = normalizeMarkId(markId);
      const buyer = checkBuyerTpin({ markId, account, store: verifications });
      if (!buyer.passed) return fail(buyer.code, buyer.message);

      if (commitments.has(markId)) return fail('ALREADY_COMMITTED', 'The buyer has already committed to pay this invoice');
      const decision = latestDecision(markId);
      if (decision?.decision !== DECISIONS.CONFIRMED) return fail('NOT_CONFIRMED', 'Confirm the invoice and delivery before committing to pay');

      const { invoice } = verifications.verifiedRecord(markId);
      const due = dueDate ?? invoice.due_date;
      const today = now.toISOString().slice(0, 10);
      if (!isIsoDate(due)) return fail('INVALID_DUE_DATE', 'Enter the due date as YYYY-MM-DD');
      if (due < today || due < invoice.issue_date) return fail('INVALID_DUE_DATE', 'The due date cannot be in the past or before the invoice date');

      const record = deepFreeze({
        commitment_id: id,
        mark_id: markId,
        status: COMMITMENT.COMMITTED,
        amount: invoice.gross_amount, // always the ZRA total, never typed in
        due_date: due,
        terms: typeof terms === 'string' && terms.trim() ? terms.trim() : null,
        user_id: account.user_id,
        business_tpin: buyer.source.account_tpin,
        decision_id: decision.decision_id,
        verification_id: buyer.source.verification_id,
        // FR-D-006 (signed, verifiable commitment) is a should-have and simulated; not implemented yet.
        signed: false,
        created_at: now.toISOString(),
      });
      commitments.set(markId, record);
      emit(EVENTS.COMMITTED, record);
      return { ok: true, record };
    },

    // Current state for screens and other modules.
    status(markId) {
      markId = normalizeMarkId(markId);
      const commitment = commitments.get(markId) ?? null;
      return {
        mark_id: markId,
        decision: latestDecision(markId)?.decision ?? DECISIONS.PENDING,
        commitment: commitment ? COMMITMENT.COMMITTED : COMMITMENT.NONE,
        commitment_record: commitment,
      };
    },

    // Every decision and the commitment, oldest first (FR-D-004).
    history(markId) {
      markId = normalizeMarkId(markId);
      const commitment = commitments.get(markId);
      return [...(decisions.get(markId) ?? []), ...(commitment ? [commitment] : [])];
    },

    // FR-D-007: financing (module 3) may only start on a verified invoice that the buyer confirmed and committed to pay.
    // Other holds, such as credit notes or fraud flags, are checked by their own modules.
    canFinance(markId) {
      markId = normalizeMarkId(markId);
      if (!verifications.verifiedRecord(markId)) return { allowed: false, reason: 'INVOICE_NOT_VERIFIED' };
      if (latestDecision(markId)?.decision !== DECISIONS.CONFIRMED) return { allowed: false, reason: 'NOT_CONFIRMED' };
      if (!commitments.has(markId)) return { allowed: false, reason: 'NOT_COMMITTED' };
      return { allowed: true, reason: null };
    },
  };
}

function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const fail = (code, message) => ({ ok: false, error: { code, message } });

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
