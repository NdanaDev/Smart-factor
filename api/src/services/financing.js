import { normalizeMarkId } from '../../../buyer-verification/src/mark-id.js';
import {
  DEFAULT_TERMS, RulesError, applyCreditNotes, applyLenderDecision, applyRate, checkEligibility, quoteAdvance, reconcile, settle,
  toKwacha, toNgwee,
} from '../../../rules-engine/src/index.js';
import { ESCROW_ACCOUNT, LENDER_FUNDING_ACCOUNT, validSignature } from '../clients/zamtel.js';
import { ApiError } from '../middleware/errors.js';
import { transition } from '../lib/transitions.js';

// Module 3: financing, the Day 1 advance, buyer payment and split settlement
// (docs/backend-design.md §3.2, §3.3, §3.6; docs/financing-design.md).
//
//   quote ─ request ─ lender ─ approved ─ Day 1 payouts ─ awaiting_buyer_payment
//     ─ buyer pays into escrow ─ settlement legs (lender first) ─ settled
//
// Every amount comes from rules-engine/ (rule 2). Every state change goes
// through transition() with an audit event in the same transaction (rule 3).
// Calls to the lender and Zamtel happen outside transactions and never assume
// success (rule 4); Zamtel's signed callbacks move the state on, and a repeated
// callback changes nothing (rule 5).

export const TERMS_NOTE = 'Funded by a licensed financing partner.';
export const CONSENT_WORDING =
  'I agree that Smart-Factor shares this invoice and the buyer\'s commitment with a licensed financing partner, to decide on this advance.';
const SYSTEM = { userId: null, kind: 'system' };
const ADMIN_ROLES = new Set(['zamtel_admin', 'zra_admin']);
const DAY_ONE = { advance_operating: ['operating_ngwee', 'supplier_operating'], advance_vat: ['vat_setaside_ngwee', 'supplier_vat'] };
const LEGS = { lender_repayment: 'to_lender', supplier_residual: 'to_supplier' };
// On hold or under review, the buyer can still pay on the due date: the money waits in
// escrow (collection_held) and only the payouts are frozen (flows.md, "Credit note after financing").
const PAYABLE = ['awaiting_buyer_payment', 'overdue', 'payment_received', 'settlement_processing', 'on_hold', 'under_review'];

const kw = (ngwee) => toKwacha(BigInt(ngwee));
const rateToBp = (rate) => Number(applyRate(10000n, rate));
const bpToRate = (bp) => (bp >= 10000 ? '1' : `0.${String(bp).padStart(4, '0')}`);
const days = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const walletNumber = (phone) => (phone ?? '').replace(/\D/g, '');

/** A row with ngwee columns as the rules engine's invoice. */
const invoiceOf = (row) => ({
  mark_id: row.mark_id, net_amount: kw(row.net_ngwee), vat_amount: kw(row.vat_ngwee), gross_amount: kw(row.total_ngwee),
});

/**
 * What the buyer must pay, as the rules engine's invoice: the invoice itself, or the ZRA-Admin's
 * adjustment after a credit note (009_credit_note_adjustments). Settlement always uses this.
 */
const payableOf = (row) => ({
  mark_id: row.mark_id, net_amount: kw(row.payable_net_ngwee), vat_amount: kw(row.payable_vat_ngwee), gross_amount: kw(row.payable_ngwee),
});

/** The stored payment and payout legs as the rules engine's settlement, or undefined before any payment. */
const settlementOf = (f, legs) => {
  const collected = BigInt(f.collected_ngwee);
  if (collected === 0n) return undefined;
  const sumOf = (kind) => legs.filter((l) => l.leg === kind).reduce((s, l) => s + BigInt(l.amount_ngwee), 0n);
  return {
    received_amount: toKwacha(collected), to_lender: toKwacha(sumOf('lender_repayment')),
    to_supplier: toKwacha(sumOf('supplier_residual')), fully_paid: collected === BigInt(f.payable_ngwee),
  };
};

/** A stored financing as the rules engine's quote. */
const quoteOf = (f) => ({
  advance_amount: kw(f.advance_ngwee),
  interest_amount: kw(f.interest_ngwee),
  vat_wallet_amount: kw(f.vat_setaside_ngwee),
  operating_wallet_amount: kw(f.operating_ngwee),
  repayment_amount: kw(f.repayment_ngwee),
  advance_rate: bpToRate(f.advance_rate_bp),
  interest_rate: bpToRate(f.interest_rate_bp),
  due_date: f.due_date,
  term_days: days(f.requested_on, f.due_date),
});

export function createFinancingService({ db, repo, audit, flags, buyer, zraAdmin, vsdc, lender, zamtel, callbackSecret, terms = DEFAULT_TERMS, onOtherPayout = async () => null, paymentPendingMinutes = 10 }) {
  // ------------------------------------------------------------ eligibility

  async function eligibility(runner, user, markId, lock = false) {
    // TD-06, owned by the ZRA-Admin module: 403 without a business, 422 SUPPLIER_NOT_COMPLIANT.
    await zraAdmin.assertCanRequestFinancing(user.businessId);
    const inv = await repo.invoiceForQuote(runner, user.businessId, markId, lock);
    if (!inv) throw new ApiError(404, 'INVOICE_NOT_FOUND', `You have no verified invoice ${markId}`);

    const reasons = [];
    // Module 2's check: verified, confirmed and committed by the buyer (FR-D-007).
    const module2 = await buyer.canFinance(markId);
    if (!module2.allowed) reasons.push(module2.reason === 'INVOICE_FINANCED' ? 'ALREADY_FINANCED' : module2.reason);
    if (!reasons.includes('ALREADY_FINANCED') && (await repo.liveFinancingId(runner, inv.id))) reasons.push('ALREADY_FINANCED');
    // Module 3's own: supplier compliance (TD-06) and the 90-day term.
    // A credit note before financing changes what can be advanced (FR-H-003). The daily
    // job only watches invoices with money out, so check here too. No answer is not "none".
    if (!vsdc) throw new ApiError(503, 'VSDC_UNAVAILABLE', 'Invoice checks are not configured. Try again later');
    const notes = await vsdc.getCreditNotes(markId);
    if (!notes.ok) throw new ApiError(503, 'VSDC_UNAVAILABLE', 'ZRA is not answering, so credit notes cannot be checked. Try again shortly');
    if (notes.data.length > 0) reasons.push('CREDIT_NOTE_ISSUED');
    // Module 3's own: the 90-day term (compliance was checked above).
    const own = checkEligibility({
      status: 'buyer_confirmed', commitment: 'committed', supplier_compliance: 'compliant',
      today: inv.today, due_date: inv.committed_due_date, max_term_days: terms.max_term_days,
    });
    for (const reason of own.reasons) {
      if (reason === 'INVALID_DATE' && !inv.committed_due_date) continue;   // already NOT_COMMITTED
      reasons.push(reason);
    }
    return { inv, reasons };
  }

  function refuse(reasons) {
    const code = reasons.length === 1 && reasons[0] === 'TERM_TOO_LONG' ? 'TERM_TOO_LONG' : 'NOT_ELIGIBLE';
    return new ApiError(422, code, 'This invoice can\'t be financed yet', { reasons });
  }

  function quoteFor(inv) {
    try {
      return quoteAdvance(invoiceOf(inv), { today: inv.today, due_date: inv.committed_due_date }, terms);
    } catch (err) {
      if (err instanceof RulesError) throw new ApiError(422, err.code, err.message);
      throw err;
    }
  }

  // -------------------------------------------------------- the lender

  async function askLender(financingId, requestId) {
    const f = await repo.financing(db, financingId);
    const answer = await lender.requestAdvance({
      request_id: f.lender_request_id,
      mark_id: f.mark_id,
      supplier_tpin: f.supplier_tpin,
      buyer_tpin: f.buyer_tpin,
      invoice_total: kw(f.total_ngwee),
      buyer_committed: true,
      due_date: f.due_date,
      requested_advance: kw(f.advance_ngwee),
      interest_rate: bpToRate(f.interest_rate_bp),
      // Open review flags (e.g. from the credit-note job) make the lender refer the request.
      platform_checks: { vsdc_verified: true, fraud_flags: await repo.openFlags(f.mark_id) },
    });
    // No answer: the request stays pending_lender_decision; the follow-up job decides later.
    if (!answer.ok) return null;
    return applyLenderAnswer(financingId, answer.data, requestId);
  }

  /** Records the lender's decision. Returns the new state, or null if nothing changed. */
  async function applyLenderAnswer(financingId, answer, requestId) {
    const state = await db.withTransaction(async (client) => {
      const f = await repo.financing(client, financingId, true);
      if (!['pending_lender_decision', 'referred'].includes(f.state)) return null;
      const base = { entity: 'financing', id: f.id, actor: SYSTEM, markId: f.mark_id, requestId };
      const decided = {
        lender_advance_id: answer.advance_id, lender_decision: answer.decision,
        decided_at: new Date().toISOString(), lender_terms: answer,
      };

      if (answer.decision === 'approved') {
        let approved;
        try {
          approved = applyLenderDecision(invoiceOf(f), quoteOf(f), answer);
        } catch (err) {
          if (!(err instanceof RulesError)) throw err;
          // The lender's figures don't match ours: never trust them silently. Hold it for a person.
          await transition(client, audit, {
            ...base, to: 'on_hold', auditEvent: 'lender_answer_refused', reason: `${err.code}: ${err.message}`,
            fields: { held_from: f.state, lender_terms: answer },   // 005 also sets held_from itself
          });
          await flags.raise(client, {
            rule_code: 'LENDER_TERMS_MISMATCH', assigned_role: 'zamtel_admin', mark_id: f.mark_id,
            invoice_id: f.invoice_id, financing_id: f.id, request_id: requestId,
            details: { code: err.code, message: err.message },
          });
          return 'on_hold';
        }
        await transition(client, audit, {
          ...base, to: 'approved', auditEvent: 'financing_approved', reason: 'Approved by the licensed financing partner',
          fields: {
            ...decided, lender_reason: null,
            advance_ngwee: toNgwee(approved.advance_amount).toString(),
            interest_ngwee: toNgwee(approved.interest_amount).toString(),
            vat_setaside_ngwee: toNgwee(approved.vat_wallet_amount).toString(),
            operating_ngwee: toNgwee(approved.operating_wallet_amount).toString(),
            repayment_ngwee: toNgwee(approved.repayment_amount).toString(),
          },
        });
        return 'approved';
      }
      if (answer.decision === 'declined') {
        await transition(client, audit, {
          ...base, to: 'declined', auditEvent: 'financing_declined', reason: answer.reason ?? 'Declined',
          fields: { ...decided, lender_reason: answer.reason ?? 'Declined' },
        });
        return 'declined';
      }
      if (answer.decision === 'referred' && f.state !== 'referred') {
        await transition(client, audit, {
          ...base, to: 'referred', auditEvent: 'financing_referred', reason: answer.reason ?? 'Under review',
          fields: { ...decided, lender_reason: answer.reason ?? null },
        });
        return 'referred';
      }
      return null;
    });
    if (state === 'approved') await disburse(financingId);
    return state;
  }

  // ------------------------------------------------------ Day 1 payouts

  /** Asks Zamtel to pay the advance: operating and VAT parts. Safe to call again (same keys). */
  async function disburse(financingId) {
    const f = await repo.financing(db, financingId);
    if (f.state !== 'approved') return [];
    const number = walletNumber(await repo.userPhone(f.requested_by));
    const wallets = await db.withTransaction(async (client) => ({
      advance_operating: await repo.ensureSupplierWallet(client, f.supplier_business_id, 'supplier_operating', `ZM-WAL-${number}`),
      advance_vat: await repo.ensureSupplierWallet(client, f.supplier_business_id, 'supplier_vat', `ZM-VAT-${number}`),
    }));
    const results = [];
    for (const [purpose, [column]] of Object.entries(DAY_ONE)) {
      if (BigInt(f[column]) === 0n) continue;   // a zero-rated invoice has no VAT part
      // A payout wallet changed close to settlement is held (FR-I-008): nothing is sent to it
      // until the Zamtel-Admin releases the hold, which sends it again with the same key.
      if (wallets[purpose].status === 'held') continue;
      results.push(await zamtel.payout({
        idempotency_key: `${f.id}:${purpose}`, source_account: LENDER_FUNDING_ACCOUNT,
        destination_wallet: wallets[purpose].provider_wallet_ref, amount: kw(f[column]), purpose,
      }));
    }
    return results;
  }

  async function onAdvancePayout(financingId, purpose, event) {
    return db.withTransaction(async (client) => {
      const f = await repo.financing(client, financingId, true);
      if (!f) throw new ApiError(422, 'UNKNOWN_REFERENCE', `No financing ${financingId}`);
      if (event.event === 'payout.failed') {
        // Stays approved: the payout is retried with the same key. Money never moved.
        await audit.write(client, {
          event_type: 'advance_payout_failed', mark_id: f.mark_id, actor: 'system',
          payload: { financing_id: f.id, purpose, reason: event.reason ?? null, provider_ref: event.provider_ref },
        });
        return { duplicate: false };
      }

      const [column, kind] = DAY_ONE[purpose];
      if (toNgwee(event.amount) !== BigInt(f[column])) {
        throw new ApiError(422, 'AMOUNT_MISMATCH', `Zamtel paid ${event.amount}, expected ${kw(f[column])}`);
      }
      const funding = await repo.platformWallet(client, 'lender_funding');
      const wallet = await repo.supplierWallet(client, f.supplier_business_id, kind);
      const line = { financingId: f.id, amountNgwee: f[column], purpose, providerRef: event.provider_ref };
      if (!(await repo.insertLedger(client, { ...line, walletId: funding.id, direction: 'debit' }))) return { duplicate: true };
      await repo.insertLedger(client, { ...line, walletId: wallet.id, direction: 'credit' });

      const needed = Object.entries(DAY_ONE).filter(([, [col]]) => BigInt(f[col]) > 0n).map(([p]) => p);
      const done = await repo.disbursedPurposes(client, f.id);
      if (f.state === 'approved' && needed.every((p) => done.includes(p))) {
        const base = { entity: 'financing', id: f.id, actor: SYSTEM, markId: f.mark_id };
        await transition(client, audit, { ...base, to: 'advance_disbursed', auditEvent: 'advance_paid', reason: 'Operating and VAT wallets credited' });
        await transition(client, audit, { ...base, to: 'awaiting_buyer_payment', auditEvent: 'awaiting_buyer_payment' });
        await transition(client, audit, {
          entity: 'invoice', id: f.invoice_id, to: 'financed', actor: SYSTEM, markId: f.mark_id, auditEvent: 'invoice_financed',
        });
      }
      return { duplicate: false };
    });
  }

  // ------------------------------------------------- buyer payment

  /**
   * Zamtel took money the platform can't apply (FR-M-002): no financing for the Mark ID, more than
   * is owed, or a payer who isn't the buyer. Refusing the callback would leave it in escrow with no
   * record, so it is kept in unmatched_collections (010) and flagged for the Zamtel-Admin, and the
   * callback is answered 200 so Zamtel stops retrying. Returning the money is a person's decision.
   */
  async function unmatched(client, event, reason, f) {
    const id = await repo.insertUnmatched(client, {
      providerRef: event.provider_ref, markId: event.mark_id ?? null, financingId: f?.id ?? null,
      payerTpin: event.payer_tpin ?? null, amountNgwee: toNgwee(event.amount).toString(), reason, event,
      receivedAt: event.occurred_at ?? new Date().toISOString(),
    });
    if (!id) return { duplicate: true, legs: [] };
    await repo.paymentReceived(client, null, event.provider_ref);   // the request it came from, if any, is done
    const details = {
      reason, amount: event.amount, provider_ref: event.provider_ref, mark_id: event.mark_id ?? null,
      payer_tpin: event.payer_tpin ?? null, unmatched_collection_id: id, simulated: true,
      ...(f && { owed: toKwacha(BigInt(f.payable_ngwee) - BigInt(f.collected_ngwee)) }),
    };
    await audit.write(client, { event_type: 'collection_unmatched', mark_id: f?.mark_id ?? null, actor: 'system', payload: details });
    await flags.raise(client, {
      rule_code: 'UNMATCHED_PAYMENT', assigned_role: 'zamtel_admin', mark_id: f?.mark_id ?? null,
      invoice_id: f?.invoice_id ?? null, financing_id: f?.id ?? null, details,
    });
    return { duplicate: false, legs: [], unmatched: true };
  }

  async function onCollection(event) {
    const result = await db.withTransaction(async (client) => {
      const f = await repo.liveFinancingByMarkId(client, normalizeMarkId(event.mark_id ?? ''), true);
      if (!f) return unmatched(client, event, 'NOT_FINANCED', null);
      const amount = toNgwee(event.amount);
      // A repeat first: the database's overpayment check runs before it sees the duplicate,
      // so a replayed full payment would otherwise be refused instead of acknowledged.
      // The financing row is locked, so two copies of one callback can't both get past here.
      if (await repo.collectionRecorded(client, event.provider_ref)) return { duplicate: true, legs: [] };
      // After an adjustment the buyer owes less than the invoice total, which is all the database checks.
      if (BigInt(f.collected_ngwee) + amount > BigInt(f.payable_ngwee)) return unmatched(client, event, 'OVERPAYMENT', f);
      if (event.payer_tpin !== f.buyer_tpin) return unmatched(client, event, 'NOT_INVOICE_BUYER', f);

      let collectionId;
      try {
        collectionId = await repo.insertCollection(client, {
          invoiceId: f.invoice_id, financingId: f.id, payerTpin: event.payer_tpin, amountNgwee: amount.toString(),
          providerRef: event.provider_ref, receivedAt: event.occurred_at ?? new Date().toISOString(),
        });
      } catch (err) {
        if (/OVERPAYMENT/.test(err.message)) throw new ApiError(409, 'OVERPAYMENT', 'This payment is more than the invoice still owes');
        if (/only the buyer/.test(err.message)) throw new ApiError(422, 'NOT_INVOICE_BUYER', 'The payer is not the buyer on this invoice');
        throw err;
      }
      if (!collectionId) return { duplicate: true, legs: [] };
      await repo.paymentReceived(client, f.id, event.provider_ref);

      const escrow = await repo.platformWallet(client, 'zamtel_collection');
      await repo.insertLedger(client, {
        walletId: escrow.id, financingId: f.id, direction: 'credit', amountNgwee: amount.toString(),
        purpose: 'collection', providerRef: event.provider_ref,
      });

      if (['awaiting_buyer_payment', 'overdue'].includes(f.state)) {
        await startSettlement(client, f, `${event.amount} received`);
      } else if (!['payment_received', 'settlement_processing'].includes(f.state)) {
        // On hold or under review: the money stays in escrow until a person decides.
        await audit.write(client, {
          event_type: 'collection_held', mark_id: f.mark_id, actor: 'system',
          payload: { financing_id: f.id, state: f.state, amount: event.amount, provider_ref: event.provider_ref },
        });
        return { duplicate: false, legs: [] };
      }
      const legs = await instructLegs(client, f, { id: collectionId, provider_ref: event.provider_ref }, BigInt(f.collected_ngwee) + amount);
      return { duplicate: false, legs };
    });

    await sendLegs(result.legs);
    return { duplicate: result.duplicate };
  }

  async function startSettlement(client, f, reason) {
    const base = { entity: 'financing', id: f.id, actor: SYSTEM, markId: f.mark_id };
    await transition(client, audit, { ...base, to: 'payment_received', auditEvent: 'payment_received', reason });
    await transition(client, audit, { ...base, to: 'settlement_processing', auditEvent: 'settlement_started' });
  }

  /**
   * Lender first, then supplier: the split of everything collected so far, minus what was already
   * instructed, as new legs on `collection`. Returns the legs to send once the transaction commits.
   */
  async function instructLegs(client, f, collection, collectedNgwee) {
    const split = settle(payableOf(f), quoteOf(f), toKwacha(collectedNgwee));
    const already = await repo.legTotals(client, f.id);
    const legs = [];
    for (const [leg, field] of Object.entries(LEGS)) {
      const owed = toNgwee(split[field]) - (already[leg] ?? 0n);
      if (owed <= 0n) continue;
      const wallet = leg === 'lender_repayment'
        ? await repo.platformWallet(client, 'lender_repayment')
        : await repo.supplierWallet(client, f.supplier_business_id, 'supplier_operating');
      const key = `${collection.provider_ref}:${leg}`;
      await repo.insertLeg(client, { collectionId: collection.id, leg, amountNgwee: owed.toString(), walletId: wallet.id, key });
      legs.push({ key, leg, amount: toKwacha(owed), destination: wallet.provider_wallet_ref, held: wallet.status === 'held' });
    }
    return legs;
  }

  async function sendLegs(legs) {
    for (const leg of legs) {
      if (leg.held) continue;   // stays pending until the payout hold is released (FR-I-008)
      const res = await zamtel.payout({
        idempotency_key: leg.key, source_account: ESCROW_ACCOUNT, destination_wallet: leg.destination,
        amount: leg.amount, purpose: leg.leg,
      });
      if (!res.ok) await legNotAccepted(leg.key, res.error.code);
    }
  }

  /**
   * Zamtel didn't take a leg's payout (unreachable, or refused it). Left pending, no callback would
   * ever move it on (#20); failed, the payout-retry job sends it again with the same idempotency key,
   * so it is never paid twice. If Zamtel did take it after all, its callback still completes it.
   */
  async function legNotAccepted(key, code) {
    await db.withTransaction(async (client) => {
      const leg = await repo.legByKey(client, key, true);
      if (!leg || leg.state !== 'pending') return;
      const f = await repo.financing(client, leg.financing_id);
      await transition(client, audit, {
        entity: 'settlement_leg', id: leg.id, to: 'failed', actor: SYSTEM, markId: f.mark_id,
        auditEvent: 'settlement_leg_failed', reason: `Zamtel did not accept the payout: ${code}`,
      });
    });
  }

  /**
   * Takes a financing off hold after a person's review, inside the caller's transaction: back to the
   * state it was held from, and, if the buyer paid while it was held, settlement starts on that money.
   * Returns the legs to send with sendLegs() once the transaction commits.
   */
  async function resumeFromHold(client, financingId, { actor, reason, requestId }) {
    let f = await repo.financing(client, financingId, true);
    if (f.state !== 'on_hold') throw new ApiError(409, 'NOT_ON_HOLD', `This financing is ${f.state}, not on hold`);
    await transition(client, audit, {
      entity: 'financing', id: f.id, to: f.held_from, actor, markId: f.mark_id, requestId, reason,
      auditEvent: 'financing_resumed', fields: { held_from: null },   // 005 also clears it itself
    });
    f = await repo.financing(client, financingId, true);
    const collected = BigInt(f.collected_ngwee);
    if (collected === 0n) return [];
    if (['awaiting_buyer_payment', 'overdue'].includes(f.state)) await startSettlement(client, f, `${toKwacha(collected)} received while on hold`);
    else if (!['payment_received', 'settlement_processing'].includes(f.state)) return [];
    // One collection at a time, oldest first: a payout leg may never exceed the payment it hangs on
    // (several part-payments can arrive while on hold), so each gets the share its own money adds.
    const legs = [];
    let running = 0n;
    for (const c of await repo.collectionsInOrder(client, f.id)) {
      running += BigInt(c.amount_ngwee);
      if (!c.has_legs) legs.push(...await instructLegs(client, f, c, running));
    }
    return legs;
  }

  async function onLegPayout(event) {
    return db.withTransaction(async (client) => {
      const leg = await repo.legByKey(client, event.idempotency_key, true);
      const f = await repo.financing(client, leg.financing_id, true);
      const base = { entity: 'settlement_leg', id: leg.id, actor: SYSTEM, markId: f.mark_id };

      if (event.event === 'payout.failed') {
        if (leg.state !== 'pending') return { duplicate: true };
        await transition(client, audit, { ...base, to: 'failed', auditEvent: 'settlement_leg_failed', reason: event.reason ?? 'Payout failed' });
        return { duplicate: false };
      }

      if (leg.state === 'completed') return { duplicate: true };
      if (toNgwee(event.amount) !== BigInt(leg.amount_ngwee)) {
        throw new ApiError(422, 'AMOUNT_MISMATCH', `Zamtel paid ${event.amount}, expected ${kw(leg.amount_ngwee)}`);
      }
      if (leg.state === 'failed') {
        // attempts is set here, so this works with or without migration 005.
        await transition(client, audit, {
          ...base, to: 'pending', auditEvent: 'settlement_leg_retried', reason: 'Zamtel retried the payout',
          fields: { attempts: leg.attempts + 1 },
        });
      }
      await transition(client, audit, {
        ...base, to: 'completed', auditEvent: 'settlement_leg_completed', fields: { provider_ref: event.provider_ref },
      });
      const escrow = await repo.platformWallet(client, 'zamtel_collection');
      const line = { financingId: f.id, amountNgwee: leg.amount_ngwee, purpose: leg.leg, providerRef: event.provider_ref };
      await repo.insertLedger(client, { ...line, walletId: escrow.id, direction: 'debit' });
      await repo.insertLedger(client, { ...line, walletId: leg.destination_wallet_id, direction: 'credit' });

      // Settled only when the buyer has paid in full and every leg is completed.
      const legs = await repo.legsOf(client, f.id);
      const fullyPaid = BigInt(f.collected_ngwee) === BigInt(f.payable_ngwee);
      if (fullyPaid && f.state === 'settlement_processing' && legs.every((l) => l.state === 'completed')) {
        // Settled also means the records add up (FR-M-001). If they don't, it stays in
        // settlement_processing and the Zamtel-Admin checks it before anything is called settled.
        const check = reconcile(payableOf(f), quoteOf(f), settlementOf(f, legs));
        if (!check.balanced) {
          await flags.raise(client, {
            rule_code: 'RECONCILIATION_MISMATCH', assigned_role: 'zamtel_admin', mark_id: f.mark_id,
            invoice_id: f.invoice_id, financing_id: f.id, details: { mismatches: check.mismatches, simulated: true },
          });
          return { duplicate: false };
        }
        await transition(client, audit, { entity: 'financing', id: f.id, to: 'settled', actor: SYSTEM, markId: f.mark_id, auditEvent: 'settled' });
        if (['financed', 'overdue'].includes(f.invoice_status)) {
          await transition(client, audit, { entity: 'invoice', id: f.invoice_id, to: 'settled', actor: SYSTEM, markId: f.mark_id, auditEvent: 'invoice_settled' });
        }
      }
      return { duplicate: false };
    });
  }

  // ----------------------------------------------------------- views

  /** `legs`, when given, were loaded already (a list loads every financing's legs in one query, #25). */
  async function view(f, legs = null) {
    legs ??= await repo.legsOf(db, f.id);
    const collected = BigInt(f.collected_ngwee);
    const total = BigInt(f.payable_ngwee);
    return {
      financing_id: f.id,
      mark_id: f.mark_id,
      state: f.state,
      held_from: f.held_from,
      invoice_total: kw(f.total_ngwee),
      // After a credit note review, the buyer may owe less than the invoice total.
      payable: kw(f.payable_ngwee),
      adjusted: f.adjusted,
      offer: {
        advance: kw(f.advance_ngwee), interest: kw(f.interest_ngwee), vat_set_aside: kw(f.vat_setaside_ngwee),
        operating: kw(f.operating_ngwee), repayment: kw(f.repayment_ngwee), due_date: f.due_date,
        term_days: days(f.requested_on, f.due_date), terms_note: TERMS_NOTE,
      },
      // The lender is never named (TD-04); its reason may be shown.
      decision: f.lender_decision ? { outcome: f.lender_decision, reason: f.lender_reason, decided_at: f.decided_at } : null,
      collected: toKwacha(collected),
      outstanding: toKwacha(total - collected),
      payouts: legs.map((l) => ({ leg: l.leg, amount: kw(l.amount_ngwee), state: l.state, attempts: l.attempts })),
      reconciliation: reconcile(payableOf(f), quoteOf(f), settlementOf(f, legs)),
      simulated: true,
    };
  }

  const canSee = (user, f) => ADMIN_ROLES.has(user.role) || (user.role === 'supplier' && f.supplier_business_id === user.businessId);

  return {
    /** POST /financing/quote (supplier). */
    async quote(user, rawMarkId) {
      const markId = normalizeMarkId(rawMarkId);
      const { inv, reasons } = await eligibility(db, user, markId);
      if (reasons.length) throw refuse(reasons);
      const q = quoteFor(inv);
      return {
        mark_id: markId, advance: q.advance_amount, interest: q.interest_amount, vat_set_aside: q.vat_wallet_amount,
        operating: q.operating_wallet_amount, repayment: q.repayment_amount, due_date: q.due_date, term_days: q.term_days,
        terms_note: TERMS_NOTE, consent_wording: CONSENT_WORDING,
      };
    },

    /**
     * POST /financing (supplier): accept the offer. Idempotent by invoice, not by an Idempotency-Key header
     * (backend-design rule 5): an invoice has at most one live financing, so a repeat for the same
     * invoice, with any key or none, returns the same financing (200) and sends nothing to the lender again.
     */
    async request(user, { mark_id: rawMarkId, accept, consent }, requestId) {
      if (accept !== true || consent !== true) {
        throw new ApiError(400, 'CONSENT_REQUIRED', 'Accept the offer and agree to share the invoice with the financing partner');
      }
      const markId = normalizeMarkId(rawMarkId);
      const outcome = await db.withTransaction(async (client) => {
        const own = await repo.invoiceForQuote(client, user.businessId, markId, true);
        const existing = own && (await repo.liveFinancingId(client, own.id));
        if (existing) return { id: existing, created: false };

        const { inv, reasons } = await eligibility(client, user, markId, true);
        if (reasons.length) throw refuse(reasons);
        const q = quoteFor(inv);
        const consentId = await repo.insertConsent(client, { businessId: user.businessId, userId: user.id, invoiceId: inv.id, wording: CONSENT_WORDING });
        const id = await repo.insertFinancing(client, {
          invoiceId: inv.id, supplierBusinessId: user.businessId, userId: user.id, consentId,
          advanceRateBp: rateToBp(q.advance_rate), interestRateBp: rateToBp(q.interest_rate), maxTermDays: terms.max_term_days,
          advanceNgwee: toNgwee(q.advance_amount).toString(), interestNgwee: toNgwee(q.interest_amount).toString(),
          vatNgwee: toNgwee(q.vat_wallet_amount).toString(), operatingNgwee: toNgwee(q.operating_wallet_amount).toString(),
          repaymentNgwee: toNgwee(q.repayment_amount).toString(), dueDate: q.due_date,
        });
        await audit.write(client, {
          event_type: 'financing_requested', mark_id: markId, actor: user.id, request_id: requestId,
          payload: { financing_id: id, advance: q.advance_amount, interest: q.interest_amount, consent_id: consentId },
        });
        await transition(client, audit, {
          entity: 'financing', id, to: 'pending_lender_decision', actor: { userId: user.id, kind: 'user' },
          auditEvent: 'financing_sent_to_lender', markId, requestId, fields: { lender_request_id: `fr_${id}` },
        });
        return { id, created: true };
      });

      if (outcome.created) await askLender(outcome.id, requestId);
      return { created: outcome.created, financing: await view(await repo.financing(db, outcome.id)) };
    },

    /** GET /financing (supplier: their own; admins: all). */
    async list(user, { limit }) {
      const scope = ADMIN_ROLES.has(user.role) ? 'admin' : 'supplier';
      const rows = await repo.list(scope, user.businessId, limit);
      const legs = await repo.legsOfMany(db, rows.map((f) => f.id));
      return { items: await Promise.all(rows.map((f) => view(f, legs.get(f.id)))) };
    },

    /** GET /financing/{id}. */
    async get(user, id) {
      const f = await repo.financing(db, id);
      if (!f || !canSee(user, f)) throw new ApiError(404, 'NOT_FOUND', `No financing ${id}`);
      return view(f);
    },

    /** GET /wallets (supplier). */
    async wallets(user) {
      const rows = await repo.walletsOf(user.businessId);
      // Both wallets' recent transactions in one query (#25).
      const recent = await repo.transactionsOfMany(rows.map((r) => r.wallet_id));
      const shape = (kind, extra = {}) => {
        const w = rows.find((r) => r.kind === kind);
        if (!w) return { wallet: null, balance: '0.00', status: null, transactions: [], ...extra };
        const txs = recent.get(w.wallet_id);
        return {
          wallet: w.provider_wallet_ref, balance: kw(w.balance_ngwee), status: w.status, ...extra,
          transactions: txs.map((t) => ({
            direction: t.direction, amount: kw(t.amount_ngwee), purpose: t.purpose, mark_id: t.mark_id,
            reference: t.provider_ref, at: t.created_at,
          })),
        };
      };
      return {
        operating: shape('supplier_operating'),
        // The VAT wallet is a set-aside, not the final VAT liability (BR-06); it only pays VAT.
        vat: shape('supplier_vat', { restricted: true }),
        simulated: true,
      };
    },

    /** POST /invoices/{mark_id}/payment (buyer): pay what is still owed into the Zamtel escrow. */
    async pay(user, rawMarkId, { payer_wallet }, idempotencyKey) {
      if (!idempotencyKey) throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header with every payment');
      const markId = normalizeMarkId(rawMarkId);
      const f = await repo.liveFinancingByMarkId(db, markId);
      if (!f) throw new ApiError(404, 'INVOICE_NOT_FOUND', `No financed invoice ${markId}`);
      const tpin = user.businessId && (await repo.businessTpin(user.businessId));
      if (tpin !== f.buyer_tpin) throw new ApiError(403, 'NOT_INVOICE_BUYER', 'Only the buyer named on this invoice can pay it');
      if (!PAYABLE.includes(f.state)) throw new ApiError(409, 'NOT_PAYABLE', `This invoice can't be paid now (${f.state})`);

      // One payment at a time (FR-G-008): a second tap with a new Idempotency-Key while Zamtel is
      // still collecting the first would otherwise take the money twice. The same key is a replay.
      const request = await db.withTransaction(async (client) => {
        const locked = await repo.financing(client, f.id, true);
        const same = await repo.paymentRequestByKey(client, idempotencyKey);
        if (same && same.financing_id !== f.id) {
          throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used for another payment');
        }
        if (same?.status === 'pending') return same;
        const owed = BigInt(locked.payable_ngwee) - BigInt(locked.collected_ngwee);
        if (owed <= 0n) throw new ApiError(409, 'ALREADY_PAID', 'This invoice is already paid in full');
        if (same) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', `This Idempotency-Key was already used (${same.status}). Use a new one`);

        const pending = await repo.pendingPaymentRequest(client, f.id);
        if (pending) {
          if (Number(pending.age_seconds) < paymentPendingMinutes * 60) {
            throw new ApiError(409, 'PAYMENT_IN_PROGRESS', 'A payment for this invoice is already being collected. Wait for it to finish', {
              reference: pending.provider_ref, started_at: new Date(pending.created_at).toISOString(),
            });
          }
          // Zamtel never confirmed it, so it no longer blocks. If its callback still comes, it is recorded
          // as usual or, if it would overpay, kept as an unmatched payment for the Zamtel-Admin.
          await repo.endPaymentRequest(client, pending.id, 'expired');
        }
        return repo.insertPaymentRequest(client, { financingId: f.id, userId: user.id, key: idempotencyKey, amountNgwee: owed.toString() });
      });

      const res = await zamtel.collection({
        mark_id: markId, payer_tpin: tpin, payer_wallet, amount: kw(request.amount_ngwee), idempotency_key: idempotencyKey,
      });
      if (!res.ok) {
        // Nothing was taken: the request ends, so the buyer can try again at once.
        await repo.endPaymentRequest(db, request.id, 'failed');
        if (res.error.retryable) throw new ApiError(503, 'ZAMTEL_UNAVAILABLE', 'Zamtel is not answering. Nothing was taken: try again shortly');
        throw new ApiError(422, res.error.code, res.error.message);
      }
      await repo.setPaymentRequestRef(db, request.id, res.data.provider_ref);
      return {
        status: res.data.status, collection_id: res.data.collection_id, reference: res.data.provider_ref,
        amount: res.data.amount, simulated: true,
      };
    },

    /** POST /callbacks/zamtel: signed events from Zamtel. A repeat answers 200 and does nothing. */
    async callback(rawBody, signature, event) {
      if (!callbackSecret) throw new ApiError(503, 'CALLBACKS_NOT_CONFIGURED', 'ZAMTEL_CALLBACK_SECRET is not set');
      if (!validSignature(rawBody, signature, callbackSecret)) {
        throw new ApiError(401, 'BAD_SIGNATURE', 'The callback signature is missing or wrong');
      }
      if (typeof event?.provider_ref !== 'string' || typeof event?.amount !== 'string') {
        throw new ApiError(400, 'VALIDATION_FAILED', 'provider_ref and amount are required');
      }

      if (event.event === 'collection.received') return onCollection(event);
      if (event.event === 'payout.completed' || event.event === 'payout.failed') {
        const key = String(event.idempotency_key ?? '');
        const dayOne = /^([0-9a-f-]{36}):(advance_operating|advance_vat)$/.exec(key);
        if (dayOne) return onAdvancePayout(dayOne[1], dayOne[2], event);
        if (await repo.legByKey(db, key)) return onLegPayout(event);
        const other = await onOtherPayout(event);   // e.g. a VAT payment (services/wallets.js)
        if (other) return other;
        throw new ApiError(422, 'UNKNOWN_REFERENCE', `No payout with key ${key}`);
      }
      throw new ApiError(400, 'UNKNOWN_EVENT', `Unknown event ${event.event}`);
    },

    // For the follow-up jobs (next PR) and tests.
    askLender,
    applyLenderAnswer,
    disburse,
    // For the credit-note review (services/credit-note-review.js).
    resumeFromHold,
    sendLegs,
    legNotAccepted,
    /** The rules engine's recalculation for a financing after credit notes: [{ credit_note_id, net_amount, vat_amount }]. */
    creditNoteImpact: (f, notes) => applyCreditNotes(invoiceOf(f), quoteOf(f), notes.map((n) => ({ ...n, original_mark_id: f.mark_id }))),
  };
}
