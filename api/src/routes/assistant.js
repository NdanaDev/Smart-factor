import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// The Virtual Assistant (docs/backend-design.md §3.6; FR-J). Read-only: it explains, never acts.

export function assistantRoutes({ assistant }) {
  const router = Router();
  router.post('/assistant/ask', requireRole('supplier', 'buyer'),
    validate({ body: z.object({ question: z.string().trim().min(1, 'Ask a question').max(500, 'Keep it under 500 characters') }) }),
    async (req, res) => res.json(await assistant.ask(req.user, req.valid.body)));
  return router;
}
