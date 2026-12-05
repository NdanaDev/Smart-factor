import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';

// In-app notifications (docs/backend-design.md §3.6). Every signed-in role.

export function notificationRoutes({ notifications }) {
  const router = Router();

  router.get('/notifications',
    validate({ query: z.object({
      unread: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      cursor: z.string().max(200).optional(),
    }) }),
    async (req, res) => res.json(await notifications.list(req.user, req.valid.query)));

  router.post('/notifications/read-all', async (req, res) => res.json(await notifications.markAllRead(req.user)));

  router.post('/notifications/:id/read', validate({ params: z.object({ id: z.uuid('Not a notification ID') }) }),
    async (req, res) => res.json(await notifications.markRead(req.user, req.valid.params.id)));

  return router;
}
