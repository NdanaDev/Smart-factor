import { RulesError, applyRate, toKwacha, toNgwee } from './money.js';
import { readInvoiceAmounts } from './invoice.js';
import { resolveTerms } from './terms.js';
import { checkTerm } from './dates.js';

/**
 * Day-1 financing offer for a verified, buyer-committed invoice
 * (FR-E-002, FR-E-003, FR-F-001; docs/financing-design.md section 7).
 *
 * - advance   = advance_rate × net
 * - interest  = interest_rate × advance (flat for the whole term)
 * - VAT share = the invoice VAT, set aside out of the advance (never more than the advance)
 * - operating = advance − VAT share (what the supplier can spend today)
 * - repayment = advance + interest (what the lender gets from the buyer's payment)
 *
 * Worked example: K100,000 net + K16,000 VAT at 80% / 2% gives advance 80,000,
 * interest 1,600, VAT 16,000, operating 64,000, repayment 81,600.
 *
 * The VAT share is a set-aside, not the supplier's final VAT liability (BR-06).
 *
 * @param invoice the verified invoice (amounts from VSDC, never typed by the user)
 * @param dates   { today, due_date } as ISO dates; due_date is the buyer's committed date
 * @param terms   overrides for DEFAULT_TERMS
 */
export function quoteAdvance(invoice, dates, terms = {}) {
  const resolved = resolveTerms(terms);
  const amounts = readInvoiceAmounts(invoice);
  const termDays = checkTerm({ ...dates, max_term_days: resolved.max_term_days });
  const advance = applyRate(amounts.net, resolved.advance_rate);
  return buildQuote(amounts, advance, resolved.advance_rate, resolved.interest_rate, {
    due_date: dates.due_date,
    term_days: termDays,
  });
}

/**
 * The lender's decision replaces the indicative offer (financing-design section 2).
 * The lender may approve less than requested; everything is recalculated from
 * the approved amount with the same rules. The lender's own interest and
 * repayment figures must match ours to the ngwee, or the decision is refused
 * for review instead of silently trusted.
 *
 * @param invoice  the verified invoice
 * @param quote    the offer sent to the lender (output of quoteAdvance)
 * @param decision the lender's response: { decision, approved_amount, interest_amount?, repayment_amount? }
 */
export function applyLenderDecision(invoice, quote, decision) {
  if (decision?.decision !== 'approved') {
    throw new RulesError('LENDER_NOT_APPROVED', `The lender's decision is ${decision?.decision}, not approved`);
  }
  const approved = toNgwee(decision.approved_amount);
  const requested = toNgwee(quote.advance_amount);
  if (approved <= 0n) throw new RulesError('INVALID_AMOUNT', 'approved_amount must be greater than zero');
  if (approved > requested) {
    throw new RulesError(
      'APPROVED_ABOVE_REQUESTED',
      `Lender approved ${toKwacha(approved)}, more than the ${toKwacha(requested)} requested`,
    );
  }

  const result = buildQuote(readInvoiceAmounts(invoice), approved, quote.advance_rate, quote.interest_rate, {
    due_date: quote.due_date,
    term_days: quote.term_days,
  });
  for (const field of ['interest_amount', 'repayment_amount']) {
    if (decision[field] != null && toNgwee(decision[field]) !== toNgwee(result[field])) {
      throw new RulesError(
        'LENDER_TERMS_MISMATCH',
        `Lender's ${field} ${decision[field]} does not match the calculated ${result[field]}`,
      );
    }
  }
  return result;
}

function buildQuote({ vat, gross }, advance, advanceRate, interestRate, term) {
  const interest = applyRate(advance, interestRate);
  const repayment = advance + interest;
  const vatSetAside = vat < advance ? vat : advance;

  if (repayment > gross) {
    throw new RulesError(
      'REPAYMENT_EXCEEDS_INVOICE',
      `Repayment ${toKwacha(repayment)} is more than the invoice total ${toKwacha(gross)}`,
    );
  }

  return {
    advance_amount: toKwacha(advance),
    interest_amount: toKwacha(interest),
    vat_wallet_amount: toKwacha(vatSetAside),
    operating_wallet_amount: toKwacha(advance - vatSetAside),
    repayment_amount: toKwacha(repayment),
    advance_rate: advanceRate,
    interest_rate: interestRate,
    due_date: term.due_date,
    term_days: term.term_days,
  };
}
