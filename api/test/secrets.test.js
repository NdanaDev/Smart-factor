import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateCode, hashCode, hashesMatch, hashPin, hashToken, isWeakPin, newRefreshToken, normalizeEmail, normalizePhone, verifyPin,
} from '../src/lib/secrets.js';
import { readSignupToken, signAccess, signSignup } from '../src/lib/tokens.js';
import { TEST_SECRET } from './helpers.js';

describe('secrets', () => {
  test('codes are 6 digits, including leading zeros', () => {
    for (let i = 0; i < 200; i++) assert.match(generateCode(), /^\d{6}$/);
  });

  test("a code's hash is bound to the user and the channel", () => {
    const h = hashCode(TEST_SECRET, 'u1', 'email', '123456');
    assert.ok(hashesMatch(h, hashCode(TEST_SECRET, 'u1', 'email', '123456')));
    assert.ok(!hashesMatch(h, hashCode(TEST_SECRET, 'u2', 'email', '123456')));
    assert.ok(!hashesMatch(h, hashCode(TEST_SECRET, 'u1', 'sms', '123456')));
    assert.ok(!hashesMatch(h, hashCode(TEST_SECRET, 'u1', 'email', '123457')));
  });

  test('PINs are salted scrypt hashes and verify only with the right PIN', async () => {
    const a = await hashPin('2580');
    const b = await hashPin('2580');
    assert.match(a, /^scrypt\$16384\$8\$1\$/);
    assert.notEqual(a, b, 'a new salt each time');
    assert.equal(await verifyPin('2580', a), true);
    assert.equal(await verifyPin('2581', a), false);
    assert.equal(await verifyPin('2580', null), false, 'no account: the dummy hash never matches');
  });

  test('weak PINs are refused', () => {
    for (const pin of ['0000', '1111', '1234', '4321', '6789', '9876']) assert.ok(isWeakPin(pin), pin);
    for (const pin of ['2580', '1357', '9024', '1123']) assert.ok(!isWeakPin(pin), pin);
  });

  test('Zambian mobile numbers are normalised to +260', () => {
    for (const input of ['0977123456', '260977123456', '+260977123456', '+260 977 123 456', '097-712-3456']) {
      assert.equal(normalizePhone(input), '+260977123456', input);
    }
    assert.equal(normalizePhone('0761234567'), '+260761234567');
    for (const bad of ['0577123456', '097712345', '+27977123456', '', null]) assert.equal(normalizePhone(bad), null, String(bad));
  });

  test('emails are trimmed and lower-cased; bad ones are refused', () => {
    assert.equal(normalizeEmail('  Chanda@Example.COM '), 'chanda@example.com');
    for (const bad of ['no-at-sign', 'a@b', 'two words@x.com', '']) assert.equal(normalizeEmail(bad), null, bad);
  });

  test('refresh tokens are random and stored as hashes', () => {
    const t = newRefreshToken();
    assert.notEqual(t, newRefreshToken());
    assert.match(hashToken(t), /^[0-9a-f]{64}$/);
  });
});

describe('tokens', () => {
  test('a sign-up token is read back; an access token is not a sign-up token', () => {
    assert.equal(readSignupToken(signSignup('u1', TEST_SECRET), TEST_SECRET), 'u1');
    assert.equal(readSignupToken(signAccess({ userId: 'u1', businessId: null, role: 'supplier' }, TEST_SECRET), TEST_SECRET), null);
    assert.equal(readSignupToken('garbage', TEST_SECRET), null);
    assert.equal(readSignupToken(signSignup('u1', 'x'.repeat(40)), TEST_SECRET), null);
  });
});
