import { applyCreditNotes } from '../../../rules-engine/src/credit-note.js';
import { toKwacha } from '../../../rules-engine/src/money.js';
import { TRANSITIONS, transition } from '../lib/transitions.js';

// Credit-note check (docs/backend-design.md §5, docs/flows.md "Credit note
// after financing"). Daily: asks the VSDC for credit notes against every
// invoice with money out. For each credit note not seen before, in one
// transaction per invoice:
//   1. record it (credit_note_detected);
//   2. freeze the invoice (financed -> frozen);
//   3. put the open financing on hold (-> on_hold);
//   4. recalculate the exposure (rules-engine applyCreditNotes);
//   5. raise a review flag for the ZRA-Admin.
// Safe to run twice: handled notes are recognised from the audit log, and the
// invoice row is locked while a run works on it. A VSDC outage skips the
// invoice until the next run; it never counts as "no credit notes".

const SYSTEM = { kind: 'system' };
const CAN_HOLD = new Set(TRANSITIONS.financing.on_hold);   // the open financing states

export function createCreditNoteJob({ db, repo, audit, flags, vsdc, log = console.log }) {
  async function handle(inv, notes) {
    return db.withTransaction(async (client) => {
      const locked = await repo.lockInvoice(client, inv.id);
      const seen = await repo.seen(client, inv.mark_id);   // again, under the lock
      const fresh = notes.filter((n) => !seen.has(n.credit_note_id));
      if (fresh.length === 0) return null;

      for (const note of fresh) {
        await audit.write(client, {
          event_type: 'credit_note_detected', mark_id: inv.mark_id, actor: 'system',
          payload: {
            credit_note_id: note.credit_note_id, net_amount: note.net_amount, vat_amount: note.vat_amount,
            reason_code: note.reason_code ?? null, issue_date: note.issue_date ?? null, simulated: true,
          },
        });
      }
      const reason = `Credit note ${fresh.map((n) => n.credit_note_id).join(', ')}`;

      if (locked.status === 'financed') {
        await transition(client, audit, {
          entity: 'invoice', id: inv.id, to: 'frozen', actor: SYSTEM, reason, auditEvent: 'invoice_frozen', markId: inv.mark_id,
        });
      }

      let held = false;
      if (inv.financing_id) {
        const financing = await repo.lockFinancing(client, inv.financing_id);
        if (CAN_HOLD.has(financing.state)) {
          await transition(client, audit, {
            entity: 'financing', id: inv.financing_id, to: 'on_hold', actor: SYSTEM, reason,
            auditEvent: 'financing_on_hold', markId: inv.mark_id,
            fields: { held_from: financing.state },   // 005 also sets this itself; the values agree
          });
          held = true;
        }
      }

      const impact = exposure(inv, notes);
      await flags.raise(client, {
        rule_code: 'CREDIT_NOTE_AFTER_ADVANCE', assigned_role: 'zra_admin',
        mark_id: inv.mark_id, invoice_id: inv.id, financing_id: inv.financing_id ?? null,
        details: { credit_notes: fresh.map((n) => n.credit_note_id), impact, simulated: true },
      });

      return { mark_id: inv.mark_id, credit_notes: fresh.map((n) => n.credit_note_id), invoice_frozen: locked.status === 'financed', financing_on_hold: held, impact };
    });
  }

  return {
    /** One pass over every candidate invoice. Returns what it did, for the log and tests. */
    async run() {
      const summary = { checked: 0, flagged: [], unavailable: [], failed: [] };
      if (!vsdc) {
        log('[job:credit-notes] skipped: VSDC_URL is not set');
        return summary;
      }
      for (const inv of await repo.candidates()) {
        summary.checked += 1;
        const result = await vsdc.getCreditNotes(inv.mark_id);
        if (!result.ok) {
          (result.error.retryable ? summary.unavailable : summary.failed).push({ mark_id: inv.mark_id, code: result.error.code });
          continue;
        }
        if (result.data.length === 0) continue;
        try {
          const done = await handle(inv, result.data);
          if (done) summary.flagged.push(done);
        } catch (err) {
          // One bad invoice must not stop the others; it is tried again tomorrow.
          summary.failed.push({ mark_id: inv.mark_id, code: err.code ?? 'ERROR', message: err.message });
        }
      }
      log(`[job:credit-notes] checked ${summary.checked}, flagged ${summary.flagged.length}, VSDC unavailable ${summary.unavailable.length}, failed ${summary.failed.length}`);
      return summary;
    },
  };
}

/** The rules engine's recalculation, or why it couldn't run (the freeze and flag happen either way). */
function exposure(inv, notes) {
  if (!inv.financing_id) return { calculated: false, reason: 'NO_LIVE_FINANCING' };
  try {
    return {
      calculated: true,
      ...applyCreditNotes(
        {
          mark_id: inv.mark_id,
          net_amount: toKwacha(BigInt(inv.net_ngwee)),
          vat_amount: toKwacha(BigInt(inv.vat_ngwee)),
          gross_amount: toKwacha(BigInt(inv.total_ngwee)),
        },
        {
          advance_amount: toKwacha(BigInt(inv.advance_ngwee)),
          repayment_amount: toKwacha(BigInt(inv.repayment_ngwee)),
          vat_wallet_amount: toKwacha(BigInt(inv.vat_setaside_ngwee)),
          advance_rate: basisPointsToRate(inv.advance_rate_bp),
        },
        notes,
      ),
    };
  } catch (err) {
    return { calculated: false, reason: err.code ?? 'ERROR', message: err.message };
  }
}

// 8000 -> "0.8000": exact, no floating point (003 stores rates in basis points).
function basisPointsToRate(bp) {
  return `${Math.trunc(bp / 10000)}.${String(bp % 10000).padStart(4, '0')}`;
}
