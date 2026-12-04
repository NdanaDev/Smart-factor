import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// The audit log (docs/backend-design.md §3.5). Both admin roles; read-only.

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date like 2026-12-04');
const listQuery = z.object({
  mark_id: z.string().trim().toUpperCase().max(64).optional(),
  event_type: z.string().trim().regex(/^[a-z][a-z_]*$/, 'An event type like flag_raised').max(64).optional(),
  actor: z.string().trim().max(64).optional(),
  from: date.optional(),
  to: date.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(100).optional(),
});

export function auditRoutes({ auditLog }) {
  const router = Router();
  const admins = requireRole('zamtel_admin', 'zra_admin');

  router.get('/audit', admins, validate({ query: listQuery }),
    async (req, res) => res.json(await auditLog.list(req.valid.query)));

  router.get('/audit/verify', admins, async (_req, res) => res.json(await auditLog.verify()));

  return router;
}
