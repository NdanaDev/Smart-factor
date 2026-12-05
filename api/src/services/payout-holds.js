import { toKwacha } from '../../../rules-engine/src/index.js';
import { ESCROW_ACCOUNT } from '../clients/zamtel.js';
import { ApiError } from '../middleware/errors.js';

// Payout holds (FR-I-008; docs/backend-design.md §3.4). A supplier who changes
// their payout wallet close to a settlement has it held (services/wallets.js):
// nothing is paid into it. The Zamtel-Admin reviews the change and releases
// the hold; the payouts that waited are then sent to the new wallet:
//   * the Day 1 operating payout of an approved financing (financing.disburse);
//   * settlement legs still pending for that wallet, with their own keys.
// A leg Zamtel already tried with the old wallet can't be sent elsewhere under
// the same key: it is reported as needing a re-issue, not retried blindly.

const kw = (ngwee) => toKwacha(BigInt(ngwee));

export function createPayoutHoldService({ db, repo, audit, financing, zamtel }) {
  const waiting = (w) => ({
    settlement_legs: w.legs.map((l) => ({ leg_id: l.leg_id, leg: l.leg, state: l.state, mark_id: l.mark_id, amount: kw(l.amount_ngwee) })),
    day_one: w.day_one.map((d) => ({ financing_id: d.financing_id, mark_id: d.mark_id, amount: kw(d.amount_ngwee) })),
  });

  return {
    /** GET /admin/payout-holds */
    async list() {
      const rows = await repo.held();
      return {
        items: rows.map((w) => ({
          wallet_id: w.id, wallet: w.provider_wallet_ref, changed_at: w.changed_at,
          supplier: { id: w.business_id, tpin: w.tpin, name: w.name },
          change: w.last_change ? { from: w.last_change.from, to: w.last_change.to, step_up: w.last_change.step_up } : null,
          waiting: waiting(w),
        })),
      };
    },

    /** POST /admin/payout-holds/{wallet_id}/release: { reason } */
    async release(user, walletId, { reason }, requestId) {
      const wallet = await db.withTransaction(async (client) => {
        const w = await repo.lockWallet(client, walletId);
        if (!w || w.kind !== 'supplier_operating') throw new ApiError(404, 'NOT_FOUND', 'No such payout wallet');
        if (w.status !== 'held') throw new ApiError(409, 'NOT_HELD', `This wallet is ${w.status}, not held`);
        await repo.activate(client, w.id);
        await audit.write(client, {
          event_type: 'payout_hold_released', mark_id: null, actor: user.id, request_id: requestId,
          payload: { wallet_id: w.id, wallet: w.provider_wallet_ref, reason },
        });
        // The review is done: close the flag that asked for it, with the same reason.
        for (const flag of await repo.openWalletFlags(client, w.id)) {
          await repo.resolveFlag(client, flag.id, { outcome: 'Payout hold released', notes: reason, resolvedBy: user.id });
          await audit.write(client, {
            event_type: 'flag_resolved', mark_id: flag.mark_id, actor: user.id, request_id: requestId,
            payload: { flag_id: flag.id, rule_code: 'WALLET_CHANGED_BEFORE_SETTLEMENT', outcome: 'Payout hold released' },
          });
        }
        return w;
      });

      // Outside the transaction (rule 4): Zamtel's callbacks complete each payout as usual.
      const sent = [];
      const needsReissue = [];
      const notSent = [];
      for (const d of wallet.day_one) {
        await financing.disburse(d.financing_id);   // same keys; the operating part was skipped while held
        sent.push({ kind: 'day_one', mark_id: d.mark_id, amount: kw(d.amount_ngwee) });
      }
      for (const l of wallet.legs) {
        if (l.state !== 'pending') continue;   // failed legs: the payout-retry job picks them up now the wallet is active
        const leg = await repo.leg(db, l.leg_id);
        const res = await zamtel.payout({
          idempotency_key: leg.idempotency_key, source_account: ESCROW_ACCOUNT, destination_wallet: leg.destination_ref,
          amount: kw(leg.amount_ngwee), purpose: leg.leg,
        });
        const item = { kind: 'settlement_leg', leg_id: leg.id, leg: leg.leg, mark_id: leg.mark_id, amount: kw(leg.amount_ngwee) };
        if (res.ok) sent.push(item);
        else if (res.error.code === 'IDEMPOTENCY_CONFLICT') needsReissue.push({ ...item, reason: 'Zamtel already has this payout for the old wallet' });
        else {
          // Failed rather than left pending, so the payout-retry job sends it again (#20).
          await financing.legNotAccepted(leg.idempotency_key, res.error.code);
          notSent.push({ ...item, reason: res.error.code });
        }
      }
      return {
        wallet_id: wallet.id, wallet: wallet.provider_wallet_ref, status: 'active', sent, needs_reissue: needsReissue, not_sent: notSent,
        retried_by_job: wallet.legs.filter((l) => l.state === 'failed').map((l) => ({ leg_id: l.leg_id, mark_id: l.mark_id, amount: kw(l.amount_ngwee) })),
        simulated: true,
      };
    },
  };
}
