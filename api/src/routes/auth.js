import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { ApiError } from '../middleware/errors.js';
import { readSignupToken } from '../lib/tokens.js';

// Slice 1 routes. Sign-up steps after the email code need the sign-up token
// (Authorization: Bearer <signup_token>); login and refresh need nothing.

const code = z.string().trim().regex(/^\d{6}$/, 'The code is 6 digits');
const tpin = z.string().trim().regex(/^\d{10}$/, 'The TPIN is 10 digits');
const refresh = z.object({ refresh_token: z.string().min(20).max(200) });

export function authPublicRoutes({ auth, jwtSecret }) {
  const router = Router();

  // The pending user behind a valid sign-up token, on req.signupUser.
  const signupToken = async (req, _res, next) => {
    const [scheme, token] = (req.get('Authorization') ?? '').split(' ');
    const userId = scheme === 'Bearer' && token ? readSignupToken(token, jwtSecret) : null;
    if (!userId) return next(new ApiError(401, 'SIGNUP_EXPIRED', 'Start sign-up again: verify your email first'));
    try {
      req.signupUser = await auth.signupUser(userId);
      next();
    } catch (err) {
      next(err);
    }
  };

  router.post('/auth/email-code',
    // admin: true is the admin dashboard's "set your PIN": it only works for an existing admin account.
    validate({ body: z.object({ email: z.string().max(254), role: z.enum(['supplier', 'buyer']).default('supplier'), admin: z.boolean().default(false) }) }),
    async (req, res) => res.status(202).json(await auth.startSignup(req.valid.body)));

  router.post('/auth/verify-email',
    validate({ body: z.object({ email: z.string().max(254), code }) }),
    async (req, res) => res.json(await auth.verifyEmail(req.valid.body)));

  router.post('/auth/phone-code', signupToken,
    validate({ body: z.object({ phone: z.string().max(20) }) }),
    async (req, res) => res.status(202).json(await auth.sendPhoneCode(req.signupUser, req.valid.body)));

  router.post('/auth/verify-phone', signupToken,
    validate({ body: z.object({ phone: z.string().max(20), code }) }),
    async (req, res) => res.json(await auth.verifyPhone(req.signupUser, req.valid.body)));

  router.post('/auth/business', signupToken,
    validate({ body: z.object({ tpin }) }),
    async (req, res) => res.json(await auth.lookupBusiness(req.signupUser, req.valid.body)));

  router.post('/auth/business/confirm', signupToken,
    validate({ body: z.object({ tpin }) }),
    async (req, res) => res.json(await auth.confirmBusiness(req.signupUser, req.valid.body)));

  router.post('/auth/pin', signupToken,
    validate({ body: z.object({ pin: z.string().regex(/^\d{4}$/, 'The PIN is 4 digits') }) }),
    async (req, res) => res.status(201).json(await auth.setPin(req.signupUser, req.valid.body, req.get('User-Agent'))));

  router.post('/auth/login',
    validate({ body: z.object({ identifier: z.string().trim().min(1).max(254), pin: z.string().regex(/^\d{4}$/, 'The PIN is 4 digits') }) }),
    async (req, res) => res.json(await auth.login(req.valid.body, req.get('User-Agent'))));

  router.post('/auth/refresh', validate({ body: refresh }),
    async (req, res) => res.json(await auth.refresh(req.valid.body, req.get('User-Agent'))));

  router.post('/auth/logout', validate({ body: refresh }),
    async (req, res) => { await auth.logout(req.valid.body); res.status(204).end(); });

  return router;
}

export function authProtectedRoutes({ auth }) {
  const router = Router();
  router.get('/me', async (req, res) => res.json(await auth.me(req.user.id)));
  return router;
}
