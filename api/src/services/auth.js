import { ApiError } from '../middleware/errors.js';
import {
  generateCode, hashCode, hashesMatch, hashPin, hashToken, isWeakPin, newRefreshToken,
  normalizeEmail, normalizePhone, verifyPin,
} from '../lib/secrets.js';
import { ACCESS_TTL_SECONDS, REFRESH_TTL_DAYS, SIGNUP_TTL_SECONDS, signAccess, signSignup } from '../lib/tokens.js';

// Slice 1: sign-up and sign-in (docs/flows.md "Sign-up", docs/backend-design.md §3.1).
// Sign-up order: email code -> phone code -> TPIN -> PIN. Admins (seeded) skip
// the phone and TPIN steps: email code -> PIN.

export const DEFAULTS = Object.freeze({
  codeTtlSeconds: 10 * 60,
  resendAfterSeconds: 60,
  maxCodeAttempts: 5,        // otp_codes.attempts allows 0-5
  maxPinAttempts: 5,
  lockMinutes: 15,
});

const ADMIN_ROLES = new Set(['zamtel_admin', 'zra_admin']);
const WRONG_LOGIN = 'The phone number, email or PIN is wrong';

export function createAuthService({ repo, vsdc, mailer, sms, jwtSecret, devCodes = false, settings = {} }) {
  const s = { ...DEFAULTS, ...settings };

  // ---------------------------------------------------------------- codes
  async function sendCode(user, channel, destination, purpose = 'signup') {
    const live = await repo.latestCode(user.id, channel, purpose);
    if (live && !live.expired && live.destination === destination && Number(live.age_seconds) < s.resendAfterSeconds) {
      throw new ApiError(429, 'TOO_MANY_ATTEMPTS', 'A code was just sent. Wait a minute before asking for another one');
    }
    const code = generateCode();
    await repo.createCode({
      userId: user.id, channel, purpose, destination,
      codeHash: hashCode(jwtSecret, user.id, channel, code), ttlSeconds: s.codeTtlSeconds,
    });
    const text = `Your Smart-Factor code is ${code}. It expires in ${s.codeTtlSeconds / 60} minutes. Never share it.`;
    const sent = channel === 'email'
      ? await mailer.send({ to: destination, subject: 'Your Smart-Factor code', text })
      : await sms.send({ to: destination, message: text });
    return { expires_in: s.codeTtlSeconds, delivery: sent.transport, ...(devCodes ? { dev_code: code } : {}) };
  }

  async function checkCode(user, channel, code, destination, purpose = 'signup') {
    const live = await repo.latestCode(user.id, channel, purpose);
    if (!live || live.expired) throw new ApiError(401, 'CODE_EXPIRED', 'The code has expired. Ask for a new one');
    if (live.attempts >= s.maxCodeAttempts) throw new ApiError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Ask for a new one');
    const right = live.destination === destination && hashesMatch(live.code_hash, hashCode(jwtSecret, user.id, channel, code));
    if (!right) {
      const attempts = await repo.bumpCodeAttempts(live.id);
      if (attempts >= s.maxCodeAttempts) throw new ApiError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Ask for a new one');
      throw new ApiError(401, 'CODE_INVALID', 'That code is not right', { attempts_left: s.maxCodeAttempts - attempts });
    }
    await repo.consumeCode(live.id);
  }

  // ------------------------------------------------------------- sessions
  async function issueSession(userId, userAgent) {
    const profile = await repo.profile(userId);
    const refresh = newRefreshToken();
    await repo.createSession({ userId, tokenHash: hashToken(refresh), ttlDays: REFRESH_TTL_DAYS, userAgent });
    return {
      access_token: signAccess({ userId, businessId: profile.business_id, role: profile.role }, jwtSecret),
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_SECONDS,
      refresh_token: refresh,
      ...toMe(profile),
    };
  }

  function nextStep(user) {
    if (!user.email_verified_at) return 'verify_email';
    if (ADMIN_ROLES.has(user.role)) return 'pin';
    if (!user.phone_verified_at) return 'phone';
    if (!user.business_id) return 'business';
    return 'pin';
  }

  function needs(user, step) {
    const next = nextStep(user);
    const order = ['verify_email', 'phone', 'business', 'pin'];
    if (order.indexOf(next) < order.indexOf(step)) {
      throw new ApiError(409, 'SIGNUP_STEP_OUT_OF_ORDER', `Finish the earlier sign-up step first (${next.replace('_', ' ')})`, { next_step: next });
    }
  }

  async function taxpayer(tpin) {
    if (!vsdc) throw new ApiError(503, 'VSDC_UNAVAILABLE', 'TPIN checks are not configured. Try again later');
    const result = await vsdc.getTaxpayer(tpin);
    if (result.ok) return result.data;
    if (result.error.code === 'TAXPAYER_NOT_FOUND') throw new ApiError(404, 'TAXPAYER_NOT_FOUND', 'ZRA has no taxpayer with that TPIN');
    if (result.error.retryable) throw new ApiError(503, 'VSDC_UNAVAILABLE', 'ZRA is not answering. Try again shortly');
    throw new ApiError(502, 'VSDC_INVALID_RESPONSE', 'ZRA gave an unexpected answer. Try again later');
  }

  return {
    // ------------------------------------------------------------ sign-up
    /** POST /auth/email-code. Starts (or resumes) a sign-up; seeded admins use it to set their PIN. */
    async startSignup({ email: rawEmail, role = 'supplier', admin = false }) {
      const email = normalizeEmail(rawEmail);
      if (!email) throw new ApiError(400, 'VALIDATION_FAILED', 'Enter a valid email address');
      let user = await repo.findUserByEmail(email);
      // From the admin dashboard nothing is ever created: an unknown email would otherwise
      // start a supplier sign-up that the dashboard can't finish.
      if (admin && !ADMIN_ROLES.has(user?.role)) {
        throw new ApiError(404, 'ADMIN_NOT_FOUND', 'No admin account uses this email. Ask an admin of your institution to add you');
      }
      if (user?.status === 'active') throw new ApiError(409, 'ACCOUNT_EXISTS', 'This email already has an account. Sign in instead');
      if (user?.status === 'suspended') throw new ApiError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Contact support');
      if (!user) {
        user = await repo.createPendingUser({ role, email });
      } else if (!ADMIN_ROLES.has(user.role) && user.role !== role) {
        await repo.setPendingRole(user.id, role);
      }
      return { ...(await sendCode(user, 'email', email)), next_step: 'verify_email' };
    },

    /** POST /auth/verify-email. Returns the sign-up token the remaining steps need. */
    async verifyEmail({ email: rawEmail, code }) {
      const email = normalizeEmail(rawEmail);
      const user = email && (await repo.findUserByEmail(email));
      if (!user || user.status !== 'pending') throw new ApiError(401, 'CODE_INVALID', 'That code is not right');
      await checkCode(user, 'email', code, email);
      await repo.markEmailVerified(user.id);
      const fresh = await repo.findUserById(user.id);
      return { signup_token: signSignup(user.id, jwtSecret), role: fresh.role, next_step: nextStep(fresh) };
    },

    /** POST /auth/phone-code (sign-up token). SMS through the Africa's Talking sandbox: SIMULATED. */
    async sendPhoneCode(user, { phone: rawPhone }) {
      needs(user, 'phone');
      const phone = normalizePhone(rawPhone);
      if (!phone) throw new ApiError(400, 'VALIDATION_FAILED', 'Enter a Zambian mobile number, like 0977123456');
      const owner = await repo.findUserByPhone(phone);
      if (owner && owner.id !== user.id) throw new ApiError(409, 'PHONE_IN_USE', 'This phone number is already used by another account');
      return { ...(await sendCode(user, 'sms', phone)), phone, simulated: true, next_step: 'verify_phone' };
    },

    /** POST /auth/verify-phone (sign-up token). */
    async verifyPhone(user, { phone: rawPhone, code }) {
      needs(user, 'phone');
      const phone = normalizePhone(rawPhone);
      if (!phone) throw new ApiError(400, 'VALIDATION_FAILED', 'Enter a Zambian mobile number, like 0977123456');
      await checkCode(user, 'sms', code, phone);
      try {
        await repo.setPhoneVerified(user.id, phone);
      } catch (err) {
        if (err.code === '23505') throw new ApiError(409, 'PHONE_IN_USE', 'This phone number is already used by another account');
        throw err;
      }
      return { phone, next_step: 'business' };
    },

    /** POST /auth/business (sign-up token): "Kafue Demo Supplies Ltd, is this you?" */
    async lookupBusiness(user, { tpin }) {
      needs(user, 'business');
      const found = await taxpayer(tpin);
      return {
        tpin: found.tpin, name: found.name, registered_as: found.role ?? null, compliant: found.compliant,
        role_matches: !found.role || found.role === user.role, simulated: true,
      };
    },

    /** POST /auth/business/confirm (sign-up token): links the account to the business. */
    async confirmBusiness(user, { tpin }) {
      needs(user, 'business');
      const found = await taxpayer(tpin);    // checked again here: never trust the earlier answer
      if (found.role && found.role !== user.role) {
        throw new ApiError(409, 'ROLE_MISMATCH', `ZRA has this TPIN as a ${found.role}, but you are signing up as a ${user.role}`);
      }
      // Knowing a TPIN (it is printed on every invoice) must not be enough to join a business that
      // already has an account: further accounts are added by the Zamtel-Admin (POST /admin/users).
      const { business, held } = await repo.claimBusiness({
        userId: user.id, tpin: found.tpin, name: found.name,
        tpinStatus: found.compliant ? 'verified' : 'pending_review',
        complianceStatus: found.compliant ? 'compliant' : 'non_compliant',
        signupWindowSeconds: SIGNUP_TTL_SECONDS,
      });
      if (held) {
        throw new ApiError(409, 'BUSINESS_ALREADY_REGISTERED',
          'This business already has a Smart-Factor account. Ask Zamtel support to add you to it');
      }
      return {
        business: { tpin: business.tpin, name: business.name, tpin_status: business.tpin_status, compliance_status: business.compliance_status },
        simulated: true,
        next_step: 'pin',
      };
    },

    /** POST /auth/pin (sign-up token): finishes sign-up and signs in. */
    async setPin(user, { pin }, userAgent) {
      needs(user, 'pin');
      if (isWeakPin(pin)) throw new ApiError(400, 'VALIDATION_FAILED', 'Choose a PIN that is harder to guess (not 1234, 0000 and the like)');
      await repo.activateWithPin(user.id, await hashPin(pin));
      return issueSession(user.id, userAgent);
    },

    // ------------------------------------------------------------ sign-in
    /** POST /auth/login with email or phone + PIN. */
    async login({ identifier, pin }, userAgent) {
      const email = normalizeEmail(identifier);
      const phone = email ? null : normalizePhone(identifier);
      const user = email ? await repo.findUserByEmail(email) : phone ? await repo.findUserByPhone(phone) : null;

      const right = await verifyPin(pin, user?.pin_hash ?? null);   // always runs, so timing says nothing
      if (!user || !user.pin_hash) throw new ApiError(401, 'PIN_INVALID', WRONG_LOGIN);
      if (user.status === 'suspended') throw new ApiError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Contact support');
      if (user.locked_until && new Date(user.locked_until) > new Date()) {
        throw new ApiError(403, 'ACCOUNT_LOCKED', 'Too many wrong PINs. Try again later', { locked_until: new Date(user.locked_until).toISOString() });
      }
      if (user.status !== 'active') throw new ApiError(401, 'PIN_INVALID', WRONG_LOGIN);
      if (!right) {
        const after = await repo.recordWrongPin(user.id, s.maxPinAttempts, s.lockMinutes);
        if (after.locked_until) {
          throw new ApiError(403, 'ACCOUNT_LOCKED', 'Too many wrong PINs. Try again later', { locked_until: new Date(after.locked_until).toISOString() });
        }
        // No attempts count here: it would tell a stranger the account exists.
        throw new ApiError(401, 'PIN_INVALID', WRONG_LOGIN);
      }
      await repo.clearWrongPins(user.id);
      return issueSession(user.id, userAgent);
    },

    /** POST /auth/refresh: swaps a refresh token for a new pair. Reusing an old one ends every session. */
    async refresh({ refresh_token }, userAgent) {
      const session = await repo.findSession(hashToken(refresh_token));
      if (!session) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in again');
      if (session.revoked_at) {
        await repo.revokeAllSessions(session.user_id);   // a stolen token is being replayed
        throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in again');
      }
      if (session.expired) throw new ApiError(401, 'UNAUTHENTICATED', 'Your session has expired. Sign in again');
      const user = await repo.findUserById(session.user_id);
      if (user?.status !== 'active') throw new ApiError(403, 'ACCOUNT_SUSPENDED', 'This account is not active');
      await repo.revokeSession(session.id);
      return issueSession(session.user_id, userAgent);
    },

    /** POST /auth/logout: ends this session. Always succeeds. */
    async logout({ refresh_token }) {
      const session = await repo.findSession(hashToken(refresh_token));
      if (session) await repo.revokeSession(session.id);
    },

    /** GET /me */
    async me(userId) {
      const profile = await repo.profile(userId);
      if (!profile || profile.status !== 'active') throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in again');
      return toMe(profile);
    },

    /**
     * Step-up verification for a risky change (e.g. the payout wallet, FR-I-008): an SMS code to the
     * account's verified phone. SIMULATED through the Africa's Talking sandbox.
     */
    async sendStepUpCode(userId) {
      const user = await repo.findUserById(userId);
      if (!user?.phone) throw new ApiError(409, 'PHONE_NOT_VERIFIED', 'This account has no verified phone number');
      return { ...(await sendCode(user, 'sms', user.phone, 'step_up')), simulated: true };
    },

    /** Checks and uses up a step-up code. Throws CODE_INVALID, CODE_EXPIRED or TOO_MANY_ATTEMPTS. */
    async checkStepUpCode(userId, code) {
      const user = await repo.findUserById(userId);
      if (!user?.phone) throw new ApiError(409, 'PHONE_NOT_VERIFIED', 'This account has no verified phone number');
      await checkCode(user, 'sms', code, user.phone, 'step_up');
    },

    /** For the sign-up middleware: the pending user behind a sign-up token. */
    async signupUser(userId) {
      const user = await repo.findUserById(userId);
      if (!user) throw new ApiError(401, 'SIGNUP_EXPIRED', 'Start sign-up again');
      if (user.status === 'active') throw new ApiError(409, 'ACCOUNT_EXISTS', 'Sign-up is already finished. Sign in instead');
      if (user.status !== 'pending') throw new ApiError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Contact support');
      return user;
    },
  };
}

function toMe(p) {
  return {
    user: { id: p.id, role: p.role, email: p.email, phone: p.phone, status: p.status },
    business: p.business_id
      ? { tpin: p.tpin, name: p.business_name, tpin_status: p.tpin_status, compliance_status: p.compliance_status }
      : null,
  };
}
