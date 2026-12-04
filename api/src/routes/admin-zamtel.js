import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// The Zamtel-Admin dashboard (docs/backend-design.md §3.4). The ZRA-Admin may
// read the queues and accounts too ("Who sees what" in docs/roles-and-auth.md);
// only the Zamtel-Admin acts.

const FINANCING_STATES = [
  'requested', 'pending_lender_decision', 'approved', 'advance_disbursed', 'awaiting_buyer_payment', 'payment_received',
  'settlement_processing', 'settled', 'referred', 'declined', 'failed', 'overdue', 'on_hold', 'under_review',
];
const paging = { limit: z.coerce.number().int().min(1).max(100).default(20), cursor: z.string().max(200).optional() };
const byId = z.object({ id: z.uuid('Not a valid ID') });

export function zamtelAdminRoutes({ zamtelAdmin }) {
  const router = Router();
  const zamtel = requireRole('zamtel_admin');
  const admins = requireRole('zamtel_admin', 'zra_admin');

  router.get('/admin/zamtel/dashboard', zamtel, async (_req, res) => res.json(await zamtelAdmin.dashboard()));

  router.get('/admin/lending-queue', admins,
    validate({ query: z.object({
      tab: z.enum(['pending', 'referred', 'approved', 'declined', 'active', 'settled']).optional(),
      state: z.enum(FINANCING_STATES).optional(),
      ...paging,
    }) }),
    async (req, res) => res.json(await zamtelAdmin.lendingQueue(req.valid.query)));

  router.get('/admin/escrow/collections', admins, validate({ query: z.object(paging) }),
    async (req, res) => res.json(await zamtelAdmin.collections(req.valid.query)));

  router.get('/admin/settlements/:id', admins, validate({ params: byId }),
    async (req, res) => res.json(await zamtelAdmin.settlement(req.user, req.valid.params.id)));

  router.post('/admin/settlement-legs/:id/retry', zamtel, validate({ params: byId }),
    async (req, res) => res.status(202).json(await zamtelAdmin.retryLeg(req.user, req.valid.params.id, req.id)));

  router.get('/admin/users', admins,
    validate({ query: z.object({
      role: z.enum(['supplier', 'buyer', 'zamtel_admin', 'zra_admin']).optional(),
      status: z.enum(['pending', 'active', 'suspended']).optional(),
      email: z.string().trim().toLowerCase().max(254).optional(),
      ...paging,
    }) }),
    async (req, res) => res.json(await zamtelAdmin.users(req.valid.query)));

  router.post('/admin/users', zamtel,
    validate({ body: z.object({ email: z.string().trim().max(254), tpin: z.string().trim().regex(/^\d{10}$/, 'A 10-digit TPIN') }) }),
    async (req, res) => res.status(201).json(await zamtelAdmin.createBuyer(req.user, req.valid.body, req.id)));

  // An admin adds a colleague with their own role (zamtel_admin or zra_admin).
  router.post('/admin/admins', admins,
    validate({ body: z.object({ email: z.string().trim().max(254) }) }),
    async (req, res) => res.status(201).json(await zamtelAdmin.createAdmin(req.user, req.valid.body, req.id)));

  router.patch('/admin/users/:id', zamtel,
    validate({
      params: byId,
      body: z.object({
        status: z.enum(['suspended', 'active']),
        reason: z.string().trim().min(3, 'Say why; it is kept in the audit log').max(500),
      }),
    }),
    async (req, res) => res.json(await zamtelAdmin.setStatus(req.user, req.valid.params.id, req.valid.body, req.id)));

  return router;
}
