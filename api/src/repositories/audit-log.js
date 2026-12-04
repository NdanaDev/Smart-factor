// SQL for reading the audit log (004_audit.sql). Read-only: events are written
// by lib/audit.js inside each feature's own transaction.

export function createAuditLogRepository({ db }) {
  return {
    /** One page, newest first; `before` is an event_id to continue from. Every filter is optional. */
    list: async ({ markId = null, eventType = null, actor = null, from = null, to = null, before = null, limit }) =>
      (await db.query(
        `SELECT event_id::text AS event_id, event_type, mark_id, actor, payload, request_id, created_at, prev_hash, hash
           FROM audit_events
          WHERE ($1::text IS NULL OR mark_id = $1)
            AND ($2::text IS NULL OR event_type = $2)
            AND ($3::text IS NULL OR actor = $3)
            AND ($4::date IS NULL OR created_at >= $4::date)
            AND ($5::date IS NULL OR created_at < $5::date + 1)
            AND ($6::bigint IS NULL OR event_id < $6)
          ORDER BY audit_events.event_id DESC LIMIT $7`,
        [markId, eventType, actor, from, to, before, limit + 1])).rows,

    /** The first broken link in the hash chain, or null, and how many events were checked. */
    verify: async () => {
      const { rows: [brk] } = await db.query('SELECT event_id::text AS event_id, problem FROM audit_first_break()');
      const { rows: [{ n }] } = await db.query(
        'SELECT count(*)::int AS n FROM audit_events WHERE $1::bigint IS NULL OR event_id < $1', [brk?.event_id ?? null]);
      return { brk: brk ?? null, checked: n };
    },
  };
}
