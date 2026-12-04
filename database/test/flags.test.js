import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDatabase } from '../support/fresh-db.js';

// Migration 006: review flags. One open flag per rule and invoice; resolved flags are final.

let db;
let q;
const id = {};
const one = async (sql, params) => (await q(sql, params)).rows[0];

// The upsert api/src/lib/flags.js uses: a second raise on an open flag merges into it.
const raise = (ruleCode, invoiceId, details) =>
  one(
    `insert into flags (rule_code, assigned_role, invoice_id, mark_id, details)
     values ($1, 'zra_admin', $2, 'ZRA-MK-000123', $3)
     on conflict (rule_code, invoice_id) where status = 'open'
     do update set details = excluded.details
     returning id, (xmax = 0) as inserted`,
    [ruleCode, invoiceId, details],
  );

const resolve = (flagId) =>
  q(
    `update flags set status = 'resolved', outcome = 'Adjustment agreed', resolved_by = $2, resolved_at = now()
     where id = $1`,
    [flagId, id.admin],
  );

before(async () => {
  db = await freshDatabase();
  q = (sql, params) => db.client.query(sql, params);
  id.admin = (await one(`select id from users where role = 'zra_admin' limit 1`)).id;
  id.supplierBiz = (await one(`select id from businesses where tpin = '1000000001'`)).id;
  id.supplier = (await one(
    `insert into users (role, email, phone, business_id, email_verified_at, phone_verified_at, pin_hash, status)
     values ('supplier', 'flags@demo.test', '+260970000011', $1, now(), now(), 'hash', 'active') returning id`,
    [id.supplierBiz],
  )).id;
  id.invoice = (await one(
    `insert into invoices (mark_id, supplier_business_id, submitted_by, submitted_buyer_tpin, submitted_total_ngwee)
     values ('ZRA-MK-000123', $1, $2, '1000000002', 11600000) returning id`,
    [id.supplierBiz, id.supplier],
  )).id;
});

after(async () => {
  await db?.drop();
});

describe('flags (006)', () => {
  test('a second raise for the same rule and invoice merges into the open flag', async () => {
    const first = await raise('CREDIT_NOTE_AFTER_ADVANCE', id.invoice, { credit_notes: ['CN-1'] });
    const second = await raise('CREDIT_NOTE_AFTER_ADVANCE', id.invoice, { credit_notes: ['CN-1', 'CN-2'] });
    assert.equal(first.inserted, true);
    assert.equal(second.inserted, false);
    assert.equal(second.id, first.id);
    const row = await one('select details from flags where id = $1', [first.id]);
    assert.deepEqual(row.details.credit_notes, ['CN-1', 'CN-2']);
    id.flag = first.id;
  });

  test('another rule on the same invoice is a separate flag', async () => {
    const other = await raise('UNUSUAL_VALUE', id.invoice, {});
    assert.equal(other.inserted, true);
    assert.notEqual(other.id, id.flag);
  });

  test('flags without an invoice never merge', async () => {
    const a = await raise('RECONCILIATION_MISMATCH', null, {});
    const b = await raise('RECONCILIATION_MISMATCH', null, {});
    assert.notEqual(a.id, b.id);
  });

  test('after a flag is resolved, the next raise opens a new one', async () => {
    await resolve(id.flag);
    const next = await raise('CREDIT_NOTE_AFTER_ADVANCE', id.invoice, { credit_notes: ['CN-3'] });
    assert.equal(next.inserted, true);
    assert.notEqual(next.id, id.flag);
  });

  test('a resolved flag can not be changed, reopened or deleted', async () => {
    await assert.rejects(q(`update flags set details = '{}' where id = $1`, [id.flag]), /resolved and can't be changed/);
    await assert.rejects(
      q(`update flags set status = 'open', outcome = null, resolved_by = null, resolved_at = null where id = $1`, [id.flag]),
      /resolved and can't be changed/,
    );
    await assert.rejects(q('delete from flags where id = $1', [id.flag]), /resolved and can't be changed/);
  });

  test('resolution fields come together, and only when resolved', async () => {
    const open = await raise('WALLET_CHANGED_BEFORE_SETTLEMENT', id.invoice, {});
    await assert.rejects(q(`update flags set outcome = 'x' where id = $1`, [open.id]), /flags_resolution/);
    await assert.rejects(q(`update flags set status = 'resolved' where id = $1`, [open.id]), /flags_resolution/);
  });

  test('only admin roles can be assigned, and rule codes are upper snake case', async () => {
    await assert.rejects(q(`insert into flags (rule_code, assigned_role) values ('X_RULE', 'supplier')`), /check/);
    await assert.rejects(q(`insert into flags (rule_code, assigned_role) values ('lower_case', 'zra_admin')`), /check/);
    await assert.rejects(q(`insert into flags (rule_code, assigned_role, details) values ('X_RULE', 'zra_admin', '[]')`), /check/);
  });
});
