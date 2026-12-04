import { ApiError, REFRESH_TOKEN_KEY, buildQuery, createApiClient } from './api';
import { MemoryStorage } from './storage';

type Call = { url: string; init: RequestInit };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const session = (n: number) => ({ accessToken: `access-${n}`, refreshToken: `refresh-token-number-${n}`, expiresIn: 900, user: { id: 'u1', role: 'SUPPLIER', name: 'Ravi', phone: '9000000001', partyId: 'p1' } });

function client(responses: Array<(c: Call) => Response | Promise<Response>>, storage = new MemoryStorage()) {
  const calls: Call[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const c = { url, init };
    calls.push(c);
    const next = responses.shift();
    if (!next) throw new Error('unexpected call ' + url);
    return next(c);
  }) as unknown as typeof fetch;
  return { api: createApiClient({ fetch: fetchFn, storage, baseUrl: 'https://lms.test/api/v1', now: () => 1_000_000 }), calls, storage };
}
const auth = (c: Call) => (c.init.headers as Record<string, string>).Authorization;

describe('driver API client', () => {
  it('signs in with the OTP and keeps the refresh token on the phone', async () => {
    const { api, calls, storage } = client([() => json(200, { sent: true, devCode: '123456' }), () => json(200, session(1)), (c) => json(200, { ok: auth(c) })]);
    expect(await api.requestOtp('9000000001', 'kn')).toEqual({ sent: true, devCode: '123456' });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ phone: '9000000001', language: 'kn' });
    expect((await api.verifyOtp('9000000001', '123456')).partyId).toBe('p1');
    expect(storage.getItem(REFRESH_TOKEN_KEY)).toBe('refresh-token-number-1');
    expect(await api.get('/presence/me')).toEqual({ ok: 'Bearer access-1' });
  });

  it('renews the session once when the access token is refused', async () => {
    const storage = new MemoryStorage();
    storage.setItem(REFRESH_TOKEN_KEY, 'refresh-token-number-0');
    const { api, calls } = client([
      () => json(200, session(1)), // restore
      () => json(401, { code: 'TOKEN_INVALID', message: 'expired' }),
      () => json(200, session(2)),
      (c) => json(200, { ok: auth(c) }),
    ], storage);
    expect(await api.restore()).toMatchObject({ id: 'u1' });
    expect(await api.get('/dispatch/offers')).toEqual({ ok: 'Bearer access-2' });
    expect(calls.map((c) => c.url.replace('https://lms.test/api/v1', ''))).toEqual(['/auth/refresh', '/dispatch/offers', '/auth/refresh', '/dispatch/offers']);
    expect(storage.getItem(REFRESH_TOKEN_KEY)).toBe('refresh-token-number-2');
  });

  it('ends the session when the refresh token is refused, and says so once', async () => {
    const storage = new MemoryStorage();
    storage.setItem(REFRESH_TOKEN_KEY, 'refresh-token-number-0');
    const { api } = client([() => json(401, { code: 'INVALID_REFRESH', message: 'no' })], storage);
    let ended = 0;
    api.onSessionExpired(() => (ended += 1));
    expect(await api.restore()).toBeNull();
    expect(ended).toBe(1);
    expect(storage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
  });

  it('turns failures into ApiError with the server code, and no signal into NETWORK', async () => {
    const { api } = client([
      () => json(422, { code: 'TOO_FAR_FROM_SITE', message: 'Too far', details: { distanceM: 900 } }),
      () => { throw new TypeError('Network request failed'); },
      () => new Response('oops', { status: 502 }),
    ]);
    await expect(api.post('/trips/t/transition', { to: 'AT_PICKUP' })).rejects.toMatchObject({ status: 422, code: 'TOO_FAR_FROM_SITE', details: { distanceM: 900 } });
    await expect(api.get('/trips')).rejects.toMatchObject({ status: 0, code: 'NETWORK' });
    const err = await api.get('/trips').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 502, code: 'HTTP_502' });
  });

  it('builds queries without empty values', () => {
    expect(buildQuery({ a: 1, b: '', c: null, d: undefined, e: 'x y' })).toBe('?a=1&e=x%20y');
    expect(buildQuery({})).toBe('');
  });

  it('waits for the renewed session to be saved before going on', async () => {
    const storage = new MemoryStorage();
    storage.setItem(REFRESH_TOKEN_KEY, 'refresh-token-number-0');
    const order: string[] = [];
    let release: () => void = () => undefined;
    const saved = new Promise<void>((r) => { release = r; });
    const fetchFn = (async (url: string) => {
      order.push(url.replace('https://lms.test/api/v1', ''));
      return url.endsWith('/auth/refresh') ? json(200, session(1)) : json(200, { ok: true });
    }) as unknown as typeof fetch;
    const api = createApiClient({ fetch: fetchFn, storage, baseUrl: 'https://lms.test/api/v1', now: () => 1_000_000, persist: () => { order.push('persist'); return saved; } });
    const call = api.get('/presence/me');
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(['/auth/refresh', 'persist']);
    release();
    await call;
    expect(order).toEqual(['/auth/refresh', 'persist', '/presence/me']);
  });
});
