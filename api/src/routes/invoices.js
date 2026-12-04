import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// Slice 2 routes (docs/backend-design.md §3.2, §3.3). All need an access token.

const STATUSES = [
  'submitted', 'verified', 'verification_failed', 'buyer_confirmed', 'disputed',
  'financed', 'frozen', 'overdue', 'settled',
];

const markId = z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9-]+$/, 'A Mark ID has letters, digits and dashes, like ZRA-MK-000123');

// "116000", "116000.5" and "116000.50" all become "116000.50".
const amount = z.string().trim()
  .regex(/^\d{1,13}(\.\d{1,2})?$/, 'Enter the total like 116000.00')
  .transform((v) => { const [whole, cents = ''] = v.split('.'); return `${BigInt(whole)}.${cents.padEnd(2, '0')}`; })
  .refine((v) => v !== '0.00', 'The total must be more than zero');

const submitBody = z.object({
  mark_id: markId,
  buyer_tpin: z.string().trim().regex(/^\d{10}$/, 'The buyer TPIN is 10 digits'),
  gross_amount: amount,
});

const listQuery = z.object({
  status: z.enum(STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
});

// The decision is checked by the service, so an unknown value is 400 INVALID_DECISION (backend-design §2.1).
const decisionBody = z.object({
  decision: z.string().max(40),
  reason: z.string().max(1000).optional(),
  delivery_confirmed: z.boolean().optional(),
});

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date');

export function invoiceRoutes({ invoices, buyer }) {
  const router = Router();
  const everyone = requireRole('supplier', 'buyer', 'zamtel_admin', 'zra_admin');

  router.post('/invoices', requireRole('supplier'), validate({ body: submitBody }),
    async (req, res) => res.status(201).json(await invoices.submit(req.user, req.valid.body, req.id)));

  router.get('/invoices', everyone, validate({ query: listQuery }),
    async (req, res) => res.json(await invoices.list(req.user, req.valid.query)));

  router.get('/invoices/:mark_id', everyone, validate({ params: z.object({ mark_id: markId }) }),
    async (req, res) => res.json(await invoices.get(req.user, req.valid.params.mark_id)));

  // Slice 3: the buyer acts.
  const onInvoice = z.object({ mark_id: markId });

  router.post('/invoices/:mark_id/decision', requireRole('buyer'), validate({ params: onInvoice, body: decisionBody }),
    async (req, res) => res.json(await buyer.decide(req.user, req.valid.params.mark_id, req.valid.body, req.id)));

  router.post('/invoices/:mark_id/commitment', requireRole('buyer'),
    validate({ params: onInvoice, body: z.object({ due_date: isoDate.optional() }) }),
    async (req, res) => res.json(await buyer.commit(req.user, req.valid.params.mark_id, req.valid.body, req.id)));

  router.get('/buyer/payments-due', requireRole('buyer'),
    async (req, res) => res.json(await buyer.paymentsDue(req.user)));

  return router;
}
