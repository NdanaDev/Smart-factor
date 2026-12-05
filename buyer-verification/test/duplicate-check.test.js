import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OUTCOMES, createVerificationRecord } from '../src/verification-record.js';
import { createVerificationStore } from '../src/verification-store.js';
import { DUPLICATE_CHECK, checkDuplicate } from '../src/duplicate-check.js';
import { normalizeMarkId } from '../src/mark-id.js';

const attempt = (markId, passed, id) => createVerificationRecord({
  markId,
  checks: [{ name: 'invoice_lookup', passed, code: passed === false ? 'INVOICE_NOT_FOUND' : passed === null ? 'TIMEOUT' : null }],
  now: new Date('2026-12-03T09:00:00Z'),
  id,
});

test('a new Mark ID passes', () => {
  const check = checkDuplicate('ZRA-MK-000123', createVerificationStore());
  assert.deepEqual(check, { name: DUPLICATE_CHECK, passed: true, code: null, message: null, source: null });
});

test('a Mark ID with a verified record is rejected as a duplicate', () => {
  const store = createVerificationStore();
  store.add(attempt('ZRA-MK-000123', true, 'first'));

  const check = checkDuplicate('ZRA-MK-000123', store);
  assert.equal(check.passed, false);
  assert.equal(check.code, 'DUPLICATE_MARK_ID');
  assert.deepEqual(check.source, { registry: 'smart-factor', verification_id: 'first', verified_at: '2026-12-03T09:00:00.000Z' });
});

test('the message does not reveal who registered the invoice', () => {
  const store = createVerificationStore();
  store.add(createVerificationRecord({
    markId: 'ZRA-MK-000123',
    checks: [{ name: 'invoice_lookup', passed: true }],
    invoice: { mark_id: 'ZRA-MK-000123', supplier_name: 'Kafue Demo Supplies Ltd', supplier_tpin: '1000000001' },
    actor: 'user-7',
  }));
  const { message } = checkDuplicate('ZRA-MK-000123', store);
  assert.doesNotMatch(message, /Kafue|1000000001|user-7/);
});

test('pending and rejected attempts do not block a retry', () => {
  const store = createVerificationStore();
  store.add(attempt('ZRA-MK-000123', null, 'outage'));
  store.add(attempt('ZRA-MK-000123', false, 'not-found'));
  assert.equal(checkDuplicate('ZRA-MK-000123', store).passed, true);
});

test('case and spaces do not get around the check', () => {
  const store = createVerificationStore();
  store.add(attempt('ZRA-MK-000123', true, 'first'));
  for (const variant of ['zra-mk-000123', '  ZRA-MK-000123 ', 'Zra-Mk-000123\t']) {
    assert.equal(checkDuplicate(variant, store).passed, false, variant);
  }
  assert.equal(checkDuplicate('ZRA-MK-000124', store).passed, true);
});

test('records and history use the normalised Mark ID', () => {
  const store = createVerificationStore();
  store.add(attempt(' zra-mk-000123', null, 'a'));
  store.add(attempt('ZRA-MK-000123', true, 'b'));
  assert.equal(store.latest('ZRA-MK-000123').mark_id, 'ZRA-MK-000123');
  assert.deepEqual(store.history('zra-mk-000123').map((r) => r.verification_id), ['a', 'b']);
  assert.equal(normalizeMarkId(null), null);
});

test('the store refuses a second verified record for the same Mark ID (race guard)', () => {
  const store = createVerificationStore();
  // Both submissions passed checkDuplicate before either finished the VSDC lookup.
  const first = attempt('ZRA-MK-000123', true, 'first');
  const second = attempt('zra-mk-000123', true, 'second');
  store.add(first);
  assert.throws(() => store.add(second), (err) => err.code === 'DUPLICATE_MARK_ID');
  assert.deepEqual(store.history('ZRA-MK-000123').map((r) => r.verification_id), ['first']);

  // The caller records the loser as a duplicate rejection instead.
  const loser = store.add(createVerificationRecord({
    markId: 'ZRA-MK-000123', checks: [checkDuplicate('ZRA-MK-000123', store)], id: 'second-rejected',
  }));
  assert.equal(loser.outcome, OUTCOMES.VERIFICATION_FAILED);
  assert.equal(loser.reason_code, 'DUPLICATE_MARK_ID');
  assert.equal(store.verifiedRecord('ZRA-MK-000123').verification_id, 'first');
});

test('a duplicate rejection is itself kept in the history', () => {
  const store = createVerificationStore();
  store.add(attempt('ZRA-MK-000123', true, 'first'));
  store.add(createVerificationRecord({
    markId: 'ZRA-MK-000123', checks: [checkDuplicate('ZRA-MK-000123', store)], id: 'dup',
  }));
  assert.deepEqual(store.history('ZRA-MK-000123').map((r) => [r.verification_id, r.outcome]),
    [['first', OUTCOMES.VERIFIED], ['dup', OUTCOMES.VERIFICATION_FAILED]]);
  assert.equal(store.latest('ZRA-MK-000123').verification_id, 'dup');
  assert.equal(store.verifiedRecord('ZRA-MK-000123').verification_id, 'first');
});
