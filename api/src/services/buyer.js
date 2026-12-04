import { DECISIONS, EVENTS, canFollow, needsReason } from '../../../buyer-verification/src/buyer-decisions.js';
import { normalizeMarkId } from '../../../buyer-verification/src/mark-id.js';
import { toKwacha } from '../../../rules-engine/src/money.js';
import { ApiError } from '../middleware/errors.js';
import { transition } from '../lib/transitions.js';

// Slice 3: the buyer reviews an invoice, confirms or disputes it, and commits
// to pay (docs/backend-design.md §3.3 and §4, "recordBuyerDecision").
// The decision rules come from buyer-verification/buyer-decisions.js.
//
// How decisions move the invoice (financing-design §5):
//   confirmed / clarification_requested -> stays verified (recorded and audited)
//   disputed                            -> verified -> disputed
//   commitment (after confirmed)        -> verified -> buyer_confirmed, ready for financing
// Who acted and when always come from the token, never the body (rule 1).

const DECIDABLE = [DECISIONS.CONFIRMED, DECISIONS.DISPUTED, DECISIONS.CLARIFICATION_REQUESTED];

export function createBuyerService({ db, repo, audit, invoices }) {
  /** Locks the invoice and checks that the caller is its buyer (FR-B-003). */
  async function lockAsBuyer(client, user, markId) {
    const inv = await repo.lockRegistered(client, markId);
    if (!inv) throw new ApiError(404, 'INVOICE_NOT_FOUND', `No verified invoice ${markId}`);
    const business = user.businessId && (await repo.business(user.businessId));
    if (!business || business.tpin !== inv.buyer_tpin) {
      throw new ApiError(403, 'NOT_INVOICE_BUYER', 'Only the buyer named on this invoice can do this');
    }
    return inv;
  }

  return {
    /** POST /invoices/{mark_id}/decision (buyer). */
    async decide(user, rawMarkId, { decision, reason, delivery_confirmed }, requestId) {
      const markId = normalizeMarkId(rawMarkId);
      if (!DECIDABLE.includes(decision)) {
        throw new ApiError(400, 'INVALID_DECISION', `decision must be one of ${DECIDABLE.join(', ')}`);
      }
      const why = typeof reason === 'string' ? reason.trim() : '';
      if (needsReason(decision) && !why) throw new ApiError(400, 'REASON_REQUIRED', 'Give a reason, so the supplier knows what to fix');
      if (decision === DECISIONS.CONFIRMED && delivery_confirmed !== true) {
        throw new ApiError(400, 'DELIVERY_NOT_CONFIRMED', 'Confirm that the goods or services were delivered');
      }

      await db.withTransaction(async (client) => {
        const inv = await lockAsBuyer(client, user, markId);
        if (await repo.hasCommitment(client, inv.id)) {
          throw new ApiError(409, 'ALREADY_COMMITTED', 'You have already committed to pay this invoice');
        }
        const current = (await repo.latestDecisionRow(client, inv.id))?.decision ?? DECISIONS.PENDING;
        if (inv.status !== 'verified' || !canFollow(current, decision)) {
          throw new ApiError(409, 'DECISION_NOT_ALLOWED', `This invoice is ${current === DECISIONS.PENDING ? inv.status : current}: it can't be ${decision} now`,
            { current_decision: current, status: inv.status });
        }

        const verificationId = await repo.verifiedRecordId(client, inv.id);
        await repo.insertDecision(client, { invoiceId: inv.id, verificationId, decision, reason: why || null, userId: user.id });

        if (decision === DECISIONS.DISPUTED) {
          await transition(client, audit, {
            entity: 'invoice', id: inv.id, to: 'disputed', actor: { userId: user.id, kind: 'user' },
            reason: why, auditEvent: EVENTS[decision], markId, requestId,
          });
        } else {
          await audit.write(client, {
            event_type: EVENTS[decision], mark_id: markId, actor: user.id, request_id: requestId,
            payload: { invoice_id: inv.id, decision, reason: why || null, delivery_confirmed: decision === DECISIONS.CONFIRMED },
          });
        }
      });
      return invoices.get(user, markId);
    },

    /** POST /invoices/{mark_id}/commitment (buyer): pay the ZRA total by the due date (FR-D-005). */
    async commit(user, rawMarkId, { due_date }, requestId) {
      const markId = normalizeMarkId(rawMarkId);

      await db.withTransaction(async (client) => {
        const inv = await lockAsBuyer(client, user, markId);
        if (await repo.hasCommitment(client, inv.id)) {
          throw new ApiError(409, 'ALREADY_COMMITTED', 'You have already committed to pay this invoice');
        }
        const latest = await repo.latestDecisionRow(client, inv.id);
        if (inv.status !== 'verified' || latest?.decision !== DECISIONS.CONFIRMED) {
          throw new ApiError(422, 'NOT_CONFIRMED', 'Confirm the invoice and delivery before committing to pay',
            { current_decision: latest?.decision ?? DECISIONS.PENDING, status: inv.status });
        }

        const due = due_date ?? inv.due_date;   // defaults to the ZRA due date
        if (due < inv.today || due < inv.issue_date) {
          throw new ApiError(400, 'INVALID_DUE_DATE', 'The due date cannot be in the past or before the invoice date');
        }

        await repo.insertCommitment(client, {
          invoiceId: inv.id, decisionId: latest.id, verificationId: await repo.verifiedRecordId(client, inv.id),
          totalNgwee: inv.total_ngwee, dueDate: due, userId: user.id,   // always the ZRA total, never typed in
        });
        await transition(client, audit, {
          entity: 'invoice', id: inv.id, to: 'buyer_confirmed', actor: { userId: user.id, kind: 'user' },
          reason: `Committed to pay by ${due}`, auditEvent: EVENTS.COMMITTED, markId, requestId,
        });
      });
      return invoices.get(user, markId);
    },

    /** GET /buyer/payments-due: committed, unsettled invoices, soonest first. */
    async paymentsDue(user) {
      const rows = await repo.paymentsDue(user.businessId);
      return {
        items: rows.map((r) => ({
          mark_id: r.mark_id,
          invoice_number: r.invoice_number,
          supplier: { tpin: r.supplier_tpin, name: r.supplier_name },
          amount: toKwacha(BigInt(r.committed_ngwee)),
          due_date: r.due_date,
          days_left: r.days_left,
          overdue: r.days_left < 0 || r.status === 'overdue',
          status: r.status,
        })),
      };
    },

    /**
     * For Module 3 (Ephraim's quote): may this invoice be financed, as far as Module 2 is concerned?
     * Verified, confirmed by the buyer and committed (FR-D-007). Credit notes, compliance and
     * fraud holds are checked by their own modules.
     * @returns {Promise<{ allowed: boolean, reason: null | 'INVOICE_NOT_VERIFIED' | 'NOT_CONFIRMED' | 'NOT_COMMITTED' | 'INVOICE_FINANCED' | ... }>}
     */
    async canFinance(rawMarkId) {
      const facts = await repo.financeFacts(normalizeMarkId(rawMarkId));
      if (!facts) return { allowed: false, reason: 'INVOICE_NOT_VERIFIED' };
      if (facts.decision !== DECISIONS.CONFIRMED) return { allowed: false, reason: 'NOT_CONFIRMED' };
      if (!facts.committed) return { allowed: false, reason: 'NOT_COMMITTED' };
      // Committed but already financed, frozen, overdue or settled.
      if (facts.status !== 'buyer_confirmed') return { allowed: false, reason: `INVOICE_${facts.status.toUpperCase()}` };
      return { allowed: true, reason: null };
    },
  };
}
