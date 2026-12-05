import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// The ZRA-Admin's TPIN and compliance screen (docs/backend-design.md §3.5). ZRA-Admin only.

const TPIN_STATUSES = ['verified', 'pending_review', 'rejected'];
const COMPLIANCE_STATUSES = ['compliant', 'non_compliant'];

const listQuery = z.object({
  tpin_status: z.enum(TPIN_STATUSES).optional(),
  compliance_status: z.enum(COMPLIANCE_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
});

const byId = z.object({ id: z.uuid('Not a business ID') });

const updateBody = z.object({
  tpin_status: z.enum(TPIN_STATUSES).optional(),
  compliance_status: z.enum(COMPLIANCE_STATUSES).optional(),
  reason: z.string().trim().min(3, 'Give a reason; it is kept in the audit log').max(1000),
}).refine((b) => b.tpin_status || b.compliance_status, { message: 'Set tpin_status, compliance_status or both', path: ['tpin_status'] });

export function zraAdminRoutes({ zraAdmin, creditNoteCheck = null }) {
  const router = Router();
  const zraOnly = requireRole('zra_admin');

  router.get('/admin/zra/businesses', zraOnly, validate({ query: listQuery }),
    async (req, res) => res.json(await zraAdmin.list(req.valid.query)));

  router.get('/admin/zra/businesses/:id', zraOnly, validate({ params: byId }),
    async (req, res) => res.json(await zraAdmin.get(req.valid.params.id)));

  router.patch('/admin/zra/businesses/:id', zraOnly, validate({ params: byId, body: updateBody }),
    async (req, res) => res.json(await zraAdmin.update(req.user, req.valid.params.id, req.valid.body, req.id)));

  // Runs the daily credit-note check now (the same job, safe to run twice): for a demo, or when the
  // ZRA-Admin knows a credit note was just issued. Returns what it found.
  if (creditNoteCheck) {
    router.post('/admin/zra/credit-note-check', zraOnly, async (_req, res) => res.json(await creditNoteCheck.run()));
  }

  return router;
}
