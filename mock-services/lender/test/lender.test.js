import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../src/app.js';
import { applyLenderDecision, quoteAdvance } from '../../../rules-engine/src/index.js';
import { DATES, FIXTURE, WORKED_EXAMPLE } from '../../../rules-engine/fixtures/samples.js';

let clock = new Date('2026-12-03T09:14:00Z');
let server;
let base;

before(async () => {
  server = createServer(createApp({ referralMs: 60_000, slowMs: 50, now: () => clock }));
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://localhost:${server.address().port}`;
});

after(() => server.close());

const call = async (method, path, body, headers = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
};

let seq = 0;
// The request the API sends for the worked example (financing-design section 6).
const request = (change = {}) => ({
  request_id: `fr_test_${++seq}`,
  mark_id: 'ZRA-MK-000123',
  supplier_tpin: '1000000001',
  buyer_tpin: '1000000002',
  invoice_total: '116000.00',
  buyer_committed: true,
  due_date: '2027-01-31',
  requested_advance: '80000.00',
  interest_rate: '0.02',
  platform_checks: { vsdc_verified: true, fraud_flags: [] },
  ...change,
});

describe('decisions', () => {
  test('ZRA-MK-000123 is approved with the worked example figures', async () => {
    const { status, headers, body } = await call('POST', '/lender/advances', request());
    assert.equal(status, 200);
    assert.equal(headers.get('x-simulation'), 'LENDER-MOCK');
    assert.match(body.advance_id, /^LND-ADV-\d{4}$/);
    assert.deepEqual(
      { ...body, advance_id: undefined },
      {
        advance_id: undefined,
        decision: 'approved',
        approved_amount: '80000.00',
        interest_amount: '1600.00',
        repayment_amount: '81600.00',
        due_date: '2027-01-31',
        reason: null,
        decided_at: '2026-12-03T09:14:00.000Z',
      },
    );
  });

  test("the rules engine accepts the lender's figures to the ngwee", async () => {
    const quote = quoteAdvance(WORKED_EXAMPLE, DATES);
    const { body } = await call('POST', '/lender/advances', request());
    assert.deepEqual(applyLenderDecision(WORKED_EXAMPLE, quote, body), FIXTURE.expected.quote);
  });

  test('ZRA-MK-000128 is declined: buyer not compliant', async () => {
    const { body } = await call('POST', '/lender/advances', request({ mark_id: 'ZRA-MK-000128' }));
    assert.equal(body.decision, 'declined');
    assert.equal(body.reason, 'Buyer is not tax compliant');
    assert.equal(body.approved_amount, null);
  });

  test('an unverified invoice or no buyer commitment is declined', async () => {
    const unverified = await call('POST', '/lender/advances', request({ platform_checks: { vsdc_verified: false, fraud_flags: [] } }));
    assert.equal(unverified.body.decision, 'declined');
    const uncommitted = await call('POST', '/lender/advances', request({ buyer_committed: false }));
    assert.equal(uncommitted.body.decision, 'declined');
  });

  test('open fraud flags are referred for manual review', async () => {
    const { body } = await call('POST', '/lender/advances', request({ platform_checks: { vsdc_verified: true, fraud_flags: ['UNUSUAL_VALUE'] } }));
    assert.equal(body.decision, 'referred');
  });

  test('a request above the limit is approved at the limit, and the rules engine recalculates', async () => {
    const invoice = { mark_id: 'ZRA-MK-000900', net_amount: '1000000.00', vat_amount: '160000.00', gross_amount: '1160000.00' };
    const quote = quoteAdvance(invoice, DATES);
    const { body } = await call('POST', '/lender/advances', request({
      mark_id: invoice.mark_id, invoice_total: '1160000.00', requested_advance: quote.advance_amount,
    }));
    assert.equal(body.approved_amount, '500000.00');
    assert.equal(body.interest_amount, '10000.00');
    const approved = applyLenderDecision(invoice, quote, body);
    assert.equal(approved.operating_wallet_amount, '340000.00'); // 500,000 − 160,000 VAT
  });
});

describe('referred (ZRA-MK-000127)', () => {
  let advanceId;

  test('is referred, and stays referred while under review', async () => {
    const { body } = await call('POST', '/lender/advances', request({ mark_id: 'ZRA-MK-000127' }));
    assert.equal(body.decision, 'referred');
    advanceId = body.advance_id;
    clock = new Date(clock.getTime() + 30_000);
    assert.equal((await call('GET', `/lender/advances/${advanceId}`)).body.decision, 'referred');
  });

  test('is approved once the review time has passed (the API polls GET)', async () => {
    clock = new Date(clock.getTime() + 60_000);
    const { body } = await call('GET', `/lender/advances/${advanceId}`);
    assert.equal(body.decision, 'approved');
    assert.equal(body.repayment_amount, '81600.00');
    assert.equal(body.reason, null);
  });

  test('an unknown advance is 404', async () => {
    const { status, body } = await call('GET', '/lender/advances/LND-ADV-9999');
    assert.equal(status, 404);
    assert.equal(body.error.code, 'ADVANCE_NOT_FOUND');
  });
});

describe('idempotency', () => {
  test('the same request_id again returns the same advance and creates nothing', async () => {
    const body = request();
    const first = await call('POST', '/lender/advances', body);
    const again = await call('POST', '/lender/advances', body);
    assert.deepEqual(again.body, first.body);
  });

  test('the same request_id with a different request is refused', async () => {
    const body = request();
    await call('POST', '/lender/advances', body);
    const { status, body: res } = await call('POST', '/lender/advances', { ...body, requested_advance: '70000.00' });
    assert.equal(status, 409);
    assert.equal(res.error.code, 'IDEMPOTENCY_CONFLICT');
  });
});

describe('bad requests', () => {
  const invalid = [
    ['amount as a number', { requested_advance: 80000 }],
    ['advance above the invoice', { requested_advance: '116000.01' }],
    ['zero advance', { requested_advance: '0.00' }],
    ['rate outside 0..1', { interest_rate: '2' }],
    ['bad TPIN', { buyer_tpin: '123' }],
    ['bad date', { due_date: '31/01/2027' }],
    ['no platform checks', { platform_checks: undefined }],
  ];
  for (const [name, change] of invalid) {
    test(name, async () => {
      const { status, body } = await call('POST', '/lender/advances', request(change));
      assert.equal(status, 400);
      assert.equal(body.error.code, 'VALIDATION_FAILED');
    });
  }

  test('invalid JSON', async () => {
    const { status, body } = await call('POST', '/lender/advances', '{not json');
    assert.equal(status, 400);
    assert.equal(body.error.code, 'INVALID_JSON');
  });

  test('a malformed path does not crash the mock', async () => {
    const { status } = await call('GET', '/lender/advances/%E0');
    assert.equal(status, 400);
    assert.equal((await call('GET', '/health')).status, 200);
  });

  test('wrong method is 405', async () => {
    assert.equal((await call('GET', '/lender/advances')).status, 405);
  });
});

describe('failure scenarios (X-Mock-Scenario)', () => {
  test('unavailable: 503 and nothing is created', async () => {
    const body = request();
    const down = await call('POST', '/lender/advances', body, { 'X-Mock-Scenario': 'unavailable' });
    assert.equal(down.status, 503);
    assert.equal(down.body.error.code, 'SERVICE_UNAVAILABLE');
    const later = await call('POST', '/lender/advances', body);
    assert.equal(later.status, 200); // the request_id was not used up by the outage
  });

  test('slow: answers after the delay', async () => {
    const started = Date.now();
    const { status } = await call('POST', '/lender/advances', request(), { 'X-Mock-Scenario': 'slow' });
    assert.equal(status, 200);
    assert.ok(Date.now() - started >= 45);
  });
});
