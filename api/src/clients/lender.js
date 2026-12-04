import { callService } from './http.js';

// The licensed lender (mock-services/lender, SIMULATION). Never shown to users.
export function createLenderClient({ baseUrl, timeoutMs = 5000, fetch = globalThis.fetch }) {
  const call = (method, path, body) => callService({ fetch, baseUrl, timeoutMs, method, path, body });
  return {
    /** POST /lender/advances: financing-design section 6. Idempotent on request_id. */
    requestAdvance: (request) => call('POST', '/lender/advances', request),
    /** GET /lender/advances/{id}: the current decision, for referred requests. */
    getAdvance: (advanceId) => call('GET', `/lender/advances/${encodeURIComponent(advanceId)}`),
  };
}
