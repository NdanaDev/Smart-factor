import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// Business insights for suppliers and buyers (docs/backend-design.md §3.2; FR-K).

export function insightRoutes({ insights }) {
  const router = Router();
  router.get('/insights', requireRole('supplier', 'buyer'),
    validate({ query: z.object({ as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date like 2027-01-19').optional() }) }),
    async (req, res) => res.json(await insights.get(req.user, req.valid.query)));
  return router;
}
