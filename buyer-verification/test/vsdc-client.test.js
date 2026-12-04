import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../../mock-services/vsdc/src/app.js';
import { createVsdcClient } from '../src/vsdc-client.js';

let server;
let base;
let client;

before(async () => {
  server = createServer(createApp({ slowMs: 2000 }));
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://localhost:${server.address().port}`;
  client = createVsdcClient({ baseUrl: base, timeoutMs: 1000 });
});

after(() => server.close());

test('getInvoice returns the VSDC record and keeps the source response', async () => {
  const result = await client.getInvoice('ZRA-MK-000123');
  assert.equal(result.ok, true);
  assert.equal(result.data.gross_amount, '116000.00');
  assert.equal(result.data.buyer_tpin, '1000000002');
  assert.equal(result.source.url, `${base}/vsdc/invoices/ZRA-MK-000123`);
  assert.equal(result.source.http_status, 200);
  assert.equal(result.source.simulation, true);
  assert.deepEqual(result.source.body, result.data);
  assert.ok(!Number.isNaN(Date.parse(result.source.requested_at)));
});

test('unknown Mark ID is a final rejection, not retryable', async () => {
  const result = await client.getInvoice('ZRA-MK-999999');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'INVOICE_NOT_FOUND');
  assert.equal(result.error.retryable, false);
  assert.equal(result.source.http_status, 404);
});

test('failed signature check is a final rejection', async () => {
  const result = await client.getInvoice('ZRA-MK-000129');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'SIGNATURE_INVALID');
  assert.equal(result.error.retryable, false);
});

test('VSDC outage is retryable', async () => {
  const result = await client.getInvoice('ZRA-MK-000123', { scenario: 'unavailable' });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(result.error.retryable, true);
  assert.equal(result.source.http_status, 503);
});

test('slow VSDC times out and is retryable', async () => {
  const result = await client.getInvoice('ZRA-MK-000123', { scenario: 'slow' });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'TIMEOUT');
  assert.equal(result.error.retryable, true);
  assert.equal(result.source.http_status, null);
});

test('unreachable VSDC is a retryable network error', async () => {
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, resolve));
  const { port } = closed.address();
  await new Promise((resolve) => closed.close(resolve));

  const result = await createVsdcClient({ baseUrl: `http://localhost:${port}` }).getInvoice('ZRA-MK-000123');
  assert.equal(result.error.code, 'NETWORK_ERROR');
  assert.equal(result.error.retryable, true);
});

test('empty or missing IDs are rejected without calling VSDC', async () => {
  let called = false;
  const spy = createVsdcClient({ baseUrl: base, fetch: () => { called = true; } });
  for (const id of ['', '   ', undefined, null, 123]) {
    const result = await spy.getInvoice(id);
    assert.equal(result.error.code, 'INVALID_INPUT');
    assert.equal(result.source, null);
  }
  assert.equal((await spy.getTaxpayerCompliance('')).error.code, 'INVALID_INPUT');
  assert.equal(called, false);
});

test('Mark IDs are URL-encoded', async () => {
  const result = await client.getInvoice('ZRA-MK-000123/credit-notes');
  assert.equal(result.source.url, `${base}/vsdc/invoices/ZRA-MK-000123%2Fcredit-notes`);
  assert.equal(result.ok, false);
});

test('a record for a different Mark ID is treated as an invalid response', async () => {
  const fake = async () => new Response(JSON.stringify({ mark_id: 'ZRA-MK-000124' }), { status: 200 });
  const result = await createVsdcClient({ baseUrl: base, fetch: fake }).getInvoice('ZRA-MK-000123');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'INVALID_RESPONSE');
  assert.equal(result.error.retryable, false);
});

test('a non-JSON 5xx body is a retryable outage', async () => {
  const fake = async () => new Response('<html>Bad Gateway</html>', { status: 502 });
  const result = await createVsdcClient({ baseUrl: base, fetch: fake }).getInvoice('ZRA-MK-000123');
  assert.equal(result.error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(result.error.retryable, true);
});

test('getCreditNotes returns the list, empty when there are none', async () => {
  const withNote = await client.getCreditNotes('ZRA-MK-000126');
  assert.equal(withNote.ok, true);
  assert.equal(withNote.data.length, 1);
  assert.equal(withNote.data[0].credit_note_id, 'ZRA-CN-000501');

  const none = await client.getCreditNotes('ZRA-MK-000123');
  assert.deepEqual(none.data, []);

  const unknown = await client.getCreditNotes('ZRA-MK-999999');
  assert.equal(unknown.error.code, 'INVOICE_NOT_FOUND');
});

test('getTaxpayerCompliance reports compliant and non-compliant buyers', async () => {
  assert.equal((await client.getTaxpayerCompliance('1000000002')).data.compliant, true);
  assert.equal((await client.getTaxpayerCompliance('1000000009')).data.compliant, false);
  assert.equal((await client.getTaxpayerCompliance('1999999999')).error.code, 'TAXPAYER_NOT_FOUND');
});

test('getTaxpayer returns the registered name, role and compliance for the sign-up check', async () => {
  const kafue = await client.getTaxpayer('1000000001');
  assert.equal(kafue.ok, true);
  assert.deepEqual(kafue.data, { tpin: '1000000001', name: 'Kafue Demo Supplies Ltd', role: 'supplier', compliant: true });
  assert.equal(kafue.source.simulation, true);
  assert.equal((await client.getTaxpayer('1000000009')).data.compliant, false);
  assert.equal((await client.getTaxpayer('1999999999')).error.code, 'TAXPAYER_NOT_FOUND');
  assert.equal((await client.getTaxpayer('')).error.code, 'INVALID_INPUT');
});

test('a taxpayer answer without a name is an invalid response', async () => {
  const fake = async () => new Response(JSON.stringify({ tpin: '1000000001', compliant: true }), { status: 200 });
  const result = await createVsdcClient({ baseUrl: base, fetch: fake }).getTaxpayer('1000000001');
  assert.equal(result.error.code, 'INVALID_RESPONSE');
});

test('baseUrl is required and a trailing slash is ignored', async () => {
  assert.throws(() => createVsdcClient(), /baseUrl is required/);
  const result = await createVsdcClient({ baseUrl: `${base}/` }).getInvoice('ZRA-MK-000123');
  assert.equal(result.source.url, `${base}/vsdc/invoices/ZRA-MK-000123`);
});
