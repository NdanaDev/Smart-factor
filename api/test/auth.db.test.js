// Slice 1 end to end: sign-up and sign-in on real PostgreSQL + the mock VSDC.
// Runs only when TEST_DATABASE_URL is set (see api/README.md, "Database tests"), on a
// throwaway database: who already holds a business decides whether a sign-up can claim it,
// so other test files' users must not be there.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp as createVsdcMock } from '../../mock-services/vsdc/src/app.js';
import { createDb } from '../src/lib/db.js';
import { buildServices, mountProtectedRoutes, mountPublicRoutes } from '../src/routes/index.js';
import { startApp, testConfig, tokenFor } from './helpers.js';

const url = process.env.TEST_DATABASE_URL;
const ADMIN_EMAIL = 'zra.admin@smart-factor.test';

// Records what would have been emailed or texted, so tests can read the codes.
function outbox() {
  const sent = [];
  const transport = (name) => ({
    transport: name,
    async send(message) { sent.push(message); return { transport: name }; },
  });
  const lastCode = (to) => /\b(\d{6})\b/.exec([...sent].reverse().find((m) => m.to === to)?.text ?? [...sent].reverse().find((m) => m.to === to)?.message ?? '')?.[1];
  return { sent, mailer: transport('test-mail'), sms: transport('test-sms'), lastCode };
}

describe('sign-up and sign-in (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, sql, db, vsdc, api, box, devApi;

  before(async () => {
    process.env.DATABASE_URL = url;
    const { freshDatabase } = await import('../../database/support/fresh-db.js');
    fresh = await freshDatabase();
    sql = fresh.client;
    const freshUrl = new URL(url);
    freshUrl.pathname = `/${(await sql.query('SELECT current_database() AS d')).rows[0].d}`;

    vsdc = createServer(createVsdcMock({ slowMs: 50 }));
    await new Promise((resolve) => vsdc.listen(0, resolve));
    db = createDb({ connectionString: freshUrl.toString() });
    box = outbox();

    const appWith = ({ devCodes = false } = {}) => {
      const config = testConfig({ services: { vsdc: `http://127.0.0.1:${vsdc.address().port}`, lender: null, zamtel: null }, devCodes });
      const services = buildServices({ db, config, overrides: { mailer: box.mailer, sms: box.sms } });
      return startApp({
        config, db,
        mountPublic: (router) => mountPublicRoutes(router, { services, config }),
        mount: (router) => mountProtectedRoutes(router, { services }),
      });
    };
    api = await appWith();
    devApi = await appWith({ devCodes: true });
  });

  after(async () => {
    await api?.close();
    await devApi?.close();
    await new Promise((resolve) => vsdc?.close(resolve));
    await db?.close();
    await fresh?.drop();
  });

  const post = (path, body, token, app = api) => app.request('POST', `/api/v1${path}`, { body, token });

  // The mock VSDC has only two supplier TPINs and a business takes one self sign-up, so tests that
  // just need some supplier account remove the previous one on Ndola's TPIN first.
  const freeNdola = async () => {
    const owners = "SELECT u.id FROM users u JOIN businesses b ON b.id = u.business_id WHERE b.tpin = '1000000003'";
    await sql.query(`DELETE FROM sessions WHERE user_id IN (${owners})`);
    await sql.query(`DELETE FROM otp_codes WHERE user_id IN (${owners})`);
    await sql.query(`DELETE FROM users WHERE id IN (${owners})`);
  };

  /** Runs sign-up up to (not including) `stopBefore`. Returns what later steps need. */
  async function signUp({ email, role = 'supplier', phone, tpin, pin = '2580', stopBefore = null }) {
    const out = {};
    const step = async (name, fn) => { if (stopBefore === name) throw Object.assign(new Error('stop'), { out }); return fn(); };
    try {
      await step('email', async () => assert.equal((await post('/auth/email-code', { email, role })).status, 202));
      await step('verify-email', async () => {
        const res = await post('/auth/verify-email', { email, code: box.lastCode(email) });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        out.signup = res.body.signup_token;
      });
      await step('phone', async () => assert.equal((await post('/auth/phone-code', { phone }, out.signup)).status, 202));
      await step('verify-phone', async () => {
        const normalized = `+260${phone.replace(/\D/g, '').slice(-9)}`;
        assert.equal((await post('/auth/verify-phone', { phone, code: box.lastCode(normalized) }, out.signup)).status, 200);
      });
      await step('business', async () => assert.equal((await post('/auth/business/confirm', { tpin }, out.signup)).status, 200));
      await step('pin', async () => {
        const res = await post('/auth/pin', { pin }, out.signup);
        assert.equal(res.status, 201, JSON.stringify(res.body));
        Object.assign(out, res.body);
      });
    } catch (err) {
      if (err.message !== 'stop') throw err;
    }
    return out;
  }

  describe('supplier sign-up, step by step', () => {
    const email = 'chanda@auth.test';
    let signup;

    test('1. email: a code is emailed', async () => {
      const res = await post('/auth/email-code', { email: '  Chanda@Auth.TEST ', role: 'supplier' });
      assert.equal(res.status, 202);
      assert.deepEqual(res.body, { expires_in: 600, delivery: 'test-mail', next_step: 'verify_email' });
      assert.match(box.lastCode(email), /^\d{6}$/);
    });

    test('2. asking again within a minute is refused', async () => {
      const res = await post('/auth/email-code', { email, role: 'supplier' });
      assert.equal(res.status, 429);
      assert.equal(res.body.error.code, 'TOO_MANY_ATTEMPTS');
    });

    test('3. email code: wrong, then right -> sign-up token', async () => {
      const wrong = await post('/auth/verify-email', { email, code: box.lastCode(email) === '000000' ? '111111' : '000000' });
      assert.equal(wrong.status, 401);
      assert.equal(wrong.body.error.code, 'CODE_INVALID');
      assert.equal(wrong.body.error.details.attempts_left, 4);

      const res = await post('/auth/verify-email', { email, code: box.lastCode(email) });
      assert.equal(res.status, 200);
      assert.equal(res.body.role, 'supplier');
      assert.equal(res.body.next_step, 'phone');
      signup = res.body.signup_token;
    });

    test('4. a used code cannot be used again', async () => {
      const res = await post('/auth/verify-email', { email, code: box.lastCode(email) });
      assert.equal(res.status, 401);
    });

    test('5. skipping ahead is refused', async () => {
      const res = await post('/auth/pin', { pin: '2580' }, signup);
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'SIGNUP_STEP_OUT_OF_ORDER');
      assert.equal(res.body.error.details.next_step, 'phone');
    });

    test('6. phone: any Zambian format, code sent through the SMS sandbox (simulated)', async () => {
      const res = await post('/auth/phone-code', { phone: '097 712 3456' }, signup);
      assert.equal(res.status, 202);
      assert.equal(res.body.phone, '+260977123456');
      assert.equal(res.body.simulated, true);
      assert.equal(res.body.next_step, 'verify_phone');
      assert.equal(box.sent.at(-1).to, '+260977123456');
    });

    test('7. phone code', async () => {
      const res = await post('/auth/verify-phone', { phone: '0977123456', code: box.lastCode('+260977123456') }, signup);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { phone: '+260977123456', next_step: 'business' });
    });

    test('8. TPIN: "Kafue Demo Supplies Ltd, is this you?"', async () => {
      const res = await post('/auth/business', { tpin: '1000000001' }, signup);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, {
        tpin: '1000000001', name: 'Kafue Demo Supplies Ltd', registered_as: 'supplier', compliant: true, role_matches: true, simulated: true,
      });
    });

    test('9. confirm the business', async () => {
      const res = await post('/auth/business/confirm', { tpin: '1000000001' }, signup);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.business, { tpin: '1000000001', name: 'Kafue Demo Supplies Ltd', tpin_status: 'verified', compliance_status: 'compliant' });
      assert.equal(res.body.next_step, 'pin');
    });

    test('10. a weak PIN is refused', async () => {
      const res = await post('/auth/pin', { pin: '1234' }, signup);
      assert.equal(res.status, 400);
    });

    test('11. PIN: sign-up finishes and the user is signed in', async () => {
      const res = await post('/auth/pin', { pin: '2580' }, signup);
      assert.equal(res.status, 201);
      assert.equal(res.body.token_type, 'Bearer');
      assert.equal(res.body.expires_in, 900);
      assert.ok(res.body.access_token && res.body.refresh_token);
      assert.deepEqual({ ...res.body.user, id: '-' }, { id: '-', role: 'supplier', email, phone: '+260977123456', status: 'active' });
      assert.equal(res.body.business.name, 'Kafue Demo Supplies Ltd');

      const me = await api.request('GET', '/api/v1/me', { token: res.body.access_token });
      assert.equal(me.status, 200);
      assert.deepEqual(me.body, { user: res.body.user, business: res.body.business });
    });

    test('12. the sign-up token is dead once sign-up is finished', async () => {
      const res = await post('/auth/phone-code', { phone: '0977123456' }, signup);
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'ACCOUNT_EXISTS');
    });

    test('13. the same email cannot sign up again', async () => {
      const res = await post('/auth/email-code', { email, role: 'supplier' });
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'ACCOUNT_EXISTS');
    });

    test('14. only hashes are stored', async () => {
      const user = (await sql.query('SELECT id, pin_hash FROM users WHERE email = $1', [email])).rows[0];
      assert.match(user.pin_hash, /^scrypt\$/);
      const codes = (await sql.query('SELECT code_hash FROM otp_codes WHERE user_id = $1', [user.id])).rows;
      for (const { code_hash } of codes) assert.match(code_hash, /^[0-9a-f]{64}$/);
    });
  });

  describe('sign-up rules', () => {
    test('a phone number already in use is refused', async () => {
      const out = await signUp({ email: 'second@auth.test', phone: '0977123456', tpin: '1000000003', stopBefore: 'phone' });
      const res = await post('/auth/phone-code', { phone: '0977123456' }, out.signup);
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'PHONE_IN_USE');
    });

    test("a supplier can't take a buyer's TPIN", async () => {
      const out = await signUp({ email: 'mixup@auth.test', phone: '0966000001', tpin: '1000000002', stopBefore: 'business' });
      const look = await post('/auth/business', { tpin: '1000000002' }, out.signup);
      assert.equal(look.body.role_matches, false);
      const res = await post('/auth/business/confirm', { tpin: '1000000002' }, out.signup);
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'ROLE_MISMATCH');
    });

    test('an unknown TPIN: 404 TAXPAYER_NOT_FOUND', async () => {
      const out = await signUp({ email: 'ghost@auth.test', phone: '0966000002', tpin: '1999999999', stopBefore: 'business' });
      const res = await post('/auth/business', { tpin: '1999999999' }, out.signup);
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'TAXPAYER_NOT_FOUND');
    });

    test('a buyer signs up with a buyer TPIN; a non-compliant buyer is flagged', async () => {
      const lusaka = await signUp({ email: 'buyer@auth.test', role: 'buyer', phone: '0966000003', tpin: '1000000002' });
      assert.equal(lusaka.user.role, 'buyer');
      assert.equal(lusaka.business.name, 'Lusaka Demo Holdings Plc');
      const kabwe = await signUp({ email: 'kabwe@auth.test', role: 'buyer', phone: '0966000004', tpin: '1000000009' });
      assert.equal(kabwe.business.compliance_status, 'non_compliant');
    });

    test('five wrong codes use the code up', async () => {
      const email = 'typos@auth.test';
      await post('/auth/email-code', { email, role: 'supplier' });
      const right = box.lastCode(email);
      const wrong = right === '000000' ? '111111' : '000000';
      for (let i = 1; i <= 4; i++) assert.equal((await post('/auth/verify-email', { email, code: wrong })).status, 401);
      assert.equal((await post('/auth/verify-email', { email, code: wrong })).status, 429);
      assert.equal((await post('/auth/verify-email', { email, code: right })).status, 429, 'even the right code is refused now');
    });

    test('tokens are kept apart: a sign-up token never opens /me, an access token never continues a sign-up', async () => {
      const out = await signUp({ email: 'split@auth.test', phone: '0966000005', tpin: '1000000003', stopBefore: 'phone' });
      assert.equal((await api.request('GET', '/api/v1/me', { token: out.signup })).status, 401);
      const res = await post('/auth/phone-code', { phone: '0966000005' }, tokenFor('supplier'));
      assert.equal(res.status, 401);
      assert.equal(res.body.error.code, 'SIGNUP_EXPIRED');
    });

    test('dev codes appear in responses only when AUTH_DEV_CODES is on', async () => {
      const plain = await post('/auth/email-code', { email: 'plain@auth.test' });
      assert.equal(plain.body.dev_code, undefined);
      const dev = await post('/auth/email-code', { email: 'dev@auth.test' }, undefined, devApi);
      assert.match(dev.body.dev_code, /^\d{6}$/);
    });
  });

  describe('one business, one self sign-up', () => {
    // A TPIN is printed on every invoice, so knowing one must not be enough to join a business.
    const confirm = (tpin, signup) => post('/auth/business/confirm', { tpin }, signup);
    const businessOf = async (email) => (await sql.query('SELECT business_id FROM users WHERE email = $1', [email])).rows[0].business_id;
    // updated_at is set by a trigger, so it is switched off to make a sign-up look old.
    const age = async (email, minutes) => {
      await sql.query('ALTER TABLE users DISABLE TRIGGER users_updated_at');
      try {
        await sql.query(`UPDATE users SET updated_at = now() - make_interval(mins => $2) WHERE email = $1`, [email, minutes]);
      } finally {
        await sql.query('ALTER TABLE users ENABLE TRIGGER users_updated_at');
      }
    };

    test('a business that already has an account is refused, and the newcomer is not attached', async () => {
      // Kafue's TPIN belongs to the account made in "supplier sign-up, step by step".
      const out = await signUp({ email: 'intruder@auth.test', phone: '0966000011', tpin: '1000000001', stopBefore: 'business' });
      const res = await confirm('1000000001', out.signup);
      assert.deepEqual([res.status, res.body.error.code], [409, 'BUSINESS_ALREADY_REGISTERED']);
      assert.equal(await businessOf('intruder@auth.test'), null);
      assert.equal((await post('/auth/pin', { pin: '2580' }, out.signup)).body.error.code, 'SIGNUP_STEP_OUT_OF_ORDER');
    });

    test('a sign-up in progress holds the business; once abandoned (30 minutes) it is detached', async () => {
      await freeNdola();
      await signUp({ email: 'first@auth.test', phone: '0966000012', tpin: '1000000003', stopBefore: 'pin' });
      const second = await signUp({ email: 'racer@auth.test', phone: '0966000013', tpin: '1000000003', stopBefore: 'business' });
      assert.equal((await confirm('1000000003', second.signup)).body.error?.code, 'BUSINESS_ALREADY_REGISTERED');

      await age('first@auth.test', 31);
      assert.equal((await confirm('1000000003', second.signup)).status, 200);
      assert.equal(await businessOf('first@auth.test'), null);   // can't come back as a second owner
      assert.notEqual(await businessOf('racer@auth.test'), null);
    });

    test('a buyer account added by the Zamtel-Admin holds the business, however old', async () => {
      const { rows: [admin] } = await sql.query("SELECT id FROM users WHERE role = 'zamtel_admin'");
      const zamtel = tokenFor('zamtel_admin', { sub: admin.id, bid: null });
      const added = await api.request('POST', '/api/v1/admin/users', { token: zamtel, body: { email: 'added@auth.test', tpin: '1000000004' } });
      assert.equal(added.status, 201, JSON.stringify(added.body));
      await age('added@auth.test', 120);

      const out = await signUp({ email: 'kitwe-other@auth.test', role: 'buyer', phone: '0966000014', tpin: '1000000004', stopBefore: 'business' });
      assert.equal((await confirm('1000000004', out.signup)).body.error?.code, 'BUSINESS_ALREADY_REGISTERED');
      assert.notEqual(await businessOf('added@auth.test'), null);
    });
  });

  describe('admins', () => {
    test('a seeded ZRA-Admin sets a PIN with an email code (no phone or TPIN) and signs in', async () => {
      await post('/auth/email-code', { email: ADMIN_EMAIL, role: 'supplier' });   // role is ignored for admins
      const verified = await post('/auth/verify-email', { email: ADMIN_EMAIL, code: box.lastCode(ADMIN_EMAIL) });
      assert.equal(verified.body.role, 'zra_admin');
      assert.equal(verified.body.next_step, 'pin');
      const done = await post('/auth/pin', { pin: '7391' }, verified.body.signup_token);
      assert.equal(done.status, 201);
      assert.equal(done.body.user.role, 'zra_admin');
      assert.equal(done.body.business, null);
      const login = await post('/auth/login', { identifier: ADMIN_EMAIL, pin: '7391' });
      assert.equal(login.status, 200);
    });

    test("the dashboard's PIN setup only works for an admin account, and creates nothing otherwise", async () => {
      const unknown = await post('/auth/email-code', { email: 'stranger@auth.test', admin: true });
      assert.deepEqual([unknown.status, unknown.body.error.code], [404, 'ADMIN_NOT_FOUND']);
      assert.equal((await sql.query("SELECT count(*)::int AS n FROM users WHERE email = 'stranger@auth.test'")).rows[0].n, 0);
      // An existing supplier's email is refused the same way: no code is sent to them.
      const supplier = await post('/auth/email-code', { email: 'chanda@auth.test', admin: true });
      assert.equal(supplier.body.error.code, 'ADMIN_NOT_FOUND');
    });
  });

  describe('sign-in', () => {
    test('by email or by phone, in any format', async () => {
      for (const identifier of ['chanda@auth.test', 'CHANDA@auth.test', '0977123456', '+260977123456']) {
        const res = await post('/auth/login', { identifier, pin: '2580' });
        assert.equal(res.status, 200, identifier);
        assert.equal(res.body.user.email, 'chanda@auth.test');
      }
    });

    test('a wrong PIN and an unknown account look the same', async () => {
      const wrongPin = await post('/auth/login', { identifier: 'chanda@auth.test', pin: '9999' });
      const noAccount = await post('/auth/login', { identifier: 'nobody@auth.test', pin: '9999' });
      assert.equal(wrongPin.status, 401);
      assert.equal(noAccount.status, 401);
      assert.deepEqual(wrongPin.body, noAccount.body, 'identical, so the reply never reveals which accounts exist');
      assert.equal((await post('/auth/login', { identifier: 'chanda@auth.test', pin: '2580' })).status, 200, 'a right PIN resets the count');
    });

    test('five wrong PINs lock the account, even for the right PIN', async () => {
      await freeNdola();
      await signUp({ email: 'locked@auth.test', phone: '0966000006', tpin: '1000000003', pin: '5802' });
      for (let i = 1; i <= 4; i++) assert.equal((await post('/auth/login', { identifier: 'locked@auth.test', pin: '1111' })).status, 401);
      const fifth = await post('/auth/login', { identifier: 'locked@auth.test', pin: '1111' });
      assert.equal(fifth.status, 403);
      assert.equal(fifth.body.error.code, 'ACCOUNT_LOCKED');
      assert.ok(fifth.body.error.details.locked_until);
      assert.equal((await post('/auth/login', { identifier: 'locked@auth.test', pin: '5802' })).status, 403);
    });

    test('a suspended account cannot sign in', async () => {
      await freeNdola();
      await signUp({ email: 'suspended@auth.test', phone: '0966000007', tpin: '1000000003', pin: '4826' });
      await sql.query("UPDATE users SET status = 'suspended' WHERE email = 'suspended@auth.test'");
      const res = await post('/auth/login', { identifier: 'suspended@auth.test', pin: '4826' });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, 'ACCOUNT_SUSPENDED');
    });

    test('a suspension takes effect at once: the access token already issued stops working', async () => {
      await freeNdola();
      const out = await signUp({ email: 'cutoff@auth.test', phone: '0966000008', tpin: '1000000003', pin: '7315' });
      const me = () => api.request('GET', '/api/v1/me', { token: out.access_token });
      assert.equal((await me()).status, 200);

      await sql.query("UPDATE users SET status = 'suspended' WHERE email = 'cutoff@auth.test'");
      const refused = await me();   // same token, still within its 15 minutes
      assert.equal(refused.status, 403);
      assert.equal(refused.body.error.code, 'ACCOUNT_SUSPENDED');

      await sql.query("UPDATE users SET status = 'active' WHERE email = 'cutoff@auth.test'");
      assert.equal((await me()).status, 200);   // reactivated: the token works again until it expires
    });

    test('refresh swaps the pair; replaying an old refresh token ends every session', async () => {
      const login = await post('/auth/login', { identifier: 'chanda@auth.test', pin: '2580' });
      const first = await post('/auth/refresh', { refresh_token: login.body.refresh_token });
      assert.equal(first.status, 200);
      assert.notEqual(first.body.refresh_token, login.body.refresh_token);

      const replay = await post('/auth/refresh', { refresh_token: login.body.refresh_token });
      assert.equal(replay.status, 401);
      assert.equal((await post('/auth/refresh', { refresh_token: first.body.refresh_token })).status, 401, 'the newer one is revoked too');
    });

    test('logout ends the session', async () => {
      const login = await post('/auth/login', { identifier: 'chanda@auth.test', pin: '2580' });
      const out = await post('/auth/logout', { refresh_token: login.body.refresh_token });
      assert.equal(out.status, 204);
      assert.equal((await post('/auth/refresh', { refresh_token: login.body.refresh_token })).status, 401);
    });
  });
});

describe('auth routes without a database', () => {
  test('answer 503 DATABASE_UNAVAILABLE', async () => {
    const config = testConfig();
    const api = await startApp({
      config,
      mountPublic: (router) => mountPublicRoutes(router, { services: null, config }),
      mount: (router) => mountProtectedRoutes(router, { services: null }),
    });
    try {
      const res = await api.request('POST', '/api/v1/auth/login', { body: { identifier: 'a@b.co', pin: '2580' } });
      assert.equal(res.status, 503);
      assert.equal(res.body.error.code, 'DATABASE_UNAVAILABLE');
      assert.equal((await api.request('GET', '/api/v1/me', { token: tokenFor('supplier') })).status, 503);
    } finally {
      await api.close();
    }
  });
});
