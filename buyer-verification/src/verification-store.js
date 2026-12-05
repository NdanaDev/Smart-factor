// Append-only store of verification records, kept per Mark ID (the "transaction history", FR-C-007).
// In memory for the prototype; the same interface can sit on a database once the team picks one.
import { OUTCOMES } from './verification-record.js';
import { normalizeMarkId } from './mark-id.js';

export function createVerificationStore() {
  const byMarkId = new Map();
  const ids = new Set();
  const verified = new Map(); // Mark ID -> its verified record; at most one (FR-C-006)

  return {
    add(record) {
      if (!Object.isFrozen(record)) throw new Error('verification store: use createVerificationRecord to build records');
      if (ids.has(record.verification_id)) throw new Error(`verification store: ${record.verification_id} already stored`);
      const markId = normalizeMarkId(record.mark_id);
      // Final guard for two submissions of the same Mark ID verified at the same time,
      // like a unique constraint in a database. The caller records the loser as a duplicate.
      if (record.outcome === OUTCOMES.VERIFIED && verified.has(markId)) {
        throw Object.assign(new Error(`verification store: ${markId} is already verified`), { code: 'DUPLICATE_MARK_ID' });
      }
      ids.add(record.verification_id);
      if (record.outcome === OUTCOMES.VERIFIED) verified.set(markId, record);
      const list = byMarkId.get(markId) ?? [];
      list.push(record);
      byMarkId.set(markId, list);
      return record;
    },

    // Every attempt for a Mark ID, oldest first.
    history(markId) {
      return [...(byMarkId.get(normalizeMarkId(markId)) ?? [])];
    },

    latest(markId) {
      return byMarkId.get(normalizeMarkId(markId))?.at(-1) ?? null;
    },

    // The record that registered this Mark ID in Smart-Factor, or null.
    verifiedRecord(markId) {
      return verified.get(normalizeMarkId(markId)) ?? null;
    },
  };
}
