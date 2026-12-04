import { toKwacha } from '../../../rules-engine/src/index.js';
import { transition } from '../lib/transitions.js';

// Overdue check (docs/backend-design.md §5). Daily: a financed invoice whose
// buyer hasn't paid by the committed due date becomes overdue (the financing
// and, if financed, the invoice), and the Zamtel-Admin gets a flag to follow
// up. A late payment still settles (overdue -> payment_received). Once per
// invoice: the next run finds nothing left in awaiting_buyer_payment.

const SYSTEM = { kind: 'system' };

export function createOverdueJob({ db, repo, audit, flags, log = console.log }) {
  return {
    /** @param asOf  'YYYY-MM-DD' to run as of another day (demos, tests); default today. */
    async run({ asOf = null } = {}) {
      const summary = { overdue: [], failed: [] };
      for (const f of await repo.pastDue(asOf)) {
        try {
          await db.withTransaction(async (client) => {
            const reason = `Due ${f.due_date}; the buyer has not paid`;
            await transition(client, audit, {
              entity: 'financing', id: f.id, to: 'overdue', actor: SYSTEM, markId: f.mark_id, auditEvent: 'financing_overdue', reason,
            });
            if (f.invoice_status === 'financed') {
              await transition(client, audit, {
                entity: 'invoice', id: f.invoice_id, to: 'overdue', actor: SYSTEM, markId: f.mark_id, auditEvent: 'invoice_overdue', reason,
              });
            }
            await flags.raise(client, {
              rule_code: 'BUYER_PAYMENT_OVERDUE', assigned_role: 'zamtel_admin', mark_id: f.mark_id,
              invoice_id: f.invoice_id, financing_id: f.id,
              details: {
                due_date: f.due_date, buyer_tpin: f.buyer_tpin,
                owed: toKwacha(BigInt(f.total_ngwee) - BigInt(f.collected_ngwee)), simulated: true,
              },
            });
          });
          summary.overdue.push(f.mark_id);
        } catch (err) {
          // e.g. it was paid or put on hold a moment ago: the next run looks again.
          log(`[job:overdue] ${f.mark_id}: ${err.message}`);
          summary.failed.push(f.mark_id);
        }
      }
      return summary;
    },
  };
}
