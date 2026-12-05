import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../../mock-services/vsdc/src/app.js';
import { createVsdcClient } from '../src/vsdc-client.js';
import { checkFromVsdc, createVerificationRecord } from '../src/verification-record.js';
import { createVerificationStore } from '../src/verification-store.js';
import { BUYER_CHECK, checkBuyerTpin } from '../src/buyer-check.js';

let server;
let vsdc;

before(async () => {
  server = createServer(createApp({ slowMs: 2000 }));
  await new Promise((resolve) => server.listen(0, resolve));
  vsdc = createVsdcClient({ baseUrl: `http://localhost:${server.address().port}`, timeoutMs: 1000 });
});

after(() => server.close());

// Verifies a Mark ID against the mock and stores the record, as the submission flow will.
const verify = async (store, markId, options) => {
  const result = await vsdc.getInvoice(markId, options);
  return store.add(createVerificationRecord({
    markId, checks: [checkFromVsdc('invoice_lookup', result)], invoice: result.ok ? result.data : null,
  }));
};

// Sample data: ZRA-MK-000123 is from supplier 1000000001 to buyer 1000000002 (Lusaka Demo Holdings Plc).
const BUYER = { user_id: 'buyer-user-1', business_tpin: '1000000002' };

test('the buyer on the invoice passes', async () => {
  const store = createVerificationStore();
  const record = await verify(store, 'ZRA-MK-000123');

  const check = checkBuyerTpin({ markId: 'ZRA-MK-000123', account: BUYER, store });
  assert.deepEqual(check, {
    name: BUYER_CHECK, passed: true, code: null, message: null,
    source: { verification_id: record.verification_id, user_id: 'buyer-user-1', account_tpin: '1000000002' },
  });
});

test('another buyer is refused without learning who the real buyer is', async () => {
  const store = createVerificationStore();
  await verify(store, 'ZRA-MK-000123');

  const check = checkBuyerTpin({ markId: 'ZRA-MK-000123', account: { user_id: 'u9', business_tpin: '1000000004' }, store });
  assert.equal(check.passed, false);
  assert.equal(check.code, 'BUYER_TPIN_MISMATCH');
  assert.doesNotMatch(check.message, /1000000002|Lusaka/);
  assert.equal(check.source.account_tpin, '1000000004');
});

test('the supplier cannot approve its own invoice', async () => {
  const store = createVerificationStore();
  await verify(store, 'ZRA-MK-000123');
  const check = checkBuyerTpin({ markId: 'ZRA-MK-000123', account: { user_id: 's1', business_tpin: '1000000001' }, store });
  assert.equal(check.code, 'BUYER_TPIN_MISMATCH');
});

test('an invoice that is unknown, pending or rejected cannot be approved', async () => {
  const store = createVerificationStore();
  await verify(store, 'ZRA-MK-000123', { scenario: 'unavailable' }); // pending
  await verify(store, 'ZRA-MK-000129'); // rejected: bad signature

  for (const markId of ['ZRA-MK-000123', 'ZRA-MK-000129', 'ZRA-MK-999999']) {
    const check = checkBuyerTpin({ markId, account: BUYER, store });
    assert.equal(check.passed, false, markId);
    assert.equal(check.code, 'INVOICE_NOT_VERIFIED', markId);
  }
});

test('the check uses the ZRA buyer TPIN once the invoice is verified after a retry', async () => {
  const store = createVerificationStore();
  await verify(store, 'ZRA-MK-000123', { scenario: 'unavailable' });
  await verify(store, 'ZRA-MK-000123');
  assert.equal(checkBuyerTpin({ markId: 'zra-mk-000123 ', account: BUYER, store }).passed, true);
});

test('an account without a valid 10-digit TPIN is refused', async () => {
  const store = createVerificationStore();
  await verify(store, 'ZRA-MK-000123');
  const accounts = [
    undefined,
    {},
    { user_id: 'u1' },
    { business_tpin: '1000000002' },
    { user_id: 'u1', business_tpin: '' },
    { user_id: 'u1', business_tpin: '100000000' },
    { user_id: 'u1', business_tpin: '10000000021' },
    { user_id: 'u1', business_tpin: '100000000A' },
    { user_id: 'u1', business_tpin: 1000000002 },
  ];
  for (const account of accounts) {
    const check = checkBuyerTpin({ markId: 'ZRA-MK-000123', account, store });
    assert.equal(check.code, 'INVALID_INPUT', JSON.stringify(account));
  }
});

test('spaces around the account TPIN are ignored', async () => {
  const store = createVerificationStore();
  await verify(store, 'ZRA-MK-000123');
  const check = checkBuyerTpin({ markId: 'ZRA-MK-000123', account: { user_id: 'u1', business_tpin: ' 1000000002 ' }, store });
  assert.equal(check.passed, true);
});
