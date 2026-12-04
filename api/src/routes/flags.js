import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// Review flags (docs/backend-design.md §3.4 "Act on these", §3.5 "Credit-note review").
// Both admin roles; services/flags.js decides which flags each one sees and resolves.

const listQuery = z.object({
  assigned_role: z.enum(['zamtel_admin', 'zra_admin']).optional(),
  status: z.enum(['open', 'resolved']).optional(),
  rule_code: z.string().trim().regex(/^[A-Z][A-Z0-9_]*$/, 'A rule code like CREDIT_NOTE_AFTER_ADVANCE').max(64).optional(),
  mark_id: z.string().trim().toUpperCase().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
});

const byId = z.object({ id: z.uuid('Not a flag ID') });

const outcomeBody = z.object({
  outcome: z.string().trim().min(3, 'Record what the review found; it is kept in the audit log').max(200),
  notes: z.string().trim().max(2000).optional(),
});

export function flagRoutes({ flags }) {
  const router = Router();
  const admins = requireRole('zamtel_admin', 'zra_admin');

  router.get('/flags', admins, validate({ query: listQuery }),
    async (req, res) => res.json(await flags.list(req.user, req.valid.query)));

  router.get('/flags/:id', admins, validate({ params: byId }),
    async (req, res) => res.json(await flags.get(req.user, req.valid.params.id)));

  router.post('/flags/:id/outcome', admins, validate({ params: byId, body: outcomeBody }),
    async (req, res) => res.json(await flags.resolve(req.user, req.valid.params.id, req.valid.body, req.id)));

  return router;
}
