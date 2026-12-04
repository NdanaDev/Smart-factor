import { toKwacha } from '../../../rules-engine/src/money.js';

// Fraud and risk rules (FR-I-006, FR-I-009, FR-I-010). A rule never rejects
// anything: it returns why an invoice deserves a person's look, and the caller
// raises a review flag (lib/flags.js). A flag is a reason to check, not proof.

export const DEFAULT_RISK_SETTINGS = Object.freeze({
  /** An invoice above this many times the supplier's average is unusual. */
  unusualMultiplier: 3,
  /** Registered invoices needed before the supplier's own average is used. */
  unusualMinHistory: 3,
  /** Until then, an invoice above this total (kwacha) is unusual. */
  unusualFirstLimit: '500000.00',
});

const toNgweeBig = (kwacha) => BigInt(kwacha.replace('.', ''));

/**
 * FR-I-006: is this invoice's value far above the supplier's usual invoices?
 * Compares with the supplier's other registered invoices (verified or later).
 * @returns null, or the details for an UNUSUAL_VALUE flag
 */
export async function unusualValue(client, { invoiceId, supplierBusinessId, totalNgwee }, settings = {}) {
  const s = { ...DEFAULT_RISK_SETTINGS, ...settings };
  const { rows: [h] } = await client.query(
    `SELECT count(*)::int AS n, coalesce(round(avg(total_ngwee)), 0)::text AS avg_ngwee, coalesce(max(total_ngwee), 0)::text AS max_ngwee
       FROM invoices
      WHERE supplier_business_id = $1 AND id <> $2 AND status NOT IN ('submitted', 'verification_failed')`,
    [supplierBusinessId, invoiceId]);
  const total = BigInt(totalNgwee);

  if (h.n >= s.unusualMinHistory) {
    const average = BigInt(h.avg_ngwee);
    if (total <= average * BigInt(s.unusualMultiplier)) return null;
    return {
      rule: 'supplier_baseline', invoice_total: toKwacha(total), baseline_average: toKwacha(average),
      baseline_largest: toKwacha(BigInt(h.max_ngwee)), baseline_invoices: h.n, multiplier: s.unusualMultiplier,
      because: `${toKwacha(total)} is more than ${s.unusualMultiplier} times this supplier's average of ${toKwacha(average)} over ${h.n} invoices`,
    };
  }
  const limit = toNgweeBig(s.unusualFirstLimit);
  if (total <= limit) return null;
  return {
    rule: 'new_supplier_limit', invoice_total: toKwacha(total), limit: s.unusualFirstLimit, baseline_invoices: h.n,
    because: `${toKwacha(total)} is above ${s.unusualFirstLimit} and this supplier has only ${h.n} earlier invoice${h.n === 1 ? '' : 's'} to compare with`,
  };
}
