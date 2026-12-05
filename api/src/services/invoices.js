import { normalizeMarkId } from '../../../buyer-verification/src/mark-id.js';
import { checkMismatch } from '../../../buyer-verification/src/mismatch-check.js';
import { DUPLICATE_CHECK } from '../../../buyer-verification/src/duplicate-check.js';
import { OUTCOMES, checkFromVsdc, createVerificationRecord } from '../../../buyer-verification/src/verification-record.js';
import { toKwacha, toNgwee } from '../../../rules-engine/src/money.js';
import { ApiError } from '../middleware/errors.js';
import { decodeCursor, page } from '../lib/cursor.js';
import { transition } from '../lib/transitions.js';
import { unusualValue } from '../lib/fraud-rules.js';

// Slice 2: a supplier adds an invoice and sees it verified against ZRA
// (docs/backend-design.md §3.2 and §4, "POST /invoices"). The checks come from
// buyer-verification/; this file runs them in order and stores the result.
//
// Order: duplicate -> VSDC lookup -> the caller issued it -> details match.
// A VSDC outage or a bad VSDC answer stores nothing (never assume success);
// a definite "no" (not found, bad signature, mismatch) is stored as
// verification_failed, so the supplier sees it and can correct and retry.

const ADMIN_ROLES = new Set(['zamtel_admin', 'zra_admin']);
const DEFAULT_LIMIT = 20;

// How a stored rejection is answered.
const REJECTIONS = {
  INVOICE_NOT_FOUND: [404, 'INVOICE_NOT_FOUND', 'ZRA has no Smart Invoice with that Mark ID. Check it and try again'],
  SIGNATURE_INVALID: [422, 'SIGNATURE_INVALID', 'This invoice failed the ZRA signature check, so it cannot be used'],
  DETAILS_MISMATCH: [422, 'MISMATCH', null],
};

export function createInvoiceService({ db, repo, audit, vsdc, flags = null, riskSettings = {} }) {
  const scopeOf = (user) => (ADMIN_ROLES.has(user.role) ? 'admin' : user.role);

  async function lookup(markId) {
    if (!vsdc) throw new ApiError(503, 'VSDC_UNAVAILABLE', 'Invoice checks are not configured. Try again later');
    const result = await vsdc.getInvoice(markId);
    const check = checkFromVsdc('invoice_lookup', result);
    if (check.passed === null) throw new ApiError(503, 'VSDC_UNAVAILABLE', 'ZRA is not answering. Nothing was saved: try again shortly');
    if (!result.ok && !REJECTIONS[result.error.code]) {
      throw new ApiError(502, 'VSDC_INVALID_RESPONSE', 'ZRA gave an unexpected answer. Nothing was saved: try again later');
    }
    return { result, check };
  }

  /** Stores one attempt: the invoice row, its verification record and the state change, all or nothing. */
  async function store({ user, business, markId, submitted, record, lookupData, requestId }) {
    const actor = { userId: user.id, kind: 'user' };
    const verified = record.outcome === OUTCOMES.VERIFIED;
    const totalNgwee = toNgwee(submitted.gross_amount).toString();

    return db.withTransaction(async (client) => {
      let row = await repo.lockOwn(client, business.id, markId);
      if (row && row.status !== 'submitted' && row.status !== 'verification_failed') throw duplicate();
      if (!row) {
        const id = await repo.insertSubmitted(client, {
          markId, supplierBusinessId: business.id, userId: user.id, buyerTpin: submitted.buyer_tpin, totalNgwee,
        });
        await audit.write(client, {
          event_type: 'invoice_submitted', mark_id: markId, actor: user.id, request_id: requestId,
          payload: { invoice_id: id, buyer_tpin: submitted.buyer_tpin, gross_amount: submitted.gross_amount },
        });
        row = { id, status: 'submitted' };
      } else if (row.status === 'verification_failed') {
        // A corrected retry: back to submitted with what was entered this time.
        await transition(client, audit, {
          entity: 'invoice', id: row.id, to: 'submitted', actor, auditEvent: 'invoice_resubmitted', markId, requestId,
          reason: 'Submitted again',
          fields: { submitted_buyer_tpin: submitted.buyer_tpin, submitted_total_ngwee: totalNgwee, rejection_code: null },
        });
      }

      const verificationId = await repo.insertVerification(client, { invoiceId: row.id, record, userId: user.id });

      if (verified) {
        await transition(client, audit, {
          entity: 'invoice', id: row.id, to: 'verified', actor, auditEvent: 'invoice_verified', markId, requestId,
          fields: {
            invoice_number: lookupData.invoice_number,
            buyer_tpin: lookupData.buyer_tpin,
            buyer_business_id: await repo.businessIdByTpin(client, lookupData.buyer_tpin),
            issue_date: lookupData.issue_date,
            due_date: lookupData.due_date,
            net_ngwee: toNgwee(lookupData.net_amount).toString(),
            vat_ngwee: toNgwee(lookupData.vat_amount).toString(),
            total_ngwee: toNgwee(lookupData.gross_amount).toString(),
            vsdc_record: JSON.stringify(lookupData),
          },
        });
        // FR-I-006: far above this supplier's usual invoices? Flag it for the ZRA-Admin; never reject it.
        const unusual = flags && await unusualValue(client, {
          invoiceId: row.id, supplierBusinessId: business.id, totalNgwee: toNgwee(lookupData.gross_amount).toString(),
        }, riskSettings);
        if (unusual) {
          await flags.raise(client, {
            rule_code: 'UNUSUAL_VALUE', assigned_role: 'zra_admin', mark_id: markId, invoice_id: row.id, request_id: requestId,
            details: { ...unusual, simulated: true },
          });
        }
      } else {
        await transition(client, audit, {
          entity: 'invoice', id: row.id, to: 'verification_failed', actor, auditEvent: 'invoice_rejected', markId, requestId,
          reason: record.reason_code, fields: { rejection_code: record.reason_code },
        });
      }
      return verificationId;
    }).catch((err) => {
      // Two suppliers (or two taps) registering the same Mark ID at once: the database lets one through.
      if (err.code === '23505') throw duplicate();
      throw err;
    });
  }

  async function view(user, markId) {
    const inv = await repo.find({ scope: scopeOf(user), businessId: user.businessId, markId });
    if (!inv) throw new ApiError(404, 'INVOICE_NOT_FOUND', `No invoice ${markId} that you can see`);
    return inv;
  }

  const api = {
    /** POST /invoices (supplier). */
    async submit(user, { mark_id, buyer_tpin, gross_amount }, requestId) {
      const business = user.businessId && (await repo.business(user.businessId));
      if (!business) throw new ApiError(403, 'FORBIDDEN', 'Finish sign-up and link your business first');
      const markId = normalizeMarkId(mark_id);
      const submitted = { buyer_tpin, gross_amount };

      // 1. Duplicate (FR-C-006): says nothing about who registered it.
      if (await repo.registered(markId)) throw duplicate();

      // 2. The ZRA record.
      const { result, check } = await lookup(markId);

      // 3. Only the business that issued the invoice can add it. Nothing is stored for someone else's invoice.
      if (result.ok && result.data.supplier_tpin !== business.tpin) {
        throw new ApiError(403, 'FORBIDDEN', 'This invoice was issued by another business. Only the supplier on the invoice can add it');
      }

      // 4. What the supplier typed against ZRA (FR-C-005).
      const checks = [{ name: DUPLICATE_CHECK, passed: true, code: null, message: null, source: null }, check];
      if (result.ok) checks.push(checkMismatch(submitted, result.data));
      const record = createVerificationRecord({ markId, checks, invoice: result.ok ? result.data : null, actor: user.id });

      await store({ user, business, markId, submitted, record, lookupData: result.ok ? result.data : null, requestId });

      if (record.outcome !== OUTCOMES.VERIFIED) {
        const [status, code, message] = REJECTIONS[record.reason_code];
        const mismatch = checks.find((c) => c.code === 'DETAILS_MISMATCH');
        throw new ApiError(status, code, message ?? record.reason_message,
          mismatch ? { fields: mismatch.source.fields, saved_as: 'verification_failed' } : { saved_as: 'verification_failed' });
      }
      return api.get(user, markId);
    },

    /** GET /invoices: own invoices (supplier), invoices addressed to me (buyer), all (admins). Newest first. */
    async list(user, { status = null, limit = DEFAULT_LIMIT, cursor = null }) {
      const after = cursor ? decodeCursor(cursor) : null;
      const rows = await repo.list({ scope: scopeOf(user), businessId: user.businessId, status, limit, after });
      return page(rows, limit, toInvoice);
    },

    /** GET /invoices/{mark_id}: the invoice, its verification, buyer decision, commitment, financing and timeline. */
    async get(user, rawMarkId) {
      const inv = await view(user, normalizeMarkId(rawMarkId));
      const [verification, financing, timeline] = await Promise.all([
        repo.lastVerification(inv.id), repo.latestFinancing(inv.id), repo.timeline(inv.id),
      ]);
      return {
        ...toInvoice(inv),
        verification: verification && {
          id: verification.id, outcome: verification.outcome, reason_code: verification.reason_code,
          reason_message: verification.reason_message, checked_at: verification.created_at, simulated: verification.simulation,
        },
        // The lender is never named (TD-04). A buyer sees no financing data at all (roles-and-auth.md, "Who sees what").
        ...(user.role === 'buyer' ? {} : { financing: financing && { id: financing.id, state: financing.state, requested_at: financing.created_at } }),
        timeline: [
          { status: 'submitted', at: inv.created_at, actor: 'user' },
          ...timeline.map((t) => ({ status: t.to_state, from: t.from_state, at: t.at, actor: t.actor, reason: t.reason })),
        ],
      };
    },
  };
  return api;
}

function duplicate() {
  return new ApiError(409, 'DUPLICATE_MARK_ID', 'This invoice is already registered in Smart-Factor');
}

const money = (ngwee) => (ngwee === null ? null : toKwacha(BigInt(ngwee)));

function toInvoice(r) {
  const registered = r.status !== 'submitted' && r.status !== 'verification_failed';
  return {
    mark_id: r.mark_id,
    status: r.status,
    rejection_code: r.rejection_code,
    invoice_number: r.invoice_number,
    supplier: { tpin: r.supplier_tpin, name: r.supplier_name },
    buyer: registered ? { tpin: r.buyer_tpin, name: r.buyer_name } : { tpin: r.submitted_buyer_tpin, name: null },
    issue_date: r.issue_date,
    due_date: r.due_date,
    net_amount: money(r.net_ngwee),
    vat_amount: money(r.vat_ngwee),
    gross_amount: registered ? money(r.total_ngwee) : money(r.submitted_total_ngwee),
    submitted: { buyer_tpin: r.submitted_buyer_tpin, gross_amount: money(r.submitted_total_ngwee) },
    simulated: r.simulated ?? false,
    // In the list too: the buyer home shows where each invoice stands (backend-design §3.3).
    buyer_decision: r.decision
      ? { decision: r.decision, reason: r.decision_reason, decided_at: r.decided_at }
      : { decision: 'pending' },
    commitment: r.committed_ngwee
      ? { status: 'committed', amount: money(r.committed_ngwee), due_date: r.committed_due_date, committed_at: r.committed_at }
      : { status: 'none' },
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}
