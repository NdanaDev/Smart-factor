import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDatabase } from '../support/fresh-db.js';

// Every rule here is enforced by PostgreSQL itself, so a bug in the API can't
// break it. Needs the database from `npm run db:up`.

let db;
let q;
const ids = {};

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const TODAY = day(0);
const DUE = day(60);

async function refused(sql, params, pattern) {
  await assert.rejects(q(sql, params), (err) => {
    assert.match(err.message, pattern);
    return true;
  });
}

async function activeUser(role, email, tpin, phone) {
  const { rows } = await q(
    `insert into users (role, email, phone, business_id, email_verified_at, phone_verified_at, pin_hash, status)
     values ($1, $2, $3, (select id from businesses where tpin = $4), now(), now(), 'hash', 'active')
     returning id`,
    [role, email, phone, tpin],
  );
  return rows[0].id;
}

async function submitInvoice(markId, supplierTpin, supplierUser) {
  const { rows } = await q(
    `insert into invoices (mark_id, supplier_business_id, submitted_by, submitted_buyer_tpin, submitted_total_ngwee)
     values ($1, (select id from businesses where tpin = $2), $3, '1000000002', 11600000) returning id`,
    [markId, supplierTpin, supplierUser],
  );
  return rows[0].id;
}

const ZRA = {
  invoice_number: 'INV-2026-0042',
  buyer_tpin: '1000000002',
  net_ngwee: 10000000,
  vat_ngwee: 1600000,
  total_ngwee: 11600000,
};

async function verifyInvoice(invoiceId, markId) {
  await q(
    `update invoices set status = 'verified', invoice_number = $2, buyer_tpin = $3, issue_date = $4,
       due_date = $5, net_ngwee = $6, vat_ngwee = $7, total_ngwee = $8, vsdc_record = '{}'::jsonb
     where id = $1`,
    [invoiceId, ZRA.invoice_number, ZRA.buyer_tpin, TODAY, DUE, ZRA.net_ngwee, ZRA.vat_ngwee, ZRA.total_ngwee],
  );
  const { rows } = await q(
    `insert into invoice_verifications (invoice_id, mark_id, outcome, checks, invoice, simulation)
     values ($1, $2, 'verified', '[{"name":"invoice_lookup","passed":true}]', '{}'::jsonb, true) returning id`,
    [invoiceId, markId],
  );
  return rows[0].id;
}

async function decide(invoiceId, verificationId, user, decision, reason = null) {
  const { rows } = await q(
    `insert into buyer_decisions (invoice_id, verification_id, decision, reason, delivery_confirmed, decided_by)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [invoiceId, verificationId, decision, reason, decision === 'confirmed', user],
  );
  return rows[0].id;
}

const commit = (invoiceId, decisionId, verificationId, user, amount = ZRA.total_ngwee, due = DUE) =>
  q(
    `insert into buyer_commitments (invoice_id, decision_id, verification_id, committed_ngwee, due_date, committed_by)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [invoiceId, decisionId, verificationId, amount, due, user],
  );

before(async () => {
  db = await freshDatabase();
  q = (sql, params) => db.client.query(sql, params);
  ids.supplier = await activeUser('supplier', 'supplier@demo.test', '1000000001', '+260970000001');
  ids.otherSupplier = await activeUser('supplier', 'supplier3@demo.test', '1000000003', '+260970000003');
  ids.buyer = await activeUser('buyer', 'buyer@demo.test', '1000000002', '+260970000002');
  ids.otherBuyer = await activeUser('buyer', 'buyer4@demo.test', '1000000004', '+260970000004');
});

after(async () => {
  await db?.drop();
});

describe('001 auth', () => {
  test('seeds the eight demo businesses and two admins', async () => {
    const { rows } = await q(
      `select (select count(*)::int from businesses) businesses,
              (select count(*)::int from users where role in ('zamtel_admin','zra_admin')) admins`,
    );
    assert.deepEqual(rows[0], { businesses: 8, admins: 2 });
  });

  test('a supplier cannot be active before sign-up is finished', () =>
    refused(
      `insert into users (role, email, status, business_id) values ('supplier', 'x@demo.test', 'active',
         (select id from businesses where tpin = '1000000001'))`,
      [],
      /active_users_finished_signup/,
    ));

  test('admins never belong to a business', () =>
    refused(
      `insert into users (role, email, business_id) values ('zra_admin', 'y@demo.test',
         (select id from businesses where tpin = '1000000001'))`,
      [],
      /admins_have_no_business/,
    ));
});

describe('002 invoices', () => {
  test('Mark IDs are stored upper-case and trimmed', () =>
    refused(
      `insert into invoices (mark_id, supplier_business_id, submitted_by, submitted_buyer_tpin, submitted_total_ngwee)
       values ('zra-mk-000999', (select id from businesses where tpin = '1000000001'), $1, '1000000002', 100)`,
      [ids.supplier],
      /invoices_mark_id_check/,
    ));

  test('the same supplier cannot submit a Mark ID twice', async () => {
    await submitInvoice('ZRA-MK-000900', '1000000001', ids.supplier);
    await refused(
      `insert into invoices (mark_id, supplier_business_id, submitted_by, submitted_buyer_tpin, submitted_total_ngwee)
       values ('ZRA-MK-000900', (select id from businesses where tpin = '1000000001'), $1, '1000000002', 100)`,
      [ids.supplier],
      /invoices_one_per_supplier/,
    );
  });

  test('a verified invoice needs every ZRA field', async () => {
    const id = await submitInvoice('ZRA-MK-000901', '1000000001', ids.supplier);
    await refused(`update invoices set status = 'verified' where id = $1`, [id], /invoices_verified_fields/);
  });

  test('net + VAT must equal the total', async () => {
    const id = await submitInvoice('ZRA-MK-000902', '1000000001', ids.supplier);
    await refused(
      `update invoices set total_ngwee = 11700000, net_ngwee = 10000000, vat_ngwee = 1600000 where id = $1`,
      [id],
      /invoices_total_adds_up/,
    );
  });

  test('a failed verification needs a rejection code', async () => {
    const id = await submitInvoice('ZRA-MK-000903', '1000000001', ids.supplier);
    await refused(`update invoices set status = 'verification_failed' where id = $1`, [id], /invoices_rejection_code/);
    await q(`update invoices set status = 'verification_failed', rejection_code = 'INVOICE_NOT_FOUND' where id = $1`, [id]);
  });

  test('FR-C-006: a Mark ID can be registered by only one supplier', async () => {
    const first = await submitInvoice('ZRA-MK-000904', '1000000001', ids.supplier);
    const second = await submitInvoice('ZRA-MK-000904', '1000000003', ids.otherSupplier); // submitting is fine
    await verifyInvoice(first, 'ZRA-MK-000904');
    await refused(
      `update invoices set status = 'verified', invoice_number = 'X', buyer_tpin = '1000000002', issue_date = $2,
         due_date = $3, net_ngwee = 1, vat_ngwee = 0, total_ngwee = 1, vsdc_record = '{}' where id = $1`,
      [second, TODAY, DUE],
      /invoices_registered_mark_id/,
    );
  });

  test('verification history is append-only and one verified record per Mark ID', async () => {
    const id = await submitInvoice('ZRA-MK-000905', '1000000001', ids.supplier);
    const verification = await verifyInvoice(id, 'ZRA-MK-000905');
    await refused(`update invoice_verifications set simulation = false where id = $1`, [verification], /append-only/);
    await refused(`delete from invoice_verifications where id = $1`, [verification], /append-only/);
    await refused(
      `insert into invoice_verifications (invoice_id, mark_id, outcome, checks, invoice, simulation)
       values ($1, 'ZRA-MK-000905', 'verified', '[{"name":"x"}]', '{}', true)`,
      [id],
      /invoice_verifications_one_verified/,
    );
  });

  test('a failed attempt must carry a reason and no invoice data', async () => {
    const id = await submitInvoice('ZRA-MK-000906', '1000000001', ids.supplier);
    await refused(
      `insert into invoice_verifications (invoice_id, mark_id, outcome, checks, simulation)
       values ($1, 'ZRA-MK-000906', 'verification_failed', '[{"name":"x"}]', true)`,
      [id],
      /verifications_reason/,
    );
  });
});

describe('002 buyer decisions and commitments', () => {
  let invoice;
  let verification;

  before(async () => {
    invoice = await submitInvoice('ZRA-MK-000123', '1000000001', ids.supplier);
    verification = await verifyInvoice(invoice, 'ZRA-MK-000123');
  });

  test('FR-B-003: the supplier cannot decide for the buyer', () =>
    refused(
      `insert into buyer_decisions (invoice_id, verification_id, decision, delivery_confirmed, decided_by)
       values ($1, $2, 'confirmed', true, $3)`,
      [invoice, verification, ids.supplier],
      /only the buyer named on invoice/,
    ));

  test('FR-B-003: another buyer cannot decide', () =>
    refused(
      `insert into buyer_decisions (invoice_id, verification_id, decision, delivery_confirmed, decided_by)
       values ($1, $2, 'confirmed', true, $3)`,
      [invoice, verification, ids.otherBuyer],
      /only the buyer named on invoice/,
    ));

  test('a dispute needs a reason; confirming needs delivery confirmed', async () => {
    await refused(
      `insert into buyer_decisions (invoice_id, verification_id, decision, delivery_confirmed, decided_by)
       values ($1, $2, 'disputed', false, $3)`,
      [invoice, verification, ids.buyer],
      /decisions_reason_required/,
    );
    await refused(
      `insert into buyer_decisions (invoice_id, verification_id, decision, delivery_confirmed, decided_by)
       values ($1, $2, 'confirmed', false, $3)`,
      [invoice, verification, ids.buyer],
      /decisions_confirm_needs_delivery/,
    );
  });

  test('commitment must follow a confirmed latest decision', async () => {
    await decide(invoice, verification, ids.buyer, 'clarification_requested', 'Which delivery note?');
    const confirmed = await decide(invoice, verification, ids.buyer, 'confirmed');
    const disputed = await decide(invoice, verification, ids.buyer, 'disputed', 'Goods damaged');
    await refused(
      `insert into buyer_commitments (invoice_id, decision_id, verification_id, committed_ngwee, due_date, committed_by)
       values ($1, $2, $3, $4, $5, $6)`,
      [invoice, confirmed, verification, ZRA.total_ngwee, DUE, ids.buyer],
      /latest decision/,
    );
    assert.ok(disputed);
  });

  test('the committed amount is the ZRA total, and the due date is not in the past', async () => {
    const other = await submitInvoice('ZRA-MK-000124', '1000000001', ids.supplier);
    const v = await verifyInvoice(other, 'ZRA-MK-000124');
    const confirmed = await decide(other, v, ids.buyer, 'confirmed');
    await assert.rejects(commit(other, confirmed, v, ids.buyer, 11500000), /must equal the ZRA total/);
    await assert.rejects(commit(other, confirmed, v, ids.buyer, ZRA.total_ngwee, day(-1)), /in the past/);

    await commit(other, confirmed, v, ids.buyer);
    await assert.rejects(commit(other, confirmed, v, ids.buyer), /buyer_commitments_invoice_id_key/);
    await assert.rejects(decide(other, v, ids.buyer, 'disputed', 'Changed my mind'), /already committed/);
    await assert.rejects(q(`update buyer_commitments set committed_ngwee = 1 where invoice_id = $1`, [other]), /append-only/);
  });
});
