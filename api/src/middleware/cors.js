// Lets the web screens (Flutter web on another origin) call the API from a browser.
// Only origins on the list get CORS headers; others are served as before, and the
// browser blocks them. Tokens travel in the Authorization header, not cookies,
// so credentials are never allowed.

const ALLOWED_HEADERS = 'Authorization, Content-Type, Idempotency-Key, X-Request-Id';
const ALLOWED_METHODS = 'GET, POST, PUT, PATCH, DELETE';
// Outside production, any local dev server port is allowed (flutter run picks a new one each time).
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

/**
 * @param origins  exact origins, e.g. ['https://admin.smart-factor.test']
 * @param allowLocal  true outside production
 */
export function cors({ origins = [], allowLocal = false } = {}) {
  const allowed = new Set(origins);
  const permits = (origin) => allowed.has(origin) || (allowLocal && LOCAL.test(origin));

  return function corsHeaders(req, res, next) {
    const origin = req.get('Origin');
    res.vary('Origin');
    if (!origin || !permits(origin)) return next();

    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Expose-Headers', 'X-Request-Id');
    if (req.method === 'OPTIONS' && req.get('Access-Control-Request-Method')) {
      res.set('Access-Control-Allow-Methods', ALLOWED_METHODS);
      res.set('Access-Control-Allow-Headers', ALLOWED_HEADERS);
      res.set('Access-Control-Max-Age', '600');
      return res.status(204).end();
    }
    next();
  };
}
