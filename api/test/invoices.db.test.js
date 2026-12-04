// Slice 2 end to end: a supplier adds invoices, checked against the mock VSDC,
// stored in PostgreSQL, and seen by the right people. Runs only when
// TEST_DATABASE_URL is set (see api/README.md, "Database tests"). Setup is in
// invoice-world.js: its own throwaway database, dropped afterwards.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startInvoiceWorld } from './invoice-world.js';

const url = process.env.TEST_DATABASE_URL;

describe('invoices (PostgreSQL + mock VSDC)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let world, as, api, deadApi, submit, count;

  before(async () => {
    world = await startInvoiceWorld(url);
    ({ as, api, deadApi, submit, count } = world);
  });

  after(async () => {
    await world?.close();
  });

  const RIGHT_123 = { mark_id: 'ZRA-MK-000123', buyer_tpin: '1000000002', gross_amount: '116000.00' };

  describe('POST /invoices', () => {
    test('a matching invoice is verified with the ZRA amounts, a timeline and audit events', async () => {
      const res = await submit(as.kafue, RIGHT_123);
      assert.equal(res.status, 201);
      const inv = res.body;
      assert.equal(inv.status, 'verified');
      assert.equal(inv.invoice_number, 'INV-2026-0042');
      assert.deepEqual(inv.supplier, { tpin: '1000000001', name: 'Kafue Demo Supplies Ltd' });
      assert.deepEqual(inv.buyer, { tpin: '1000000002', name: 'Lusaka Demo Holdings Plc' });
      assert.deepEqual([inv.net_amount, inv.vat_amount, inv.gross_amount], ['100000.00', '16000.00', '116000.00']);
      assert.equal(inv.issue_date, '2026-12-02');
      assert.equal(inv.due_date, '2027-01-31');
      assert.equal(inv.simulated, true);
      assert.equal(inv.verification.outcome, 'verified');
      assert.deepEqual(inv.buyer_decision, { decision: 'pending' });
      assert.deepEqual(inv.commitment, { status: 'none' });
      assert.equal(inv.financing, null);
      assert.deepEqual(inv.timeline.map((t) => t.status), ['submitted', 'verified']);

      const events = (await world.sql(
        "SELECT event_type, request_id FROM audit_events WHERE mark_id = 'ZRA-MK-000123' ORDER BY event_id")).rows;
      assert.deepEqual(events.map((e) => e.event_type), ['invoice_submitted', 'invoice_verified']);
      assert.ok(events.every((e) => e.request_id === res.headers.get('x-request-id')));
      assert.deepEqual((await world.sql('SELECT * FROM audit_first_break()')).rows, []);
    });

    test('the same Mark ID again is a duplicate, for the same or another supplier', async () => {
      const again = await submit(as.kafue, RIGHT_123);
      assert.equal(again.status, 409);
      assert.equal(again.body.error.code, 'DUPLICATE_MARK_ID');
      const other = await submit(as.ndola, { ...RIGHT_123, mark_id: 'zra-mk-000123' });
      assert.equal(other.status, 409);
      assert.doesNotMatch(other.body.error.message, /Kafue/);
    });

    test("someone else's invoice is refused and nothing is stored", async () => {
      const res = await submit(as.kafue, { mark_id: 'ZRA-MK-000124', buyer_tpin: '1000000004', gross_amount: '29000.00' });
      assert.equal(res.status, 403);
      assert.equal(await count("SELECT count(*)::int AS n FROM invoices WHERE mark_id = 'ZRA-MK-000124'"), 0);
    });

    test('a wrong amount is a mismatch naming the field, saved as failed; the corrected retry verifies the same row', async () => {
      const wrong = await submit(as.kafue, { mark_id: 'ZRA-MK-000125', buyer_tpin: '1000000002', gross_amount: '55000.00' });
      assert.equal(wrong.status, 422);
      assert.equal(wrong.body.error.code, 'MISMATCH');
      assert.deepEqual(wrong.body.error.details.fields, ['gross_amount']);
      assert.doesNotMatch(wrong.body.error.message, /50000/);   // never reveals the ZRA value

      const failed = await api.request('GET', '/api/v1/invoices/ZRA-MK-000125', { token: as.kafue });
      assert.equal(failed.body.status, 'verification_failed');
      assert.equal(failed.body.rejection_code, 'DETAILS_MISMATCH');
      assert.equal(failed.body.gross_amount, '55000.00');

      const right = await submit(as.kafue, { mark_id: 'ZRA-MK-000125', buyer_tpin: '1000000002', gross_amount: '50000' });
      assert.equal(right.status, 201);
      assert.equal(right.body.vat_amount, '0.00');
      assert.deepEqual(right.body.timeline.map((t) => t.status), ['submitted', 'verification_failed', 'submitted', 'verified']);
      assert.equal(await count("SELECT count(*)::int AS n FROM invoices WHERE mark_id = 'ZRA-MK-000125'"), 1);
      assert.equal(await count("SELECT count(*)::int AS n FROM invoice_verifications WHERE mark_id = 'ZRA-MK-000125'"), 2);
    });

    test('a wrong buyer TPIN is a mismatch on buyer_tpin', async () => {
      const res = await submit(as.kafue, { mark_id: 'ZRA-MK-000126', buyer_tpin: '1000000004', gross_amount: '69600.00' });
      assert.equal(res.status, 422);
      assert.deepEqual(res.body.error.details.fields, ['buyer_tpin']);
    });

    test('a bad signature and an unknown Mark ID are refused and saved as failed', async () => {
      const bad = await submit(as.kafue, { mark_id: 'ZRA-MK-000129', buyer_tpin: '1000000002', gross_amount: '23200.00' });
      assert.equal(bad.status, 422);
      assert.equal(bad.body.error.code, 'SIGNATURE_INVALID');
      const none = await submit(as.kafue, { mark_id: 'ZRA-MK-999999', buyer_tpin: '1000000002', gross_amount: '100.00' });
      assert.equal(none.status, 404);
      assert.equal(none.body.error.code, 'INVOICE_NOT_FOUND');
      const rows = (await world.sql(
        "SELECT mark_id, status, rejection_code FROM invoices WHERE mark_id IN ('ZRA-MK-000129', 'ZRA-MK-999999') ORDER BY mark_id")).rows;
      assert.deepEqual(rows, [
        { mark_id: 'ZRA-MK-000129', status: 'verification_failed', rejection_code: 'SIGNATURE_INVALID' },
        { mark_id: 'ZRA-MK-999999', status: 'verification_failed', rejection_code: 'INVOICE_NOT_FOUND' },
      ]);
    });

    test('VSDC down: 503 and nothing is stored', async () => {
      const res = await submit(as.kafue, { mark_id: 'ZRA-MK-000127', buyer_tpin: '1000000002', gross_amount: '1044000.00' }, deadApi);
      assert.equal(res.status, 503);
      assert.equal(res.body.error.code, 'VSDC_UNAVAILABLE');
      assert.equal(await count("SELECT count(*)::int AS n FROM invoices WHERE mark_id = 'ZRA-MK-000127'"), 0);
    });

    test('Mark ID spelling and amount format are normalised', async () => {
      const res = await submit(as.kafue, { mark_id: ' zra-mk-000127 ', buyer_tpin: '1000000002', gross_amount: '1044000' });
      assert.equal(res.status, 201);
      assert.equal(res.body.mark_id, 'ZRA-MK-000127');
    });

    test('two taps at once register the invoice once', async () => {
      const body = { mark_id: 'ZRA-MK-000128', buyer_tpin: '1000000009', gross_amount: '46400.00' };
      const results = await Promise.all([submit(as.ndola, body), submit(as.ndola, body)]);
      assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
      assert.equal(await count("SELECT count(*)::int AS n FROM invoice_verifications WHERE mark_id = 'ZRA-MK-000128' AND outcome = 'verified'"), 1);
    });

    test('only suppliers can add invoices, and the body is checked', async () => {
      assert.equal((await submit(as.lusaka, RIGHT_123)).status, 403);
      const bad = await submit(as.kafue, { mark_id: 'ZRA MK', buyer_tpin: '12', gross_amount: '-5' });
      assert.equal(bad.status, 400);
      assert.deepEqual(bad.body.error.details.map((d) => d.path).sort(), ['buyer_tpin', 'gross_amount', 'mark_id']);
      assert.equal((await api.request('POST', '/api/v1/invoices', { body: RIGHT_123 })).status, 401);
    });
  });

  describe('GET /invoices and /invoices/{mark_id}', () => {
    before(async () => {
      assert.equal((await submit(as.ndola, { mark_id: 'ZRA-MK-000124', buyer_tpin: '1000000004', gross_amount: '29000.00' })).status, 201);
    });

    const marks = (res) => res.body.items.map((i) => i.mark_id);

    test("a supplier sees only their own invoices, failed ones included, newest first", async () => {
      const res = await api.request('GET', '/api/v1/invoices', { token: as.kafue });
      assert.equal(res.status, 200);
      assert.deepEqual(marks(res), ['ZRA-MK-000127', 'ZRA-MK-999999', 'ZRA-MK-000129', 'ZRA-MK-000126', 'ZRA-MK-000125', 'ZRA-MK-000123']);
      const failed = await api.request('GET', '/api/v1/invoices?status=verification_failed', { token: as.kafue });
      assert.deepEqual(marks(failed), ['ZRA-MK-999999', 'ZRA-MK-000129', 'ZRA-MK-000126']);
    });

    test('pages follow the cursor without gaps or repeats', async () => {
      const first = await api.request('GET', '/api/v1/invoices?limit=4', { token: as.kafue });
      assert.equal(first.body.items.length, 4);
      assert.ok(first.body.next_cursor);
      const second = await api.request('GET', `/api/v1/invoices?limit=4&cursor=${first.body.next_cursor}`, { token: as.kafue });
      assert.deepEqual([...marks(first), ...marks(second)].length, 6);
      assert.equal(second.body.next_cursor, null);
      assert.equal(new Set([...marks(first), ...marks(second)]).size, 6);
      assert.equal((await api.request('GET', '/api/v1/invoices?cursor=nonsense', { token: as.kafue })).status, 400);
    });

    test('a buyer sees verified invoices addressed to them, never failed ones or anyone else\'s', async () => {
      const lusaka = await api.request('GET', '/api/v1/invoices', { token: as.lusaka });
      assert.deepEqual(marks(lusaka), ['ZRA-MK-000127', 'ZRA-MK-000125', 'ZRA-MK-000123']);
      const kitwe = await api.request('GET', '/api/v1/invoices', { token: as.kitwe });
      assert.deepEqual(marks(kitwe), ['ZRA-MK-000124']);
      assert.equal((await api.request('GET', '/api/v1/invoices/ZRA-MK-000123', { token: as.kitwe })).status, 404);
      assert.equal((await api.request('GET', '/api/v1/invoices/ZRA-MK-000129', { token: as.lusaka })).status, 404);
    });

    test("a supplier can't open another supplier's invoice", async () => {
      const res = await api.request('GET', '/api/v1/invoices/ZRA-MK-000123', { token: as.ndola });
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'INVOICE_NOT_FOUND');
    });

    test('the ZRA-Admin sees every invoice', async () => {
      const res = await api.request('GET', '/api/v1/invoices?limit=100', { token: as.zra });
      assert.equal(res.body.items.length, 8);
      const one = await api.request('GET', '/api/v1/invoices/zra-mk-000124', { token: as.zra });
      assert.equal(one.status, 200);
      assert.equal(one.body.supplier.name, 'Ndola Demo Engineering Ltd');
    });
  });
});
