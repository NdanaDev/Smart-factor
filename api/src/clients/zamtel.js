import { createHmac, timingSafeEqual } from 'node:crypto';
import { callService } from './http.js';

export const ESCROW_ACCOUNT = 'ZM-ESCROW-001';
export const LENDER_FUNDING_ACCOUNT = 'LENDER-FUNDING-001';

// Zamtel Money (mock-services/zamtel, SIMULATION): payouts and buyer collections.
export function createZamtelClient({ baseUrl, timeoutMs = 5000, fetch = globalThis.fetch }) {
  const call = (method, path, body) => callService({ fetch, baseUrl, timeoutMs, method, path, body });
  return {
    /** Moves money; a repeated idempotency_key never moves it twice (a failed one is retried). */
    payout: (payout) => call('POST', '/zamtel/payouts', payout),
    /** A buyer payment into the escrow account. */
    collection: (collection) => call('POST', '/zamtel/collections', collection),
  };
}

/** True when the X-Zamtel-Signature header is the HMAC-SHA256 of the exact raw body. */
export function validSignature(rawBody, header, secret) {
  if (!rawBody || typeof header !== 'string' || !secret) return false;
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
