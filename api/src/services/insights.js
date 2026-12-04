import { RulesError, quoteAdvance, toKwacha } from '../../../rules-engine/src/index.js';
import { ApiError } from '../middleware/errors.js';
import { oldestUnpaid } from './oversight.js';

// Business insights (docs/backend-design.md §3.2 GET /insights; FR-K-001 to FR-K-009).
// Simple, transparent rules over the caller's own records, no model:
//   supplier: what buyers owe, when money is expected, cash now, VAT to pay,
//             invoices that could be financed, and hints;
//   buyer:    what they owe, when it is due, what is waiting on them, and hints.
// Every figure says whether it is an estimate (FR-K-008) and every hint says
// why (FR-K-007). Nothing here is a credit decision or a tax determination
// (FR-K-009): the financing partner decides, and the VAT return decides what is owed.

const ESTIMATE_NOTE = 'Estimates are based on your records on Smart-Factor today. They are not guarantees.';
const FINANCED = new Set([
  'advance_disbursed', 'awaiting_buyer_payment', 'overdue', 'payment_received', 'settlement_processing', 'on_hold', 'under_review',
]);
const BUCKETS = ['overdue', 'next_30_days', 'days_31_to_60', 'days_61_to_90', 'later', 'no_date_yet'];

const big = (s) => BigInt(s ?? 0);
const kw = (n) => toKwacha(n < 0n ? 0n : n);
/** 11600000n -> "K116,000.00", for sentences people read. */
const money = (n) => { const [w, c] = kw(n).split('.'); return `K${w.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${c}`; };
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const shareOf = (part, whole) => (whole > 0n ? Number((part * 100n) / whole) : 0);

function bucketOf(due, today) {
  if (!due) return 'no_date_yet';
  const d = daysBetween(today, due);
  if (d < 0) return 'overdue';
  if (d <= 30) return 'next_30_days';
  if (d <= 60) return 'days_31_to_60';
  if (d <= 90) return 'days_61_to_90';
  return 'later';
}

function stageOf(inv) {
  if (inv.status === 'overdue') return 'overdue';
  if (inv.status === 'disputed') return 'disputed';
  if (inv.status === 'financed' || inv.status === 'frozen') return 'financed';
  if (inv.status === 'buyer_confirmed') return 'committed';
  return 'awaiting_buyer';   // verified: no decision yet, or a question asked
}

function sumByBucket(rows, amountOf, today) {
  const out = Object.fromEntries(BUCKETS.map((b) => [b, 0n]));
  for (const r of rows) out[bucketOf(r.committed_due_date, today)] += amountOf(r);
  return Object.fromEntries(BUCKETS.map((b) => [b, kw(out[b])]));
}

const countBy = (rows, key) => rows.reduce((acc, r) => ({ ...acc, [key(r)]: (acc[key(r)] ?? 0) + 1 }), {});

/** What a supplier still receives for an invoice: everything still owed, less what the lender is repaid first. */
function supplierExpects(inv) {
  const owed = big(inv.total_ngwee) - big(inv.collected_ngwee);
  if (!FINANCED.has(inv.financing_state)) return owed;
  const lenderStillDue = big(inv.repayment_ngwee) - big(inv.collected_ngwee);
  return owed - (lenderStillDue > 0n ? lenderStillDue : 0n);
}

export function createInsightService({ repo }) {
  async function supplier(user, today) {
    const [business, invoices, wallets, allocations] = await Promise.all([
      repo.business(user.businessId), repo.supplierInvoices(user.businessId), repo.wallets(user.businessId), repo.vatAllocations(user.businessId),
    ]);
    const owed = invoices.reduce((s, i) => s + big(i.total_ngwee) - big(i.collected_ngwee), 0n);
    const expected = sumByBucket(invoices, supplierExpects, today);
    const operating = big(wallets?.operating_ngwee);
    const vatBalance = big(wallets?.vat_ngwee);
    const vatPending = big(wallets?.vat_pending_ngwee);
    const vatPaid = allocations.reduce((s, a) => s + big(a.amount_ngwee), 0n) - vatBalance;   // debited from the VAT wallet
    const { outstanding: vatToPay, oldest_unpaid: oldestVat } = oldestUnpaid(allocations, vatPaid + vatPending);

    // Invoices the buyer has committed to and nobody has financed yet: an indicative advance (FR-K-009: not an offer).
    const canFinance = business.compliance_status === 'compliant' && business.tpin_status !== 'rejected';
    const opportunities = [];
    for (const inv of invoices) {
      if (!canFinance || inv.status !== 'buyer_confirmed' || inv.financing_state || !inv.committed_due_date) continue;
      try {
        const q = quoteAdvance(
          { mark_id: inv.mark_id, net_amount: kw(big(inv.net_ngwee)), vat_amount: kw(big(inv.vat_ngwee)), gross_amount: kw(big(inv.total_ngwee)) },
          { today, due_date: inv.committed_due_date });
        opportunities.push({ mark_id: inv.mark_id, number: inv.number, indicative_advance: q.advance_amount, due_date: inv.committed_due_date });
      } catch (err) {
        if (!(err instanceof RulesError)) throw err;   // e.g. more than 90 days away: not eligible, not an error
      }
    }
    const indicative = opportunities.reduce((s, o) => s + big(o.indicative_advance.replace('.', '')), 0n);

    // Who owes the most (concentration).
    const byBuyer = new Map();
    for (const i of invoices) byBuyer.set(i.counterparty, (byBuyer.get(i.counterparty) ?? 0n) + big(i.total_ngwee) - big(i.collected_ngwee));
    const [topBuyer, topOwed] = [...byBuyer.entries()].sort((a, b) => (b[1] > a[1] ? 1 : -1))[0] ?? [null, 0n];

    const stages = countBy(invoices, stageOf);
    const next30 = big(expected.next_30_days.replace('.', ''));
    const overdue = big(expected.overdue.replace('.', ''));
    const hints = [];
    const hint = (code, severity, message, because, estimate = false) => hints.push({ code, severity, message, estimate, because });

    if (overdue > 0n) {
      hint('OVERDUE_RECEIVABLES', 'warning', `Buyers are late with ${money(overdue)} you expected to receive.`,
        invoices.filter((i) => bucketOf(i.committed_due_date, today) === 'overdue').map((i) => `${i.number}: due ${i.committed_due_date} (${i.counterparty})`));
    }
    if (vatToPay > 0n && oldestVat) {
      const late = today > oldestVat.due_by;
      hint(late ? 'VAT_LATE' : 'VAT_DUE', late ? 'warning' : 'info',
        late ? `VAT set aside for ${oldestVat.mark_id ?? 'an invoice'} was due by ${oldestVat.due_by}. Pay it from your VAT wallet.`
          : `Pay ${money(vatToPay)} of VAT set aside by ${oldestVat.due_by}.`,
        [`VAT wallet ${money(vatBalance)}, of which ${money(vatPending)} is already on its way`, `VAT set aside in a month is due by the 18th of the next month`,
          'The VAT return decides what you owe; the VAT wallet is a set-aside']);
    }
    if (opportunities.length) {
      hint('FINANCING_AVAILABLE', 'info',
        `You could get about ${money(indicative)} now by financing ${opportunities.length} invoice${opportunities.length > 1 ? 's' : ''}.`,
        [...opportunities.map((o) => `${o.number}: committed by the buyer, due ${o.due_date}`),
          '80% of the net amount, 2% interest; the financing partner decides, and credit notes are checked when you ask'], true);
    }
    if (owed > 0n && topBuyer && shareOf(topOwed, owed) >= 60) {
      hint('ONE_BUYER', 'info', `${shareOf(topOwed, owed)}% of what you are owed depends on ${topBuyer}.`,
        [`${topBuyer} owes ${money(topOwed)} of ${money(owed)}`], true);
    }
    if (stages.awaiting_buyer) {
      hint('WAITING_ON_BUYERS', 'info', `${stages.awaiting_buyer} invoice${stages.awaiting_buyer > 1 ? 's are' : ' is'} waiting for the buyer to confirm delivery.`,
        invoices.filter((i) => stageOf(i) === 'awaiting_buyer').map((i) => `${i.number} (${i.counterparty})${i.decision === 'clarification_requested' ? ': the buyer asked a question' : ''}`));
    }
    if (stages.disputed) {
      hint('DISPUTED', 'warning', `${stages.disputed} invoice${stages.disputed > 1 ? 's were' : ' was'} disputed by the buyer.`,
        invoices.filter((i) => i.status === 'disputed').map((i) => `${i.number} (${i.counterparty})`));
    }
    if (owed > 0n && operating === 0n && next30 === 0n) {
      hint('NOTHING_EXPECTED_SOON', 'warning', 'No money is expected in the next 30 days.',
        ['Operating wallet K0.00', `Nothing you are owed is due within 30 days of ${today}`], true);
    }

    return {
      receivables: { owed_by_buyers: kw(owed), invoices: invoices.length, by_stage: stages, estimate: false },
      expected_receipts: {
        ...expected, estimate: true,
        explanation: 'By the due date each buyer committed to; for financed invoices, what is left after the financing partner is repaid.',
      },
      cash: {
        operating_wallet: kw(operating), expected_next_30_days: kw(next30), estimate: true,
        explanation: 'Operating wallet now, plus what buyers have committed to pay you within 30 days.',
      },
      vat: {
        vat_wallet: kw(vatBalance), on_its_way: kw(vatPending), to_pay: kw(vatToPay), due_by: oldestVat?.due_by ?? null, estimate: false,
        explanation: 'The VAT wallet is a set-aside, not your final VAT liability: the VAT return decides what you owe.',
      },
      financing: {
        eligible_invoices: opportunities, indicative_advance: kw(indicative), estimate: true,
        explanation: canFinance ? 'Indicative only. The licensed financing partner decides.' : 'New financing is blocked until your TPIN and compliance are in order.',
      },
      hints,
    };
  }

  async function buyer(user, today) {
    const business = await repo.business(user.businessId);
    const invoices = await repo.buyerInvoices(business.tpin);
    const owed = (i) => big(i.total_ngwee) - big(i.collected_ngwee);
    const committed = invoices.filter((i) => i.committed_due_date);
    const due = sumByBucket(committed, owed, today);
    const toDecide = invoices.filter((i) => stageOf(i) === 'awaiting_buyer');
    const soon = committed.filter((i) => { const d = daysBetween(today, i.committed_due_date); return d >= 0 && d <= 7; });
    const late = committed.filter((i) => bucketOf(i.committed_due_date, today) === 'overdue');
    const hints = [];
    const hint = (code, severity, message, because) => hints.push({ code, severity, message, estimate: false, because });
    const total = (rows) => rows.reduce((s, i) => s + owed(i), 0n);

    if (late.length) {
      hint('OVERDUE_PAYABLES', 'warning', `You are late paying ${money(total(late))}.`, late.map((i) => `${i.number}: due ${i.committed_due_date} (${i.counterparty})`));
    }
    if (soon.length) {
      hint('PAYMENTS_DUE_SOON', 'info', `${money(total(soon))} is due within 7 days.`, soon.map((i) => `${i.number}: due ${i.committed_due_date} (${i.counterparty})`));
    }
    if (toDecide.length) {
      hint('INVOICES_TO_REVIEW', 'info', `${toDecide.length} invoice${toDecide.length > 1 ? 's are' : ' is'} waiting for you to confirm delivery.`,
        toDecide.map((i) => `${i.number} from ${i.counterparty}`));
    }
    return {
      payables: { committed: kw(total(committed)), invoices: invoices.length, by_stage: countBy(invoices, stageOf), estimate: false },
      due: { ...due, estimate: false, explanation: 'By the due date you committed to.' },
      hints,
    };
  }

  return {
    /** GET /insights?as_of= */
    async get(user, { as_of = null } = {}) {
      if (!['supplier', 'buyer'].includes(user.role)) throw new ApiError(403, 'FORBIDDEN', 'Insights are for suppliers and buyers');
      if (!user.businessId) throw new ApiError(403, 'NO_BUSINESS', 'This account has no business yet');
      const today = as_of ?? (await repo.today());
      const body = user.role === 'supplier' ? await supplier(user, today) : await buyer(user, today);
      return { role: user.role, as_of: today, ...body, note: ESTIMATE_NOTE, simulated: true };
    },
  };
}
