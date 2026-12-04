// Calls one of the mock services (lender, Zamtel). Never throws for service
// problems: returns { ok: true, status, data } or
// { ok: false, error: { code, message, retryable } }, like the VSDC client.
// A timeout, a 5xx or no answer is retryable: the caller records pending or
// failed, never success (backend-design rule 4).

export async function callService({ fetch, baseUrl, timeoutMs, method, path, body, headers = {} }) {
  if (!baseUrl) return failure('NOT_CONFIGURED', `No URL configured for ${path}`, true);
  let res;
  try {
    res = await fetch(baseUrl.replace(/\/+$/, '') + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return failure(timeout ? 'TIMEOUT' : 'NETWORK_ERROR', timeout ? `No answer within ${timeoutMs} ms` : 'The service could not be reached', true);
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    return failure('INVALID_RESPONSE', `Unexpected answer (HTTP ${res.status})`, res.status >= 500);
  }
  if (res.ok) return { ok: true, status: res.status, data };
  const code = data?.error?.code ?? `HTTP_${res.status}`;
  return failure(code, data?.error?.message ?? `HTTP ${res.status}`, res.status >= 500 || res.status === 429);
}

const failure = (code, message, retryable) => ({ ok: false, error: { code, message, retryable } });
