// authenticate() with an account lookup: a suspension takes effect at once (FR-A-007).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { authenticate } from '../src/middleware/auth.js';
import { TEST_SECRET, tokenFor } from './helpers.js';

const ID = '1d3f0a52-4c4e-4f0e-9b7e-0a1b2c3d4e5f';

/** Runs the middleware once; resolves with the error passed to next(), or null and req.user. */
function run(accountStatus, token) {
  const seen = [];
  const lookup = accountStatus && (async (id) => { seen.push(id); return accountStatus(id); });
  const req = { get: (h) => (h === 'Authorization' ? `Bearer ${token}` : undefined) };
  return new Promise((resolve) => {
    authenticate({ jwtSecret: TEST_SECRET, accountStatus: lookup })(req, {}, (err) => resolve({ err: err ?? null, user: req.user, seen }));
  });
}

describe('account status on every request', () => {
  const token = tokenFor('supplier', { sub: ID, bid: 'b-1' });

  test('an active account passes, and the lookup used the token\'s user', async () => {
    const { err, user, seen } = await run(async () => 'active', token);
    assert.equal(err, null);
    assert.deepEqual([user.id, user.role], [ID, 'supplier']);
    assert.deepEqual(seen, [ID]);
  });

  test('a suspended account is refused at once with 403 ACCOUNT_SUSPENDED', async () => {
    const { err, user } = await run(async () => 'suspended', token);
    assert.deepEqual([err.status, err.code], [403, 'ACCOUNT_SUSPENDED']);
    assert.equal(user, undefined);
  });

  test('an account that no longer exists is 401', async () => {
    const { err } = await run(async () => null, token);
    assert.deepEqual([err.status, err.code], [401, 'UNAUTHENTICATED']);
  });

  test('a token whose user is not an ID is 401 without a lookup', async () => {
    const { err, seen } = await run(async () => 'active', tokenFor('supplier', { sub: 'not-a-uuid' }));
    assert.equal(err.status, 401);
    assert.deepEqual(seen, []);
  });

  test('a failed lookup is an error, never a pass', async () => {
    const { err, user } = await run(async () => { throw new Error('database down'); }, token);
    assert.equal(err.message, 'database down');
    assert.equal(user, undefined);
  });

  test('without a database there is no lookup (the token alone decides)', async () => {
    const { err, user } = await run(null, tokenFor('supplier', { sub: 'user-supplier' }));
    assert.equal(err, null);
    assert.equal(user.id, 'user-supplier');
  });
});
