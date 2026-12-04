import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDatabase } from '../support/fresh-db.js';

// Migration 007: VAT payments. Only from the business's own VAT wallet; pending ->
// completed | failed, failed -> pending; a completed payment is final.

let db;
let q;
const id = {};
const one = async (sql, params) => (await q(sql, params)).rows[0];

const insert = (walletId, key, businessId = id.biz) =>
  one(
    `insert into vat_payments (business_id, wallet_id, requested_by, amount_ngwee, idempotency_key)
     values ($1, $2, $3, 100000, $4) returning id`,
    [businessId, walletId, id.user, key],
  );

before(async () => {
  db = await freshDatabase();
  q = (sql, params) => db.client.query(sql, params);
  id.biz = (await one(`select id from businesses where tpin = '1000000001'`)).id;
  id.otherBiz = (await one(`select id from businesses where tpin = '1000000003'`)).id;
  id.user = (await one(
    `insert into users (role, email, phone, business_id, email_verified_at, phone_verified_at, pin_hash, status)
     values ('supplier', 'vat@demo.test', '+260970000021', $1, now(), now(), 'hash', 'active') returning id`,
    [id.biz],
  )).id;
  const wallet = async (businessId, kind, ref) =>
    (await one(`insert into wallets (business_id, kind, provider_wallet_ref) values ($1, $2, $3) returning id`, [businessId, kind, ref])).id;
  id.vat = await wallet(id.biz, 'supplier_vat', 'ZM-VAT-TEST-1');
  id.operating = await wallet(id.biz, 'supplier_operating', 'ZM-WAL-TEST-1');
  id.otherVat = await wallet(id.otherBiz, 'supplier_vat', 'ZM-VAT-TEST-2');
});

after(async () => {
  await db?.drop();
});

describe('vat_payments (007)', () => {
  test('only from the business\'s own VAT wallet', async () => {
    await assert.rejects(insert(id.operating, 'k-operating'), /own VAT wallet/);
    await assert.rejects(insert(id.otherVat, 'k-other'), /own VAT wallet/);
    id.payment = (await insert(id.vat, 'k-1')).id;
  });

  test('one payment per key per business', async () => {
    await assert.rejects(insert(id.vat, 'k-1'), /vat_payments_one_per_key/);
  });

  test('failed, retried, then completed; completed is final', async () => {
    await q(`update vat_payments set status = 'failed', reason = 'WALLET_UNREACHABLE' where id = $1`, [id.payment]);
    await q(`update vat_payments set status = 'pending', attempts = 2 where id = $1`, [id.payment]);
    await assert.rejects(q(`update vat_payments set status = 'completed' where id = $1`, [id.payment]), /vat_payments_completed/);
    await q(`update vat_payments set status = 'completed', provider_ref = 'ZMT-VAT1', completed_at = now() where id = $1`, [id.payment]);
    await assert.rejects(q(`update vat_payments set reason = 'x' where id = $1`, [id.payment]), /completed and can't be changed/);
    await assert.rejects(q('delete from vat_payments where id = $1', [id.payment]), /never deleted/);
  });

  test('amount and key never change; no skipping states', async () => {
    const { id: p } = await insert(id.vat, 'k-2');
    await assert.rejects(q('update vat_payments set amount_ngwee = 1 where id = $1', [p]), /never change/);
    await assert.rejects(q(`update vat_payments set idempotency_key = 'k-3' where id = $1`, [p]), /never change/);
    await assert.rejects(
      q(`insert into vat_payments (business_id, wallet_id, requested_by, amount_ngwee, idempotency_key, status)
         values ($1, $2, $3, 1, 'k-4', 'failed')`, [id.biz, id.vat, id.user]), /starts pending/);
    await assert.rejects(q('insert into vat_payments (business_id, wallet_id, requested_by, amount_ngwee, idempotency_key) values ($1, $2, $3, 0, $4)',
      [id.biz, id.vat, id.user, 'k-5']), /check/);
  });
});
