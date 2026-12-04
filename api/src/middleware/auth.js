import jwt from 'jsonwebtoken';
import { ApiError, errors } from './errors.js';

// The four roles from TD-01 (docs/roles-and-auth.md). One role per user.
export const ROLES = Object.freeze(['supplier', 'buyer', 'zamtel_admin', 'zra_admin']);

// Verifies the access token and puts the caller on req.user.
// Tokens are issued by the auth routes (Ephraim); this only checks them.
// Identity always comes from here, never from the request body (backend-design rule 1).
//
// `accountStatus(userId)` (given when there is a database) looks the account up on every
// request, so a suspension takes effect at once instead of when the 15-minute access
// token expires (FR-A-007). It returns the account's status ('active', 'pending',
// 'suspended'), or null if the account is gone. Access tokens are only issued to
// active accounts, so only a suspension or a missing account is refused here.
export function authenticate({ jwtSecret, accountStatus = null }) {
  return async (req, _res, next) => {
    const header = req.get('Authorization') ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) return next(errors.unauthenticated());

    let claims;
    try {
      claims = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    } catch (err) {
      return next(errors.unauthenticated(err.name === 'TokenExpiredError' ? 'Your session has expired' : 'Sign in to continue'));
    }

    // Only access tokens open protected routes; a sign-up token (typ "signup") never does.
    if (typeof claims.sub !== 'string' || !ROLES.includes(claims.role) || (claims.typ !== undefined && claims.typ !== 'access')) {
      return next(errors.unauthenticated());
    }
    if (accountStatus) {
      let status;
      try {
        status = UUID.test(claims.sub) ? await accountStatus(claims.sub) : null;
      } catch (err) {
        return next(err);
      }
      if (status === 'suspended') return next(new ApiError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Contact support'));
      if (status === null) return next(errors.unauthenticated());   // the account no longer exists
    }
    req.user = Object.freeze({ id: claims.sub, businessId: claims.bid ?? null, role: claims.role });
    next();
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Use after authenticate(): requireRole('buyer'), requireRole('zamtel_admin', 'zra_admin').
export function requireRole(...allowed) {
  const unknown = allowed.filter((role) => !ROLES.includes(role));
  if (allowed.length === 0 || unknown.length > 0) {
    throw new Error(`requireRole: unknown or missing roles ${JSON.stringify(unknown)}`);
  }
  return (req, _res, next) => {
    if (!req.user) return next(errors.unauthenticated());
    if (!allowed.includes(req.user.role)) return next(errors.forbidden());
    next();
  };
}
