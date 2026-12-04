// Smart-Factor rules engine (module 3). Every money amount and eligibility
// decision in the platform comes from here; no screen recalculates them.

export { RulesError, toNgwee, toKwacha, applyRate } from './money.js';
export { DEFAULT_TERMS } from './terms.js';
export { checkTerm } from './dates.js';
export { checkEligibility } from './eligibility.js';
export { quoteAdvance, applyLenderDecision } from './quote.js';
export { settle } from './settle.js';
export { applyCreditNotes } from './credit-note.js';
export { reconcile } from './reconcile.js';
export { FINANCING_STATES, nextStates, transition, isOverdue } from './lifecycle.js';
export { createLedger, recordCollection, updateLeg, settlementStatus } from './ledger.js';
