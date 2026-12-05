import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ESCROW_ACCOUNT, createApp, signCallback } from '../src/app.js';

const SECRET = 'test-secret';

// Async work (completing a payment, retrying a callback) is queued here and run
// by the test with runQueued(), so every step is checked in order.
let queue = [];
let sent = []; // callbacks the mock delivered
let apiAnswers = []; // HTTP statuses the fake API answers with, in order (default 200)

const runQueued = async () => {
  while (queue.length) {
    const jobs = queue;
    queue = [];
    for (const job of jobs) await job();
  }
};

let server;
let base;

before(async () => {
  const app = createApp({
    secret: SECRET,
    callbackUrl: 'http://api.test/api/v1/callbacks/zamtel',
    schedule: (fn) => queue.push(fn),
    deliver: async (url, init) => {
      const status = apiAnswers.shift() ?? 200;
      if (status === 'network') throw new Error('connection refused');
      sent.push({ url, headers: init.headers, raw: init.body, body: JSON.parse(init.body), status });
      return { ok: status >= 200 && status < 300, status };
    },
    slowMs: 50,
    now: () => new Date('2027-01-31T08:02:00Z'),
  });
  server = createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://localhost:${server.address().port}`;
});

after(() => server.close());

beforeEach(() => {
  sent = [];
  apiAnswers = [];
});

const call = async (method, path, body, headers = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
};
const balance = async (wallet) => (await call('GET', `/zamtel/wallets/${wallet}/balance`)).body.balance;

const payout = (change = {}) => ({
  idempotency_key: 'fr_7f3c:advance_operating',
  source_account: 'LENDER-FUNDING-001',
  destination_wallet: 'ZM-WAL-260970000001',
  amount: '64000.00',
  purpose: 'advance_operating',
  ...change,
});

describe('worked example, end to end', () => {
  test('Day 1: the advance is paid out as operating 64,000 and VAT 16,000', async () => {
    const op = await call('POST', '/zamtel/payouts', payout());
    assert.equal(op.status, 202);
    assert.equal(op.headers.get('x-simulation'), 'ZAMTEL-MOCK');
    assert.equal(op.body.status, 'pending');
    assert.match(op.body.provider_ref, /^ZMT-[0-9A-F]{6}$/);
    await call('POST', '/zamtel/payouts', payout({
      idempotency_key: 'fr_7f3c:advance_vat', destination_wallet: 'ZM-VAT-260970000001', amount: '16000.00', purpose: 'advance_vat',
    }));
    await runQueued();

    assert.equal(await balance('ZM-WAL-260970000001'), '64000.00');
    assert.equal(await balance('ZM-VAT-260970000001'), '16000.00');
    assert.equal(await balance('LENDER-FUNDING-001'), '9920000.00');
    assert.deepEqual(sent.map((c) => [c.body.event, c.body.purpose, c.body.amount]), [
      ['payout.completed', 'advance_operating', '64000.00'],
      ['payout.completed', 'advance_vat', '16000.00'],
    ]);
  });

  test('Day 60: the buyer pays 116,000 into escrow', async () => {
    const col = await call('POST', '/zamtel/collections', {
      mark_id: 'ZRA-MK-000123', payer_tpin: '1000000002', payer_wallet: 'ZM-WAL-260966000002', amount: '116000.00',
    });
    assert.equal(col.status, 202);
    assert.equal(col.body.status, 'pending');
    await runQueued();
    assert.equal(await balance(ESCROW_ACCOUNT), '116000.00');
    assert.deepEqual(sent[0].body, {
      event: 'collection.received',
      provider_ref: col.body.provider_ref,
      collection_id: col.body.collection_id,
      mark_id: 'ZRA-MK-000123',
      payer_tpin: '1000000002',
      amount: '116000.00',
      occurred_at: '2027-01-31T08:02:00.000Z',
    });
  });

  test('settlement: escrow pays the lender 81,600 and the supplier 34,400, and ends at zero', async () => {
    await call('POST', '/zamtel/payouts', payout({
      idempotency_key: 'ZMT-77C0D4:lender_repayment', source_account: ESCROW_ACCOUNT,
      destination_wallet: 'LENDER-REPAY-001', amount: '81600.00', purpose: 'lender_repayment',
    }));
    await call('POST', '/zamtel/payouts', payout({
      idempotency_key: 'ZMT-77C0D4:supplier_residual', source_account: ESCROW_ACCOUNT,
      destination_wallet: 'ZM-WAL-260970000001', amount: '34400.00', purpose: 'supplier_residual',
    }));
    await runQueued();
    assert.equal(await balance(ESCROW_ACCOUNT), '0.00');
    assert.equal(await balance('LENDER-REPAY-001'), '81600.00');
    assert.equal(await balance('ZM-WAL-260970000001'), '98400.00'); // 64,000 + 34,400
  });

  test('the escrow cannot pay out more than it holds', async () => {
    await call('POST', '/zamtel/payouts', payout({
      idempotency_key: 'too-much', source_account: ESCROW_ACCOUNT, destination_wallet: 'LENDER-REPAY-001',
      amount: '0.01', purpose: 'lender_repayment',
    }));
    await runQueued();
    assert.equal(sent[0].body.event, 'payout.failed');
    assert.equal(sent[0].body.reason, 'INSUFFICIENT_FUNDS');
    assert.equal(await balance(ESCROW_ACCOUNT), '0.00');
  });
});

describe('idempotency', () => {
  test('a repeated idempotency_key returns the original payout and moves money once', async () => {
    const body = payout({ idempotency_key: 'repeat-1', destination_wallet: 'ZM-WAL-REPEAT', amount: '100.00' });
    const first = await call('POST', '/zamtel/payouts', body);
    const again = await call('POST', '/zamtel/payouts', body);
    assert.equal(again.body.payout_id, first.body.payout_id);
    await runQueued();
    assert.equal((await call('POST', '/zamtel/payouts', body)).body.status, 'completed');
    await runQueued();
    assert.equal(await balance('ZM-WAL-REPEAT'), '100.00');
    assert.equal(sent.length, 1);
  });

  test('the same key for a different payout is refused', async () => {
    await call('POST', '/zamtel/payouts', payout({ idempotency_key: 'repeat-2', amount: '1.00' }));
    const { status, body } = await call('POST', '/zamtel/payouts', payout({ idempotency_key: 'repeat-2', amount: '2.00' }));
    assert.equal(status, 409);
    assert.equal(body.error.code, 'IDEMPOTENCY_CONFLICT');
    await runQueued();
  });

  test('a collection with an idempotency_key is taken once', async () => {
    const body = { mark_id: 'ZRA-MK-000124', payer_tpin: '1000000002', payer_wallet: 'ZM-WAL-B', amount: '10.00', idempotency_key: 'pay-1' };
    const first = await call('POST', '/zamtel/collections', body);
    const again = await call('POST', '/zamtel/collections', body);
    assert.equal(again.body.collection_id, first.body.collection_id);
    await runQueued();
    assert.equal(sent.length, 1);
  });
});

describe('failed payouts', () => {
  test('a payout to an unreachable wallet fails; a retry with the same key gets a new reference', async () => {
    const body = payout({ idempotency_key: 'fail-1', destination_wallet: 'ZM-WAL-FAIL-0001', amount: '10.00' });
    const first = await call('POST', '/zamtel/payouts', body);
    await runQueued();
    assert.equal(sent[0].body.event, 'payout.failed');
    assert.equal(sent[0].body.reason, 'WALLET_UNREACHABLE');
    assert.equal(sent[0].body.idempotency_key, 'fail-1');

    const retry = await call('POST', '/zamtel/payouts', body);
    assert.equal(retry.body.payout_id, first.body.payout_id);
    assert.equal(retry.body.status, 'pending');
    assert.equal(retry.body.attempts, 2);
    assert.notEqual(retry.body.provider_ref, first.body.provider_ref);
    await runQueued();
  });
});

describe('callbacks', () => {
  test('are signed with HMAC-SHA256 of the exact body', async () => {
    await call('POST', '/zamtel/payouts', payout({ idempotency_key: 'sig-1', amount: '1.00' }));
    await runQueued();
    assert.equal(sent[0].url, 'http://api.test/api/v1/callbacks/zamtel');
    assert.equal(sent[0].headers['X-Zamtel-Signature'], signCallback(sent[0].raw, SECRET));
    assert.notEqual(sent[0].headers['X-Zamtel-Signature'], signCallback(sent[0].raw, 'wrong-secret'));
  });

  test('are retried while the API is down, then delivered once', async () => {
    apiAnswers = ['network', 500, 200];
    const { body } = await call('POST', '/zamtel/payouts', payout({ idempotency_key: 'retry-1', amount: '1.00' }));
    await runQueued();
    assert.deepEqual(sent.map((c) => c.status), [500, 200]); // the network failure never reached the API
    assert.equal((await call('GET', `/zamtel/payouts/${body.payout_id}`)).body.status, 'completed');
  });
});

describe('bad requests and scenarios', () => {
  const invalid = [
    ['amount as a number', { amount: 64000 }],
    ['zero amount', { amount: '0.00' }],
    ['unknown purpose', { purpose: 'bonus' }],
    ['no idempotency key', { idempotency_key: '' }],
    ['same source and destination', { destination_wallet: 'LENDER-FUNDING-001' }],
  ];
  for (const [name, change] of invalid) {
    test(`payout: ${name}`, async () => {
      const { status, body } = await call('POST', '/zamtel/payouts', payout(change));
      assert.equal(status, 400);
      assert.equal(body.error.code, 'VALIDATION_FAILED');
    });
  }

  test('collection: bad TPIN', async () => {
    const { status } = await call('POST', '/zamtel/collections', { mark_id: 'X', payer_tpin: '1', payer_wallet: 'W', amount: '1.00' });
    assert.equal(status, 400);
  });

  test('invalid JSON, unknown payout, malformed path, wrong method', async () => {
    assert.equal((await call('POST', '/zamtel/payouts', '{nope')).body.error.code, 'INVALID_JSON');
    assert.equal((await call('GET', '/zamtel/payouts/ZM-PO-9999')).status, 404);
    assert.equal((await call('GET', '/zamtel/payouts/%E0')).status, 400);
    assert.equal((await call('GET', '/zamtel/payouts')).status, 405);
  });

  test('unavailable: 503 and nothing happens; slow: answers after the delay', async () => {
    const down = await call('POST', '/zamtel/payouts', payout({ idempotency_key: 'down-1' }), { 'X-Mock-Scenario': 'unavailable' });
    assert.equal(down.status, 503);
    await runQueued();
    assert.equal(sent.length, 0);
    const started = Date.now();
    const slow = await call('GET', '/health', undefined, { 'X-Mock-Scenario': 'slow' });
    assert.equal(slow.status, 200);
    assert.ok(Date.now() - started >= 45);
  });

  test('refuses to start without a callback secret', () => {
    assert.throws(() => createApp({}), /callback secret is required/);
  });
});
