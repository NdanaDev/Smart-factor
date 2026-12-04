import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../../mock-services/vsdc/src/app.js';
import { createVsdcClient } from '../src/vsdc-client.js';
import { checkFromVsdc, createVerificationRecord } from '../src/verification-record.js';
import { createVerificationStore } from '../src/verification-store.js';
import { COMMITMENT, DECISIONS, EVENTS, canFollow, createBuyerDecisions, needsReason } from '../src/buyer-decisions.js';

let server;
let vsdc;

before(async () => {
  server = createServer(createApp());
  await new Promise((resolve) => server.listen(0, resolve));
  vsdc = createVsdcClient({ baseUrl: `http://localhost:${server.address().port}` });
});

after(() => server.close());

// ZRA-MK-000123: supplier 1000000001, buyer 1000000002, K116,000, issued 2026-12-02, due 2027-01-31.
const MARK = 'ZRA-MK-000123';
const BUYER = { user_id: 'buyer-user-1', business_tpin: '1000000002' };
const OTHER = { user_id: 'other-user', business_tpin: '1000000004' };
const NOW = new Date('2026-12-03T10:00:00Z');

let verifications;
let events;
let flow;

beforeEach(async () => {
  verifications = createVerificationStore();
  const result = await vsdc.getInvoice(MARK);
  verifications.add(createVerificationRecord({ markId: MARK, checks: [checkFromVsdc('invoice_lookup', result)], invoice: result.data }));
  events = [];
  flow = createBuyerDecisions({ verifications, onEvent: (e) => events.push(e) });
});

const confirm = (extra = {}) => flow.decide({ markId: MARK, account: BUYER, decision: DECISIONS.CONFIRMED, deliveryConfirmed: true, now: NOW, ...extra });

test('a new invoice is pending with no commitment', () => {
  assert.deepEqual(flow.status(MARK), { mark_id: MARK, decision: DECISIONS.PENDING, commitment: COMMITMENT.NONE, commitment_record: null });
  assert.deepEqual(flow.history(MARK), []);
});

test('the buyer confirms delivery and the decision is recorded with who and when (FR-D-004)', () => {
  const { ok, record } = confirm({ id: 'd1' });
  assert.equal(ok, true);
  assert.deepEqual({ ...record }, {
    decision_id: 'd1',
    mark_id: MARK,
    decision: DECISIONS.CONFIRMED,
    reason: null,
    delivery_confirmed: true,
    user_id: 'buyer-user-1',
    business_tpin: '1000000002',
    verification_id: verifications.verifiedRecord(MARK).verification_id,
    created_at: '2026-12-03T10:00:00.000Z',
  });
  assert.ok(Object.isFrozen(record));
  assert.equal(flow.status(MARK).decision, DECISIONS.CONFIRMED);
});

test('confirming requires the buyer to confirm delivery', () => {
  for (const deliveryConfirmed of [false, undefined, 'yes', 1]) {
    assert.equal(confirm({ deliveryConfirmed }).error.code, 'DELIVERY_NOT_CONFIRMED');
  }
  assert.equal(flow.status(MARK).decision, DECISIONS.PENDING);
});

test('dispute and clarification need a reason', () => {
  for (const decision of [DECISIONS.DISPUTED, DECISIONS.CLARIFICATION_REQUESTED]) {
    for (const reason of [undefined, '', '   ']) {
      assert.equal(flow.decide({ markId: MARK, account: BUYER, decision, reason }).error.code, 'REASON_REQUIRED');
    }
  }
  const { record } = flow.decide({ markId: MARK, account: BUYER, decision: DECISIONS.DISPUTED, reason: '  Goods damaged  ' });
  assert.equal(record.reason, 'Goods damaged');
  assert.equal(record.delivery_confirmed, false);
});

test('only the buyer on the verified invoice can decide or commit (FR-B-003)', () => {
  assert.equal(flow.decide({ markId: MARK, account: OTHER, decision: DECISIONS.CONFIRMED, deliveryConfirmed: true }).error.code, 'BUYER_TPIN_MISMATCH');
  const supplier = { user_id: 's1', business_tpin: '1000000001' };
  assert.equal(flow.decide({ markId: MARK, account: supplier, decision: DECISIONS.CONFIRMED, deliveryConfirmed: true }).error.code, 'BUYER_TPIN_MISMATCH');
  assert.equal(flow.decide({ markId: 'ZRA-MK-000124', account: BUYER, decision: DECISIONS.CONFIRMED, deliveryConfirmed: true }).error.code, 'INVOICE_NOT_VERIFIED');

  confirm();
  assert.equal(flow.commit({ markId: MARK, account: OTHER, now: NOW }).error.code, 'BUYER_TPIN_MISMATCH');
  assert.deepEqual(events.map((e) => e.event_type), [EVENTS.confirmed]);
});

test('unknown decisions are refused', () => {
  for (const decision of ['approved', DECISIONS.PENDING, undefined]) {
    assert.equal(flow.decide({ markId: MARK, account: BUYER, decision }).error.code, 'INVALID_DECISION');
  }
});

test('clarification can be followed by confirm or dispute', () => {
  flow.decide({ markId: MARK, account: BUYER, decision: DECISIONS.CLARIFICATION_REQUESTED, reason: 'Which PO is this?' });
  flow.decide({ markId: MARK, account: BUYER, decision: DECISIONS.CLARIFICATION_REQUESTED, reason: 'Still unclear' });
  assert.equal(confirm().ok, true);
  assert.deepEqual(flow.history(MARK).map((r) => r.decision),
    [DECISIONS.CLARIFICATION_REQUESTED, DECISIONS.CLARIFICATION_REQUESTED, DECISIONS.CONFIRMED]);
});

test('a dispute is final for the buyer', () => {
  flow.decide({ markId: MARK, account: BUYER, decision: DECISIONS.DISPUTED, reason: 'Never delivered' });
  assert.equal(confirm().error.code, 'DECISION_NOT_ALLOWED');
  assert.equal(flow.decide({ markId: MARK, account: BUYER, decision: DECISIONS.CLARIFICATION_REQUESTED, reason: 'x' }).error.code, 'DECISION_NOT_ALLOWED');
});

test('a confirmation can become a dispute before, but not after, the commitment', () => {
  confirm();
  assert.equal(confirm().error.code, 'DECISION_NOT_ALLOWED');
  assert.equal(flow.decide({ markId: MARK, account: BUYER, decision: DECISIONS.DISPUTED, reason: 'Found defects' }).ok, true);

  const other = createBuyerDecisions({ verifications });
  other.decide({ markId: MARK, account: BUYER, decision: DECISIONS.CONFIRMED, deliveryConfirmed: true, now: NOW });
  other.commit({ markId: MARK, account: BUYER, now: NOW });
  assert.equal(other.decide({ markId: MARK, account: BUYER, decision: DECISIONS.DISPUTED, reason: 'Too late' }).error.code, 'ALREADY_COMMITTED');
});

test('the buyer commits to pay the ZRA total by the invoice due date (FR-D-005)', () => {
  const decision = confirm({ id: 'd1' }).record;
  const { ok, record } = flow.commit({ markId: MARK, account: BUYER, now: NOW, id: 'c1' });
  assert.equal(ok, true);
  assert.deepEqual({ ...record }, {
    commitment_id: 'c1',
    mark_id: MARK,
    status: COMMITMENT.COMMITTED,
    amount: '116000.00',
    due_date: '2027-01-31',
    terms: null,
    user_id: 'buyer-user-1',
    business_tpin: '1000000002',
    decision_id: decision.decision_id,
    verification_id: decision.verification_id,
    signed: false,
    created_at: '2026-12-03T10:00:00.000Z',
  });
  assert.equal(flow.status(MARK).commitment, COMMITMENT.COMMITTED);
  assert.equal(flow.history(MARK).at(-1), record);
});

test('the buyer can agree a different due date and terms', () => {
  confirm();
  const { record } = flow.commit({ markId: MARK, account: BUYER, dueDate: '2027-02-15', terms: ' 45 days ', now: NOW });
  assert.equal(record.due_date, '2027-02-15');
  assert.equal(record.terms, '45 days');
});

test('due dates in the past, before the invoice or not real dates are refused', () => {
  confirm();
  for (const dueDate of ['2026-12-02', '2026-11-30', '2027-02-30', '31/01/2027', '2027-1-31', 20270131]) {
    assert.equal(flow.commit({ markId: MARK, account: BUYER, dueDate, now: NOW }).error.code, 'INVALID_DUE_DATE', String(dueDate));
  }
  assert.equal(flow.commit({ markId: MARK, account: BUYER, dueDate: '2026-12-03', now: NOW }).ok, true);
});

test('committing needs a confirmation first and only happens once (NFR-A-010)', () => {
  assert.equal(flow.commit({ markId: MARK, account: BUYER, now: NOW }).error.code, 'NOT_CONFIRMED');
  flow.decide({ markId: MARK, account: BUYER, decision: DECISIONS.CLARIFICATION_REQUESTED, reason: 'PO?' });
  assert.equal(flow.commit({ markId: MARK, account: BUYER, now: NOW }).error.code, 'NOT_CONFIRMED');

  confirm();
  assert.equal(flow.commit({ markId: MARK, account: BUYER, now: NOW }).ok, true);
  assert.equal(flow.commit({ markId: MARK, account: BUYER, now: NOW }).error.code, 'ALREADY_COMMITTED');
  assert.equal(events.filter((e) => e.event_type === EVENTS.COMMITTED).length, 1);
});

test('canFinance opens only after verification, confirmation and commitment (FR-D-007)', () => {
  assert.deepEqual(flow.canFinance('ZRA-MK-000124'), { allowed: false, reason: 'INVOICE_NOT_VERIFIED' });
  assert.deepEqual(flow.canFinance(MARK), { allowed: false, reason: 'NOT_CONFIRMED' });
  confirm();
  assert.deepEqual(flow.canFinance(MARK), { allowed: false, reason: 'NOT_COMMITTED' });
  flow.commit({ markId: MARK, account: BUYER, now: NOW });
  assert.deepEqual(flow.canFinance(MARK), { allowed: true, reason: null });
  assert.deepEqual(flow.canFinance(' zra-mk-000123 '), { allowed: true, reason: null });
});

test('a dispute after confirmation closes financing again', () => {
  confirm();
  flow.decide({ markId: MARK, account: BUYER, decision: DECISIONS.DISPUTED, reason: 'Wrong quantity' });
  assert.deepEqual(flow.canFinance(MARK), { allowed: false, reason: 'NOT_CONFIRMED' });
  assert.equal(flow.commit({ markId: MARK, account: BUYER, now: NOW }).error.code, 'NOT_CONFIRMED');
});

test('each recorded action emits one event for the audit log and notifications', () => {
  flow.decide({ markId: MARK, account: BUYER, decision: DECISIONS.CLARIFICATION_REQUESTED, reason: 'PO?', now: NOW });
  const { record } = confirm();
  flow.commit({ markId: MARK, account: BUYER, now: NOW });
  confirm(); // refused: no event

  assert.deepEqual(events.map((e) => e.event_type), ['buyer_clarification_requested', 'buyer_confirmed', 'buyer_committed']);
  assert.deepEqual(events[1], { event_type: 'buyer_confirmed', mark_id: MARK, actor: 'buyer-user-1', payload: record, created_at: '2026-12-03T10:00:00.000Z' });
});

test('a failing event listener does not undo the decision', () => {
  const noisy = createBuyerDecisions({ verifications, onEvent: () => { throw new Error('audit log down'); } });
  assert.equal(noisy.decide({ markId: MARK, account: BUYER, decision: DECISIONS.CONFIRMED, deliveryConfirmed: true }).ok, true);
  assert.equal(noisy.status(MARK).decision, DECISIONS.CONFIRMED);
});

test('canFollow and needsReason expose the same rules for other stores', () => {
  assert.equal(canFollow(DECISIONS.PENDING, DECISIONS.CONFIRMED), true);
  assert.equal(canFollow(DECISIONS.CLARIFICATION_REQUESTED, DECISIONS.DISPUTED), true);
  assert.equal(canFollow(DECISIONS.CONFIRMED, DECISIONS.DISPUTED), true);
  assert.equal(canFollow(DECISIONS.CONFIRMED, DECISIONS.CLARIFICATION_REQUESTED), false);
  assert.equal(canFollow(DECISIONS.DISPUTED, DECISIONS.CONFIRMED), false);
  assert.equal(canFollow('nonsense', DECISIONS.CONFIRMED), false);
  assert.equal(needsReason(DECISIONS.DISPUTED), true);
  assert.equal(needsReason(DECISIONS.CLARIFICATION_REQUESTED), true);
  assert.equal(needsReason(DECISIONS.CONFIRMED), false);
});
