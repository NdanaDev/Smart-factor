// SIMULATION of the licensed lender (TD-04). Not a real lender: users never
// see it, and no money moves here. Endpoints follow docs/financing-design.md
// section 6 ("Licensed lender").
//
// Interest comes from rules-engine/ (applyRate), so the figures always match
// what the API calculates; the API refuses a lender response that doesn't.
import { RulesError, applyRate, toKwacha, toNgwee } from '../../../rules-engine/src/index.js';

const SIMULATION_HEADER = { 'X-Simulation': 'LENDER-MOCK' };
const MAX_BODY_BYTES = 64 * 1024;

// Test Mark IDs (financing-design section 6). Anything else is approved if the platform checks pass.
const SCENARIOS = {
  'ZRA-MK-000127': { decision: 'referred', reason: 'Manual review of the buyer' },
  'ZRA-MK-000128': { decision: 'declined', reason: 'Buyer is not tax compliant' },
};

/**
 * @param options.limit        largest single advance; bigger requests are approved at the limit
 * @param options.referralMs   how long a referred request stays under review before it is approved
 * @param options.slowMs       delay for `X-Mock-Scenario: slow`
 * @param options.now          clock, for tests
 */
export function createApp({ limit = '500000.00', referralMs = 120_000, slowMs = 3000, now = () => new Date() } = {}) {
  const advances = new Map(); // advance_id -> record
  const byRequestId = new Map(); // request_id -> { advance_id, fingerprint }
  let nextId = 1;

  function decide(request) {
    const checks = request.platform_checks;
    if (checks.vsdc_verified !== true) return { decision: 'declined', reason: 'Invoice is not verified by ZRA' };
    if (request.buyer_committed !== true) return { decision: 'declined', reason: 'The buyer has not committed to pay' };
    if (SCENARIOS[request.mark_id]) return SCENARIOS[request.mark_id];
    if (checks.fraud_flags.length > 0) return { decision: 'referred', reason: 'Open fraud flags need a manual review' };
    return { decision: 'approved', reason: null };
  }

  function terms(requested, rate) {
    const cap = toNgwee(limit);
    const approved = requested > cap ? cap : requested;
    const interest = applyRate(approved, rate);
    return {
      approved_amount: toKwacha(approved),
      interest_amount: toKwacha(interest),
      repayment_amount: toKwacha(approved + interest),
    };
  }

  function create(request) {
    const requested = toNgwee(request.requested_advance);
    const outcome = decide(request);
    const record = {
      advance_id: `LND-ADV-${String(nextId++).padStart(4, '0')}`,
      decision: outcome.decision,
      approved_amount: null,
      interest_amount: null,
      repayment_amount: null,
      due_date: request.due_date,
      reason: outcome.reason,
      decided_at: now().toISOString(),
    };
    if (outcome.decision === 'approved') Object.assign(record, terms(requested, request.interest_rate));
    // Kept privately so a referral can be approved later with the same terms.
    advances.set(record.advance_id, { record, requested, rate: request.interest_rate, referredAt: now() });
    return record;
  }

  // A referred request is approved once the review time has passed.
  function current(advanceId) {
    const entry = advances.get(advanceId);
    if (!entry) return null;
    if (entry.record.decision === 'referred' && now() - entry.referredAt >= referralMs) {
      Object.assign(entry.record, terms(entry.requested, entry.rate), {
        decision: 'approved',
        reason: null,
        decided_at: now().toISOString(),
      });
    }
    return entry.record;
  }

  async function postAdvance(req) {
    const parsed = await readJson(req);
    if (parsed.error) return parsed.error;
    const problems = validate(parsed.body);
    if (problems.length) return error(400, 'VALIDATION_FAILED', `Invalid request: ${problems.join('; ')}`);

    // Idempotent on request_id: a retry gets the same answer and creates nothing.
    const fingerprint = JSON.stringify(parsed.body);
    const seen = byRequestId.get(parsed.body.request_id);
    if (seen) {
      if (seen.fingerprint !== fingerprint) {
        return error(409, 'IDEMPOTENCY_CONFLICT', `request_id ${parsed.body.request_id} was already used for a different request`);
      }
      return ok(current(seen.advance_id));
    }
    const record = create(parsed.body);
    byRequestId.set(parsed.body.request_id, { advance_id: record.advance_id, fingerprint });
    return ok(record);
  }

  const routes = [
    { method: 'POST', pattern: /^\/lender\/advances$/, handle: (req) => postAdvance(req) },
    {
      method: 'GET',
      pattern: /^\/lender\/advances\/([^/]+)$/,
      handle: (req, [advanceId]) => {
        const record = current(advanceId);
        return record ? ok(record) : error(404, 'ADVANCE_NOT_FOUND', `No advance ${advanceId}`);
      },
    },
    { method: 'GET', pattern: /^\/health$/, handle: () => ok({ status: 'ok', service: 'lender', simulation: true }) },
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
    if (scenario === 'unavailable') return send(res, error(503, 'SERVICE_UNAVAILABLE', 'Simulated lender outage'));
    if (scenario === 'slow') await new Promise((r) => setTimeout(r, slowMs));

    for (const route of routes) {
      const match = path.match(route.pattern);
      if (!match) continue;
      if (req.method !== route.method) {
        if (routes.some((r) => r.method === req.method && r.pattern.test(path))) continue;
        return send(res, error(405, 'METHOD_NOT_ALLOWED', `${req.method} is not supported on ${path}`));
      }
      try {
        return send(res, await route.handle(req, match.slice(1)));
      } catch (err) {
        if (err instanceof RulesError) return send(res, error(400, 'VALIDATION_FAILED', err.message));
        return send(res, error(500, 'INTERNAL_ERROR', 'The mock lender failed'));
      }
    }
    return send(res, error(404, 'ROUTE_NOT_FOUND', `No route for ${path}`));
  };
}

const AMOUNT = /^\d+\.\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TPIN = /^\d{10}$/;

function validate(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return ['body must be a JSON object'];
  const problems = [];
  const need = (ok, message) => ok || problems.push(message);
  need(typeof b.request_id === 'string' && b.request_id.trim() !== '', 'request_id is required');
  need(typeof b.mark_id === 'string' && b.mark_id.trim() !== '', 'mark_id is required');
  need(TPIN.test(b.supplier_tpin ?? ''), 'supplier_tpin must be 10 digits');
  need(TPIN.test(b.buyer_tpin ?? ''), 'buyer_tpin must be 10 digits');
  need(AMOUNT.test(b.invoice_total ?? ''), 'invoice_total must look like "116000.00"');
  need(AMOUNT.test(b.requested_advance ?? '') && toNgwee(b.requested_advance) > 0n, 'requested_advance must be above zero, like "80000.00"');
  need(validRate(b.interest_rate), 'interest_rate must be a decimal string between 0 and 1, like "0.02"');
  need(typeof b.buyer_committed === 'boolean', 'buyer_committed must be true or false');
  need(DATE.test(b.due_date ?? ''), 'due_date must be YYYY-MM-DD');
  const checks = b.platform_checks;
  need(
    checks && typeof checks.vsdc_verified === 'boolean' && Array.isArray(checks.fraud_flags),
    'platform_checks needs vsdc_verified (true/false) and fraud_flags (a list)',
  );
  if (problems.length === 0 && toNgwee(b.requested_advance) > toNgwee(b.invoice_total)) {
    problems.push('requested_advance is more than invoice_total');
  }
  return problems;
}

function validRate(rate) {
  try {
    applyRate(1n, rate);
    return true;
  } catch {
    return false;
  }
}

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
const error = (status, code, message) => ({ status, body: { error: { code, message } } });

function send(res, { status, body }) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    ...SIMULATION_HEADER,
  });
  res.end(JSON.stringify(body));
}
