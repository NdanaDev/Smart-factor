// FR-C-005, FR-I-002: reject an invoice when what the supplier entered differs from the ZRA record.
// Amounts always come from ZRA, so the check compares only what the supplier types alongside the Mark ID.
// Run it after a successful VSDC lookup, with the lookup's invoice.

export const MISMATCH_CHECK = 'details_match';

// Fields the supplier enters, agreed in issue #5 (point 4) and docs/api-contract.md ("Invoice submission").
// Changing what is compared means editing this list; the comparisons below already support all four.
export const MISMATCH_FIELDS = Object.freeze(['buyer_tpin', 'gross_amount']);

const LABELS = { buyer_tpin: 'buyer TPIN', gross_amount: 'total amount', vat_amount: 'VAT amount', issue_date: 'invoice date' };

const COMPARE = {
  buyer_tpin: { parse: (v) => (/^\d{10}$/.test(v) ? v : null) },
  gross_amount: { parse: toCents },
  vat_amount: { parse: toCents },
  issue_date: { parse: (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null) },
};

export function checkMismatch(submitted, vsdcInvoice, fields = MISMATCH_FIELDS) {
  const invalid = [];
  const mismatched = [];
  const compared = {};

  for (const field of fields) {
    const compare = COMPARE[field];
    if (!compare) throw new Error(`checkMismatch: no comparison for ${field}`);
    const raw = typeof submitted?.[field] === 'string' ? submitted[field].trim() : submitted?.[field];
    const mine = typeof raw === 'string' ? compare.parse(raw) : null;
    const zra = compare.parse(String(vsdcInvoice?.[field] ?? ''));
    if (zra === null) throw new Error(`checkMismatch: VSDC invoice has no valid ${field}`);

    if (mine === null) { invalid.push(field); continue; }
    compared[field] = { submitted: raw, matches: mine === zra };
    if (mine !== zra) mismatched.push(field);
  }

  if (invalid.length) {
    return result(false, 'INVALID_INPUT', `Enter a valid ${list(invalid)}`, { fields: invalid });
  }
  if (mismatched.length) {
    // Names the fields but not the ZRA values, so the check cannot be used to look them up.
    // The ZRA values stay in the invoice_lookup check's source for reviewers.
    return result(false, 'DETAILS_MISMATCH', `The ${list(mismatched)} you entered ${mismatched.length > 1 ? 'do' : 'does'} not match the ZRA record`,
      { fields: mismatched, compared });
  }
  return result(true, null, null, { fields: [], compared });
}

// "116000", "116000.5" and "116000.50" are all 11600050 cents. No floating point.
function toCents(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) return null;
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

const list = (fields) => {
  const names = fields.map((f) => LABELS[f]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
};

const result = (passed, code, message, source) => ({ name: MISMATCH_CHECK, passed, code, message, source });
