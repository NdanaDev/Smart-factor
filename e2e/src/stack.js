// The stack the end-to-end tests talk to, over HTTP only.
//
//   E2E_API_URL set     an already running backend (e.g. docker compose):
//                       E2E_API_URL=http://localhost:4000/api/v1 E2E_VSDC_URL=http://localhost:4001
//                       It must start from a fresh database (Mark IDs register once).
//   TEST_DATABASE_URL   otherwise: a fresh database, the three mocks and the API are
//                       started in this process from the repo's code (as in CI).
//   neither             the tests are skipped.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';

export const mode = process.env.E2E_API_URL ? 'external' : process.env.TEST_DATABASE_URL ? 'in-process' : null;
export const skip = mode ? false : 'set TEST_DATABASE_URL (or E2E_API_URL) to run the end-to-end tests';
// The mock VSDC has a fixed set of invoices and a Mark ID registers once, so against one
// external database only the demo story runs; the other files need their own database.
export const skipExternal = skip || (mode === 'external' && "in-process only: it reuses the mock's Mark IDs (run with TEST_DATABASE_URL)");

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

/** @returns {Promise<{ api: string, vsdc: string, mode: string, settings: object, close(): Promise<void> }>} */
export async function startStack(settings = {}) {
  if (mode === 'external') {
    return {
      mode, api: process.env.E2E_API_URL.replace(/\/+$/, ''), vsdc: (process.env.E2E_VSDC_URL ?? 'http://localhost:4001').replace(/\/+$/, ''),
      settings: { payoutHoldDays: Number(process.env.E2E_PAYOUT_HOLD_DAYS ?? 14) },
      close: async () => {},
    };
  }

  const { createApp: createVsdcMock } = await import('../../mock-services/vsdc/src/app.js');
  const { createApp: createLenderMock } = await import('../../mock-services/lender/src/app.js');
  const { createApp: createZamtelMock } = await import('../../mock-services/zamtel/src/app.js');
  const { createApp } = await import('../../api/src/app.js');
  const { loadConfig } = await import('../../api/src/config.js');
  const { createDb } = await import('../../api/src/lib/db.js');
  const { buildServices, mountProtectedRoutes, mountPublicRoutes } = await import('../../api/src/routes/index.js');

  // A fresh database with every migration and the seed (database/support/fresh-db.js).
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  const { freshDatabase } = await import('../../database/support/fresh-db.js');
  const fresh = await freshDatabase();
  const dbUrl = new URL(process.env.TEST_DATABASE_URL);
  dbUrl.pathname = `/${(await fresh.client.query('SELECT current_database() AS d')).rows[0].d}`;

  // The mocks, with real timers: Zamtel completes payouts and calls the API back, as in the demo.
  const secret = randomBytes(24).toString('base64url');
  let apiBase = null;
  const vsdc = await listen(createVsdcMock());
  const lender = await listen(createLenderMock({ referralMs: settings.referralMs ?? 1500 }));
  const zamtel = await listen(createZamtelMock({
    secret, processMs: 50, retryMs: [100, 300, 1000],
    deliver: (_url, init) => fetch(`${apiBase}/callbacks/zamtel`, init),
  }));

  // The API from the same configuration code the server uses.
  const config = loadConfig({
    JWT_SECRET: randomBytes(36).toString('base64url'),
    DATABASE_URL: dbUrl.toString(),
    VSDC_URL: vsdc.url, LENDER_URL: lender.url, ZAMTEL_URL: zamtel.url,
    ZAMTEL_CALLBACK_SECRET: secret,
    AUTH_DEV_CODES: 'true',
    AUTH_DEV_ADMIN_CODES: 'true',   // the e2e story signs the seeded admins in with the code from the response
    JOBS_ENABLED: 'false',
    PAYOUT_HOLD_DAYS: String(settings.payoutHoldDays ?? 14),
  });
  const db = createDb({ connectionString: config.databaseUrl });
  const services = buildServices({ db, config });
  const app = createApp({
    config, db,
    mountPublic: (router) => mountPublicRoutes(router, { services, config }),
    mount: (router) => mountProtectedRoutes(router, { services }),
  });
  const api = await listen(app);
  apiBase = `${api.url}/api/v1`;

  return {
    mode, api: apiBase, vsdc: vsdc.url, settings: { payoutHoldDays: config.payoutHoldDays }, zamtelSecret: secret,
    async close() {
      for (const s of [api, vsdc, lender, zamtel]) await new Promise((resolve) => s.server.close(resolve));
      await db.close();
      await fresh.drop();
    },
  };
}
