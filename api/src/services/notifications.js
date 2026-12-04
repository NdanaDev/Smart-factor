import { decodeCursor, page } from '../lib/cursor.js';
import { ApiError } from '../middleware/errors.js';

// In-app notifications for every role (docs/backend-design.md §3.6).
// Suppliers and buyers see their business's; admins see their role's.

const ADMIN_ROLES = new Set(['zamtel_admin', 'zra_admin']);

export function createNotificationService({ repo }) {
  const who = (user) => ({
    userId: user.id,
    businessId: ADMIN_ROLES.has(user.role) ? null : user.businessId,
    role: ADMIN_ROLES.has(user.role) ? user.role : null,
  });

  return {
    /** GET /notifications?unread=&limit=&cursor= */
    async list(user, { unread = false, limit = 20, cursor = null }) {
      const w = who(user);
      const rows = await repo.list({ ...w, unreadOnly: unread, limit, after: cursor ? decodeCursor(cursor) : null });
      return {
        ...page(rows, limit, (n) => ({
          id: n.id, kind: n.kind, title: n.title, body: n.body, mark_id: n.mark_id, data: n.data,
          created_at: n.created_at, read: n.read_at !== null,
        })),
        unread_count: await repo.unreadCount(w),
      };
    },

    /** POST /notifications/{id}/read */
    async markRead(user, id) {
      const w = who(user);
      if (!(await repo.visible({ ...w, id }))) throw new ApiError(404, 'NOT_FOUND', 'No such notification');
      await repo.markRead(user.id, id);
      return { id, read: true, unread_count: await repo.unreadCount(w) };
    },

    /** POST /notifications/read-all */
    async markAllRead(user) {
      const w = who(user);
      const marked = await repo.markAllRead(w);
      return { marked, unread_count: await repo.unreadCount(w) };
    },
  };
}
