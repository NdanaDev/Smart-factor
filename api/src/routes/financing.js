import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// Module 3 routes (docs/backend-design.md §3.2, §3.3, §3.6). Owner: Ephraim.

const markId = z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9-]+$/, 'A Mark ID has letters, digits and dashes, like ZRA-MK-000123');

export function financingRoutes({ financing }) {
  const router = Router();
  const supplierOrAdmin = requireRole('supplier', 'zamtel_admin', 'zra_admin');

  router.post('/financing/quote', requireRole('supplier'), validate({ body: z.object({ mark_id: markId }) }),
    async (req, res) => res.json(await financing.quote(req.user, req.valid.body.mark_id)));

  router.post('/financing', requireRole('supplier'),
    validate({ body: z.object({ mark_id: markId, accept: z.boolean(), consent: z.boolean() }) }),
    async (req, res) => {
      const { created, financing: body } = await financing.request(req.user, req.valid.body, req.id);
      res.status(created ? 201 : 200).json(body);
    });

  router.get('/financing', supplierOrAdmin,
    validate({ query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }) }),
    async (req, res) => res.json(await financing.list(req.user, req.valid.query)));

  router.get('/financing/:id', supplierOrAdmin, validate({ params: z.object({ id: z.uuid() }) }),
    async (req, res) => res.json(await financing.get(req.user, req.valid.params.id)));

  router.get('/wallets', requireRole('supplier'), async (req, res) => res.json(await financing.wallets(req.user)));

  router.post('/invoices/:mark_id/payment', requireRole('buyer'),
    validate({ params: z.object({ mark_id: markId }), body: z.object({ payer_wallet: z.string().trim().min(3).max(40) }) }),
    async (req, res) => res.status(202).json(
      await financing.pay(req.user, req.valid.params.mark_id, req.valid.body, req.get('Idempotency-Key'))));

  return router;
}

/** Zamtel's callbacks: no access token, but every event must carry a valid signature. */
export function zamtelCallbackRoutes({ financing }) {
  const router = Router();
  router.post('/callbacks/zamtel', async (req, res) => {
    const result = await financing.callback(req.rawBody, req.get('X-Zamtel-Signature'), req.body);
    res.json({ received: true, duplicate: result.duplicate });
  });
  return router;
}
