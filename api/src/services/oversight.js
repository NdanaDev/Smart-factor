import { toKwacha } from '../../../rules-engine/src/index.js';

// The ZRA-Admin's oversight dashboard (docs/backend-design.md §3.5):
//   GET /oversight      totals: invoices, financing, VAT, compliance, flags, audit
//   GET /oversight/vat  per supplier: VAT set aside, paid, pending, and whether it is late
//
// "Late" follows the VAT return: VAT set aside in a month is due by the 18th of
// the next month. Payments (completed or on their way) cover the oldest VAT
// first; a supplier is late when VAT set aside before a passed due date is
// still not covered. The VAT wallet is a set-aside, not the final VAT
// liability (BR-07): this shows follow-up work, not what is owed to ZRA.

export const VAT_DUE_DAY = 18;
const kw = (ngwee) => toKwacha(BigInt(ngwee));

/** 'YYYY-MM-DD' of the 18th of the month after `onDate`. */
export function vatDueBy(onDate) {
  const [y, m] = onDate.split('-').map(Number);
  const next = new Date(Date.UTC(y, m, VAT_DUE_DAY));   // month m is already "next" (0-based)
  return next.toISOString().slice(0, 10);
}

/**
 * Applies what was paid (or is on its way) to the oldest allocations first.
 * @returns {{ outstanding: bigint, oldest_unpaid: null | { on_date, due_by, mark_id, amount } }}
 */
export function oldestUnpaid(allocations, coveredNgwee) {
  let covered = coveredNgwee;
  let outstanding = 0n;
  let oldest = null;
  for (const a of allocations) {
    const amount = BigInt(a.amount_ngwee);
    const used = covered >= amount ? amount : covered;
    covered -= used;
    const left = amount - used;
    if (left > 0n) {
      outstanding += left;
      oldest ??= { on_date: a.on_date, due_by: vatDueBy(a.on_date), mark_id: a.mark_id ?? null, amount: toKwacha(left) };
    }
  }
  return { outstanding, oldest_unpaid: oldest };
}

export function createOversightService({ repo, today = () => new Date().toISOString().slice(0, 10) }) {
  return {
    /** GET /oversight */
    async overview() {
      const o = await repo.overview();
      const inv = (...s) => s.reduce((sum, k) => sum + (o.invoices[k] ?? 0), 0);
      const fin = (...s) => s.reduce((sum, k) => sum + (o.financing[k] ?? 0), 0);
      const allocated = BigInt(o.vat.allocated_ngwee);
      const paid = BigInt(o.vat.paid_ngwee);
      const late = (await this.vat({})).totals.suppliers_late;
      return {
        invoices: {
          registered: inv(...Object.keys(o.invoices)),
          awaiting_buyer: inv('verified'),
          confirmed: inv('buyer_confirmed'),
          disputed: inv('disputed'),
          financed: inv('financed'),
          frozen: inv('frozen'),
          overdue: inv('overdue'),
          settled: inv('settled'),
          registered_value: kw(o.invoiceValue.registered_ngwee),
          financed_value: kw(o.invoiceValue.financed_ngwee),
        },
        financing: {
          requested: fin(...Object.keys(o.financing)),
          waiting_on_lender: fin('requested', 'pending_lender_decision', 'referred'),
          active: fin('approved', 'advance_disbursed', 'awaiting_buyer_payment', 'payment_received', 'settlement_processing'),
          overdue: fin('overdue'),
          on_hold: fin('on_hold', 'under_review'),
          settled: fin('settled'),
          declined_or_failed: fin('declined', 'failed'),
        },
        vat: {
          allocated: toKwacha(allocated),
          paid: toKwacha(paid),
          pending: kw(o.vat.pending_ngwee),
          not_yet_paid: toKwacha(allocated - paid),
          suppliers_late: late,
        },
        compliance: o.businesses,
        flags: { ...o.flagTotals, open_by_rule: o.flagsOpen },
        audit: o.audit,
        simulated: true,
      };
    },

    /** GET /oversight/vat?late=&as_of= */
    async vat({ late = null, as_of = null }) {
      const asOf = as_of ?? today();
      const [suppliers, allocations] = await Promise.all([repo.vatSuppliers(), repo.vatAllocations()]);
      const byWallet = new Map();
      for (const a of allocations) byWallet.set(a.wallet_id, [...(byWallet.get(a.wallet_id) ?? []), a]);

      const items = suppliers.map((s) => {
        const mine = byWallet.get(s.wallet_id) ?? [];
        const allocated = mine.reduce((sum, a) => sum + BigInt(a.amount_ngwee), 0n);
        const paid = BigInt(s.paid_ngwee);
        const pending = BigInt(s.pending_ngwee);
        const { outstanding, oldest_unpaid } = oldestUnpaid(mine, paid + pending);
        return {
          business_id: s.id, tpin: s.tpin, name: s.name, tpin_status: s.tpin_status, compliance_status: s.compliance_status,
          vat_allocated: toKwacha(allocated),
          vat_paid: toKwacha(paid),
          vat_pending: toKwacha(pending),
          vat_balance: kw(s.balance_ngwee),
          outstanding: toKwacha(outstanding),
          oldest_unpaid,
          late: oldest_unpaid !== null && asOf > oldest_unpaid.due_by,
          last_paid_at: s.last_paid_at,
        };
      });
      // Late first, then the most outstanding.
      items.sort((a, b) => (b.late - a.late) || Number(BigInt(b.outstanding.replace('.', '')) - BigInt(a.outstanding.replace('.', ''))) || a.name.localeCompare(b.name));
      const shown = late === null ? items : items.filter((i) => i.late === late);
      const sum = (key) => toKwacha(items.reduce((t, i) => t + BigInt(i[key].replace('.', '')), 0n));
      return {
        as_of: asOf,
        due_day: VAT_DUE_DAY,
        totals: {
          suppliers: items.length,
          suppliers_late: items.filter((i) => i.late).length,
          vat_allocated: sum('vat_allocated'),
          vat_paid: sum('vat_paid'),
          vat_pending: sum('vat_pending'),
          outstanding: sum('outstanding'),
        },
        items: shown,
        note: 'The VAT wallet is a set-aside, not the final VAT liability; the VAT return decides what is owed.',
        simulated: true,
      };
    },
  };
}
