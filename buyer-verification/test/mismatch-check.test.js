import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../../mock-services/vsdc/src/app.js';
import { createVsdcClient } from '../src/vsdc-client.js';
import { OUTCOMES, checkFromVsdc, createVerificationRecord } from '../src/verification-record.js';
import { MISMATCH_CHECK, MISMATCH_FIELDS, checkMismatch } from '../src/mismatch-check.js';

let server;
let zra; // ZRA-MK-000123 as returned by the mock
let lookup;

before(async () => {
  server = createServer(createApp());
  await new Promise((resolve) => server.listen(0, resolve));
  const vsdc = createVsdcClient({ baseUrl: `http://localhost:${server.address().port}` });
  lookup = await vsdc.getInvoice('ZRA-MK-000123');
  zra = lookup.data;
});

after(() => server.close());

const RIGHT = { buyer_tpin: '1000000002', gross_amount: '116000.00' };

test('compares buyer TPIN and total amount by default (issue #5, point 4)', () => {
  assert.deepEqual(MISMATCH_FIELDS, ['buyer_tpin', 'gross_amount']);
});

test('matching details pass', () => {
  const check = checkMismatch(RIGHT, zra);
  assert.equal(check.name, MISMATCH_CHECK);
  assert.equal(check.passed, true);
  assert.deepEqual(check.source.compared, {
    buyer_tpin: { submitted: '1000000002', matches: true },
    gross_amount: { submitted: '116000.00', matches: true },
  });
});

test('amounts are compared in cents, not as text or floats', () => {
  for (const amount of ['116000', '116000.0', '116000.00', ' 116000.00 ', '0116000.00']) {
    assert.equal(checkMismatch({ ...RIGHT, gross_amount: amount }, zra).passed, true, amount);
  }
  for (const amount of ['116000.01', '115999.99', '11600.00', '1160000']) {
    assert.equal(checkMismatch({ ...RIGHT, gross_amount: amount }, zra).code, 'DETAILS_MISMATCH', amount);
  }
});

test('a different buyer TPIN is a mismatch', () => {
  const check = checkMismatch({ ...RIGHT, buyer_tpin: '1000000004' }, zra);
  assert.equal(check.passed, false);
  assert.equal(check.code, 'DETAILS_MISMATCH');
  assert.deepEqual(check.source.fields, ['buyer_tpin']);
  assert.equal(check.message, 'The buyer TPIN you entered does not match the ZRA record');
});

test('every mismatched field is listed, without revealing the ZRA values', () => {
  const check = checkMismatch({ buyer_tpin: '1000000004', gross_amount: '1.00' }, zra);
  assert.deepEqual(check.source.fields, ['buyer_tpin', 'gross_amount']);
  assert.equal(check.message, 'The buyer TPIN and total amount you entered do not match the ZRA record');
  assert.doesNotMatch(JSON.stringify(check), /1000000002|116000/);
});

test('missing or malformed input is INVALID_INPUT, not a mismatch', () => {
  const cases = [
    [{}, ['buyer_tpin', 'gross_amount']],
    [{ ...RIGHT, buyer_tpin: '' }, ['buyer_tpin']],
    [{ ...RIGHT, buyer_tpin: '100000000' }, ['buyer_tpin']],
    [{ ...RIGHT, gross_amount: '116,000.00' }, ['gross_amount']],
    [{ ...RIGHT, gross_amount: '-116000.00' }, ['gross_amount']],
    [{ ...RIGHT, gross_amount: '116000.001' }, ['gross_amount']],
    [{ ...RIGHT, gross_amount: 116000 }, ['gross_amount']],
    [null, ['buyer_tpin', 'gross_amount']],
  ];
  for (const [submitted, fields] of cases) {
    const check = checkMismatch(submitted, zra);
    assert.equal(check.code, 'INVALID_INPUT', JSON.stringify(submitted));
    assert.deepEqual(check.source.fields, fields, JSON.stringify(submitted));
  }
  assert.equal(checkMismatch({}, zra).message, 'Enter a valid buyer TPIN and total amount');
});

test('VAT and invoice date can be switched on by changing the field list', () => {
  const fields = ['buyer_tpin', 'gross_amount', 'vat_amount', 'issue_date'];
  const all = { ...RIGHT, vat_amount: '16000', issue_date: '2026-12-02' };
  assert.equal(checkMismatch(all, zra, fields).passed, true);

  const wrong = checkMismatch({ ...all, vat_amount: '0.00', issue_date: '2026-12-01' }, zra, fields);
  assert.deepEqual(wrong.source.fields, ['vat_amount', 'issue_date']);
  assert.equal(wrong.message, 'The VAT amount and invoice date you entered do not match the ZRA record');

  assert.equal(checkMismatch({ ...all, issue_date: '02/12/2026' }, zra, fields).code, 'INVALID_INPUT');
  assert.equal(checkMismatch({ ...all, issue_date: '2026-13-45' }, zra, fields).code, 'INVALID_INPUT');
});

test('an unknown field or a broken ZRA record is a programming error', () => {
  assert.throws(() => checkMismatch(RIGHT, zra, ['colour']), /no comparison for colour/);
  assert.throws(() => checkMismatch(RIGHT, { ...zra, gross_amount: undefined }), /no valid gross_amount/);
});

test('a mismatch rejects the verification record', () => {
  const record = createVerificationRecord({
    markId: 'ZRA-MK-000123',
    checks: [checkFromVsdc('invoice_lookup', lookup), checkMismatch({ ...RIGHT, gross_amount: '120000.00' }, zra)],
    invoice: zra,
  });
  assert.equal(record.outcome, OUTCOMES.VERIFICATION_FAILED);
  assert.equal(record.reason_code, 'DETAILS_MISMATCH');
  assert.equal(record.invoice, null);
});
