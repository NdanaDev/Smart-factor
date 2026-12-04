import { createHash, createHmac, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

// Codes, PINs and refresh tokens are stored as hashes only (001_auth.sql).

const scrypt = promisify(scryptCb);
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

/** A one-time 6-digit code, e.g. "042917". */
export function generateCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** Keyed hash of a code, bound to the user and channel so a hash can't be reused elsewhere. */
export function hashCode(secret, userId, channel, code) {
  return createHmac('sha256', secret).update(`${userId}:${channel}:${code}`).digest('hex');
}

export function hashesMatch(a, b) {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** "scrypt$N$r$p$salt$hash": salted, slow on purpose. */
export async function hashPin(pin) {
  const salt = randomBytes(16);
  const hash = await scrypt(pin, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

// Checked when the account doesn't exist, so a wrong email takes as long as a wrong PIN.
const DUMMY_HASH = 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

export async function verifyPin(pin, stored) {
  const [kind, N, r, p, salt, hash] = (stored ?? DUMMY_HASH).split('$');
  if (kind !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(String(pin), Buffer.from(salt, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
  return stored !== null && stored !== undefined && timingSafeEqual(actual, expected);
}

/** 0000, 1111, 1234, 4321 and the like are refused. */
export function isWeakPin(pin) {
  const d = [...pin].map(Number);
  const steps = d.slice(1).map((v, i) => v - d[i]);
  return steps.every((s) => s === 0) || steps.every((s) => s === 1) || steps.every((s) => s === -1);
}

/** Zambian mobile numbers in +260 format: "0977123456", "260977123456" and "+260 977 123 456" all work. */
export function normalizePhone(input) {
  if (typeof input !== 'string') return null;
  const digits = input.replace(/[\s()-]/g, '');
  const match = /^(?:\+?260|0)([79]\d{8})$/.exec(digits);
  return match ? `+260${match[1]}` : null;
}

export function normalizeEmail(input) {
  if (typeof input !== 'string') return null;
  const email = input.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? email : null;
}

export function newRefreshToken() {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}
