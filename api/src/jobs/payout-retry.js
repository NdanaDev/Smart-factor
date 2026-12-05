import { toKwacha } from '../../../rules-engine/src/index.js';
import { ESCROW_ACCOUNT } from '../clients/zamtel.js';
import { transition } from '../lib/transitions.js';

// Payout retry (docs/backend-design.md §5; financing-design §7: "a failed
// payout leg stays failed and is retried with the same idempotency key").
// Every few minutes:
//   * a failed settlement leg goes back to pending (one more attempt) and is
//     sent to Zamtel again with its original key, so money never moves twice;
//     Zamtel's callback completes or fails it as usual;
//   * an approved financing whose Day 1 payout failed is sent again
//     (financing.disburse uses the same keys).
// After `maxAttempts` the job stops and flags the Zamtel-Admin. A leg into a
// held wallet (a payout wallet changed before settlement) is left for the
// Zamtel-Admin's release.

const SYSTEM = { kind: 'system' };

export function createPayoutRetryJob({ db, repo, audit, flags, financing, zamtel, maxAttempts = 5, log = console.log }) {
  async function flagOnce(ruleCode, item, details) {
    await db.withTransaction(async (client) => {
      const open = await client.query(
        "SELECT 1 FROM flags WHERE rule_code = $1 AND invoice_id = $2 AND status = 'open'", [ruleCode, item.invoice_id]);
      if (open.rowCount) return;
      await flags.raise(client, {
        rule_code: ruleCode, assigned_role: 'zamtel_admin', mark_id: item.mark_id, invoice_id: item.invoice_id,
        financing_id: item.financing_id ?? item.id, details: { ...details, max_attempts: maxAttempts, simulated: true },
      });
    });
  }

  async function retryLeg(leg) {
    const sent = await db.withTransaction(async (client) => {
      const locked = await repo.lockLeg(client, leg.id);
      if (locked.state !== 'failed') return false;
      await transition(client, audit, {
        entity: 'settlement_leg', id: leg.id, to: 'pending', actor: SYSTEM, markId: leg.mark_id,
        auditEvent: 'settlement_leg_retried', reason: `Automatic retry ${locked.attempts + 1} of ${maxAttempts}`,
        fields: { attempts: locked.attempts + 1 },
      });
      return true;
    });
    if (!sent) return false;
    const res = await zamtel.payout({
      idempotency_key: leg.idempotency_key, source_account: ESCROW_ACCOUNT, destination_wallet: leg.destination_ref,
      amount: toKwacha(BigInt(leg.amount_ngwee)), purpose: leg.leg,
    });
    if (!res.ok) {
      // Zamtel didn't take it: the attempt counts, and the leg is failed again for the next run.
      await db.withTransaction(async (client) => {
        const locked = await repo.lockLeg(client, leg.id);
        if (locked.state !== 'pending') return;
        await transition(client, audit, {
          entity: 'settlement_leg', id: leg.id, to: 'failed', actor: SYSTEM, markId: leg.mark_id,
          auditEvent: 'settlement_leg_failed', reason: `Zamtel did not accept the retry: ${res.error.code}`,
        });
      });
    }
    return true;
  }

  return {
    async run() {
      const summary = { retried: [], gave_up: [], held: [], day_one: [] };
      for (const leg of await repo.failedLegs()) {
        try {
          if (leg.destination_status !== 'active') {
            summary.held.push(leg.mark_id);
          } else if (leg.attempts >= maxAttempts) {
            await flagOnce('PAYOUT_FAILED', leg, { leg: leg.leg, amount: toKwacha(BigInt(leg.amount_ngwee)), attempts: leg.attempts });
            summary.gave_up.push(leg.mark_id);
          } else if (await retryLeg(leg)) {
            summary.retried.push({ mark_id: leg.mark_id, leg: leg.leg });
          }
        } catch (err) {
          log(`[job:payout-retry] ${leg.mark_id} ${leg.leg}: ${err.message}`);
        }
      }
      for (const f of await repo.approvedNotDisbursed()) {
        try {
          if (f.failures >= maxAttempts) {
            await flagOnce('DAY_ONE_PAYOUT_FAILED', f, { failures: f.failures });
            summary.gave_up.push(f.mark_id);
            continue;
          }
          // Payouts still on their way come back unchanged: Zamtel never moves money twice for one key.
          await financing.disburse(f.id);
          summary.day_one.push(f.mark_id);
        } catch (err) {
          log(`[job:payout-retry] ${f.mark_id} Day 1: ${err.message}`);
        }
      }
      return summary;
    },
  };
}
