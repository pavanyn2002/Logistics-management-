import { describe, expect, it } from 'vitest';
import { fromInput, kindOf, textMax, toInput } from './settingsInput';

describe('settings editor fields', () => {
  it('picks the input by the stored value and the setting', () => {
    expect(kindOf('bookingRules', 'restrictedWords', [])).toBe('words');
    expect(kindOf('alerts', 'documentExpiryDays', [30, 15])).toBe('list');
    expect(kindOf('gst', 'forwardRateBps', 500)).toBe('percent');
    expect(kindOf('cash', 'dailyCapPaise', 100)).toBe('rupees');
    expect(kindOf('gig', 'payoutDays', 7)).toBe('number');
    expect(kindOf('gig', 'supportName', '')).toBe('text');
    expect(kindOf('notifications', 'milestones', true)).toBe('bool');
  });

  it('saves a list of words, empty included, keeping words with spaces whole', () => {
    expect(toInput('words', [])).toBe('');
    expect(fromInput('words', '')).toEqual({ value: [] });
    expect(fromInput('words', ' nitric  acid, explosives ,, explosives')).toEqual({ value: ['nitric acid', 'explosives'] });
    expect(toInput('words', ['nitric acid', 'explosives'])).toBe('nitric acid, explosives');
  });

  it('saves a list of whole numbers, and an empty one', () => {
    expect(fromInput('list', '30, 15 7')).toEqual({ value: [30, 15, 7] });
    expect(fromInput('list', '')).toEqual({ value: [] });
    expect(fromInput('list', '30, abc')).toHaveProperty('error');
    expect(fromInput('list', '1.5')).toHaveProperty('error');
  });

  it('takes only whole numbers for counts and days', () => {
    expect(fromInput('number', '7')).toEqual({ value: 7 });
    expect(fromInput('number', '6.5')).toHaveProperty('error');
    expect(fromInput('number', '-1')).toHaveProperty('error');
    expect(fromInput('number', '')).toHaveProperty('error');
  });

  it('converts percentages and rupees', () => {
    expect(fromInput('percent', '5')).toEqual({ value: 500 });
    expect(toInput('percent', 1800)).toBe('18');
    expect(fromInput('rupees', '350')).toEqual({ value: 35000 });
    expect(fromInput('rupees', 'abc')).toHaveProperty('error');
    expect(fromInput('bool', true)).toEqual({ value: true });
    expect(fromInput('text', '  Care desk ')).toEqual({ value: 'Care desk' });
  });

  it('lets the longer gig texts run to 500 characters', () => {
    expect(textMax('gig', 'disputeCommittee')).toBe(500);
    expect(textMax('gig', 'boardContact')).toBe(500);
    expect(textMax('company', 'address')).toBe(300);
  });
});
