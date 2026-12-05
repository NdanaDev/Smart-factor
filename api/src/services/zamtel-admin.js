import { toKwacha } from '../../../rules-engine/src/index.js';
import { ESCROW_ACCOUNT } from '../clients/zamtel.js';
import { decodeCursor, page } from '../lib/cursor.js';
import { normalizeEmail } from '../lib/secrets.js';
import { ApiError } from '../middleware/errors.js';

// The Zamtel-Admin: lending, escrow and payments (docs/roles-and-auth.md;
// docs/backend-design.md §3.4).
//
// The lending queue is read-only: the licensed lender decides, never the admin
// (TD-04). The admin can retry a failed settlement leg (Zamtel gets the leg's
// original idempotency key, so money never moves twice) and manages supplier
// and buyer accounts. Money only moves through Zamtel and the rules engine.

const DEFAULT_LIMIT = 20;
const kw = (ngwee) => toKwacha(BigInt(ngwee));
const MANAGED_ROLES = new Set(['supplier', 'buyer']);

// The lending queue's tabs, as financing states.
const QUEUE_TABS = {
  pending: ['requested', 'pending_lender_decision'],
  referred: ['referred'],
  approved: ['approved', 'advance_disbursed'],
  declined: ['declined', 'failed'],
  active: ['awaiting_buyer_payment', 'overdue', 'payment_received', 'settlement_processing', 'on_hold', 'under_review'],
  settled: ['settled'],
};

const toLeg = (l) => ({ leg_id: l.id, leg: l.leg, amount: kw(l.amount_ngwee), state: l.state, attempts: l.attempts });

const toUser = (u) => ({
  id: u.id, role: u.role, email: u.email, phone: u.phone, status: u.status, created_at: u.created_at,
  business: u.business_id ? { tpin: u.business_tpin, name: u.business_name } : null,
});

export function createZamtelAdminService({ db, repo, audit, financing, zamtel, vsdc }) {
  async function retryLeg(user, legId, requestId) {
    const leg = await db.withTransaction(async (client) => {
      const l = await repo.leg(client, legId, true);
      if (!l) throw new ApiError(404, 'NOT_FOUND', 'No such settlement leg');
      if (l.state !== 'failed') throw new ApiError(409, 'LEG_NOT_FAILED', `Only a failed payout can be retried; this one is ${l.state}`);
      if (l.destination_status !== 'active') {
        throw new ApiError(409, 'PAYOUT_HELD', 'The destination wallet is held after a change. Release the hold first');
      }
      await audit.write(client, {
        event_type: 'settlement_leg_retry_requested', mark_id: l.mark_id, actor: user.id, request_id: requestId,
        payload: { leg_id: l.id, leg: l.leg, attempts: l.attempts, idempotency_key: l.idempotency_key },
      });
      return l;
    });
    // Outside the transaction (rule 4). Zamtel answers with the same payout; its callback moves the leg on.
    const res = await zamtel.payout({
      idempotency_key: leg.idempotency_key, source_account: ESCROW_ACCOUNT, destination_wallet: leg.destination_ref,
      amount: kw(leg.amount_ngwee), purpose: leg.leg,
    });
    if (!res.ok) {
      if (res.error.retryable) throw new ApiError(503, 'ZAMTEL_UNAVAILABLE', 'Zamtel is not answering. Try again shortly');
      throw new ApiError(422, res.error.code, res.error.message);
    }
    return { leg_id: leg.id, leg: leg.leg, status: res.data.status, reference: res.data.provider_ref ?? null, simulated: true };
  }

  async function createBuyer(user, { email: rawEmail, tpin }, requestId) {
    const email = normalizeEmail(rawEmail);
    if (!email) throw new ApiError(400, 'VALIDATION_FAILED', 'Enter a valid email address');
    if (!vsdc) throw new ApiError(503, 'VSDC_UNAVAILABLE', 'TPIN checks are not configured. Try again later');
    const found = await vsdc.getTaxpayer(tpin);
    if (!found.ok) {
      if (found.error.code === 'TAXPAYER_NOT_FOUND') throw new ApiError(404, 'TAXPAYER_NOT_FOUND', 'ZRA has no taxpayer with that TPIN');
      throw new ApiError(503, 'VSDC_UNAVAILABLE', 'ZRA is not answering. Try again shortly');
    }
    const taxpayer = found.data;
    if (taxpayer.role && taxpayer.role !== 'buyer') {
      throw new ApiError(409, 'ROLE_MISMATCH', `ZRA has this TPIN as a ${taxpayer.role}, not a buyer`);
    }
    const id = await db.withTransaction(async (client) => {
      if (await repo.emailTaken(client, email)) throw new ApiError(409, 'EMAIL_IN_USE', 'This email already has an account');
      const business = await repo.upsertBusiness(client, {
        tpin: taxpayer.tpin, name: taxpayer.name,
        tpinStatus: taxpayer.compliant ? 'verified' : 'pending_review',
        complianceStatus: taxpayer.compliant ? 'compliant' : 'non_compliant',
      });
      const created = await repo.createBuyer(client, { email, businessId: business.id });
      await audit.write(client, {
        event_type: 'account_created', mark_id: null, actor: user.id, request_id: requestId,
        payload: { user_id: created.id, role: 'buyer', email, business_tpin: business.tpin },
      });
      return created.id;
    });
    return {
      ...toUser(await repo.user(db, id)),
      next_step: 'The buyer signs up with this email: email code, phone code, then a PIN',
    };
  }

  /**
   * POST /admin/admins: an admin adds a colleague with their own role, so the Zamtel-Admin adds
   * Zamtel-Admins and the ZRA-Admin adds ZRA-Admins; neither institution adds the other's people.
   * Admins never sign up in the apps.
   */
  async function createAdmin(user, { email: rawEmail }, requestId) {
    const email = normalizeEmail(rawEmail);
    if (!email) throw new ApiError(400, 'VALIDATION_FAILED', 'Enter a valid email address');
    const id = await db.withTransaction(async (client) => {
      if (await repo.emailTaken(client, email)) throw new ApiError(409, 'EMAIL_IN_USE', 'This email already has an account');
      const created = await repo.createAdmin(client, { email, role: user.role });
      await audit.write(client, {
        event_type: 'account_created', mark_id: null, actor: user.id, request_id: requestId,
        payload: { user_id: created.id, role: user.role, email },
      });
      return created.id;
    });
    return {
      ...toUser(await repo.user(db, id)),
      next_step: "They open the admin dashboard, choose \"First time here? Set your PIN\" and use this email",
    };
  }

  async function setStatus(user, id, { status, reason }, requestId) {
    return db.withTransaction(async (client) => {
      const target = await repo.user(client, id, true);
      if (!target) throw new ApiError(404, 'NOT_FOUND', 'No such account');
      if (!MANAGED_ROLES.has(target.role)) throw new ApiError(403, 'FORBIDDEN', 'Admin accounts are managed in the database, not here');
      if (target.status === status) throw new ApiError(409, 'NO_CHANGE', `The account is already ${status}`);
      if (status === 'active' && (target.status !== 'suspended' || !target.has_pin)) {
        throw new ApiError(409, 'NOT_SUSPENDED', 'Only a suspended account that finished sign-up can be reactivated');
      }
      await repo.setStatus(client, id, status);
      // Suspending ends every session: refresh tokens stop working at once (access tokens expire within 15 minutes).
      if (status === 'suspended') await repo.revokeSessions(client, id);
      await audit.write(client, {
        event_type: status === 'suspended' ? 'account_suspended' : 'account_reactivated', mark_id: null,
        actor: user.id, request_id: requestId,
        payload: { user_id: id, role: target.role, from: target.status, to: status, reason },
      });
      return toUser({ ...target, status });
    });
  }

  return {
    /** GET /admin/zamtel/dashboard */
    async dashboard() {
      const { totals, states, escrow, counts, recent } = await repo.dashboard();
      const n = (...s) => s.reduce((sum, k) => sum + (states[k] ?? 0), 0);
      return {
        advances_outstanding: kw(totals.advances_ngwee),
        interest_due: kw(totals.interest_ngwee),
        financings_outstanding: totals.financings,
        escrow_balance: escrow ? kw(escrow.balance_ngwee) : '0.00',
        lending: { pending: n(...QUEUE_TABS.pending), referred: n('referred'), active: n(...QUEUE_TABS.active), settled: n('settled') },
        act_on: {
          failed_payouts: counts.failed_legs,
          held_payouts: counts.held_wallets,
          overdue: n('overdue'),
          referred: n('referred'),
          on_hold: n('on_hold'),
          open_flags: counts.open_flags,
        },
        recent: recent.map((f) => ({
          financing_id: f.id, mark_id: f.mark_id, supplier: f.supplier_name, state: f.state, advance: kw(f.advance_ngwee), at: f.created_at,
        })),
        simulated: true,
      };
    },

    /** GET /admin/lending-queue?tab=&state= : read-only, the lender decides (TD-04). */
    async lendingQueue({ tab = null, state = null, limit = DEFAULT_LIMIT, cursor = null }) {
      const states = state ? [state] : tab ? QUEUE_TABS[tab] : null;
      const rows = await repo.lendingQueue({ states, limit, after: cursor ? decodeCursor(cursor) : null });
      return page(rows, limit, (f) => ({
        financing_id: f.id, mark_id: f.mark_id, state: f.state, held_from: f.held_from,
        supplier: { tpin: f.supplier_tpin, name: f.supplier_name },
        buyer: { tpin: f.buyer_tpin, name: f.buyer_name },
        invoice_total: kw(f.total_ngwee), advance: kw(f.advance_ngwee), interest: kw(f.interest_ngwee),
        repayment: kw(f.repayment_ngwee), due_date: f.due_date,
        // The lender is never named (TD-04); its decision and reason are shown.
        decision: f.lender_decision ? { outcome: f.lender_decision, reason: f.lender_reason, decided_at: f.decided_at } : null,
        open_flags: f.open_flags, requested_at: f.created_at,
      }));
    },

    /** GET /admin/escrow/collections: buyer payments into escrow and their payout legs. */
    async collections({ limit = DEFAULT_LIMIT, cursor = null }) {
      const rows = await repo.collections({ limit, after: cursor ? decodeCursor(cursor) : null });
      return page(rows, limit, (c) => ({
        collection_id: c.id, financing_id: c.financing_id, mark_id: c.mark_id, financing_state: c.financing_state,
        payer_tpin: c.payer_tpin, amount: kw(c.amount_ngwee), reference: c.provider_ref, received_at: c.received_at,
        legs: c.legs.map(toLeg),
      }));
    },

    /** GET /admin/settlements/{financing_id}: the financing, its payments into escrow and the reconciliation. */
    async settlement(user, financingId) {
      const view = await financing.get(user, financingId);
      const collections = await repo.collectionsOf(financingId);
      return {
        ...view,
        collections: collections.map((c) => ({
          collection_id: c.id, payer_tpin: c.payer_tpin, amount: kw(c.amount_ngwee), reference: c.provider_ref, received_at: c.received_at,
          legs: c.legs.map(toLeg),
        })),
      };
    },

    retryLeg,

    /** GET /admin/users */
    async users({ role = null, status = null, email = null, limit = DEFAULT_LIMIT, cursor = null }) {
      const rows = await repo.users({ role, status, email, limit, after: cursor ? decodeCursor(cursor) : null });
      return page(rows, limit, toUser);
    },

    createBuyer,
    createAdmin,
    setStatus,
  };
}
