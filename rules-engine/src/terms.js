import { RulesError } from './money.js';

// Financing terms (BR-05: configurable, never hard-coded in screens).
// Confirmed in docs/financing-design.md section 2 (4 December 2026).
// Rates are decimal strings so they stay exact.

export const DEFAULT_TERMS = Object.freeze({
  /** Share of the invoice's net amount advanced on Day 1. */
  advance_rate: '0.80',
  /** Lender interest: a flat share of the advance for the whole term (not monthly). */
  interest_rate: '0.02',
  /** Longest allowed time from today to the buyer's due date. */
  max_term_days: 90,
});

export function resolveTerms(terms = {}) {
  const resolved = { ...DEFAULT_TERMS, ...terms };
  if (!Number.isInteger(resolved.max_term_days) || resolved.max_term_days <= 0) {
    throw new RulesError('INVALID_TERMS', 'max_term_days must be a whole number of days above zero');
  }
  return resolved;
}
