import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// The ZRA-Admin's oversight dashboard (docs/backend-design.md §3.5). Read-only.

export function oversightRoutes({ oversight }) {
  const router = Router();
  const zra = requireRole('zra_admin');

  router.get('/oversight', zra, async (_req, res) => res.json(await oversight.overview()));

  router.get('/oversight/vat', zra,
    validate({ query: z.object({
      late: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
      as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date like 2027-01-19').optional(),
    }) }),
    async (req, res) => res.json(await oversight.vat(req.valid.query)));

  return router;
}
