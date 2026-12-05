import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { ROLES, requireRole } from '../src/middleware/auth.js';
import { startApp, tokenFor, TEST_SECRET } from './helpers.js';

// One guarded route per role, plus one shared by both admins.
function mount(router) {
  for (const role of ROLES) {
    router.get(`/only/${role}`, requireRole(role), (req, res) => res.json({ user: req.user }));
  }
  router.get('/admins', requireRole('zamtel_admin', 'zra_admin'), (_req, res) => res.json({ ok: true }));
}

describe('authentication and roles', () => {
  let api;
  before(async () => { api = await startApp({ mount }); });
  after(() => api.close());

  test('the four roles are exactly the ones in TD-01', () => {
    assert.deepEqual([...ROLES], ['supplier', 'buyer', 'zamtel_admin', 'zra_admin']);
  });

  for (const role of ROLES) {
    test(`${role} reaches its own route and gets its identity from the token`, async () => {
      const res = await api.request('GET', `/api/v1/only/${role}`, { token: tokenFor(role) });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.user, { id: `user-${role}`, businessId: `biz-${role}`, role });
    });

    test(`${role} is refused on every other role's route`, async () => {
      for (const other of ROLES.filter((r) => r !== role)) {
        const res = await api.request('GET', `/api/v1/only/${other}`, { token: tokenFor(role) });
        assert.equal(res.status, 403, `${role} on ${other}`);
        assert.equal(res.body.error.code, 'FORBIDDEN');
      }
    });
  }

  test('a route can allow several roles', async () => {
    assert.equal((await api.request('GET', '/api/v1/admins', { token: tokenFor('zra_admin') })).status, 200);
    assert.equal((await api.request('GET', '/api/v1/admins', { token: tokenFor('zamtel_admin') })).status, 200);
    assert.equal((await api.request('GET', '/api/v1/admins', { token: tokenFor('supplier') })).status, 403);
  });

  test('no token: 401 UNAUTHENTICATED', async () => {
    const res = await api.request('GET', '/api/v1/only/supplier');
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHENTICATED');
  });

  test('a token signed with another secret is refused', async () => {
    const res = await api.request('GET', '/api/v1/only/supplier', { token: tokenFor('supplier', { secret: 'x'.repeat(40) }) });
    assert.equal(res.status, 401);
  });

  test('an expired token is refused with a clear message', async () => {
    const res = await api.request('GET', '/api/v1/only/supplier', { token: tokenFor('supplier', { expiresIn: -10 }) });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.message, 'Your session has expired');
  });

  test('an unsigned token (alg none) is refused', async () => {
    const unsigned = jwt.sign({ sub: 'u1', role: 'zamtel_admin' }, null, { algorithm: 'none' });
    const res = await api.request('GET', '/api/v1/only/zamtel_admin', { token: unsigned });
    assert.equal(res.status, 401);
  });

  test('a token with a role outside the four is refused', async () => {
    const token = jwt.sign({ sub: 'u1', role: 'admin' }, TEST_SECRET, { algorithm: 'HS256' });
    const res = await api.request('GET', '/api/v1/only/supplier', { token });
    assert.equal(res.status, 401);
  });

  test('a malformed Authorization header is refused', async () => {
    const res = await api.request('GET', '/api/v1/only/supplier', { headers: { Authorization: 'Token abc' } });
    assert.equal(res.status, 401);
  });

  test('requireRole rejects role names that do not exist, at startup', () => {
    assert.throws(() => requireRole('admin'), /unknown or missing roles/);
    assert.throws(() => requireRole(), /unknown or missing roles/);
  });
});
