import express from 'express';
import { cors } from './middleware/cors.js';
import { requestId } from './middleware/request-id.js';
import { authenticate } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { healthRoutes } from './routes/health.js';

export const API_PREFIX = '/api/v1';

/**
 * Builds the Express app without starting it, so tests can drive it directly.
 *
 * @param config  from loadConfig()
 * @param db      from createDb(), or null when no DATABASE_URL is set
 * @param fetch   injectable for tests
 * @param mountPublic  registers routes that need no access token (sign-up, login): mountPublic(router, { db, config }).
 * @param mount        registers the protected routes: mount(router, { db, config }).
 *                     Every route on that router already has a verified req.user.
 */
export function createApp({ config, db = null, fetch = globalThis.fetch, mountPublic = () => {}, mount = () => {} }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors(config.cors ?? {}));
  app.use(requestId);
  // rawBody keeps the exact bytes, so signed callbacks (Zamtel) can be checked.
  app.use(express.json({ limit: '100kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));

  app.use(API_PREFIX, healthRoutes({ db, services: config.services, fetch }));

  const publicRoutes = express.Router();
  mountPublic(publicRoutes, { db, config });
  app.use(API_PREFIX, publicRoutes);

  const protectedRoutes = express.Router();
  // With a database, every request also checks the account is still active (a suspension is immediate).
  const accountStatus = db
    ? async (userId) => (await db.query('SELECT status FROM users WHERE id = $1', [userId])).rows[0]?.status ?? null
    : null;
  protectedRoutes.use(authenticate({ jwtSecret: config.jwtSecret, accountStatus }));
  mount(protectedRoutes, { db, config });
  app.use(API_PREFIX, protectedRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
