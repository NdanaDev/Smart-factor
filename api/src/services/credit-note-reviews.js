import { RulesError, toKwacha, toNgwee } from '../../../rules-engine/src/index.js';
import { transition } from '../lib/transitions.js';
import { ApiError } from '../middleware/errors.js';

// The ZRA-Admin's review after a credit note on a financed invoice
// (docs/flows.md "Credit note after financing", steps 4-6). The daily check has
// frozen the invoice, put the financing on hold and flagged it. The ZRA-Admin
// decides, and the decision unfreezes the invoice either way:
//
//   continue  the credit note doesn't change what the buyer pays (e.g. it was
//             settled outside Smart-Factor): settlement goes on as invoiced.
//   adjust    the buyer now pays the reduced amount the rules engine works out
//             (applyCreditNotes); settlement uses it, the financing partner is
//             still repaid first (009_credit_note_adjustments).
//
// Money already paid out is never reversed automatically. If the buyer paid
// while the invoice was frozen, that money waits in escrow and settles now.

const kw = (ngwee) => toKwacha(BigInt(ngwee));

export function createCreditNoteReviewService({ db, repo, audit, financing, financingRepo }) {
  async function impactFor(runner, financingId, markId) {
    const f = await financingRepo.financing(runner, financingId);
    const notes = await repo.creditNotes(runner, markId);
    try {
      return { f, notes, impact: notes.length ? financing.creditNoteImpact(f, notes) : null };
    } catch (err) {
      if (err instanceof RulesError) return { f, notes, impact: null, error: err.code };
      throw err;
    }
  }

  return {
    /** GET /admin/zra/credit-note-reviews: frozen invoices waiting for a decision. */
    async list() {
      const rows = await repo.frozen();
      const items = [];
      for (const r of rows) {
        const { notes, impact } = r.financing_id ? await impactFor(db, r.financing_id, r.mark_id) : { notes: [], impact: null };
        items.push({
          mark_id: r.mark_id, number: r.number, invoice_total: kw(r.total_ngwee), frozen_at: r.frozen_at,
          supplier: { tpin: r.supplier_tpin, name: r.supplier_name }, buyer: { tpin: r.buyer_tpin, name: r.buyer_name },
          financing: r.financing_id ? { id: r.financing_id, state: r.financing_state, held_from: r.held_from } : null,
          paid_into_escrow: kw(r.collected_ngwee),
          credit_notes: notes,
          impact,
          options: {
            continue: 'Settle as invoiced: the buyer pays the full invoice.',
            adjust: impact ? `The buyer pays K${impact.adjusted_gross_amount}; the financing partner is still repaid first.` : null,
          },
        });
      }
      return { items, simulated: true };
    },

    /** POST /admin/zra/credit-note-reviews/{mark_id}: { outcome: continue | adjust, reason } */
    async decide(user, markId, { outcome, reason }, requestId) {
      const actor = { userId: user.id, kind: 'user' };
      const { legs, financingId, payable } = await db.withTransaction(async (client) => {
        const inv = await repo.lockInvoice(client, markId);
        if (!inv) throw new ApiError(404, 'INVOICE_NOT_FOUND', `No registered invoice ${markId}`);
        if (inv.status !== 'frozen') throw new ApiError(409, 'NOT_FROZEN', `This invoice is ${inv.status}, not frozen`);
        if (!inv.financing_id) throw new ApiError(409, 'NO_FINANCING', 'This invoice has no live financing to resume');

        const { f, notes, impact, error } = await impactFor(client, inv.financing_id, markId);
        if (!notes.length) throw new ApiError(409, 'NO_CREDIT_NOTES', 'No credit notes are recorded for this invoice');
        let payableNgwee = BigInt(f.total_ngwee);
        if (outcome === 'adjust') {
          if (!impact) throw new ApiError(422, error ?? 'CANNOT_ADJUST', 'The rules engine could not work out the adjusted amount');
          payableNgwee = toNgwee(impact.adjusted_gross_amount);
          if (BigInt(f.collected_ngwee) > payableNgwee) {
            throw new ApiError(409, 'PAID_MORE_THAN_ADJUSTED',
              `The buyer has already paid ${kw(f.collected_ngwee)}, more than the adjusted ${impact.adjusted_gross_amount}. Continue as invoiced and settle the difference outside`);
          }
          await repo.insertAdjustment(client, {
            financingId: f.id, net: toNgwee(impact.adjusted_net_amount).toString(), vat: toNgwee(impact.adjusted_vat_amount).toString(),
            gross: payableNgwee.toString(), creditNotes: notes.map((n) => n.credit_note_id), reason, userId: user.id,
          });
        }

        await transition(client, audit, {
          entity: 'invoice', id: inv.id, to: 'financed', actor, markId, requestId, reason, auditEvent: 'invoice_unfrozen',
        });
        const legsToSend = f.state === 'on_hold'
          ? await financing.resumeFromHold(client, f.id, { actor, reason, requestId })
          : [];

        const label = outcome === 'adjust' ? `Adjusted: the buyer pays K${toKwacha(payableNgwee)}` : 'Continue as invoiced';
        for (const flag of await repo.openFlags(client, inv.id)) {
          await repo.resolveFlag(client, flag.id, { outcome: label, notes: reason, resolvedBy: user.id });
          await audit.write(client, {
            event_type: 'flag_resolved', mark_id: markId, actor: user.id, request_id: requestId,
            payload: { flag_id: flag.id, rule_code: 'CREDIT_NOTE_AFTER_ADVANCE', outcome: label },
          });
        }
        await audit.write(client, {
          event_type: 'credit_note_review_decided', mark_id: markId, actor: user.id, request_id: requestId,
          payload: {
            financing_id: f.id, outcome, reason, credit_notes: notes.map((n) => n.credit_note_id),
            invoice_total: kw(f.total_ngwee), payable: toKwacha(payableNgwee), impact,
          },
        });
        return { legs: legsToSend, financingId: f.id, payable: payableNgwee };
      });

      // After commit (rule 4): money that waited in escrow goes out; Zamtel's callbacks settle it.
      await financing.sendLegs(legs);
      return {
        mark_id: markId, outcome, payable: toKwacha(payable),
        payouts_sent: legs.filter((l) => !l.held).map((l) => ({ leg: l.leg, amount: l.amount })),
        financing: await financing.get(user, financingId),
      };
    },
  };
}
