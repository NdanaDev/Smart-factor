import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// Payout holds for the Zamtel-Admin (docs/backend-design.md §3.4, FR-I-008).

export function payoutHoldRoutes({ payoutHolds }) {
  const router = Router();
  const zamtel = requireRole('zamtel_admin');

  router.get('/admin/payout-holds', zamtel, async (_req, res) => res.json(await payoutHolds.list()));

  router.post('/admin/payout-holds/:wallet_id/release', zamtel,
    validate({
      params: z.object({ wallet_id: z.uuid('Not a wallet ID') }),
      body: z.object({ reason: z.string().trim().min(3, 'Say why the change is genuine; it is kept in the audit log').max(500) }),
    }),
    async (req, res) => res.json(await payoutHolds.release(req.user, req.valid.params.wallet_id, req.valid.body, req.id)));

  return router;
}
