// Client for the ZRA VSDC Smart Invoice API (the SIMULATION in mock-services/vsdc for the prototype).
// Endpoints follow docs/api-contract.md ("Mock service endpoints").
//
// Calls never throw for service problems. Each returns a result the verification step can act on:
//   { ok: true,  data, source }
//   { ok: false, error: { code, message, retryable }, source }
// `source` is what FR-C-007 asks us to keep: the endpoint, HTTP status, raw body, time and simulation flag.

// Codes that mean "try again later" (pending), not "the invoice is bad" (rejected). IR-A-006.
const RETRYABLE_CODES = new Set(['SERVICE_UNAVAILABLE', 'TIMEOUT', 'NETWORK_ERROR']);

export function createVsdcClient({ baseUrl, timeoutMs = 5000, fetch = globalThis.fetch } = {}) {
  if (!baseUrl) throw new Error('createVsdcClient: baseUrl is required');
  const root = baseUrl.replace(/\/+$/, '');

  async function call(path, { scenario } = {}) {
    const url = root + path;
    const headers = { Accept: 'application/json' };
    // Only the mock understands this header; it lets tests force outages (see mock-services/vsdc/README.md).
    if (scenario) headers['X-Mock-Scenario'] = scenario;

    const source = { url, requested_at: new Date().toISOString(), http_status: null, body: null, simulation: false };

    let res;
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      return failure(source, timedOut ? 'TIMEOUT' : 'NETWORK_ERROR',
        timedOut ? `VSDC did not answer within ${timeoutMs} ms` : `Could not reach VSDC: ${err?.message ?? err}`);
    }

    source.http_status = res.status;
    source.simulation = res.headers.get('x-simulation') !== null;

    try {
      source.body = await res.json();
    } catch {
      return failure(source, res.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'INVALID_RESPONSE',
        `VSDC returned ${res.status} with a body that is not JSON`);
    }

    if (res.ok) return { ok: true, data: source.body, source };

    const { code, message } = source.body?.error ?? {};
    if (code) return failure(source, code, message ?? code, res.status >= 500);
    return failure(source, res.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'INVALID_RESPONSE',
      `VSDC returned ${res.status} without an error code`);
  }

  return {
    // FR-C-002: fetch the authoritative invoice record for a Mark ID.
    async getInvoice(markId, options) {
      const bad = checkId(markId, 'Mark ID');
      if (bad) return bad;
      const result = await call(`/vsdc/invoices/${encodeURIComponent(markId)}`, options);
      if (result.ok && result.data?.mark_id !== markId) {
        return failure(result.source, 'INVALID_RESPONSE', `VSDC returned Mark ID ${result.data?.mark_id} for ${markId}`);
      }
      return result;
    },

    // Credit notes against an invoice; a non-empty list freezes financing.
    async getCreditNotes(markId, options) {
      const bad = checkId(markId, 'Mark ID');
      if (bad) return bad;
      const result = await call(`/vsdc/invoices/${encodeURIComponent(markId)}/credit-notes`, options);
      if (result.ok && !Array.isArray(result.data)) {
        return failure(result.source, 'INVALID_RESPONSE', 'VSDC credit notes response is not a list');
      }
      return result;
    },

    // Sign-up TPIN check: the registered name ("... is this you?"), role and compliance.
    async getTaxpayer(tpin, options) {
      const bad = checkId(tpin, 'TPIN');
      if (bad) return bad;
      const result = await call(`/vsdc/taxpayers/${encodeURIComponent(tpin)}`, options);
      if (result.ok && (result.data?.tpin !== tpin || typeof result.data?.name !== 'string' || typeof result.data?.compliant !== 'boolean')) {
        return failure(result.source, 'INVALID_RESPONSE', 'VSDC taxpayer response is missing the TPIN, name or compliant flag');
      }
      return result;
    },

    async getTaxpayerCompliance(tpin, options) {
      const bad = checkId(tpin, 'TPIN');
      if (bad) return bad;
      const result = await call(`/vsdc/taxpayers/${encodeURIComponent(tpin)}/compliance`, options);
      if (result.ok && typeof result.data?.compliant !== 'boolean') {
        return failure(result.source, 'INVALID_RESPONSE', 'VSDC compliance response has no compliant flag');
      }
      return result;
    },
  };
}

function checkId(value, label) {
  if (typeof value === 'string' && value.trim() !== '') return null;
  return failure(null, 'INVALID_INPUT', `${label} is required`);
}

function failure(source, code, message, retryable = RETRYABLE_CODES.has(code)) {
  return { ok: false, error: { code, message, retryable }, source };
}
