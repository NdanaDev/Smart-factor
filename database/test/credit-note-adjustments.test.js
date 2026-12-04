import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDatabase } from '../support/fresh-db.js';

// Migration 009: the ZRA-Admin's adjustment after a credit note. It adds up, is
// below the invoice total, and is never changed.

const K = (kwacha) => kwacha * 100; // kwacha -> ngwee
const DUE = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);

let db;
let q;
let financingId;
const one = async (sql, params) => (await q(sql, params)).rows[0];
const adjust = (gross, net, vat, notes = '["ZRA-CN-000501"]') =>
  q(`insert into credit_note_adjustments (financing_id, net_ngwee, vat_ngwee, gross_ngwee, credit_notes, reason, decided_by)
     values ($1, $2, $3, $4, $5, 'Agreed', (select id from users where role = 'zra_admin' limit 1))`,
  [financingId, net, vat, gross, notes]);

before(async () => {
  db = await freshDatabase();
  q = (sql, params) => db.client.query(sql, params);

  // A committed ZRA-MK-000123 (K116,000) with a financing request, as in financing.test.js.
  const user = async (role, email, tpin, phone) =>
    (await one(
      `insert into users (role, email, phone, business_id, email_verified_at, phone_verified_at, pin_hash, status)
       values ($1, $2, $3, (select id from businesses where tpin = $4), now(), now(), 'hash', 'active') returning id`,
      [role, email, phone, tpin],
    )).id;
  const supplier = await user('supplier', 'adj-supplier@demo.test', '1000000001', '+260970000031');
  const buyer = await user('buyer', 'adj-buyer@demo.test', '1000000002', '+260970000032');
  const biz = (await one(`select id from businesses where tpin = '1000000001'`)).id;
  const invoice = (await one(
    `insert into invoices (mark_id, supplier_business_id, submitted_by, submitted_buyer_tpin, submitted_total_ngwee,
       status, invoice_number, buyer_tpin, issue_date, due_date, net_ngwee, vat_ngwee, total_ngwee, vsdc_record)
     values ('ZRA-MK-000123', $1, $2, '1000000002', $3, 'verified', 'INV-2026-0042', '1000000002', current_date, $4, $5, $6, $3, '{}')
     returning id`,
    [biz, supplier, K(116000), DUE, K(100000), K(16000)],
  )).id;
  const verification = (await one(
    `insert into invoice_verifications (invoice_id, mark_id, outcome, checks, invoice, simulation)
     values ($1, 'ZRA-MK-000123', 'verified', '[{"name":"invoice_lookup","passed":true}]', '{}', true) returning id`,
    [invoice],
  )).id;
  const decision = (await one(
    `insert into buyer_decisions (invoice_id, verification_id, decision, delivery_confirmed, decided_by)
     values ($1, $2, 'confirmed', true, $3) returning id`,
    [invoice, verification, buyer],
  )).id;
  await q(
    `insert into buyer_commitments (invoice_id, decision_id, verification_id, committed_ngwee, due_date, committed_by)
     values ($1, $2, $3, $4, $5, $6)`,
    [invoice, decision, verification, K(116000), DUE, buyer],
  );
  await q(`update invoices set status = 'buyer_confirmed' where id = $1`, [invoice]);
  const consent = (await one(
    `insert into consents (business_id, user_id, invoice_id, purpose, wording)
     values ($1, $2, $3, 'share_invoice_with_lender', 'I agree') returning id`,
    [biz, supplier, invoice],
  )).id;
  financingId = (await one(
    `insert into financing_requests (invoice_id, supplier_business_id, requested_by, consent_id, advance_rate_bp, interest_rate_bp,
       max_term_days, advance_ngwee, interest_ngwee, vat_setaside_ngwee, operating_ngwee, repayment_ngwee, due_date)
     values ($1, $2, $3, $4, 8000, 200, 90, $5, $6, $7, $8, $9, $10) returning id`,
    [invoice, biz, supplier, consent, K(80000), K(1600), K(16000), K(64000), K(81600), DUE],
  )).id;
});

after(async () => {
  await db?.drop();
});

describe('credit_note_adjustments (009)', () => {
  test('net + VAT must add up, and at least one credit note', async () => {
    await assert.rejects(adjust(K(58000), K(50000), K(7000)), /credit_note_adjustments_adds_up/);
    await assert.rejects(adjust(K(58000), K(50000), K(8000), '[]'), /check/);
  });

  test('below the invoice total, never at or above it', async () => {
    await assert.rejects(adjust(K(116000), K(100000), K(16000)), /must be below the invoice total/);
  });

  test('one per financing, never changed or deleted', async () => {
    await adjust(K(58000), K(50000), K(8000));
    await assert.rejects(adjust(K(57000), K(50000), K(7000)), /credit_note_adjustments_pkey/);
    await assert.rejects(q(`update credit_note_adjustments set reason = 'x' where financing_id = $1`, [financingId]), /append-only/);
    await assert.rejects(q('delete from credit_note_adjustments where financing_id = $1', [financingId]), /append-only/);
  });
});
