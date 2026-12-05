// HTTP helpers for the end-to-end tests: the same calls the app makes.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

/** The shared K116,000 worked example every module tests against (docs/flows.md, "Shared test fixture"). */
export const FIXTURE = JSON.parse(readFileSync(new URL('../../rules-engine/fixtures/worked-example.json', import.meta.url), 'utf8'));

export const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function client(stack) {
  // Unique per run, so the same suite can run against a long-lived stack's users.
  const stamp = `${Date.now()}`.slice(-6);
  let phones = 0;

  async function call(method, path, { token, body, headers = {} } = {}) {
    const res = await fetch(`${stack.api}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, body: json, headers: res.headers };
  }

  /** Asserts the status and returns the body. */
  async function ok(method, path, status, options) {
    const res = await call(method, path, options);
    assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(res.body).slice(0, 400)}`);
    return res.body;
  }

  /** Polls until check(value) is true; Zamtel and the lender answer asynchronously. */
  async function until(read, check, what, ms = 20000) {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) {
      last = await read();
      if (check(last)) return last;
      await sleep(100);
    }
    assert.fail(`timed out waiting for ${what}; last: ${JSON.stringify(last).slice(0, 300)}`);
  }

  /** The full sign-up a supplier or buyer goes through in the app. Returns their access token. */
  async function signUp(role, name, tpin) {
    const email = `${name}${stamp}@e2e.test`;
    phones += 1;
    const phone = `+26097${stamp}${phones}`.slice(0, 13);
    const code = (await ok('POST', '/auth/email-code', 202, { body: { email, role } })).dev_code;
    assert.ok(code, 'the stack must run with AUTH_DEV_CODES=true');
    const { signup_token: st } = await ok('POST', '/auth/verify-email', 200, { body: { email, code } });
    const pc = (await ok('POST', '/auth/phone-code', 202, { token: st, body: { phone } })).dev_code;
    await ok('POST', '/auth/verify-phone', 200, { token: st, body: { phone, code: pc } });
    await ok('POST', '/auth/business', 200, { token: st, body: { tpin } });
    await ok('POST', '/auth/business/confirm', 200, { token: st, body: { tpin } });
    const session = await ok('POST', '/auth/pin', 201, { token: st, body: { pin: '4829' } });
    return { token: session.access_token, email, phone, user: session.user };
  }

  /** A seeded admin sets a PIN (email code, then PIN) and signs in. */
  async function admin(email) {
    const code = (await ok('POST', '/auth/email-code', 202, { body: { email } })).dev_code;
    const { signup_token: st } = await ok('POST', '/auth/verify-email', 200, { body: { email, code } });
    return (await ok('POST', '/auth/pin', 201, { token: st, body: { pin: '7391' } })).access_token;
  }

  /** Supplier adds the invoice, buyer confirms delivery and commits to pay by `due`. */
  async function committedInvoice(supplier, buyer, mark_id, buyer_tpin, gross_amount, due) {
    await ok('POST', '/invoices', 201, { token: supplier, body: { mark_id, buyer_tpin, gross_amount } });
    await ok('POST', `/invoices/${mark_id}/decision`, 200, { token: buyer, body: { decision: 'confirmed', delivery_confirmed: true } });
    return ok('POST', `/invoices/${mark_id}/commitment`, 200, { token: buyer, body: { due_date: due } });
  }

  const financing = (token, id) => ok('GET', `/financing/${id}`, 200, { token });
  const untilState = (token, id, state, ms) =>
    until(() => financing(token, id), (f) => f.state === state, `financing ${id} to be ${state}`, ms);

  /** The mock VSDC's demo endpoint: the supplier issues a credit note in ZRA now. */
  async function issueCreditNote(original_mark_id, net_amount, vat_amount) {
    const res = await fetch(`${stack.vsdc}/vsdc/demo/credit-notes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ original_mark_id, net_amount, vat_amount }),
    });
    assert.equal(res.status, 201, `credit note: ${await res.clone().text()}`);
    return res.json();
  }

  return { call, ok, until, signUp, admin, committedInvoice, financing, untilState, issueCreditNote, stamp };
}
