import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';

export const TEST_SECRET = 'test-secret-that-is-at-least-32-chars-long';

export function testConfig(overrides = {}) {
  return {
    port: 0,
    databaseUrl: null,
    jwtSecret: TEST_SECRET,
    services: { vsdc: null, lender: null, zamtel: null },
    serviceTimeoutMs: 5000,
    ...overrides,
  };
}

export function tokenFor(role, { sub = `user-${role}`, bid = `biz-${role}`, secret = TEST_SECRET, ...options } = {}) {
  return jwt.sign({ sub, bid, role }, secret, { algorithm: 'HS256', expiresIn: '15m', ...options });
}

// Starts the app on a free port and returns a small fetch wrapper.
export async function startApp(appOptions = {}) {
  const app = createApp({ config: testConfig(), ...appOptions });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(method, path, { token, body, headers = {}, rawBody } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined || rawBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  }

  return { base, request, close: () => new Promise((resolve) => server.close(resolve)) };
}
