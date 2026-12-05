// BUG-004: docs/roles-and-auth.md ("Financing offers and advances": Supplier own, Buyer NO) says a buyer sees
// no financing data. GET /invoices/{mark_id} used to include { id, state, requested_at } for a buyer too.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createInvoiceService } from '../src/services/invoices.js';

const row = {
  id: 'inv-1', mark_id: 'MARK-0001', status: 'financed', created_at: '2026-12-01T00:00:00Z',
  supplier_tpin: '1000000001', supplier_name: 'Kafue Demo Supplies Ltd',
  buyer_tpin: '1000000002', buyer_name: 'Lusaka Retail Ltd', submitted_buyer_tpin: '1000000002',
  net_ngwee: '10000000', vat_ngwee: '1600000', total_ngwee: '11600000', submitted_total_ngwee: '11600000',
  committed_ngwee: null, committed_at: null, committed_due_date: null, decided_at: null, decision: null,
  decision_reason: null, due_date: null, issue_date: '2026-11-30', invoice_number: 'INV-1', rejection_code: null,
  simulated: true, updated_at: '2026-12-01T00:00:00Z',
};
const financing = { id: 'fin-1', state: 'disbursed', created_at: '2026-12-02T00:00:00Z' };

function service() {
  const repo = {
    find: async () => row,
    lastVerification: async () => null,
    latestFinancing: async () => financing,
    timeline: async () => [],
  };
  return createInvoiceService({ db: null, repo, audit: null, vsdc: null });
}

describe('GET /invoices/{mark_id}: who sees financing (BUG-004)', () => {
  const asBuyer = { id: 'u-b', role: 'buyer', businessId: 'biz-buyer' };
  const asSupplier = { id: 'u-s', role: 'supplier', businessId: 'biz-supplier' };

  test('a buyer gets no financing field at all', async () => {
    const inv = await service().get(asBuyer, 'MARK-0001');
    assert.equal('financing' in inv, false, 'a buyer must not see financing data');
  });

  test('the supplier and both admins still see it', async () => {
    for (const user of [asSupplier, { id: 'a1', role: 'zamtel_admin' }, { id: 'a2', role: 'zra_admin' }]) {
      const inv = await service().get(user, 'MARK-0001');
      assert.deepEqual(inv.financing, { id: 'fin-1', state: 'disbursed', requested_at: financing.created_at }, user.role);
    }
  });
});
