import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// The ZRA-Admin's credit-note review (docs/flows.md "Credit note after financing").

const markId = z.string().trim().toUpperCase().min(3).max(40).regex(/^[A-Z0-9-]+$/, 'A Mark ID like ZRA-MK-000126');

export function creditNoteReviewRoutes({ creditNoteReviews }) {
  const router = Router();
  const zra = requireRole('zra_admin');

  router.get('/admin/zra/credit-note-reviews', zra, async (_req, res) => res.json(await creditNoteReviews.list()));

  router.post('/admin/zra/credit-note-reviews/:mark_id', zra,
    validate({
      params: z.object({ mark_id: markId }),
      body: z.object({
        outcome: z.enum(['continue', 'adjust']),
        reason: z.string().trim().min(3, 'Record what the review found; it is kept in the audit log').max(1000),
      }),
    }),
    async (req, res) => res.json(await creditNoteReviews.decide(req.user, req.valid.params.mark_id, req.valid.body, req.id)));

  return router;
}
