import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';

const load = (name) => JSON.parse(readFileSync(new URL(`../src/data/${name}`, import.meta.url), 'utf8'));

let server;
let base;

before(async () => {
  server = createServer(createApp({ slowMs: 50 }));
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://localhost:${server.address().port}`;
});

after(() => server.close());

const get = async (path, headers = {}) => {
  const res = await fetch(base + path, { headers });
  return { status: res.status, headers: res.headers, body: await res.json() };
};

test('returns a verified invoice with the contract fields and party names', async () => {
  const { status, headers, body } = await get('/vsdc/invoices/ZRA-MK-000123');
  assert.equal(status, 200);
  assert.equal(headers.get('x-simulation'), 'ZRA-VSDC-MOCK');
  assert.deepEqual(body, {
    mark_id: 'ZRA-MK-000123',
    invoice_number: 'INV-2026-0042',
    supplier_tpin: '1000000001',
    buyer_tpin: '1000000002',
    issue_date: '2026-12-02',
    due_date: '2027-01-31',
    net_amount: '100000.00',
    vat_amount: '16000.00',
    gross_amount: '116000.00',
    vat_rate: '0.16',
    supplier_name: 'Kafue Demo Supplies Ltd',
    buyer_name: 'Lusaka Demo Holdings Plc',
  });
});

test('never leaks scenario notes or the signature flag', async () => {
  const { body } = await get('/vsdc/invoices/ZRA-MK-000125');
  assert.equal(body.scenario, undefined);
  assert.equal(body.signature_valid, undefined);
});

test('unknown Mark ID returns 404 INVOICE_NOT_FOUND', async () => {
  const { status, body } = await get('/vsdc/invoices/ZRA-MK-999999');
  assert.equal(status, 404);
  assert.equal(body.error.code, 'INVOICE_NOT_FOUND');
});

test('failed signature check returns 422 SIGNATURE_INVALID', async () => {
  const { status, body } = await get('/vsdc/invoices/ZRA-MK-000129');
  assert.equal(status, 422);
  assert.equal(body.error.code, 'SIGNATURE_INVALID');
});

test('lists credit notes for an invoice', async () => {
  const { status, body } = await get('/vsdc/invoices/ZRA-MK-000126/credit-notes');
  assert.equal(status, 200);
  assert.equal(body.length, 1);
  assert.equal(body[0].credit_note_id, 'ZRA-CN-000501');
  assert.equal(body[0].reason_code, '02');
});

test('an invoice without credit notes returns an empty list', async () => {
  const { status, body } = await get('/vsdc/invoices/ZRA-MK-000123/credit-notes');
  assert.equal(status, 200);
  assert.deepEqual(body, []);
});

test('credit notes for an unknown invoice return 404', async () => {
  const { status } = await get('/vsdc/invoices/ZRA-MK-999999/credit-notes');
  assert.equal(status, 404);
});

test('taxpayer compliance', async () => {
  assert.deepEqual((await get('/vsdc/taxpayers/1000000002/compliance')).body, { tpin: '1000000002', compliant: true });
  assert.deepEqual((await get('/vsdc/taxpayers/1000000009/compliance')).body, { tpin: '1000000009', compliant: false });
  const unknown = await get('/vsdc/taxpayers/1999999999/compliance');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.code, 'TAXPAYER_NOT_FOUND');
});

test('taxpayer lookup returns name, role and compliance for sign-up', async () => {
  const supplier = await get('/vsdc/taxpayers/1000000001');
  assert.equal(supplier.status, 200);
  assert.equal(supplier.headers.get('x-simulation'), 'ZRA-VSDC-MOCK');
  assert.deepEqual(supplier.body, {
    tpin: '1000000001',
    name: 'Kafue Demo Supplies Ltd',
    role: 'supplier',
    compliant: true,
  });
  assert.deepEqual((await get('/vsdc/taxpayers/1000000009')).body, {
    tpin: '1000000009',
    name: 'Kabwe Demo Traders Ltd',
    role: 'buyer',
    compliant: false,
  });
  const unknown = await get('/vsdc/taxpayers/1999999999');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.code, 'TAXPAYER_NOT_FOUND');
});

test('X-Mock-Scenario: unavailable returns 503', async () => {
  const { status, body } = await get('/vsdc/invoices/ZRA-MK-000123', { 'X-Mock-Scenario': 'unavailable' });
  assert.equal(status, 503);
  assert.equal(body.error.code, 'SERVICE_UNAVAILABLE');
});

test('X-Mock-Scenario: slow delays the response but still succeeds', async () => {
  const start = Date.now();
  const { status } = await get('/vsdc/invoices/ZRA-MK-000123', { 'X-Mock-Scenario': 'slow' });
  assert.equal(status, 200);
  assert.ok(Date.now() - start >= 45);
});

test('rejects other methods and unknown routes', async () => {
  const post = await fetch(`${base}/vsdc/invoices/ZRA-MK-000123`, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal((await get('/vsdc/nothing-here')).status, 404);
});

// ---------- sample data integrity ----------

const toNgwee = (amount) => {
  assert.match(amount, /^\d+\.\d{2}$/, `${amount} must be a decimal string with 2 places`);
  return Number(amount.replace('.', ''));
};

test('sample invoices: amounts add up and VAT matches the rate', () => {
  for (const inv of load('invoices.json')) {
    const net = toNgwee(inv.net_amount);
    const vat = toNgwee(inv.vat_amount);
    assert.equal(net + vat, toNgwee(inv.gross_amount), `${inv.mark_id}: net + VAT must equal gross`);
    assert.equal(vat, Math.round(net * Number(inv.vat_rate)), `${inv.mark_id}: VAT must equal net x rate`);
  }
});

test('sample invoices: unique Mark IDs, known 10-digit TPINs, due after issue', () => {
  const invoices = load('invoices.json');
  const tpins = new Set(load('taxpayers.json').map((t) => t.tpin));
  assert.equal(new Set(invoices.map((i) => i.mark_id)).size, invoices.length);
  for (const inv of invoices) {
    for (const tpin of [inv.supplier_tpin, inv.buyer_tpin]) {
      assert.match(tpin, /^\d{10}$/);
      assert.ok(tpins.has(tpin), `${inv.mark_id}: TPIN ${tpin} is not in taxpayers.json`);
    }
    assert.ok(inv.due_date > inv.issue_date, `${inv.mark_id}: due date must be after issue date`);
  }
});

test('sample credit notes: valid reason code, existing invoice, not more than the invoice', () => {
  const invoices = new Map(load('invoices.json').map((i) => [i.mark_id, i]));
  for (const cn of load('credit-notes.json')) {
    assert.match(cn.reason_code, /^0[1-7]$/);
    const inv = invoices.get(cn.original_mark_id);
    assert.ok(inv, `${cn.credit_note_id}: unknown invoice ${cn.original_mark_id}`);
    assert.ok(toNgwee(cn.net_amount) <= toNgwee(inv.net_amount));
    assert.ok(toNgwee(cn.vat_amount) <= toNgwee(inv.vat_amount));
    assert.ok(cn.issue_date >= inv.issue_date);
  }
});
