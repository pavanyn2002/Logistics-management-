import { CONSENT_PURPOSES, CONSENT_TEXTS, consentProblem } from '../domain/consent-texts';
import { LANGUAGES, isLanguage } from '../domain/languages';
import { DEFAULT_SETTINGS, settingValueProblem } from '../domain/settings';
import { LOCALES } from './locales';
import { MockMessaging } from './mock';
import { MESSAGE_KINDS, MessageKind, TEMPLATES, languageFor, localParams, messageTitle, renderMessage } from './templates';
import { OutboundText, withEnglish } from './types';
import { WebhookMessaging } from './webhook';

/** The placeholders a text uses, found by rendering it with markers. */
const used = (kind: MessageKind, lang: 'en' | 'hi' | 'kn') => {
  const params = Object.fromEntries(TEMPLATES[kind].params.map((p) => [p, `<${p}>`]));
  return TEMPLATES[kind].params.filter((p) => renderMessage(kind, params, lang).includes(`<${p}>`)).sort();
};

describe('message translations (task L20)', () => {
  it('cover every kind except SOS in every language, using the same parameters as the English text', () => {
    for (const [lang, texts] of Object.entries(LOCALES) as Array<['hi' | 'kn', Record<string, unknown>]>) {
      expect(Object.keys(texts).sort()).toEqual(MESSAGE_KINDS.filter((k) => k !== 'SOS').sort());
      for (const kind of MESSAGE_KINDS) {
        if (kind === 'SOS') continue;
        expect([lang, kind, used(kind, lang)]).toEqual([lang, kind, used(kind, 'en')]);
        expect(renderMessage(kind, {}, lang)).not.toContain('undefined');
      }
    }
  });

  it('renders in the language asked for, and English by default', () => {
    const p = { code: '123456' };
    expect(renderMessage('LOGIN_CODE', p)).toBe('123456 is your login code. It is valid for 5 minutes. Do not share it.');
    expect(renderMessage('LOGIN_CODE', p, 'en')).toBe(renderMessage('LOGIN_CODE', p));
    expect(renderMessage('LOGIN_CODE', p, 'hi')).toBe('123456 आपका लॉगिन कोड है। यह 5 मिनट तक मान्य है। इसे किसी के साथ साझा न करें।');
    expect(renderMessage('LOGIN_CODE', p, 'kn')).toBe('123456 ನಿಮ್ಮ ಲಾಗಿನ್ ಕೋಡ್. ಇದು 5 ನಿಮಿಷಗಳವರೆಗೆ ಮಾನ್ಯವಾಗಿರುತ್ತದೆ. ಯಾರೊಂದಿಗೂ ಹಂಚಿಕೊಳ್ಳಬೇಡಿ.');
    expect(messageTitle('NEW_OFFER')).toBe(TEMPLATES.NEW_OFFER.title);
    expect(messageTitle('NEW_OFFER', 'hi')).toBe('नया ऑर्डर');
    expect(messageTitle('NEW_OFFER', 'kn')).toBe('ಹೊಸ ಆರ್ಡರ್');
    // A tracking link is shown only when there is one, in every language.
    const transit = { consignment: 'LR/1', from: 'Peenya', vehicle: 'KA01', expectedBy: '5 Dec' };
    expect(renderMessage('IN_TRANSIT', transit, 'hi')).not.toContain('ट्रैक');
    expect(renderMessage('IN_TRANSIT', { ...transit, trackUrl: 'https://t.example/x' }, 'kn')).toContain('https://t.example/x');
  });

  it('keeps alerts for staff in English whatever the person asked for', () => {
    expect(MESSAGE_KINDS.filter((k) => languageFor(k, 'hi') === 'en')).toEqual(['SOS']);
    expect(languageFor('SOS', 'kn')).toBe('en');
    expect(languageFor('DELIVERED', 'kn')).toBe('kn');
    expect(renderMessage('SOS', { who: 'Ravi' }, 'hi')).toBe(renderMessage('SOS', { who: 'Ravi' }));
  });

  it('knows only its own languages', () => {
    expect(LANGUAGES).toEqual(['en', 'hi', 'kn']);
    expect(LANGUAGES.every(isLanguage)).toBe(true);
    for (const v of ['ta', 'EN', '', null, undefined, 3, ['en']]) expect(isLanguage(v)).toBe(false);
    expect(withEnglish(['hi'])).toEqual(['en', 'hi']);
    expect(withEnglish(['kn', 'en'])).toEqual(['kn', 'en']);
    expect(withEnglish(undefined)).toEqual(['en']);
  });
});

describe('message parameters in a language (task L20)', () => {
  it('name the document in the language, and leave unknown values alone', () => {
    expect(localParams({ document: 'INSURANCE', subject: 'KA01AB1234' }, 'en')).toEqual({ document: 'insurance', subject: 'KA01AB1234' });
    expect(localParams({ document: 'DRIVING_LICENCE' }, 'hi').document).toBe('ड्राइविंग लाइसेंस');
    expect(localParams({ document: 'PUC' }, 'kn').document).toBe('ಪಿಯುಸಿ ಪ್ರಮಾಣಪತ್ರ');
    expect(localParams({ document: 'Trade licence' }, 'hi').document).toBe('Trade licence');
    expect(localParams({ document: 'constructor' }, 'hi').document).toBe('constructor');
    const original = { document: 'RC' };
    localParams(original, 'hi');
    expect(original).toEqual({ document: 'RC' });
  });

  it('open a tracking link in the language, keeping its own query', () => {
    expect(localParams({ trackUrl: 'https://t.example.in/track/abc' }, 'en').trackUrl).toBe('https://t.example.in/track/abc');
    expect(localParams({ trackUrl: 'https://t.example.in/track/abc' }, 'kn').trackUrl).toBe('https://t.example.in/track/abc?lang=kn');
    expect(localParams({ trackUrl: 'https://t.example.in/track/abc?utm=sms&lang=en' }, 'hi').trackUrl).toBe('https://t.example.in/track/abc?utm=sms&lang=hi');
    expect(localParams({ trackUrl: '' }, 'hi').trackUrl).toBe('');
    expect(localParams({ trackUrl: 'not a url' }, 'hi').trackUrl).toBe('not a url');
  });

  it('give every document type a name in every language', () => {
    const types = ['RC', 'FITNESS', 'PERMIT', 'INSURANCE', 'PUC', 'ROAD_TAX', 'DRIVING_LICENCE', 'PAN', 'AADHAAR', 'GST_CERTIFICATE', 'AGREEMENT', 'TDS_DECLARATION', 'OTHER'];
    for (const lang of LANGUAGES) for (const type of types) expect([lang, type, localParams({ document: type }, lang).document !== type]).toEqual([lang, type, true]);
  });
});

describe('consent texts (task L20)', () => {
  it('give every purpose a version and its title and text in every language', () => {
    expect(Object.keys(CONSENT_TEXTS).sort()).toEqual([...CONSENT_PURPOSES].sort());
    for (const purpose of CONSENT_PURPOSES) {
      const t = CONSENT_TEXTS[purpose];
      expect(t.version).toMatch(/^v\d+$/);
      for (const lang of LANGUAGES) {
        expect([purpose, lang, t.title[lang].length > 3, t.text[lang].length > 40]).toEqual([purpose, lang, true, true]);
      }
      // Each translation is its own text, not the English pasted in.
      expect(t.text.hi).not.toBe(t.text.en);
      expect(t.text.kn).not.toBe(t.text.en);
    }
  });

  it('accept only the current version of a known purpose', () => {
    expect(consentProblem('TRIP_TRACKING', 'v1')).toBeNull();
    expect(consentProblem('TRIP_TRACKING', 'v0')).toContain('version v1');
    expect(consentProblem('TRIP_TRACKING', 'V1')).not.toBeNull();
    expect(consentProblem('SELL_MY_DATA', 'v1')).toContain('Unknown');
    expect(consentProblem('constructor', 'v1')).not.toBeNull();
    expect(consentProblem('toString', 'v1')).not.toBeNull();
  });
});

describe('providers and languages (task L20)', () => {
  const raw = { url: 'https://sms.example.com/send', token: 'gateway-token-12345678', templates: { LOGIN_CODE: { dlt: '1107-en' }, 'LOGIN_CODE.hi': { dlt: '1107-hi' } } };
  const msg: OutboundText = { reference: 'm-1', channel: 'SMS', to: '919845012345', kind: 'LOGIN_CODE', language: 'hi', text: 'x', params: { code: '1' } };

  it('lets a gateway declare the languages it has templates for, each kind registered in each', () => {
    const gw = new WebhookMessaging();
    expect(gw.languages(gw.checkConfig(raw) as Record<string, unknown>)).toEqual(['en']);
    const both = gw.checkConfig({ ...raw, languages: ['hi'] }) as Record<string, unknown>;
    expect(gw.languages(both)).toEqual(['en', 'hi']);
    expect(gw.checkConfig({ ...raw, languages: ['fr'] })).toContain('languages');
    expect(gw.checkConfig({ ...raw, languages: 'hi' })).toContain('languages');
    expect(gw.checkConfig({ ...raw, languages: ['kn'] })).toBe('templates needs LOGIN_CODE.kn for language kn');
    expect(gw.checkConfig({ ...raw, templates: { 'LOGIN_CODE.fr': { dlt: '1' } } })).toContain('templates.LOGIN_CODE.fr');
    // English is the plain kind; an `.en` key would never be read.
    expect(gw.checkConfig({ ...raw, templates: { 'LOGIN_CODE.en': { dlt: '1' } } })).toContain('templates.LOGIN_CODE.en');
  });

  it("sends each message with the template registered in its language, never another language's", async () => {
    const calls: string[] = [];
    const gw = new WebhookMessaging((async (_url: string, init: { body: string }) => {
      calls.push(init.body);
      return { status: 200, text: async () => '{}' };
    }) as never);
    const config = gw.checkConfig({ ...raw, languages: ['hi'] }) as Record<string, unknown>;
    await gw.send(msg, config);
    await gw.send({ ...msg, language: 'en' }, config);
    await gw.send({ ...msg, kind: 'NEW_OFFER' }, config);
    // NEW_OFFER has no template in any language here (a gateway that fills the vendor's templates by kind and language).
    expect(calls.map((b) => [JSON.parse(b).language, JSON.parse(b).template])).toEqual([['hi', { dlt: '1107-hi' }], ['en', { dlt: '1107-en' }], ['hi', {}]]);
    // Even a set-up without Hindi never pairs Hindi text with the English template (which DLT would refuse).
    const englishOnly = gw.checkConfig({ ...raw, templates: { LOGIN_CODE: { dlt: '1107-en' } } }) as Record<string, unknown>;
    await gw.send(msg, englishOnly);
    expect(JSON.parse(calls.at(-1)!).template).toEqual({});
  });

  it('lets the test provider pretend to lack a language', () => {
    const mock = new MockMessaging();
    expect(mock.languages(mock.checkConfig({}) as Record<string, unknown>)).toEqual(['en', 'hi', 'kn']);
    expect(mock.languages(mock.checkConfig({ languages: ['kn'] }) as Record<string, unknown>)).toEqual(['en', 'kn']);
    expect(mock.checkConfig({ languages: ['ta'] })).toContain('languages');
  });

  it('takes only a known language as the install default', () => {
    expect(DEFAULT_SETTINGS.messaging.defaultLanguage).toBe('en');
    expect(settingValueProblem('messaging', 'defaultLanguage', 'kn')).toBeNull();
    expect(settingValueProblem('messaging', 'defaultLanguage', 'ta')).toBe('must be one of en, hi, kn');
  });
});
