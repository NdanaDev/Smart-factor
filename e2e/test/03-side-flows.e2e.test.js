// The minimum test set from docs/flows.md ("Testing"), beyond the demo story and
// the two showcase flows: rejected invoices, buyer identity, disputes, risk flags,
// compliance, a wallet change before settlement, a repeated payment notification,
// and SIMULATION labels. Over HTTP only.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mode, skipExternal as skip, startStack } from '../src/stack.js';
import { client, day } from '../src/client.js';

describe('side flows', { skip }, () => {
  let stack, c, as;

  before(async () => {
    stack = await startStack();
    c = client(stack);
    as = {
      kafue: await c.signUp('supplier', 'kafue', '1000000001'),
      ndola: (await c.signUp('supplier', 'ndola', '1000000003')).token,
      lusaka: (await c.signUp('buyer', 'lusaka', '1000000002')).token,
      kitwe: (await c.signUp('buyer', 'kitwe', '1000000004')).token,
      zra: await c.admin('zra.admin@smart-factor.test'),
    };
  });
  after(async () => { await stack?.close(); });

  const submit = (token, mark_id, gross_amount, buyer_tpin = '1000000002') =>
    c.call('POST', '/invoices', { token, body: { mark_id, buyer_tpin, gross_amount } });

  describe('invoices that must not go through', () => {
    test('unknown Mark ID: rejected', async () => {
      const res = await submit(as.kafue.token, 'ZRA-MK-999999', '1000.00');
      assert.deepEqual([res.status, res.body.error.code], [404, 'INVOICE_NOT_FOUND']);
    });

    test('failed ZRA signature: rejected', async () => {
      const res = await submit(as.kafue.token, 'ZRA-MK-000129', '1000.00');
      assert.deepEqual([res.status, res.body.error.code], [422, 'SIGNATURE_INVALID']);
    });

    test('amount or buyer that differ from ZRA: rejected; the corrected invoice then goes through', async () => {
      const amount = await submit(as.kafue.token, 'ZRA-MK-000123', '120000.00');
      assert.deepEqual([amount.status, amount.body.error.code], [422, 'MISMATCH']);
      const buyer = await submit(as.kafue.token, 'ZRA-MK-000123', '116000.00', '1000000004');
      assert.deepEqual([buyer.status, buyer.body.error.code], [422, 'MISMATCH']);
      assert.equal((await submit(as.kafue.token, 'ZRA-MK-000123', '116000.00')).status, 201);
    });

    test('duplicate: the same invoice twice is blocked', async () => {
      const res = await submit(as.kafue.token, 'ZRA-MK-000123', '116000.00');
      assert.deepEqual([res.status, res.body.error.code], [409, 'DUPLICATE_MARK_ID']);
    });
  });

  describe('the buyer', () => {
    test('only the buyer named on the invoice can confirm it (buyer identity)', async () => {
      const res = await c.call('POST', '/invoices/ZRA-MK-000123/decision', { token: as.kitwe, body: { decision: 'confirmed', delivery_confirmed: true } });
      assert.equal(res.status, 403);
      assert.equal((await c.ok('GET', '/invoices', 200, { token: as.kitwe })).items.length, 0);   // nor see it
    });

    test('a dispute needs a reason, and blocks financing', async () => {
      assert.equal((await submit(as.kafue.token, 'ZRA-MK-000125', '50000.00')).status, 201);
      const bare = await c.call('POST', '/invoices/ZRA-MK-000125/decision', { token: as.lusaka, body: { decision: 'disputed' } });
      assert.deepEqual([bare.status, bare.body.error.code], [400, 'REASON_REQUIRED']);
      await c.ok('POST', '/invoices/ZRA-MK-000125/decision', 200, { token: as.lusaka, body: { decision: 'disputed', reason: 'Goods arrived damaged' } });
      const q = await c.call('POST', '/financing/quote', { token: as.kafue.token, body: { mark_id: 'ZRA-MK-000125' } });
      assert.equal(q.status, 422);
    });
  });

  describe('risk and compliance', () => {
    test('an unusually large invoice is verified, and flagged for the ZRA-Admin (not rejected)', async () => {
      const res = await submit(as.kafue.token, 'ZRA-MK-000127', '1044000.00');
      assert.deepEqual([res.status, res.body.status], [201, 'verified']);
      const flags = await c.ok('GET', '/flags?rule_code=UNUSUAL_VALUE', 200, { token: as.zra });
      assert.deepEqual(flags.items.map((f) => [f.mark_id, f.status]), [['ZRA-MK-000127', 'open']]);
    });

    test('a rejected TPIN blocks new financing, and is restored', async () => {
      const list = await c.ok('GET', '/admin/zra/businesses?limit=50', 200, { token: as.zra });
      const kafue = list.items.find((b) => b.tpin === '1000000001');
      await c.ok('PATCH', `/admin/zra/businesses/${kafue.id}`, 200, { token: as.zra, body: { tpin_status: 'rejected', reason: 'e2e: TPIN under question' } });
      const q = await c.call('POST', '/financing/quote', { token: as.kafue.token, body: { mark_id: 'ZRA-MK-000123' } });
      await c.ok('PATCH', `/admin/zra/businesses/${kafue.id}`, 200, { token: as.zra, body: { tpin_status: 'verified', reason: 'e2e: confirmed' } });
      assert.deepEqual([q.status, q.body.error.code], [422, 'TPIN_REJECTED']);
    });

    test('the lender declines when the buyer is not tax compliant (ZRA-MK-000128)', async () => {
      const kabwe = (await c.signUp('buyer', 'kabwe', '1000000009')).token;
      await c.committedInvoice(as.ndola, kabwe, 'ZRA-MK-000128', '1000000009', '46400.00', day(60));
      const f = await c.ok('POST', '/financing', 201, { token: as.ndola, body: { mark_id: 'ZRA-MK-000128', accept: true, consent: true } });
      assert.deepEqual([f.state, f.decision.reason], ['declined', 'Buyer is not tax compliant']);
    });
  });

  describe('money', () => {
    let financingId, paymentRef;

    test('a payout wallet changed just before settlement: the supplier payout is held', async () => {
      // Due within the hold window (PAYOUT_HOLD_DAYS, default 14).
      await c.committedInvoice(as.ndola, as.kitwe, 'ZRA-MK-000124', '1000000004', '29000.00', day(Math.min(10, stack.settings.payoutHoldDays)));
      financingId = (await c.ok('POST', '/financing', 201, { token: as.ndola, body: { mark_id: 'ZRA-MK-000124', accept: true, consent: true } })).financing_id;
      await c.untilState(as.ndola, financingId, 'awaiting_buyer_payment');

      const otp = (await c.ok('POST', '/wallets/payout/code', 202, { token: as.ndola })).dev_code;
      const changed = await c.ok('PUT', '/wallets/payout', 200, { token: as.ndola, body: { wallet_number: `09570${c.stamp.slice(-5)}`, otp } });
      assert.deepEqual([changed.status, changed.payout_hold], ['held', true]);

      const pay = await c.ok('POST', '/invoices/ZRA-MK-000124/payment', 202, {
        token: as.kitwe, body: { payer_wallet: 'ZM-WAL-260970000004' }, headers: { 'Idempotency-Key': `pay124-${c.stamp}` },
      });
      paymentRef = pay.reference;
      const f = await c.until(() => c.financing(as.ndola, financingId),
        (x) => x.payouts.some((p) => p.leg === 'lender_repayment' && p.state === 'completed'), 'the lender to be repaid');
      assert.equal(f.state, 'settlement_processing');   // never settled while the supplier's payout waits
      assert.deepEqual(f.payouts.find((p) => p.leg === 'supplier_residual').state, 'pending');
    });

    test('the Zamtel-Admin releases the hold: the waiting payout goes to the new wallet and the invoice settles', async () => {
      const zamtel = await c.admin('zamtel.admin@smart-factor.test');
      const holds = await c.ok('GET', '/admin/payout-holds', 200, { token: zamtel });
      const hold = holds.items.find((h) => h.supplier.tpin === '1000000003');
      assert.ok(hold, 'the held wallet is listed');
      assert.deepEqual(hold.waiting.settlement_legs.map((l) => [l.leg, l.mark_id]), [['supplier_residual', 'ZRA-MK-000124']]);
      const released = await c.ok('POST', `/admin/payout-holds/${hold.wallet_id}/release`, 200, {
        token: zamtel, body: { reason: 'Called the supplier: the new wallet is theirs' },
      });
      assert.deepEqual([released.status, released.sent.map((s) => s.mark_id)], ['active', ['ZRA-MK-000124']]);
      const f = await c.untilState(as.ndola, financingId, 'settled');
      assert.ok(f.payouts.every((p) => p.state === 'completed'));
    });

    test('a repeated payment notification from Zamtel pays nothing twice', { skip: mode === 'external' && 'needs the callback secret (in-process only)' }, async () => {
      const before = await c.financing(as.ndola, financingId);
      const body = JSON.stringify({ event: 'collection.received', provider_ref: paymentRef, mark_id: 'ZRA-MK-000124', amount: '29000.00', payer_tpin: '1000000004' });
      const signature = `sha256=${createHmac('sha256', stack.zamtelSecret).update(body).digest('hex')}`;
      const res = await fetch(`${stack.api}/callbacks/zamtel`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zamtel-Signature': signature }, body });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).duplicate, true);
      const after = await c.financing(as.ndola, financingId);
      assert.deepEqual([after.collected, after.payouts.length], [before.collected, before.payouts.length]);
    });

    test('a callback without the right signature is refused', async () => {
      const res = await fetch(`${stack.api}/callbacks/zamtel`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zamtel-Signature': 'sha256=forged' },
        body: JSON.stringify({ event: 'collection.received', provider_ref: 'ZMT-FAKE', mark_id: 'ZRA-MK-000124', amount: '29000.00' }),
      });
      assert.equal(res.status, 401);
    });
  });

  describe('simulation labels', () => {
    test('simulated money and ZRA answers say so', async () => {
      const f = await c.ok('GET', '/financing', 200, { token: as.ndola });
      assert.ok(f.items.every((x) => x.simulated === true));
      assert.equal((await c.ok('GET', '/wallets', 200, { token: as.ndola })).simulated, true);
      const vsdc = await fetch(`${stack.vsdc}/vsdc/invoices/ZRA-MK-000123`);
      assert.equal(vsdc.headers.get('x-simulation'), 'ZRA-VSDC-MOCK');
    });
  });

  describe('insights', () => {
    // FR-K-007/008/009: every figure says whether it is an estimate, every hint says why,
    // and nothing reads as a guarantee. Amounts aren't checked here (an external stack may hold other data).
    const labelled = (section, name) => assert.equal(typeof section?.estimate, 'boolean', `${name}.estimate`);
    const explained = (hints) => {
      for (const h of hints) {
        assert.equal(typeof h.estimate, 'boolean', `${h.code}.estimate`);
        assert.ok(Array.isArray(h.because) && h.because.length > 0 && h.because.every((b) => typeof b === 'string' && b), `${h.code}.because`);
      }
    };

    test("the supplier's dashboard: forecasts are estimates, records are not, every hint says why", async () => {
      const s = await c.ok('GET', '/insights', 200, { token: as.kafue.token });
      assert.deepEqual([s.role, s.simulated], ['supplier', true]);
      assert.match(s.note, /not guarantees/);
      for (const name of ['receivables', 'expected_receipts', 'cash', 'vat', 'financing']) labelled(s[name], name);
      assert.deepEqual([s.expected_receipts.estimate, s.cash.estimate, s.financing.estimate], [true, true, true]);
      assert.deepEqual([s.receivables.estimate, s.vat.estimate], [false, false]);
      explained(s.hints);
      const disputed = s.hints.find((h) => h.code === 'DISPUTED');
      assert.ok(disputed, 'the dispute on ZRA-MK-000125 shows as a hint');
      assert.equal(disputed.estimate, false);
    });

    test("the buyer's dashboard: what they committed to, with hints that say why", async () => {
      const b = await c.ok('GET', '/insights', 200, { token: as.lusaka });
      assert.deepEqual([b.role, b.simulated], ['buyer', true]);
      for (const name of ['payables', 'due']) labelled(b[name], name);
      explained(b.hints);
      assert.ok(b.hints.some((h) => h.code === 'INVOICES_TO_REVIEW'), 'ZRA-MK-000127 waits for the buyer');
    });

    test('admins have no business dashboard here', async () => {
      assert.equal((await c.call('GET', '/insights', { token: as.zra })).status, 403);
    });
  });
  test.todo('the assistant refuses to approve, pay or decide tax (not built: needs a team decision)');
});
