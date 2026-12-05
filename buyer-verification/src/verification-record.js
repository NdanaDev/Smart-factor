// Verification record for an invoice (FR-C-007, FR-B-004, DR-02).
//
// A record is the result of one verification attempt: every check that ran, the raw source
// response behind each check, the overall outcome and the authoritative invoice fields from ZRA.
// Records are frozen once built; a new attempt creates a new record, so the history is kept.
import { randomUUID } from 'node:crypto';
import { normalizeMarkId } from './mark-id.js';

// Invoice status values agreed in issue #5 (point 7). While an attempt is pending, the invoice stays `submitted`.
export const OUTCOMES = Object.freeze({
  VERIFIED: 'verified',
  VERIFICATION_FAILED: 'verification_failed', // a check failed for good: reject the invoice (FR-C-004, FR-C-005, FR-C-006)
  PENDING: 'pending', // a service was down or slow: try again, never assume success (IR-A-006)
});

// Authoritative fields copied from the VSDC record (DR-02). Anything else in the response stays in `source`.
const INVOICE_FIELDS = [
  'mark_id', 'invoice_number', 'supplier_tpin', 'buyer_tpin', 'supplier_name', 'buyer_name',
  'issue_date', 'due_date', 'net_amount', 'vat_amount', 'gross_amount', 'vat_rate',
];

// Turns a VSDC client result (see vsdc-client.js) into a check.
// `passed` is true, false, or null when the service could not answer.
export function checkFromVsdc(name, result) {
  if (result.ok) return { name, passed: true, code: null, message: null, source: result.source };
  return {
    name,
    passed: result.error.retryable ? null : false,
    code: result.error.code,
    message: result.error.message,
    source: result.source,
  };
}

export function createVerificationRecord({ markId, checks, invoice = null, actor = 'system', now = new Date(), id = randomUUID() }) {
  if (typeof markId !== 'string' || markId.trim() === '') throw new Error('createVerificationRecord: markId is required');
  if (!Array.isArray(checks) || checks.length === 0) throw new Error('createVerificationRecord: at least one check is required');
  for (const check of checks) {
    if (!check?.name || ![true, false, null].includes(check.passed)) {
      throw new Error(`createVerificationRecord: invalid check ${JSON.stringify(check?.name)}`);
    }
  }

  const failed = checks.find((c) => c.passed === false);
  const waiting = checks.find((c) => c.passed === null);
  const outcome = failed ? OUTCOMES.VERIFICATION_FAILED : waiting ? OUTCOMES.PENDING : OUTCOMES.VERIFIED;
  const deciding = failed ?? waiting;

  return deepFreeze(structuredClone({
    verification_id: id,
    mark_id: normalizeMarkId(markId),
    outcome,
    reason_code: deciding?.code ?? null,
    reason_message: deciding?.message ?? null,
    // Only a verified record carries invoice values the rest of the platform may rely on.
    invoice: outcome === OUTCOMES.VERIFIED && invoice ? pick(invoice, INVOICE_FIELDS) : null,
    simulation: checks.some((c) => c.source?.simulation),
    checks,
    actor,
    created_at: now.toISOString(),
  }));
}

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
