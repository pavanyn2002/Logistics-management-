import { EMBED_KEY, newEmbedKey, normaliseOrigin, originAllowed } from './embed';

describe('the embedded slot picker', () => {
  it('makes publishable keys of one shape, never the same twice', () => {
    const a = newEmbedKey();
    expect(a).toMatch(EMBED_KEY);
    expect(newEmbedKey()).not.toBe(a);
  });

  it('takes a site address as browsers send it in the Origin header', () => {
    expect(normaliseOrigin(' https://Shop.Example.in/ ', true)).toEqual({ origin: 'https://shop.example.in' });
    expect(normaliseOrigin('https://shop.example.in:8443', true)).toEqual({ origin: 'https://shop.example.in:8443' });
    expect(normaliseOrigin('http://localhost:5173', false)).toEqual({ origin: 'http://localhost:5173' });
  });

  it('refuses plain http in production, paths, credentials and nonsense', () => {
    expect(normaliseOrigin('http://localhost:5173', true)).toEqual({ error: expect.stringMatching(/https/) });
    expect(normaliseOrigin('http://shop.example.in', false)).toEqual({ error: expect.stringMatching(/https/) });
    expect(normaliseOrigin('https://shop.example.in/checkout', true)).toEqual({ error: expect.stringMatching(/no path/) });
    expect(normaliseOrigin('https://shop.example.in/?a=1', true)).toEqual({ error: expect.stringMatching(/no path/) });
    expect(normaliseOrigin('https://me:pw@shop.example.in', true)).toEqual({ error: expect.stringMatching(/user name/) });
    expect(normaliseOrigin('shop', true)).toEqual({ error: expect.stringMatching(/not a web address/) });
  });

  it('allows only listed origins, and never a request without one', () => {
    const list = ['https://shop.example.in'];
    expect(originAllowed('https://shop.example.in', list)).toBe(true);
    expect(originAllowed('https://SHOP.example.in', list)).toBe(true);
    expect(originAllowed('https://evil.example', list)).toBe(false);
    expect(originAllowed('http://shop.example.in', list)).toBe(false);
    expect(originAllowed(undefined, list)).toBe(false);
    expect(originAllowed('null', list)).toBe(false);
  });
});
