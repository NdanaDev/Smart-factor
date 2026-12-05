import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RulesError, applyRate, toKwacha, toNgwee } from '../src/money.js';

test('converts kwacha strings to ngwee and back', () => {
  assert.equal(toNgwee('116000.00'), 11600000n);
  assert.equal(toNgwee('0.05'), 5n);
  assert.equal(toNgwee('-12.30'), -1230n);
  assert.equal(toKwacha(11600000n), '116000.00');
  assert.equal(toKwacha(5n), '0.05');
  assert.equal(toKwacha(-1230n), '-12.30');
});

test('rejects amounts that are not decimal strings with 2 places', () => {
  for (const bad of [116000, '116000', '116000.0', '116000.000', '1,000.00', 'abc', null, undefined]) {
    assert.throws(() => toNgwee(bad), { name: 'RulesError', code: 'INVALID_AMOUNT' }, String(bad));
  }
  assert.throws(() => toKwacha(100), { code: 'INVALID_AMOUNT' });
});

test('applies rates exactly', () => {
  assert.equal(applyRate(toNgwee('100000.00'), '0.80'), toNgwee('80000.00'));
  assert.equal(applyRate(toNgwee('80000.00'), '0.025'), toNgwee('2000.00'));
  assert.equal(applyRate(toNgwee('100.00'), '1'), toNgwee('100.00'));
  assert.equal(applyRate(toNgwee('100.00'), '0'), 0n);
});

test('rounds exact halves up to the nearest ngwee', () => {
  // 0.01 × 0.5 = 0.005 → 0.01
  assert.equal(applyRate(1n, '0.5'), 1n);
  // 0.03 × 0.5 = 0.015 → 0.02
  assert.equal(applyRate(3n, '0.5'), 2n);
  // 0.01 × 0.4 = 0.004 → 0.00
  assert.equal(applyRate(1n, '0.4'), 0n);
  // negative halves round away from zero
  assert.equal(applyRate(-1n, '0.5'), -1n);
});

test('rejects rates outside 0..1 or in the wrong format', () => {
  for (const bad of ['1.01', '-0.1', '80%', 0.8, '0.1234567', '']) {
    assert.throws(() => applyRate(100n, bad), RulesError, String(bad));
  }
});
