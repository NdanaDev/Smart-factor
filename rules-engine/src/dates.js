import { RulesError } from './money.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** "2027-01-31" -> days since 1970-01-01. Refuses anything that isn't a real calendar date. */
export function isoDay(value, field) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof value === 'string' ? value : '');
  const ms = match ? Date.UTC(+match[1], +match[2] - 1, +match[3]) : NaN;
  if (!match || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new RulesError('INVALID_DATE', `${field} must be an ISO date such as "2027-01-31"; got ${JSON.stringify(value)}`);
  }
  return ms / DAY_MS;
}

/**
 * Days from today to the due date, checked against the maximum term.
 * Errors: DUE_DATE_PASSED (due today or earlier), TERM_TOO_LONG (over max_term_days).
 */
export function checkTerm({ today, due_date, max_term_days }) {
  const termDays = isoDay(due_date, 'due_date') - isoDay(today, 'today');
  if (termDays <= 0) {
    throw new RulesError('DUE_DATE_PASSED', `Due date ${due_date} is not after today (${today})`);
  }
  if (termDays > max_term_days) {
    throw new RulesError(
      'TERM_TOO_LONG',
      `Due date is ${termDays} days away; the maximum term is ${max_term_days} days`,
    );
  }
  return termDays;
}
