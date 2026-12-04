import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';

// The supplier's payout wallet, VAT payments and dashboard (docs/backend-design.md §3.2).

const amount = z.string().trim().regex(/^\d{1,13}\.\d{2}$/, 'An amount like "16000.00"');

export function walletRoutes({ wallets }) {
  const router = Router();
  const supplier = requireRole('supplier');

  router.post('/wallets/payout/code', supplier,
    async (req, res) => res.status(202).json(await wallets.sendPayoutCode(req.user)));

  router.put('/wallets/payout', supplier,
    validate({ body: z.object({ wallet_number: z.string().trim().min(9).max(20), otp: z.string().trim().regex(/^\d{6}$/, 'The 6-digit code from the SMS') }) }),
    async (req, res) => res.json(await wallets.changePayoutWallet(req.user, req.valid.body, req.id)));

  router.post('/vat/payments', supplier, validate({ body: z.object({ amount }) }),
    async (req, res) => res.status(202).json(await wallets.payVat(req.user, req.valid.body, req.get('Idempotency-Key'), req.id)));

  router.get('/vat/payments', supplier, async (req, res) => res.json(await wallets.vatPayments(req.user)));

  router.get('/supplier/dashboard', supplier, async (req, res) => res.json(await wallets.dashboard(req.user)));

  return router;
}
