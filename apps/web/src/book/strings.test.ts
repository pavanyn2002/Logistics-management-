import { describe, expect, it } from 'vitest';
import { BOOK_DICT, fill } from './strings';
import { bookEn } from './strings.en';

const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

describe('booking app texts', () => {
  it('has every English text in Hindi and Kannada, with the same placeholders', () => {
    for (const lang of ['hi', 'kn'] as const) {
      const dict = BOOK_DICT[lang];
      expect(Object.keys(dict).sort()).toEqual(Object.keys(bookEn).sort());
      for (const [k, en] of Object.entries(bookEn)) {
        const text = dict[k as keyof typeof bookEn];
        expect([lang, k, text.trim().length > 0]).toEqual([lang, k, true]);
        expect([lang, k, placeholders(text)]).toEqual([lang, k, placeholders(en)]);
      }
    }
  });

  it('fills placeholders and leaves unknown ones visible', () => {
    expect(fill('Pay {amount} by {time}', { amount: '₹500', time: '10:30' })).toBe('Pay ₹500 by 10:30');
    expect(fill('Pay {amount}', {})).toBe('Pay {amount}');
    expect(fill('No values')).toBe('No values');
    expect(fill('{n} and {n}', { n: 2 })).toBe('2 and 2');
  });
});
