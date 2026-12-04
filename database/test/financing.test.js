import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDatabase } from '../support/fresh-db.js';

// Migration 003 rules, on the K116,000 worked example
// (rules-engine/fixtures/worked-example.json) in ngwee.

const K = (kwacha) => kwacha * 100; // kwacha -> ngwee
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const DUE = day(60);

let db;
let q;
const id = {};

const one = async (sql, params) => (await q(sql, params)).rows[0];

// A financing request with the worked example's figures; `change` overrides columns.
function requestFinancing(change = {}) {
  const row = {
    invoice_id: id.invoice,
    supplier_business_id: id.supplierBiz,
    requested_by: id.supplier,
    consent_id: id.consent,
    advance_rate_bp: 8000,
    interest_rate_bp: 200,
    max_term_days: 90,
    advance_ngwee: K(80000),
    interest_ngwee: K(1600),
    vat_setaside_ngwee: K(16000),
    operating_ngwee: K(64000),
    repayment_ngwee: K(81600),
    due_date: DUE,
    ...change,
  };
  const cols = Object.keys(row);
  return q(
    `insert into financing_requests (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})
     returning id`,
    Object.values(row),
  );
}

const ledger = (wallet, direction, amount, purpose, ref) =>
  q(
    `insert into wallet_transactions (wallet_id, financing_id, direction, amount_ngwee, purpose, provider_ref)
     values ($1, $2, $3, $4, $5, $6)`,
    [wallet, id.financing, direction, amount, purpose, ref],
  );

const collect = (ref, amount, payer = '1000000002') =>
  q(
    `insert into collections (invoice_id, financing_id, payer_tpin, amount_ngwee, provider_ref, received_at)
     values ($1, $2, $3, $4, $5, now()) returning id`,
    [id.invoice, id.financing, payer, amount, ref],
  );

const addLeg = (collection, leg, amount, wallet, key) =>
  q(
    `insert into settlement_legs (collection_id, leg, amount_ngwee, destination_wallet_id, idempotency_key)
     values ($1, $2, $3, $4, $5) returning id`,
    [collection, leg, amount, wallet, key],
  );

const wallet = async (kind, ref, business = null) =>
  (await one(`insert into wallets (business_id, kind, provider_wallet_ref) values ($1, $2, $3) returning id`, [
    business,
    kind,
    ref,
  ])).id;

const balance = async (walletId) =>
  Number((await one(`select balance_ngwee from wallet_balances where wallet_id = $1`, [walletId])).balance_ngwee);

before(async () => {
  db = await freshDatabase();
  q = (sql, params) => db.client.query(sql, params);

  const user = async (role, email, tpin, phone) =>
    (await one(
      `insert into users (role, email, phone, business_id, email_verified_at, phone_verified_at, pin_hash, status)
       values ($1, $2, $3, (select id from businesses where tpin = $4), now(), now(), 'hash', 'active') returning id`,
      [role, email, phone, tpin],
    )).id;
  id.supplier = await user('supplier', 'supplier@demo.test', '1000000001', '+260970000001');
  id.buyer = await user('buyer', 'buyer@demo.test', '1000000002', '+260970000002');
  id.supplierBiz = (await one(`select id from businesses where tpin = '1000000001'`)).id;

  // Verified, buyer-confirmed, committed invoice ZRA-MK-000123.
  id.invoice = (await one(
    `insert into invoices (mark_id, supplier_business_id, submitted_by, submitted_buyer_tpin, submitted_total_ngwee,
       status, invoice_number, buyer_tpin, issue_date, due_date, net_ngwee, vat_ngwee, total_ngwee, vsdc_record)
     values ('ZRA-MK-000123', $1, $2, '1000000002', $3, 'verified', 'INV-2026-0042', '1000000002', $4, $5, $6, $7, $3, '{}')
     returning id`,
    [id.supplierBiz, id.supplier, K(116000), day(0), DUE, K(100000), K(16000)],
  )).id;
  const verification = (await one(
    `insert into invoice_verifications (invoice_id, mark_id, outcome, checks, invoice, simulation)
     values ($1, 'ZRA-MK-000123', 'verified', '[{"name":"invoice_lookup","passed":true}]', '{}', true) returning id`,
    [id.invoice],
  )).id;
  const decision = (await one(
    `insert into buyer_decisions (invoice_id, verification_id, decision, delivery_confirmed, decided_by)
     values ($1, $2, 'confirmed', true, $3) returning id`,
    [id.invoice, verification, id.buyer],
  )).id;
  await q(
    `insert into buyer_commitments (invoice_id, decision_id, verification_id, committed_ngwee, due_date, committed_by)
     values ($1, $2, $3, $4, $5, $6)`,
    [id.invoice, decision, verification, K(116000), DUE, id.buyer],
  );
  await q(`update invoices set status = 'buyer_confirmed' where id = $1`, [id.invoice]);
  id.consent = (await one(
    `insert into consents (business_id, user_id, invoice_id, purpose, wording)
     values ($1, $2, $3, 'share_invoice_with_lender', 'I agree to share this invoice with a licensed financing partner.')
     returning id`,
    [id.supplierBiz, id.supplier, id.invoice],
  )).id;

  id.operating = await wallet('supplier_operating', 'ZM-WAL-260970000001', id.supplierBiz);
  id.vat = await wallet('supplier_vat', 'ZM-VAT-260970000001', id.supplierBiz);
  // Platform accounts come from seeds/002_platform_wallets.sql.
  const platform = async (kind) => (await one(`select id from wallets where business_id is null and kind = $1`, [kind])).id;
  id.escrow = await platform('zamtel_collection');
  id.lenderFunding = await platform('lender_funding');
  id.lenderRepayment = await platform('lender_repayment');
});

after(async () => {
  await db?.drop();
});

describe('financing_requests', () => {
  test('the stored figures must add up like the rules engine', async () => {
    await assert.rejects(requestFinancing({ operating_ngwee: K(65000) }), /financing_wallets_add_up/);
    await assert.rejects(requestFinancing({ repayment_ngwee: K(82000) }), /financing_repayment_adds_up/);
  });

  test('the due date must be the buyer\'s committed date', async () => {
    await assert.rejects(requestFinancing({ due_date: day(30) }), /committed date/);
  });

  test('the term may not exceed max_term_days', async () => {
    await assert.rejects(requestFinancing({ max_term_days: 30 }), /financing_term/);
  });

  test('TD-06: a non-compliant supplier cannot request financing', async () => {
    await q(`update businesses set compliance_status = 'non_compliant' where id = $1`, [id.supplierBiz]);
    await assert.rejects(requestFinancing(), /non-compliant supplier/);
    await q(`update businesses set compliance_status = 'compliant' where id = $1`, [id.supplierBiz]);
  });

  test('FR-E-004: no request without live consent', async () => {
    await q(`update consents set withdrawn_at = now() where id = $1`, [id.consent]);
    await assert.rejects(requestFinancing(), /no live consent/);
    await q(`update consents set withdrawn_at = null where id = $1`, [id.consent]);
  });

  test('BR-02: one live request per invoice; a declined one can be retried', async () => {
    const first = (await requestFinancing()).rows[0].id;
    await assert.rejects(requestFinancing(), /financing_one_live_per_invoice/);
    await assert.rejects(
      q(`update financing_requests set state = 'declined', lender_decision = 'declined', decided_at = now() where id = $1`, [
        first,
      ]),
      /financing_declined_has_reason/,
    );
    await q(
      `update financing_requests set state = 'declined', lender_decision = 'declined', decided_at = now(),
         lender_reason = 'Buyer limit reached' where id = $1`,
      [first],
    );
    id.financing = (await requestFinancing()).rows[0].id;
  });

  test('on_hold must record the state it came from', async () => {
    await assert.rejects(
      q(`update financing_requests set state = 'on_hold' where id = $1`, [id.financing]),
      /financing_held_from/,
    );
    await q(`update financing_requests set state = 'on_hold', held_from = 'requested' where id = $1`, [id.financing]);
    await q(`update financing_requests set state = 'requested', held_from = null where id = $1`, [id.financing]);
  });
});

describe('wallets and the ledger', () => {
  test('Day 1: the advance lands as operating 64,000 and VAT 16,000', async () => {
    await ledger(id.lenderFunding, 'debit', K(64000), 'advance_operating', 'ZMT-PO-1');
    await ledger(id.operating, 'credit', K(64000), 'advance_operating', 'ZMT-PO-1');
    await ledger(id.lenderFunding, 'debit', K(16000), 'advance_vat', 'ZMT-PO-2');
    await ledger(id.vat, 'credit', K(16000), 'advance_vat', 'ZMT-PO-2');
    assert.equal(await balance(id.operating), K(64000));
    assert.equal(await balance(id.vat), K(16000));
    assert.equal(await balance(id.lenderFunding), -K(80000));
  });

  test('a provider reference is recorded once per side', async () => {
    await assert.rejects(ledger(id.operating, 'credit', K(1), 'advance_operating', 'ZMT-PO-1'), /one_line_per_side/);
  });

  test('BR-06: the VAT wallet can only be used to pay VAT', async () => {
    await assert.rejects(ledger(id.vat, 'debit', K(1000), 'supplier_residual', 'ZMT-PO-3'), /only be used to pay VAT/);
  });

  test('a supplier wallet cannot go below zero', async () => {
    await assert.rejects(ledger(id.operating, 'debit', K(64000) + 1, 'vat_payment', 'ZMT-PO-4'), /not enough/);
  });

  test('nothing is paid into a held wallet', async () => {
    await q(`update wallets set status = 'held' where id = $1`, [id.operating]);
    await assert.rejects(ledger(id.operating, 'credit', K(1), 'supplier_residual', 'ZMT-PO-5'), /is held/);
    await q(`update wallets set status = 'active' where id = $1`, [id.operating]);
  });

  test('one open wallet of each kind per business', async () => {
    await assert.rejects(wallet('supplier_vat', 'ZM-VAT-OTHER', id.supplierBiz), /wallets_one_per_business/);
  });

  test('the ledger is append-only', async () => {
    await assert.rejects(q(`update wallet_transactions set amount_ngwee = 1`), /append-only/);
    await assert.rejects(q(`delete from wallet_transactions`), /append-only/);
  });
});

describe('collections and settlement legs', () => {
  test("only the invoice's buyer pays in, and never more than the invoice", async () => {
    await assert.rejects(collect('ZMT-COL-X', K(1000), '1000000004'), /only the buyer/);
    await assert.rejects(collect('ZMT-COL-X', K(116000) + 1), /OVERPAYMENT/);
  });

  test('part payment of 50,000: the lender is paid first', async () => {
    id.colA = (await collect('ZMT-A', K(50000))).rows[0].id;
    await ledger(id.escrow, 'credit', K(50000), 'collection', 'ZMT-A');
    await assert.rejects(collect('ZMT-A', K(1)), /collections_provider_ref_key/);

    await assert.rejects(
      addLeg(id.colA, 'lender_repayment', K(50000), id.lenderRepayment, 'ZMT-A:supplier_residual'),
      /idempotency key must be ZMT-A:lender_repayment/,
    );
    await assert.rejects(
      addLeg(id.colA, 'lender_repayment', K(50000), id.operating, 'ZMT-A:lender_repayment'),
      /cannot be paid into/,
    );
    await assert.rejects(
      addLeg(id.colA, 'supplier_residual', K(50000), id.lenderRepayment, 'ZMT-A:supplier_residual'),
      /cannot be paid into/,
    );
    id.legA = (await addLeg(id.colA, 'lender_repayment', K(50000), id.lenderRepayment, 'ZMT-A:lender_repayment')).rows[0].id;
    await assert.rejects(
      addLeg(id.colA, 'supplier_residual', K(1), id.operating, 'ZMT-A:supplier_residual'),
      /would exceed collection ZMT-A/,
    );
  });

  test('second payment of 66,000: lender 31,600 then supplier 34,400', async () => {
    id.colB = (await collect('ZMT-B', K(66000))).rows[0].id;
    await ledger(id.escrow, 'credit', K(66000), 'collection', 'ZMT-B');
    await assert.rejects(
      addLeg(id.colB, 'lender_repayment', K(31600) + 1, id.lenderRepayment, 'ZMT-B:lender_repayment'),
      /more than the repayment/,
    );
    id.lenderLeg = (await addLeg(id.colB, 'lender_repayment', K(31600), id.lenderRepayment, 'ZMT-B:lender_repayment')).rows[0].id;
    id.supplierLeg = (await addLeg(id.colB, 'supplier_residual', K(34400), id.operating, 'ZMT-B:supplier_residual')).rows[0].id;
    await assert.rejects(
      addLeg(id.colB, 'supplier_residual', K(1), id.operating, 'ZMT-B:supplier_residual'),
      /idempotency_key_key|one_per_recipient|exceed/,
    );
    await assert.rejects(collect('ZMT-C', K(1)), /OVERPAYMENT/);
  });

  test("a leg completes only with Zamtel's reference, and stays completed", async () => {
    await assert.rejects(
      q(`update settlement_legs set state = 'completed' where id = $1`, [id.lenderLeg]),
      /completed_has_ref/,
    );
    for (const [leg, ref] of [[id.legA, 'ZMT-PO-10'], [id.lenderLeg, 'ZMT-PO-11']]) {
      await q(`update settlement_legs set state = 'completed', provider_ref = $2 where id = $1`, [leg, ref]);
    }
    await assert.rejects(
      q(`update settlement_legs set state = 'failed', provider_ref = null where id = $1`, [id.lenderLeg]),
      /cannot go from completed to failed/,
    );
  });

  test('a failed leg is retried with the same key and one more attempt', async () => {
    await q(`update settlement_legs set state = 'failed' where id = $1`, [id.supplierLeg]);
    await assert.rejects(
      q(`update settlement_legs set state = 'pending' where id = $1`, [id.supplierLeg]),
      /cannot go from failed to pending/,
    );
    await q(`update settlement_legs set state = 'pending', attempts = attempts + 1 where id = $1`, [id.supplierLeg]);
    await assert.rejects(q(`update settlement_legs set amount_ngwee = 1 where id = $1`, [id.supplierLeg]), /never change/);
  });

  test('the wallet-change hold: no payout completes into a held wallet', async () => {
    await q(`update wallets set status = 'held' where id = $1`, [id.operating]);
    await assert.rejects(
      q(`update settlement_legs set state = 'completed', provider_ref = 'ZMT-PO-12' where id = $1`, [id.supplierLeg]),
      /payout held/,
    );
    await q(`update wallets set status = 'active' where id = $1`, [id.operating]);
    await q(`update settlement_legs set state = 'completed', provider_ref = 'ZMT-PO-12' where id = $1`, [id.supplierLeg]);
  });

  test('the escrow never releases more than the buyer paid in; the money adds up', async () => {
    await ledger(id.escrow, 'debit', K(50000), 'lender_repayment', 'ZMT-PO-10');
    await ledger(id.lenderRepayment, 'credit', K(50000), 'lender_repayment', 'ZMT-PO-10');
    await ledger(id.escrow, 'debit', K(31600), 'lender_repayment', 'ZMT-PO-11');
    await ledger(id.lenderRepayment, 'credit', K(31600), 'lender_repayment', 'ZMT-PO-11');
    await ledger(id.escrow, 'debit', K(34400), 'supplier_residual', 'ZMT-PO-12');
    await ledger(id.operating, 'credit', K(34400), 'supplier_residual', 'ZMT-PO-12');
    assert.equal(await balance(id.escrow), 0);
    await assert.rejects(ledger(id.escrow, 'debit', 1, 'supplier_residual', 'ZMT-PO-13'), /not enough/);
    // Worked example: lender 81,600; supplier 64,000 + 34,400 = 98,400; VAT 16,000.
    assert.equal(await balance(id.lenderRepayment), K(81600));
    assert.equal(await balance(id.operating), K(98400));
    assert.equal(await balance(id.vat), K(16000));
  });

  test('payout legs are never deleted', async () => {
    await assert.rejects(q(`delete from settlement_legs where id = $1`, [id.lenderLeg]), /append-only/);
  });
});
