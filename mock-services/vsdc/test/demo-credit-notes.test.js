import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../src/app.js';

// DEMO ONLY: POST /vsdc/demo/credit-notes issues a credit note now, so
// "credit note after financing" can be shown live. Not part of the ZRA API.

let server;
let base;
let off;

const listen = async (app) => {
  const s = createServer(app);
  await new Promise((resolve) => s.listen(0, resolve));
  return s;
};

before(async () => {
  server = await listen(createApp({ today: () => '2026-12-05' }));
  base = `http://localhost:${server.address().port}`;
  off = await listen(createApp({ demo: false }));
});

after(() => {
  server.close();
  off.close();
});

const issue = async (body, url = base) => {
  const res = await fetch(`${url}/vsdc/demo/credit-notes`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
};
const notesFor = async (mark) => (await (await fetch(`${base}/vsdc/invoices/${mark}/credit-notes`)).json());

test('ZRA-MK-000123 starts with no credit notes', async () => {
  assert.deepEqual(await notesFor('ZRA-MK-000123'), []);
});

test('issues a credit note dated today; the invoice now lists it', async () => {
  const { status, headers, body } = await issue({ original_mark_id: 'ZRA-MK-000123', net_amount: '10000.00', vat_amount: '1600.00' });
  assert.equal(status, 201);
  assert.equal(headers.get('x-simulation'), 'ZRA-VSDC-MOCK');
  assert.deepEqual(body, {
    credit_note_id: 'ZRA-CN-000601', original_mark_id: 'ZRA-MK-000123', reason_code: '02',
    net_amount: '10000.00', vat_amount: '1600.00', issue_date: '2026-12-05',
  });
  assert.deepEqual((await notesFor('ZRA-MK-000123')).map((n) => n.credit_note_id), ['ZRA-CN-000601']);
});

test('a second note gets the next number; together they can never exceed the invoice', async () => {
  const second = await issue({ original_mark_id: 'ZRA-MK-000123', net_amount: '5000.00', vat_amount: '800.00', reason_code: '01' });
  assert.deepEqual([second.status, second.body.credit_note_id, second.body.reason_code], [201, 'ZRA-CN-000602', '01']);
  // K100,000 net in all: K15,000 already credited.
  const tooMuch = await issue({ original_mark_id: 'ZRA-MK-000123', net_amount: '85000.01', vat_amount: '0.00' });
  assert.deepEqual([tooMuch.status, tooMuch.body.error.code], [422, 'CREDIT_NOTE_EXCEEDS_INVOICE']);
});

test('the seeded note on ZRA-MK-000126 is still there', async () => {
  assert.deepEqual((await notesFor('ZRA-MK-000126')).map((n) => n.credit_note_id), ['ZRA-CN-000501']);
});

test('refuses unknown invoices, bad amounts, nothing credited and non-JSON', async () => {
  assert.equal((await issue({ original_mark_id: 'ZRA-MK-999998', net_amount: '1.00', vat_amount: '0.00' })).status, 404);
  assert.equal((await issue({ original_mark_id: 'ZRA-MK-000124', net_amount: '10', vat_amount: '0.00' })).status, 400);
  assert.equal((await issue({ original_mark_id: 'ZRA-MK-000124', net_amount: '0.00', vat_amount: '0.00' })).status, 400);
  assert.equal((await issue('not json')).status, 400);
  const get = await fetch(`${base}/vsdc/demo/credit-notes`);
  assert.equal(get.status, 405);
});

test('can be switched off', async () => {
  const res = await issue({ original_mark_id: 'ZRA-MK-000123', net_amount: '1.00', vat_amount: '0.00' }, `http://localhost:${off.address().port}`);
  assert.deepEqual([res.status, res.body.error.code], [404, 'ROUTE_NOT_FOUND']);
});
