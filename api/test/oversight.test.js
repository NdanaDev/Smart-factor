import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { oldestUnpaid, vatDueBy } from '../src/services/oversight.js';

describe('VAT due dates', () => {
  test('VAT set aside in a month is due by the 18th of the next month', () => {
    assert.equal(vatDueBy('2026-12-04'), '2027-01-18');
    assert.equal(vatDueBy('2027-01-31'), '2027-02-18');
    assert.equal(vatDueBy('2027-02-18'), '2027-03-18');
  });

  test('payments cover the oldest VAT first', () => {
    const allocations = [
      { amount_ngwee: '1600000', on_date: '2026-11-10', mark_id: 'A' },
      { amount_ngwee: '400000', on_date: '2026-12-02', mark_id: 'B' },
    ];
    assert.deepEqual(oldestUnpaid(allocations, 0n),
      { outstanding: 2000000n, oldest_unpaid: { on_date: '2026-11-10', due_by: '2026-12-18', mark_id: 'A', amount: '16000.00' } });
    assert.deepEqual(oldestUnpaid(allocations, 1700000n),
      { outstanding: 300000n, oldest_unpaid: { on_date: '2026-12-02', due_by: '2027-01-18', mark_id: 'B', amount: '3000.00' } });
    assert.deepEqual(oldestUnpaid(allocations, 2000000n), { outstanding: 0n, oldest_unpaid: null });
  });
});
