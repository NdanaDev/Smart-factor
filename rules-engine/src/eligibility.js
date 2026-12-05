import { RulesError } from './money.js';
import { checkTerm } from './dates.js';
import { resolveTerms } from './terms.js';

// Can this invoice be financed? (BR-01, BR-02, BR-09, FR-D-007, FR-E-008, TD-06)
// Statuses and commitment values follow docs/financing-design.md section 4.

const STATUS_REASONS = {
  submitted: 'NOT_VERIFIED',
  verification_failed: 'NOT_VERIFIED',
  verified: 'BUYER_NOT_CONFIRMED',
  buyer_confirmed: null,
  financed: 'ALREADY_FINANCED',
  settled: 'ALREADY_FINANCED',
  disputed: 'BUYER_DISPUTED',
  frozen: 'INVOICE_FROZEN',
  overdue: 'INVOICE_OVERDUE',
};

/**
 * @param {{
 *   status: string,               invoice status
 *   commitment: string,           "none" | "committed"
 *   supplier_compliance: string,  "compliant" | "non_compliant" (set by the ZRA-Admin)
 *   today: string, due_date: string,  ISO dates; due_date from the buyer commitment
 *   max_term_days?: number
 * }} input
 * @returns {{ eligible: boolean, reasons: string[] }} every reason that applies,
 *   as stable codes; empty when eligible.
 */
export function checkEligibility(input) {
  const reasons = [];
  const status = input?.status;

  if (!(status in STATUS_REASONS)) {
    reasons.push('UNKNOWN_STATUS');
  } else if (STATUS_REASONS[status]) {
    reasons.push(STATUS_REASONS[status]);
  }
  if (input?.commitment !== 'committed') reasons.push('NO_PAYMENT_COMMITMENT');
  if (input?.supplier_compliance !== 'compliant') reasons.push('SUPPLIER_NON_COMPLIANT');

  try {
    const { max_term_days } = resolveTerms(
      input?.max_term_days === undefined ? {} : { max_term_days: input.max_term_days },
    );
    checkTerm({ today: input?.today, due_date: input?.due_date, max_term_days });
  } catch (err) {
    if (!(err instanceof RulesError)) throw err;
    reasons.push(err.code); // TERM_TOO_LONG, DUE_DATE_PASSED, INVALID_DATE, INVALID_TERMS
  }

  return { eligible: reasons.length === 0, reasons };
}
