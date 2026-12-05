// SQL for reading notifications (008_notifications.sql). A user sees the
// notifications for their business, or for their admin role. Read state is per user.

const VISIBLE = `((n.recipient_business IS NOT NULL AND n.recipient_business = $1::uuid)
                  OR (n.recipient_role IS NOT NULL AND n.recipient_role::text = $2))`;

export function createNotificationRepository({ db }) {
  return {
    async list({ businessId, role, userId, unreadOnly, limit, after = null }) {
      const params = [businessId, role, userId, unreadOnly, limit + 1];
      if (after) params.push(after[0], after[1]);
      return (await db.query(
        `SELECT n.id, n.kind, n.title, n.body, n.mark_id, n.data, n.created_at, r.read_at,
                to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' || n.id AS cursor_key
           FROM notifications n
           LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.user_id = $3
          WHERE ${VISIBLE} AND (NOT $4::boolean OR r.read_at IS NULL)
            ${after ? `AND (n.created_at, n.id) < (($6::timestamp AT TIME ZONE 'UTC'), $7::uuid)` : ''}
          ORDER BY n.created_at DESC, n.id DESC LIMIT $5`, params)).rows;
    },

    unreadCount: async ({ businessId, role, userId }) =>
      (await db.query(
        `SELECT count(*)::int AS n FROM notifications n
          WHERE ${VISIBLE} AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id AND r.user_id = $3)`,
        [businessId, role, userId])).rows[0].n,

    visible: async ({ businessId, role, id }) =>
      (await db.query(`SELECT 1 FROM notifications n WHERE n.id = $3 AND ${VISIBLE}`, [businessId, role, id])).rowCount === 1,

    markRead: (userId, id) =>
      db.query('INSERT INTO notification_reads (notification_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, userId]),

    markAllRead: async ({ businessId, role, userId }) =>
      (await db.query(
        `INSERT INTO notification_reads (notification_id, user_id)
         SELECT n.id, $3 FROM notifications n WHERE ${VISIBLE}
         ON CONFLICT DO NOTHING`, [businessId, role, userId])).rowCount,
  };
}
