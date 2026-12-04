// FR-C-006: reject a Mark ID that is already registered in Smart-Factor, so one invoice cannot be financed twice.
// "Registered" means it has a verified record. Pending and failed attempts do not count, so a supplier
// can retry after an outage or a typo.
//
// Run this before the VSDC lookup. The store refuses a second verified record as well, which covers
// two submissions racing through the lookup at the same time.
import { normalizeMarkId } from './mark-id.js';

export const DUPLICATE_CHECK = 'duplicate_mark_id';

export function checkDuplicate(markId, store) {
  const existing = store.verifiedRecord(markId);
  if (!existing) return { name: DUPLICATE_CHECK, passed: true, code: null, message: null, source: null };
  return {
    name: DUPLICATE_CHECK,
    passed: false,
    code: 'DUPLICATE_MARK_ID',
    // Says nothing about who registered it: the submitter may be a different supplier.
    message: `Mark ID ${normalizeMarkId(markId)} is already registered in Smart-Factor`,
    // For admins and fraud review (module 4), not for the submitter's screen.
    source: { registry: 'smart-factor', verification_id: existing.verification_id, verified_at: existing.created_at },
  };
}
