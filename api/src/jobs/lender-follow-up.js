import { transition } from '../lib/transitions.js';

// Lender follow-up (docs/backend-design.md §5; flows.md flow 5). Every few
// minutes, for each request still waiting on the licensed lender:
//   * no answer yet (pending_lender_decision): ask again with the same
//     request_id (the lender is idempotent on it). Still no answer after
//     `timeoutMinutes`: the request ends as failed, never approved.
//   * referred: poll the lender's decision and record it once it is made.
// The lender decides; this job only fetches and records its answer (TD-04).

const SYSTEM = { kind: 'system' };

export function createLenderFollowUpJob({ db, repo, audit, financing, lender, timeoutMinutes = 10, log = console.log }) {
  async function giveUp(f) {
    return db.withTransaction(async (client) => {
      const locked = await repo.lockFinancing(client, f.id);
      if (locked.state !== 'pending_lender_decision') return false;   // answered meanwhile
      await transition(client, audit, {
        entity: 'financing', id: f.id, to: 'failed', actor: SYSTEM, markId: f.mark_id, auditEvent: 'financing_failed',
        reason: `The financing partner did not answer within ${timeoutMinutes} minutes`,
      });
      return true;
    });
  }

  return {
    async run() {
      const summary = { checked: 0, decided: [], failed: [], waiting: [] };
      for (const f of await repo.waitingOnLender()) {
        summary.checked += 1;
        try {
          let state = null;
          if (f.state === 'referred') {
            if (!f.lender_advance_id) continue;
            const res = await lender.getAdvance(f.lender_advance_id);
            if (res.ok) state = await financing.applyLenderAnswer(f.id, res.data);
          } else {
            state = await financing.askLender(f.id);
            if (!state && Number(f.waiting_seconds) >= timeoutMinutes * 60 && (await giveUp(f))) {
              summary.failed.push(f.mark_id);
              continue;
            }
          }
          if (state && state !== f.state) summary.decided.push({ mark_id: f.mark_id, state });
          else summary.waiting.push(f.mark_id);
        } catch (err) {
          log(`[job:lender-follow-up] ${f.mark_id}: ${err.message}`);
          summary.waiting.push(f.mark_id);
        }
      }
      return summary;
    },
  };
}
