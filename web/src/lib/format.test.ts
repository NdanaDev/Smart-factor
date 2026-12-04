import { describe, expect, it } from 'vitest';
import { day, humanize, kwacha, ruleLabel, short, toneOf } from './format';
import { queryString } from './api';

describe('kwacha', () => {
  it('groups thousands and keeps two decimals', () => {
    expect(kwacha('116000.00')).toBe('K116,000.00');
    expect(kwacha('58000')).toBe('K58,000.00');
    expect(kwacha('0.5')).toBe('K0.50');
    expect(kwacha('1234567.89')).toBe('K1,234,567.89');
  });

  it('shows a credit as negative', () => {
    expect(kwacha('-11600.00')).toBe('−K11,600.00');
  });

  it('shows a dash for nothing and leaves odd values alone', () => {
    expect(kwacha(null)).toBe('—');
    expect(kwacha('')).toBe('—');
    expect(kwacha('n/a')).toBe('n/a');
  });
});

describe('day', () => {
  it('never shifts a date-only value', () => {
    expect(day('2026-12-04')).toBe('4 Dec 2026');
    expect(day('2027-01-18')).toBe('18 Jan 2027');
  });
});

describe('labels', () => {
  it('humanizes states and names rules', () => {
    expect(humanize('pending_lender_decision')).toBe('Pending lender decision');
    expect(ruleLabel('CREDIT_NOTE_AFTER_ADVANCE')).toBe('Credit note after financing');
    expect(ruleLabel('NEW_RULE')).toBe('New rule');
  });

  it('gives each state a tone', () => {
    expect(toneOf('settled')).toBe('ok');
    expect(toneOf('on_hold')).toBe('hold');
    expect(toneOf('declined')).toBe('bad');
    expect(toneOf('something_new')).toBe('grey');
  });

  it('shortens hashes', () => {
    expect(short('e912ab34cd56ef785f0a')).toBe('e912ab…5f0a');
    expect(short('abc')).toBe('abc');
  });
});

describe('queryString', () => {
  it('drops empty values', () => {
    expect(queryString({ status: 'open', rule_code: '', limit: 20, cursor: null })).toBe('?status=open&limit=20');
    expect(queryString({})).toBe('');
  });
});
