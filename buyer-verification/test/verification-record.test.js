import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../../mock-services/vsdc/src/app.js';
import { createVsdcClient } from '../src/vsdc-client.js';
import { OUTCOMES, checkFromVsdc, createVerificationRecord } from '../src/verification-record.js';
import { createVerificationStore } from '../src/verification-store.js';

let server;
let vsdc;

before(async () => {
  server = createServer(createApp({ slowMs: 2000 }));
  await new Promise((resolve) => server.listen(0, resolve));
  vsdc = createVsdcClient({ baseUrl: `http://localhost:${server.address().port}`, timeoutMs: 1000 });
});

after(() => server.close());

const NOW = new Date('2026-12-03T09:00:00Z');

const lookup = async (markId, options) => {
  const result = await vsdc.getInvoice(markId, options);
  return createVerificationRecord({
    markId,
    checks: [checkFromVsdc('invoice_lookup', result)],
    invoice: result.ok ? result.data : null,
    now: NOW,
    id: 'ver-1',
  });
};

test('a found invoice gives a verified record with the ZRA invoice fields', async () => {
  const record = await lookup('ZRA-MK-000123');
  assert.equal(record.verification_id, 'ver-1');
  assert.equal(record.outcome, OUTCOMES.VERIFIED);
  assert.equal(record.reason_code, null);
  assert.equal(record.created_at, '2026-12-03T09:00:00.000Z');
  assert.equal(record.actor, 'system');
  assert.equal(record.simulation, true);
  assert.deepEqual(record.invoice, {
    mark_id: 'ZRA-MK-000123',
    invoice_number: 'INV-2026-0042',
    supplier_tpin: '1000000001',
    buyer_tpin: '1000000002',
    supplier_name: 'Kafue Demo Supplies Ltd',
    buyer_name: 'Lusaka Demo Holdings Plc',
    issue_date: '2026-12-02',
    due_date: '2027-01-31',
    net_amount: '100000.00',
    vat_amount: '16000.00',
    gross_amount: '116000.00',
    vat_rate: '0.16',
  });
});

test('the record keeps the raw source response for each check (FR-C-007)', async () => {
  const record = await lookup('ZRA-MK-000123');
  const [check] = record.checks;
  assert.equal(check.name, 'invoice_lookup');
  assert.equal(check.passed, true);
  assert.equal(check.source.http_status, 200);
  assert.equal(check.source.body.gross_amount, '116000.00');
  assert.match(check.source.url, /\/vsdc\/invoices\/ZRA-MK-000123$/);
});

test('unknown Mark ID and failed signature give verification_failed records with the reason', async () => {
  const unknown = await lookup('ZRA-MK-999999');
  assert.equal(unknown.outcome, OUTCOMES.VERIFICATION_FAILED);
  assert.equal(unknown.reason_code, 'INVOICE_NOT_FOUND');
  assert.equal(unknown.invoice, null);
  assert.equal(unknown.checks[0].source.http_status, 404);

  const badSignature = await lookup('ZRA-MK-000129');
  assert.equal(badSignature.outcome, OUTCOMES.VERIFICATION_FAILED);
  assert.equal(badSignature.reason_code, 'SIGNATURE_INVALID');
});

test('outage and timeout give pending records, never verified (IR-A-006)', async () => {
  const down = await lookup('ZRA-MK-000123', { scenario: 'unavailable' });
  assert.equal(down.outcome, OUTCOMES.PENDING);
  assert.equal(down.reason_code, 'SERVICE_UNAVAILABLE');
  assert.equal(down.invoice, null);
  assert.equal(down.checks[0].passed, null);

  const slow = await lookup('ZRA-MK-000123', { scenario: 'slow' });
  assert.equal(slow.outcome, OUTCOMES.PENDING);
  assert.equal(slow.reason_code, 'TIMEOUT');
});

test('a failed check outweighs a pending one, and the first failure is the reason', () => {
  const record = createVerificationRecord({
    markId: 'ZRA-MK-000123',
    checks: [
      { name: 'invoice_lookup', passed: true },
      { name: 'compliance', passed: null, code: 'TIMEOUT' },
      { name: 'duplicate', passed: false, code: 'DUPLICATE_MARK_ID', message: 'Already registered' },
      { name: 'mismatch', passed: false, code: 'AMOUNT_MISMATCH' },
    ],
    invoice: { mark_id: 'ZRA-MK-000123', gross_amount: '116000.00' },
  });
  assert.equal(record.outcome, OUTCOMES.VERIFICATION_FAILED);
  assert.equal(record.reason_code, 'DUPLICATE_MARK_ID');
  assert.equal(record.reason_message, 'Already registered');
  assert.equal(record.invoice, null);
  assert.equal(record.simulation, false);
});

test('only the agreed invoice fields are copied, and the actor is recorded', () => {
  const record = createVerificationRecord({
    markId: 'ZRA-MK-000123',
    checks: [{ name: 'invoice_lookup', passed: true }],
    invoice: { mark_id: 'ZRA-MK-000123', gross_amount: '116000.00', internal_note: 'x' },
    actor: 'user-42',
  });
  assert.deepEqual(record.invoice, { mark_id: 'ZRA-MK-000123', gross_amount: '116000.00' });
  assert.equal(record.actor, 'user-42');
  assert.match(record.verification_id, /^[0-9a-f-]{36}$/);
});

test('records cannot be changed after they are built, even through the inputs', async () => {
  const checks = [{ name: 'invoice_lookup', passed: true, source: { body: { gross_amount: '1.00' } } }];
  const record = createVerificationRecord({ markId: 'ZRA-MK-000123', checks });
  checks[0].passed = false;
  checks[0].source.body.gross_amount = '999.00';
  assert.equal(record.checks[0].passed, true);
  assert.equal(record.checks[0].source.body.gross_amount, '1.00');

  assert.throws(() => { record.outcome = OUTCOMES.VERIFIED; }, TypeError);
  assert.throws(() => { record.checks[0].source.body.gross_amount = '999.00'; }, TypeError);
});

test('bad input is refused', () => {
  const ok = [{ name: 'invoice_lookup', passed: true }];
  assert.throws(() => createVerificationRecord({ markId: '', checks: ok }), /markId is required/);
  assert.throws(() => createVerificationRecord({ markId: 'ZRA-MK-000123', checks: [] }), /at least one check/);
  assert.throws(() => createVerificationRecord({ markId: 'ZRA-MK-000123', checks: [{ name: 'x', passed: 'yes' }] }),
    /invalid check "x"/);
  assert.throws(() => createVerificationRecord({ markId: 'ZRA-MK-000123', checks: [{ passed: true }] }), /invalid check/);
});

test('the store keeps every attempt per Mark ID, oldest first', () => {
  const store = createVerificationStore();
  const attempt = (id, passed) => createVerificationRecord({
    markId: 'ZRA-MK-000123', checks: [{ name: 'invoice_lookup', passed }], id,
  });

  store.add(attempt('a', null));
  store.add(attempt('b', true));
  store.add(createVerificationRecord({ markId: 'ZRA-MK-000124', checks: [{ name: 'invoice_lookup', passed: true }], id: 'c' }));

  assert.deepEqual(store.history('ZRA-MK-000123').map((r) => [r.verification_id, r.outcome]),
    [['a', OUTCOMES.PENDING], ['b', OUTCOMES.VERIFIED]]);
  assert.equal(store.latest('ZRA-MK-000123').verification_id, 'b');
  assert.equal(store.latest('ZRA-MK-999999'), null);
  assert.deepEqual(store.history('ZRA-MK-999999'), []);

  store.history('ZRA-MK-000123').pop();
  assert.equal(store.history('ZRA-MK-000123').length, 2);
});

test('the store refuses hand-made records and duplicate IDs', () => {
  const store = createVerificationStore();
  assert.throws(() => store.add({ verification_id: 'x', mark_id: 'ZRA-MK-000123' }), /use createVerificationRecord/);
  const record = createVerificationRecord({ markId: 'ZRA-MK-000123', checks: [{ name: 'invoice_lookup', passed: true }], id: 'a' });
  store.add(record);
  assert.throws(() => store.add(record), /already stored/);
});
