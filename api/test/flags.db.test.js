// GET /flags, GET /flags/{id} and POST /flags/{id}/outcome on PostgreSQL.
// Runs only when TEST_DATABASE_URL is set (see api/README.md, "Database tests").
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startInvoiceWorld } from './invoice-world.js';
import { tokenFor } from './helpers.js';

const url = process.env.TEST_DATABASE_URL;

describe('review flags (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let world, as, api;
  const flag = {};

  const get = (path, token) => api.request('GET', `/api/v1${path}`, { token });
  const resolve = (flagId, body, token) => api.request('POST', `/api/v1/flags/${flagId}/outcome`, { token, body });

  async function raise(ruleCode, assignedRole, { invoiceId = null, markId = null, details = {} } = {}) {
    const { rows: [row] } = await world.sql(
      `INSERT INTO flags (rule_code, assigned_role, invoice_id, mark_id, details)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`, [ruleCode, assignedRole, invoiceId, markId, details]);
    return row.id;
  }

  before(async () => {
    world = await startInvoiceWorld(url);
    ({ as, api } = world);
    const { rows: [zamtel] } = await world.sql("SELECT id FROM users WHERE role = 'zamtel_admin' LIMIT 1");
    as.zamtel = tokenFor('zamtel_admin', { sub: zamtel.id, bid: null });

    const { rows: [inv] } = await world.sql(
      `INSERT INTO invoices (mark_id, supplier_business_id, submitted_by, submitted_buyer_tpin, submitted_total_ngwee, invoice_number)
       VALUES ('ZRA-MK-000123', (SELECT id FROM businesses WHERE tpin = '1000000001'),
               (SELECT id FROM users WHERE email = 'kafue@inv.test'), '1000000002', 11600000, 'INV-2026-0042')
       RETURNING id`);
    flag.creditNote = await raise('CREDIT_NOTE_AFTER_ADVANCE', 'zra_admin', {
      invoiceId: inv.id, markId: 'ZRA-MK-000123', details: { credit_notes: ['CN-0007'], impact: { outstanding: '58000.00' } },
    });
    flag.lender = await raise('LENDER_TERMS_MISMATCH', 'zamtel_admin', { invoiceId: inv.id, markId: 'ZRA-MK-000123' });
    flag.reconcile = await raise('RECONCILIATION_MISMATCH', 'zamtel_admin');
  });

  after(async () => {
    await world?.close();
  });

  test('the ZRA-Admin sees every flag, newest first, with the invoice and supplier', async () => {
    const res = await get('/flags', as.zra);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.items.map((f) => f.id), [flag.reconcile, flag.lender, flag.creditNote]);
    const cn = res.body.items.at(-1);
    assert.equal(cn.rule_code, 'CREDIT_NOTE_AFTER_ADVANCE');
    assert.equal(cn.status, 'open');
    assert.equal(cn.invoice_number, 'INV-2026-0042');
    assert.deepEqual(cn.supplier, { tpin: '1000000001', name: 'Kafue Demo Supplies Ltd' });
    assert.deepEqual(cn.details.credit_notes, ['CN-0007']);
  });

  test('filters by role, status, rule and Mark ID, and pages with the cursor', async () => {
    const ids = async (q) => (await get(`/flags?${q}`, as.zra)).body.items.map((f) => f.id);
    assert.deepEqual(await ids('assigned_role=zra_admin'), [flag.creditNote]);
    assert.deepEqual(await ids('rule_code=LENDER_TERMS_MISMATCH'), [flag.lender]);
    assert.deepEqual(await ids('mark_id=zra-mk-000123'), [flag.lender, flag.creditNote]);
    assert.deepEqual(await ids('status=resolved'), []);

    const first = await get('/flags?limit=2', as.zra);
    assert.equal(first.body.items.length, 2);
    const second = await get(`/flags?limit=2&cursor=${first.body.next_cursor}`, as.zra);
    assert.deepEqual(second.body.items.map((f) => f.id), [flag.creditNote]);
    assert.equal(second.body.next_cursor, null);
  });

  test('the Zamtel-Admin sees only payment flags assigned to it', async () => {
    const res = await get('/flags', as.zamtel);
    assert.deepEqual(res.body.items.map((f) => f.id), [flag.reconcile, flag.lender]);
    assert.equal((await get('/flags?assigned_role=zra_admin', as.zamtel)).status, 403);
    assert.equal((await get(`/flags/${flag.creditNote}`, as.zamtel)).status, 404);
  });

  test('suppliers and buyers have no access', async () => {
    assert.equal((await get('/flags', as.kafue)).status, 403);
    assert.equal((await get(`/flags/${flag.creditNote}`, as.lusaka)).status, 403);
    assert.equal((await get('/flags')).status, 401);
  });

  test('only the assigned role can record the outcome', async () => {
    const res = await resolve(flag.lender, { outcome: 'Terms corrected' }, as.zra);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  });

  test('an outcome is required', async () => {
    const res = await resolve(flag.creditNote, { outcome: ' ' }, as.zra);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_FAILED');
  });

  test('the ZRA-Admin resolves a credit-note flag, and it is audited', async () => {
    const res = await resolve(flag.creditNote,
      { outcome: 'Adjustment agreed', notes: 'Supplier repays the K8,000 over-advance from the next payout' }, as.zra);
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'resolved');
    assert.equal(res.body.outcome, 'Adjustment agreed');
    assert.ok(res.body.resolved_at);

    const { rows: [event] } = await world.sql(
      "SELECT actor, mark_id, payload, request_id FROM audit_events WHERE event_type = 'flag_resolved' ORDER BY event_id DESC LIMIT 1");
    assert.equal(event.mark_id, 'ZRA-MK-000123');
    assert.equal(event.payload.flag_id, flag.creditNote);
    assert.equal(event.payload.outcome, 'Adjustment agreed');
    assert.equal(event.request_id, res.headers.get('x-request-id'));
    assert.deepEqual((await world.sql('SELECT * FROM audit_first_break()')).rows, []);
  });

  test('a resolved flag can not be resolved again', async () => {
    const res = await resolve(flag.creditNote, { outcome: 'Again' }, as.zra);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'FLAG_ALREADY_RESOLVED');
  });

  test('the Zamtel-Admin resolves its own flag', async () => {
    const res = await resolve(flag.reconcile, { outcome: 'Ledger corrected' }, as.zamtel);
    assert.equal(res.status, 200);
    assert.deepEqual((await get('/flags?status=open', as.zamtel)).body.items.map((f) => f.id), [flag.lender]);
  });

  test('an unknown or malformed flag ID', async () => {
    assert.equal((await get('/flags/00000000-0000-4000-8000-000000000000', as.zra)).status, 404);
    assert.equal((await get('/flags/not-a-uuid', as.zra)).status, 400);
  });
});
