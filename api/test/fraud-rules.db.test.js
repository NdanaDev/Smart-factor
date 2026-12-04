// FR-I-006: unusually large invoices are flagged for the ZRA-Admin, never rejected.
// Through the real API with the mock VSDC, plus the rule's edges called directly.
// Runs only when TEST_DATABASE_URL is set (see api/README.md, "Database tests").
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startInvoiceWorld } from './invoice-world.js';
import { unusualValue } from '../src/lib/fraud-rules.js';
import { createFinancingRepository } from '../src/repositories/financing.js';

const url = process.env.TEST_DATABASE_URL;

describe('unusual invoice values (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let world;
  const flags = async () => (await world.sql("SELECT mark_id, assigned_role, status, details FROM flags WHERE rule_code = 'UNUSUAL_VALUE' ORDER BY created_at")).rows;
  const submit = (token, mark_id, gross_amount, buyer_tpin = '1000000002') => world.submit(token, { mark_id, buyer_tpin, gross_amount });
  const invoiceId = async (mark) => (await world.sql('SELECT id, supplier_business_id FROM invoices WHERE mark_id = $1', [mark])).rows[0];

  before(async () => {
    world = await startInvoiceWorld(url);
  });

  after(async () => {
    await world?.close();
  });

  test('usual invoices raise nothing', async () => {
    for (const [mark, gross] of [['ZRA-MK-000123', '116000.00'], ['ZRA-MK-000125', '50000.00'], ['ZRA-MK-000126', '69600.00']]) {
      assert.equal((await submit(world.as.kafue, mark, gross)).status, 201, mark);
    }
    assert.equal((await submit(world.as.ndola, 'ZRA-MK-000124', '29000.00', '1000000004')).status, 201);
    assert.deepEqual(await flags(), []);
  });

  test('more than 3 times the supplier\'s average: verified, and flagged for the ZRA-Admin', async () => {
    const res = await submit(world.as.kafue, 'ZRA-MK-000127', '1044000.00');
    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'verified');   // a flag is a reason to check, not a rejection
    assert.doesNotMatch(JSON.stringify(res.body), /UNUSUAL/);   // the supplier is not told

    const [flag] = await flags();
    assert.deepEqual([flag.mark_id, flag.assigned_role, flag.status], ['ZRA-MK-000127', 'zra_admin', 'open']);
    // K116,000 + K50,000 + K69,600 over 3 invoices = K78,533.33 on average.
    assert.deepEqual(
      [flag.details.rule, flag.details.invoice_total, flag.details.baseline_average, flag.details.baseline_largest, flag.details.baseline_invoices, flag.details.multiplier],
      ['supplier_baseline', '1044000.00', '78533.33', '116000.00', 3, 3]);
    assert.match(flag.details.because, /more than 3 times this supplier's average of 78533\.33 over 3 invoices/);
  });

  test('the ZRA-Admin sees it in the flags list and the audit log', async () => {
    const list = await world.api.request('GET', '/api/v1/flags?rule_code=UNUSUAL_VALUE', { token: world.as.zra });
    assert.deepEqual(list.body.items.map((f) => f.mark_id), ['ZRA-MK-000127']);
    const { rows } = await world.sql("SELECT payload ->> 'rule_code' AS r FROM audit_events WHERE event_type = 'flag_raised' AND mark_id = 'ZRA-MK-000127'");
    assert.deepEqual(rows.map((r) => r.r), ['UNUSUAL_VALUE']);
  });

  test('while open, the flag is what the lender is sent as fraud_flags (so a request is referred)', async () => {
    const repo = createFinancingRepository({ db: world.db });
    assert.deepEqual(await repo.openFlags('ZRA-MK-000127'), ['UNUSUAL_VALUE']);
    assert.deepEqual(await repo.openFlags('ZRA-MK-000123'), []);
  });

  test('a supplier with little history: above the first-invoice limit, or not', async () => {
    const { id, supplier_business_id: biz } = await invoiceId('ZRA-MK-000124');   // Ndola: its only invoice
    const check = (total, settings) => world.db.withTransaction((client) =>
      unusualValue(client, { invoiceId: id, supplierBusinessId: biz, totalNgwee: total }, settings));
    assert.equal(await check('50000000'), null);                          // K500,000.00 is not above the limit
    const over = await check('50000001');                                 // K500,000.01 is
    assert.deepEqual([over.rule, over.invoice_total, over.limit, over.baseline_invoices], ['new_supplier_limit', '500000.01', '500000.00', 0]);
    assert.match(over.because, /only 0 earlier invoices/);
    assert.equal((await check('2000000', { unusualFirstLimit: '10000.00' })).rule, 'new_supplier_limit');   // configurable
  });

  test('the baseline settings are configurable', async () => {
    const { id, supplier_business_id: biz } = await invoiceId('ZRA-MK-000127');
    const check = (settings) => world.db.withTransaction((client) =>
      unusualValue(client, { invoiceId: id, supplierBusinessId: biz, totalNgwee: '104400000' }, settings));
    assert.equal(await check({ unusualMultiplier: 20 }), null);                     // within 20 x the average
    assert.equal((await check({ unusualMinHistory: 4 })).rule, 'new_supplier_limit'); // 3 invoices aren't enough history
  });
});
