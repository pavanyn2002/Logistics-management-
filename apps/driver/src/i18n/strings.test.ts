import { LANGUAGES, STRINGS, pickLanguage, translate } from './strings';

describe('driver app strings', () => {
  it('has every phrase in every language, with the same placeholders', () => {
    const keys = Object.keys(STRINGS.en).sort();
    for (const lang of LANGUAGES) {
      expect(Object.keys(STRINGS[lang]).sort()).toEqual(keys);
      for (const key of keys as (keyof typeof STRINGS.en)[]) {
        const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
        expect([lang, key, holes(STRINGS[lang][key])]).toEqual([lang, key, holes(STRINGS.en[key])]);
      }
    }
  });

  it('writes Hindi in Devanagari and Kannada in Kannada script', () => {
    expect(STRINGS.hi['offer.accept']).toMatch(/[ऀ-ॿ]/);
    expect(STRINGS.kn['offer.accept']).toMatch(/[ಀ-೿]/);
  });

  it('fills placeholders and leaves unknown ones alone', () => {
    expect(translate('en', 'offer.earning', { amount: '₹450' })).toBe('You earn ₹450');
    expect(translate('kn', 'offer.distance', { km: 3.2 })).toBe('ಪಿಕಪ್‌ಗೆ 3.2 ಕಿ.ಮೀ.');
    expect(translate('en', 'home.queued')).toBe('{count} step(s) waiting for signal');
  });

  it('starts in the saved language, else the phone language, else English', () => {
    expect(pickLanguage('kn', ['hi-IN'])).toBe('kn');
    expect(pickLanguage(null, ['ta-IN', 'hi-IN'])).toBe('hi');
    expect(pickLanguage('fr', ['kn_IN'])).toBe('kn');
    expect(pickLanguage(undefined, ['en-GB'])).toBe('en');
    expect(pickLanguage(undefined, ['ta-IN'])).toBe('en');
  });
});
