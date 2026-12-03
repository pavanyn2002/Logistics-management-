import { describe, expect, it } from 'vitest';
import { DICT, LANGS, isLang } from './i18n';
import { en } from './i18n/en';
import { fmtAgo } from './format';

/** Every screen text in every language (task L20): a missing or extra key, or a lost `{placeholder}`, fails here. */
describe('screen translations', () => {
  const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

  it('have exactly the English keys, each filled in', () => {
    for (const lang of LANGS) {
      expect([lang, Object.keys(DICT[lang]).sort()]).toEqual([lang, Object.keys(en).sort()]);
      for (const [key, text] of Object.entries(DICT[lang])) expect([lang, key, text.trim().length > 0]).toEqual([lang, key, true]);
    }
  });

  it('keep the placeholders and numbers of the English text', () => {
    for (const lang of LANGS) {
      for (const [key, text] of Object.entries(DICT[lang]) as Array<[keyof typeof en, string]>) {
        expect([lang, key, placeholders(text)]).toEqual([lang, key, placeholders(en[key])]);
        // A digit in the English (12-digit e-way bill, 112, 6-digit code, 10 photos) must survive translation.
        for (const n of en[key].match(/\d+/g) ?? []) expect([lang, key, text.includes(n)]).toEqual([lang, key, true]);
      }
    }
  });

  it('are translated, not English copied over', () => {
    for (const lang of LANGS.filter((l) => l !== 'en')) {
      const same = Object.entries(DICT[lang]).filter(([k, v]) => v === en[k as keyof typeof en] && !/^[A-Z0-9 /]+$/.test(v));
      expect([lang, same.map(([k]) => k)]).toEqual([lang, []]);
    }
  });

  it('match the languages of the API', () => {
    expect(LANGS).toEqual(['en', 'hi', 'kn']);
    expect(['en', 'hi', 'kn'].every(isLang)).toBe(true);
    for (const v of ['ta', 'EN', '', null, undefined]) expect(isLang(v)).toBe(false);
  });

  it('say how long ago in the screen language', () => {
    const now = Date.parse('2026-12-04T10:00:00Z');
    expect(fmtAgo('2026-12-04T09:55:00Z', now)).toBe('5 min ago');
    for (const lang of ['hi', 'kn']) {
      const text = fmtAgo('2026-12-04T09:55:00Z', now, lang);
      expect([lang, text.includes('5'), text.includes('min ago')]).toEqual([lang, true, false]);
      expect(fmtAgo('2026-12-01T09:55:00Z', now, lang)).not.toMatch(/Dec/);
    }
  });
});
