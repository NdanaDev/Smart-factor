import { ApiError } from '../middleware/errors.js';

// The audit log for both admin dashboards (docs/backend-design.md §3.5;
// docs/roles-and-auth.md: "Both admin roles can read the audit log").
//   GET /audit         events, newest first, filtered by Mark ID, type, actor or date
//   GET /audit/verify  re-computes the hash chain (004's audit_first_break) and
//                      reports the first broken event, if any

const DEFAULT_LIMIT = 50;

const encode = (eventId) => Buffer.from(`e:${eventId}`).toString('base64url');
function decode(cursor) {
  const m = /^e:(\d{1,18})$/.exec(Buffer.from(cursor, 'base64url').toString());
  if (!m) throw new ApiError(400, 'VALIDATION_FAILED', 'The cursor is not valid. Start from the first page');
  return m[1];
}

export function createAuditLogService({ repo }) {
  return {
    async list({ mark_id = null, event_type = null, actor = null, from = null, to = null, limit = DEFAULT_LIMIT, cursor = null }) {
      const rows = await repo.list({
        markId: mark_id, eventType: event_type, actor, from, to, before: cursor ? decode(cursor) : null, limit,
      });
      const items = rows.slice(0, limit);
      return {
        items: items.map((e) => ({ ...e, event_id: Number(e.event_id) })),
        next_cursor: rows.length > limit ? encode(items.at(-1).event_id) : null,
      };
    },

    async verify() {
      const { brk, checked } = await repo.verify();
      return brk
        ? { valid: false, checked, first_break: { event_id: Number(brk.event_id), problem: brk.problem } }
        : { valid: true, checked };
    },
  };
}
