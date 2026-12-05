import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TRANSITIONS, canTransition, transition } from '../src/lib/transitions.js';
import { ApiError } from '../src/middleware/errors.js';

// A stand-in pg client: answers the SELECTs from `state` and records every query.
function fakeClient({ state, heldFrom = null }) {
  const queries = [];
  return {
    queries,
    async query(text, params) {
      queries.push({ text: text.replace(/\s+/g, ' ').trim(), params });
      if (text.includes('FOR UPDATE')) return state === undefined ? { rowCount: 0, rows: [] } : { rowCount: 1, rows: [{ state }] };
      if (text.includes("to_state = 'on_hold'")) return { rowCount: heldFrom ? 1 : 0, rows: heldFrom ? [{ from_state: heldFrom }] : [] };
      return { rowCount: 1, rows: [] };
    },
  };
}

function fakeAudit() {
  const events = [];
  return { events, write: async (_client, event) => { events.push(event); } };
}

const user = { userId: 'user-1', kind: 'user' };

describe('allowed transitions (financing-design section 5)', () => {
  test('invoice: the main path is allowed', () => {
    for (const [from, to] of [['submitted', 'verified'], ['verified', 'buyer_confirmed'], ['buyer_confirmed', 'financed'], ['financed', 'settled']]) {
      assert.ok(canTransition('invoice', from, to), `${from} -> ${to}`);
    }
  });

  test('invoice: no skipping steps and no way back from a final state', () => {
    assert.equal(canTransition('invoice', 'submitted', 'financed'), false);
    assert.equal(canTransition('invoice', 'verified', 'financed'), false);
    assert.equal(canTransition('invoice', 'disputed', 'buyer_confirmed'), false);
    assert.equal(canTransition('invoice', 'settled', 'financed'), false);
    assert.equal(canTransition('invoice', 'verification_failed', 'verified'), false);
  });

  test('financing: the main path is allowed', () => {
    const path = ['requested', 'pending_lender_decision', 'approved', 'advance_disbursed', 'awaiting_buyer_payment', 'payment_received', 'settlement_processing', 'settled'];
    for (let i = 0; i < path.length - 1; i++) assert.ok(canTransition('financing', path[i], path[i + 1]), `${path[i]} -> ${path[i + 1]}`);
  });

  test('financing: the lender can approve, decline or refer; referred resolves later', () => {
    for (const to of ['approved', 'declined', 'referred', 'failed']) assert.ok(canTransition('financing', 'pending_lender_decision', to));
    assert.ok(canTransition('financing', 'referred', 'approved'));
    assert.ok(canTransition('financing', 'referred', 'declined'));
  });

  test('financing: declined, failed and settled are final', () => {
    for (const final of ['declined', 'failed', 'settled']) {
      assert.deepEqual(TRANSITIONS.financing[final] ?? [], [], `${final} should have no exits`);
    }
  });

  test('financing: money is never disbursed without approval', () => {
    assert.equal(canTransition('financing', 'pending_lender_decision', 'advance_disbursed'), false);
    assert.equal(canTransition('financing', 'referred', 'advance_disbursed'), false);
  });

  test('settlement leg: pending -> completed or failed; a failed leg can be retried', () => {
    assert.ok(canTransition('settlement_leg', 'pending', 'completed'));
    assert.ok(canTransition('settlement_leg', 'pending', 'failed'));
    assert.ok(canTransition('settlement_leg', 'failed', 'pending'));
    assert.equal(canTransition('settlement_leg', 'completed', 'pending'), false);
  });

  test('an unknown entity is a programming error', () => {
    assert.throws(() => canTransition('wallet', 'a', 'b'), /unknown entity/);
  });
});

describe('transition()', () => {
  test('locks the row, updates it, records the change and audits it, in that order', async () => {
    const client = fakeClient({ state: 'verified' });
    const audit = fakeAudit();
    const result = await transition(client, audit, {
      entity: 'invoice', id: 'inv-1', to: 'buyer_confirmed', actor: user, auditEvent: 'buyer_confirmed', markId: 'ZRA-MK-000123', requestId: 'req-1',
    });

    assert.deepEqual(result, { from: 'verified', to: 'buyer_confirmed' });
    assert.match(client.queries[0].text, /^SELECT status AS state FROM invoices WHERE id = \$1 FOR UPDATE$/);
    assert.match(client.queries[1].text, /^UPDATE invoices SET status = \$2 WHERE id = \$1$/);
    assert.deepEqual(client.queries[1].params, ['inv-1', 'buyer_confirmed']);
    assert.match(client.queries[2].text, /^INSERT INTO status_transitions/);
    assert.deepEqual(client.queries[2].params, ['invoice', 'inv-1', 'verified', 'buyer_confirmed', 'user-1', 'user', null]);
    assert.deepEqual(audit.events, [{
      event_type: 'buyer_confirmed', mark_id: 'ZRA-MK-000123', actor: 'user-1',
      payload: { entity: 'invoice', id: 'inv-1', from: 'verified', to: 'buyer_confirmed', reason: null },
      request_id: 'req-1',
    }]);
  });

  test('uses the right table and column for financing and legs', async () => {
    const financing = fakeClient({ state: 'requested' });
    await transition(financing, fakeAudit(), { entity: 'financing', id: 'f1', to: 'pending_lender_decision', actor: { kind: 'system' }, auditEvent: 'financing_requested' });
    assert.match(financing.queries[0].text, /FROM financing_requests/);
    assert.match(financing.queries[1].text, /UPDATE financing_requests SET state/);

    const leg = fakeClient({ state: 'pending' });
    await transition(leg, fakeAudit(), { entity: 'settlement_leg', id: 'l1', to: 'completed', actor: { kind: 'system' }, auditEvent: 'settled' });
    assert.match(leg.queries[1].text, /UPDATE settlement_legs SET state/);
  });

  test('a system actor is audited as "system"', async () => {
    const audit = fakeAudit();
    await transition(fakeClient({ state: 'awaiting_buyer_payment' }), audit, { entity: 'financing', id: 'f1', to: 'overdue', actor: { kind: 'system' }, auditEvent: 'financing_overdue' });
    assert.equal(audit.events[0].actor, 'system');
  });

  test('a move that is not allowed: 409 INVALID_TRANSITION and nothing is written', async () => {
    const client = fakeClient({ state: 'disputed' });
    const audit = fakeAudit();
    await assert.rejects(
      transition(client, audit, { entity: 'invoice', id: 'inv-1', to: 'financed', actor: user, auditEvent: 'x' }),
      (err) => err instanceof ApiError && err.status === 409 && err.code === 'INVALID_TRANSITION',
    );
    assert.equal(client.queries.length, 1, 'only the locking SELECT ran');
    assert.equal(audit.events.length, 0);
  });

  test('a missing row: 404', async () => {
    await assert.rejects(
      transition(fakeClient({ state: undefined }), fakeAudit(), { entity: 'invoice', id: 'nope', to: 'verified', actor: user, auditEvent: 'x' }),
      (err) => err instanceof ApiError && err.status === 404,
    );
  });

  test('leaving on_hold must return to the state it was held from', async () => {
    const audit = fakeAudit();
    await assert.rejects(
      transition(fakeClient({ state: 'on_hold', heldFrom: 'awaiting_buyer_payment' }), audit, { entity: 'financing', id: 'f1', to: 'settlement_processing', actor: user, auditEvent: 'x' }),
      (err) => err.code === 'INVALID_TRANSITION',
    );
    const ok = await transition(fakeClient({ state: 'on_hold', heldFrom: 'awaiting_buyer_payment' }), audit, { entity: 'financing', id: 'f1', to: 'awaiting_buyer_payment', actor: user, auditEvent: 'hold_released' });
    assert.deepEqual(ok, { from: 'on_hold', to: 'awaiting_buyer_payment' });
  });

  test('programming mistakes fail loudly', async () => {
    const client = fakeClient({ state: 'verified' });
    await assert.rejects(transition(client, fakeAudit(), { entity: 'wallet', id: 'w', to: 'x', actor: user, auditEvent: 'x' }), /unknown entity/);
    await assert.rejects(transition(client, fakeAudit(), { entity: 'invoice', id: 'i', to: 'buyer_confirmed', actor: user }), /auditEvent is required/);
    await assert.rejects(transition(client, fakeAudit(), { entity: 'invoice', id: 'i', to: 'buyer_confirmed', actor: { userId: 'u' }, auditEvent: 'x' }), /actor.kind/);
  });
});

describe('transition() with fields', () => {
  test('sets the extra columns in the same UPDATE as the state', async () => {
    const client = fakeClient({ state: 'submitted' });
    await transition(client, fakeAudit(), {
      entity: 'invoice', id: 'inv-1', to: 'verification_failed', actor: user, auditEvent: 'invoice_rejected',
      fields: { rejection_code: 'DETAILS_MISMATCH' },
    });
    assert.match(client.queries[1].text, /^UPDATE invoices SET status = \$2, rejection_code = \$3 WHERE id = \$1$/);
    assert.deepEqual(client.queries[1].params, ['inv-1', 'verification_failed', 'DETAILS_MISMATCH']);
  });

  test('refuses a field name that is not a plain column, or the state column itself', async () => {
    for (const bad of ['status', 'x; DROP TABLE invoices', 'Rejection_Code']) {
      await assert.rejects(transition(fakeClient({ state: 'submitted' }), fakeAudit(), {
        entity: 'invoice', id: 'inv-1', to: 'verified', actor: user, auditEvent: 'invoice_verified', fields: { [bad]: 1 },
      }), /bad field/);
    }
  });
});
