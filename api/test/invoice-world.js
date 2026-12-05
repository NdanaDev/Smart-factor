// Shared setup for the invoice and buyer database tests: a throwaway database
// built from the migrations (the history tables are append-only, so tests
// can't clean up after themselves), the mock VSDC, one active user per demo
// business, and the API with real services.
import { createServer } from 'node:http';
import { createApp as createVsdcMock } from '../../mock-services/vsdc/src/app.js';
import { createDb } from '../src/lib/db.js';
import { buildServices, mountProtectedRoutes, mountPublicRoutes } from '../src/routes/index.js';
import { startApp, testConfig, tokenFor } from './helpers.js';

export async function startInvoiceWorld(url) {
  process.env.DATABASE_URL = url;
  const { freshDatabase } = await import('../../database/support/fresh-db.js');
  const fresh = await freshDatabase();
  const sql = (text, params) => fresh.client.query(text, params);
  const freshUrl = new URL(url);
  freshUrl.pathname = `/${(await sql('SELECT current_database() AS d')).rows[0].d}`;

  async function user(role, email, tpin, phone) {
    const { rows: [u] } = await sql(
      `INSERT INTO users (role, email, phone, business_id, email_verified_at, phone_verified_at, pin_hash, status)
       VALUES ($1, $2, $3, (SELECT id FROM businesses WHERE tpin = $4), now(), now(), 'x', 'active')
       RETURNING id, business_id`, [role, email, phone, tpin]);
    return tokenFor(role, { sub: u.id, bid: u.business_id });
  }

  const as = {
    kafue: await user('supplier', 'kafue@inv.test', '1000000001', '+260970000001'),
    ndola: await user('supplier', 'ndola@inv.test', '1000000003', '+260970000003'),
    lusaka: await user('buyer', 'lusaka@inv.test', '1000000002', '+260970000002'),
    kitwe: await user('buyer', 'kitwe@inv.test', '1000000004', '+260970000004'),
  };
  const { rows: [zra] } = await sql("SELECT id FROM users WHERE role = 'zra_admin' LIMIT 1");
  as.zra = tokenFor('zra_admin', { sub: zra.id, bid: null });

  const vsdc = createServer(createVsdcMock());
  await new Promise((resolve) => vsdc.listen(0, resolve));
  const db = createDb({ connectionString: freshUrl.toString() });

  const start = async (vsdcUrl) => {
    const config = testConfig({ databaseUrl: 'set', services: { vsdc: vsdcUrl, lender: null, zamtel: null }, serviceTimeoutMs: 2000 });
    const services = buildServices({ db, config });
    const app = await startApp({
      config, db,
      mountPublic: (router) => mountPublicRoutes(router, { services, config }),
      mount: (router) => mountProtectedRoutes(router, { services }),
    });
    return { ...app, services };
  };
  const api = await start(`http://127.0.0.1:${vsdc.address().port}`);
  const deadApi = await start('http://127.0.0.1:9');   // nothing listens there: VSDC is down

  return {
    as, api, deadApi, sql, db,
    services: api.services,
    count: async (text, params) => (await sql(text, params)).rows[0].n,
    submit: (token, body, client = api) => client.request('POST', '/api/v1/invoices', { token, body }),
    async close() {
      await api.close();
      await deadApi.close();
      await db.close();
      await new Promise((resolve) => vsdc.close(resolve));
      await fresh.drop();
    },
  };
}
