import { randomUUID } from 'node:crypto';

// Keeps a caller-supplied X-Request-Id only if it is short and plain;
// anything else is replaced, so the value is always safe to log.
const SAFE_ID = /^[A-Za-z0-9-]{1,64}$/;

export function requestId(req, res, next) {
  const incoming = req.get('X-Request-Id');
  req.id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
  res.set('X-Request-Id', req.id);
  next();
}
