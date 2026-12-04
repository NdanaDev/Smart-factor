import jwt from 'jsonwebtoken';

// Two kinds of signed token (HS256, the JWT_SECRET):
//  - access: 15 minutes, carries user, business and role; accepted by every protected route.
//  - signup: 30 minutes, carries only the user; accepted only by the sign-up steps.
// `typ` keeps them apart, so a sign-up token can never open a protected route.

export const ACCESS_TTL_SECONDS = 15 * 60;
export const SIGNUP_TTL_SECONDS = 30 * 60;
export const REFRESH_TTL_DAYS = 7;

export function signAccess({ userId, businessId, role }, secret) {
  return jwt.sign({ sub: userId, bid: businessId ?? null, role, typ: 'access' }, secret, { algorithm: 'HS256', expiresIn: ACCESS_TTL_SECONDS });
}

export function signSignup(userId, secret) {
  return jwt.sign({ sub: userId, typ: 'signup' }, secret, { algorithm: 'HS256', expiresIn: SIGNUP_TTL_SECONDS });
}

/** The user ID in a valid sign-up token, or null. */
export function readSignupToken(token, secret) {
  try {
    const claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
    return claims.typ === 'signup' && typeof claims.sub === 'string' ? claims.sub : null;
  } catch {
    return null;
  }
}
