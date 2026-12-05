import { Router } from 'express';

const CHECK_TIMEOUT_MS = 2000;

// GET /api/v1/health: liveness, plus whether the database and each mock answer.
// Always 200 while the API itself runs; the body says what is unavailable.
export function healthRoutes({ db, services, fetch = globalThis.fetch }) {
  const router = Router();

  router.get('/health', async (_req, res) => {
    const [database, ...checks] = await Promise.all([
      checkDatabase(db),
      ...Object.entries(services).map(async ([name, url]) => [name, await checkService(fetch, url)]),
    ]);
    res.json({ status: 'ok', database, services: Object.fromEntries(checks) });
  });

  return router;
}

async function checkDatabase(db) {
  if (!db) return 'not_configured';
  try {
    await withTimeout(db.ping());
    return 'ok';
  } catch {
    return 'unavailable';
  }
}

async function checkService(fetch, baseUrl) {
  if (!baseUrl) return 'not_configured';
  try {
    const res = await fetch(new URL('/health', baseUrl), { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    return res.ok ? 'ok' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

function withTimeout(promise) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS).unref()),
  ]);
}
