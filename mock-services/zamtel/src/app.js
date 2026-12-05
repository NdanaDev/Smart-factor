// SIMULATION of Zamtel Money: wallets, the collection (escrow) account,
// payouts, buyer collections and callbacks to the Smart-Factor API.
// Not connected to Zamtel; no real money moves. Endpoints follow
// docs/financing-design.md section 6 ("Zamtel Money").
import { createHmac, randomBytes } from 'node:crypto';
import { toKwacha, toNgwee } from '../../../rules-engine/src/index.js';

const SIMULATION_HEADER = { 'X-Simulation': 'ZAMTEL-MOCK' };
const MAX_BODY_BYTES = 64 * 1024;
export const ESCROW_ACCOUNT = 'ZM-ESCROW-001';
const PURPOSES = ['advance_operating', 'advance_vat', 'lender_repayment', 'supplier_residual', 'vat_payment'];

// Starting balances of the platform accounts (synthetic).
const OPENING_BALANCES = {
  'LENDER-FUNDING-001': '10000000.00', // the lender's funding account
  [ESCROW_ACCOUNT]: '0.00', // buyers pay in here; settlement legs are paid out of it
};

/** The signature header value for a callback body: HMAC-SHA256 with the shared secret. */
export function signCallback(rawBody, secret) {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

/**
 * @param options.callbackUrl  where events are POSTed (the API's /callbacks/zamtel)
 * @param options.secret       shared secret for X-Zamtel-Signature
 * @param options.schedule     (fn, delayMs) => void; runs async work (default setTimeout)
 * @param options.deliver      (url, init) => Promise<Response>; sends callbacks (default fetch)
 * @param options.processMs    how long a payout or collection takes to complete
 * @param options.retryMs      delays between callback attempts when the API doesn't answer 2xx
 */
export function createApp({
  callbackUrl = 'http://localhost:4000/api/v1/callbacks/zamtel',
  secret,
  schedule = (fn, ms) => setTimeout(fn, ms),
  deliver = (url, init) => fetch(url, init),
  processMs = 1000,
  retryMs = [1000, 5000, 15000],
  slowMs = 3000,
  now = () => new Date(),
} = {}) {
  if (!secret) throw new Error('mock Zamtel: a callback secret is required (ZAMTEL_CALLBACK_SECRET)');

  const balances = new Map(Object.entries(OPENING_BALANCES).map(([w, b]) => [w, toNgwee(b)]));
  const payouts = new Map(); // payout_id -> record
  const payoutByKey = new Map(); // idempotency_key -> payout_id
  const collections = new Map(); // collection_id -> record
  const collectionByKey = new Map();
  const counters = { payout: 1, collection: 1 };

  const nextRef = () => `ZMT-${randomBytes(3).toString('hex').toUpperCase()}`;
  const nextId = (kind, prefix) => `${prefix}-${String(counters[kind]++).padStart(4, '0')}`;
  const balanceOf = (wallet) => balances.get(wallet) ?? 0n;
  const move = (from, to, amount) => {
    if (from) balances.set(from, balanceOf(from) - amount);
    balances.set(to, balanceOf(to) + amount);
  };

  // ------------------------------------------------------------- callbacks

  // Sends one event to the API, signed. Retries when the API doesn't answer 2xx.
  function sendCallback(event, record, attempt = 0) {
    const body = JSON.stringify(event);
    const retry = () => {
      if (attempt < retryMs.length) schedule(() => sendCallback(event, record, attempt + 1), retryMs[attempt]);
      else record.callback = 'gave_up';
    };
    return Promise.resolve()
      .then(() =>
        deliver(callbackUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Zamtel-Signature': signCallback(body, secret), ...SIMULATION_HEADER },
          body,
        }),
      )
      .then((res) => (res.ok ? (record.callback = 'delivered') : retry()))
      .catch(retry);
  }

  // ---------------------------------------------------------------- payouts

  function attemptPayout(record) {
    record.status = 'pending';
    record.provider_ref = nextRef();
    record.reason = null;
    record.attempts += 1;
    schedule(() => completePayout(record), processMs);
  }

  function completePayout(record) {
    const amount = toNgwee(record.amount);
    let failure = null;
    if (/FAIL/.test(record.destination_wallet)) failure = 'WALLET_UNREACHABLE';
    else if (balanceOf(record.source_account) < amount) failure = 'INSUFFICIENT_FUNDS';
    if (failure) {
      record.status = 'failed';
      record.reason = failure;
    } else {
      move(record.source_account, record.destination_wallet, amount);
      record.status = 'completed';
    }
    record.completed_at = now().toISOString();
    return sendCallback({
      event: `payout.${record.status}`,
      provider_ref: record.provider_ref,
      payout_id: record.payout_id,
      idempotency_key: record.idempotency_key,
      purpose: record.purpose,
      amount: record.amount,
      reason: record.reason,
      occurred_at: record.completed_at,
    }, record);
  }

  async function postPayout(req) {
    const parsed = await readJson(req);
    if (parsed.error) return parsed.error;
    const b = parsed.body;
    const problems = [];
    const need = (ok, message) => ok || problems.push(message);
    if (!isObject(b)) return error(400, 'VALIDATION_FAILED', 'Invalid request: body must be a JSON object');
    need(nonEmpty(b.idempotency_key), 'idempotency_key is required');
    need(nonEmpty(b.source_account), 'source_account is required');
    need(nonEmpty(b.destination_wallet), 'destination_wallet is required');
    need(b.source_account !== b.destination_wallet, 'source_account and destination_wallet must differ');
    need(isAmount(b.amount), 'amount must be above zero, like "64000.00"');
    need(PURPOSES.includes(b.purpose), `purpose must be one of ${PURPOSES.join(', ')}`);
    if (problems.length) return error(400, 'VALIDATION_FAILED', `Invalid request: ${problems.join('; ')}`);

    const fingerprint = JSON.stringify([b.source_account, b.destination_wallet, b.amount, b.purpose]);
    const existingId = payoutByKey.get(b.idempotency_key);
    if (existingId) {
      const record = payouts.get(existingId);
      if (record.fingerprint !== fingerprint) {
        return error(409, 'IDEMPOTENCY_CONFLICT', `idempotency_key ${b.idempotency_key} was already used for a different payout`);
      }
      // A failed payout retried with the same key is tried again; anything else is returned as it is.
      if (record.status === 'failed') attemptPayout(record);
      return accepted(publicPayout(record));
    }

    const record = {
      payout_id: nextId('payout', 'ZM-PO'),
      idempotency_key: b.idempotency_key,
      source_account: b.source_account,
      destination_wallet: b.destination_wallet,
      amount: b.amount,
      purpose: b.purpose,
      status: 'pending',
      provider_ref: null,
      reason: null,
      attempts: 0,
      callback: 'pending',
      fingerprint,
    };
    payouts.set(record.payout_id, record);
    payoutByKey.set(record.idempotency_key, record.payout_id);
    attemptPayout(record);
    return accepted(publicPayout(record));
  }

  // ------------------------------------------------------------ collections

  async function postCollection(req) {
    const parsed = await readJson(req);
    if (parsed.error) return parsed.error;
    const b = parsed.body;
    if (!isObject(b)) return error(400, 'VALIDATION_FAILED', 'Invalid request: body must be a JSON object');
    const problems = [];
    const need = (ok, message) => ok || problems.push(message);
    need(nonEmpty(b.mark_id), 'mark_id is required');
    need(/^\d{10}$/.test(b.payer_tpin ?? ''), 'payer_tpin must be 10 digits');
    need(nonEmpty(b.payer_wallet), 'payer_wallet is required');
    need(isAmount(b.amount), 'amount must be above zero, like "116000.00"');
    need(b.idempotency_key === undefined || nonEmpty(b.idempotency_key), 'idempotency_key must be a non-empty string');
    if (problems.length) return error(400, 'VALIDATION_FAILED', `Invalid request: ${problems.join('; ')}`);

    const fingerprint = JSON.stringify([b.mark_id, b.payer_tpin, b.payer_wallet, b.amount]);
    if (b.idempotency_key && collectionByKey.has(b.idempotency_key)) {
      const record = collections.get(collectionByKey.get(b.idempotency_key));
      if (record.fingerprint !== fingerprint) {
        return error(409, 'IDEMPOTENCY_CONFLICT', `idempotency_key ${b.idempotency_key} was already used for a different payment`);
      }
      return accepted(publicCollection(record));
    }

    const record = {
      collection_id: nextId('collection', 'ZM-COL'),
      mark_id: b.mark_id,
      payer_tpin: b.payer_tpin,
      payer_wallet: b.payer_wallet,
      amount: b.amount,
      status: 'pending',
      provider_ref: nextRef(),
      callback: 'pending',
      fingerprint,
    };
    collections.set(record.collection_id, record);
    if (b.idempotency_key) collectionByKey.set(b.idempotency_key, record.collection_id);

    schedule(() => {
      move(null, ESCROW_ACCOUNT, toNgwee(record.amount)); // the buyer's money arrives in escrow
      record.status = 'received';
      record.received_at = now().toISOString();
      return sendCallback({
        event: 'collection.received',
        provider_ref: record.provider_ref,
        collection_id: record.collection_id,
        mark_id: record.mark_id,
        payer_tpin: record.payer_tpin,
        amount: record.amount,
        occurred_at: record.received_at,
      }, record);
    }, processMs);
    return accepted(publicCollection(record));
  }

  // ----------------------------------------------------------------- routes

  const routes = [
    { method: 'POST', pattern: /^\/zamtel\/payouts$/, handle: (req) => postPayout(req) },
    {
      method: 'GET',
      pattern: /^\/zamtel\/payouts\/([^/]+)$/,
      handle: (req, [id]) => (payouts.has(id) ? ok(publicPayout(payouts.get(id))) : error(404, 'PAYOUT_NOT_FOUND', `No payout ${id}`)),
    },
    { method: 'POST', pattern: /^\/zamtel\/collections$/, handle: (req) => postCollection(req) },
    {
      method: 'GET',
      pattern: /^\/zamtel\/collections\/([^/]+)$/,
      handle: (req, [id]) =>
        collections.has(id) ? ok(publicCollection(collections.get(id))) : error(404, 'COLLECTION_NOT_FOUND', `No collection ${id}`),
    },
    {
      method: 'GET',
      pattern: /^\/zamtel\/wallets\/([^/]+)\/balance$/,
      handle: (req, [wallet]) => ok({ wallet, balance: toKwacha(balanceOf(wallet)) }),
    },
    { method: 'GET', pattern: /^\/health$/, handle: () => ok({ status: 'ok', service: 'zamtel', simulation: true }) },
  ];

  return async function handler(req, res) {
    let path;
    try {
      path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/\/+$/, '') || '/';
    } catch {
      return send(res, error(400, 'BAD_PATH', 'The path is not valid'));
    }

    // Lets the API and QA exercise pending and failed states (IR-A-006).
    const scenario = req.headers['x-mock-scenario'];
    if (scenario === 'unavailable') return send(res, error(503, 'SERVICE_UNAVAILABLE', 'Simulated Zamtel outage'));
    if (scenario === 'slow') await new Promise((r) => setTimeout(r, slowMs));

    const matching = routes.filter((r) => r.pattern.test(path));
    if (matching.length === 0) return send(res, error(404, 'ROUTE_NOT_FOUND', `No route for ${path}`));
    const route = matching.find((r) => r.method === req.method);
    if (!route) return send(res, error(405, 'METHOD_NOT_ALLOWED', `${req.method} is not supported on ${path}`));
    try {
      return send(res, await route.handle(req, path.match(route.pattern).slice(1)));
    } catch {
      return send(res, error(500, 'INTERNAL_ERROR', 'The mock Zamtel failed'));
    }
  };
}

const publicPayout = ({ payout_id, idempotency_key, status, provider_ref, amount, purpose, reason, attempts }) => ({
  payout_id, idempotency_key, status, provider_ref, amount, purpose, reason, attempts,
});
const publicCollection = ({ collection_id, mark_id, status, provider_ref, amount }) => ({
  collection_id, mark_id, status, provider_ref, amount,
});

const isObject = (b) => b && typeof b === 'object' && !Array.isArray(b);
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const isAmount = (v) => /^\d+\.\d{2}$/.test(v ?? '') && toNgwee(v) > 0n;

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return { error: error(413, 'BODY_TOO_LARGE', 'Request body is too large') };
    chunks.push(chunk);
  }
  try {
    return { body: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') };
  } catch {
    return { error: error(400, 'INVALID_JSON', 'Request body is not valid JSON') };
  }
}

const ok = (body) => ({ status: 200, body });
const accepted = (body) => ({ status: 202, body });
const error = (status, code, message) => ({ status, body: { error: { code, message } } });

function send(res, { status, body }) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    ...SIMULATION_HEADER,
  });
  res.end(JSON.stringify(body));
}
