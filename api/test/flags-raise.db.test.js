// lib/flags.js raise() on the flags table (006), and the open flags Module 3
// sends the lender (repositories/financing.js openFlags). Design: #39.
// Runs only when TEST_DATABASE_URL is set (see api/README.md, "Database tests").
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startInvoiceWorld } from './invoice-world.js';
import { createAudit } from '../src/lib/audit.js';
import { createFlags } from '../src/lib/flags.js';
import { createFinancingRepository } from '../src/repositories/financing.js';

const url = process.env.TEST_DATABASE_URL;
const MARK = 'ZRA-MK-000123';

describe('raising review flags (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let world, flags, openFlags, invoiceId;
  let first;

  const raise = (flag) => world.db.withTransaction((client) => flags.raise(client, flag));
  const creditNote = (credit_notes, impact) => raise({
    rule_code: 'CREDIT_NOTE_AFTER_ADVANCE', assigned_role: 'zra_admin', mark_id: MARK, invoice_id: invoiceId,
    details: { credit_notes, impact, simulated: true },
  });
  const flagRow = async (id) => (await world.sql('SELECT status, details FROM flags WHERE id = $1', [id])).rows[0];
  const openCount = async (rule) => world.count(
    "SELECT count(*)::int AS n FROM flags WHERE rule_code = $1 AND invoice_id = $2 AND status = 'open'", [rule, invoiceId]);
  const events = async (type) =>
    (await world.sql('SELECT payload FROM audit_events WHERE mark_id = $1 AND event_type = $2 ORDER BY event_id', [MARK, type])).rows.map((r) => r.payload);

  before(async () => {
    world = await startInvoiceWorld(url);
    flags = createFlags({ audit: createAudit() });
    openFlags = createFinancingRepository({ db: world.db }).openFlags;
    ({ rows: [{ id: invoiceId }] } = await world.sql(
      `INSERT INTO invoices (mark_id, supplier_business_id, submitted_by, submitted_buyer_tpin, submitted_total_ngwee, invoice_number)
       VALUES ($1, (SELECT id FROM businesses WHERE tpin = '1000000001'),
               (SELECT id FROM users WHERE email = 'kafue@inv.test'), '1000000002', 11600000, 'INV-2026-0042')
       RETURNING id`, [MARK]));
  });

  after(async () => {
    await world?.close();
  });

  test('the first raise opens a flag and writes flag_raised', async () => {
    first = await creditNote(['ZRA-CN-000501'], { outstanding: '58000.00' });
    assert.equal(first.merged, false);
    assert.equal((await flagRow(first.id)).status, 'open');
    const [raised] = await events('flag_raised');
    assert.equal(raised.flag_id, first.id);
    assert.equal(raised.rule_code, 'CREDIT_NOTE_AFTER_ADVANCE');
    assert.deepEqual(raised.details.credit_notes, ['ZRA-CN-000501']);
  });

  test('a second credit note merges into the open flag: notes added, impact replaced, flag_updated written', async () => {
    const second = await creditNote(['ZRA-CN-000502', 'ZRA-CN-000501'], { outstanding: '48000.00' });
    assert.deepEqual(second, { id: first.id, merged: true });
    assert.equal(await openCount('CREDIT_NOTE_AFTER_ADVANCE'), 1);

    const { details } = await flagRow(first.id);
    assert.deepEqual(details.credit_notes, ['ZRA-CN-000501', 'ZRA-CN-000502']);   // no duplicates, oldest first
    assert.deepEqual(details.impact, { outstanding: '48000.00' });

    assert.equal((await events('flag_raised')).length, 1);
    const [updated] = await events('flag_updated');
    assert.equal(updated.flag_id, first.id);
    assert.deepEqual(updated.details, details);
  });

  test('two raises at once still leave one open flag', async () => {
    const both = await Promise.all([creditNote(['ZRA-CN-000503'], { n: 1 }), creditNote(['ZRA-CN-000504'], { n: 2 })]);
    assert.deepEqual(both.map((r) => r.id), [first.id, first.id]);
    assert.equal(await openCount('CREDIT_NOTE_AFTER_ADVANCE'), 1);
    assert.deepEqual((await flagRow(first.id)).details.credit_notes.slice(2).sort(), ['ZRA-CN-000503', 'ZRA-CN-000504']);
  });

  test('another rule on the same invoice is a separate flag', async () => {
    const other = await raise({ rule_code: 'LENDER_TERMS_MISMATCH', assigned_role: 'zamtel_admin', mark_id: MARK, invoice_id: invoiceId });
    assert.equal(other.merged, false);
    assert.notEqual(other.id, first.id);
  });

  test('flags without an invoice never merge', async () => {
    const a = await raise({ rule_code: 'RECONCILIATION_MISMATCH', assigned_role: 'zamtel_admin' });
    const b = await raise({ rule_code: 'RECONCILIATION_MISMATCH', assigned_role: 'zamtel_admin' });
    assert.notEqual(a.id, b.id);
    assert.equal(b.merged, false);
  });

  test('openFlags lists the open rules the lender is sent', async () => {
    assert.deepEqual(await openFlags(MARK), ['CREDIT_NOTE_AFTER_ADVANCE', 'LENDER_TERMS_MISMATCH']);
    assert.deepEqual(await openFlags('ZRA-MK-000999'), []);
  });

  test('a resolved flag no longer counts, and the next credit note opens a new flag', async () => {
    const res = await world.api.request('POST', `/api/v1/flags/${first.id}/outcome`, {
      token: world.as.zra, body: { outcome: 'Adjustment agreed with the supplier' },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await openFlags(MARK), ['LENDER_TERMS_MISMATCH']);

    const next = await creditNote(['ZRA-CN-000505'], { outstanding: '40000.00' });
    assert.equal(next.merged, false);
    assert.notEqual(next.id, first.id);
    assert.equal((await flagRow(first.id)).status, 'resolved');
    assert.deepEqual((await flagRow(next.id)).details.credit_notes, ['ZRA-CN-000505']);
    assert.deepEqual(await openFlags(MARK), ['CREDIT_NOTE_AFTER_ADVANCE', 'LENDER_TERMS_MISMATCH']);
  });

  test('the audit chain is intact', async () => {
    assert.deepEqual((await world.sql('SELECT * FROM audit_first_break()')).rows, []);
  });
});
