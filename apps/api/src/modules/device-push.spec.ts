import { EXPO_TOKEN_RE, ExpoPushTransport, androidChannel, ttlFor } from './device-push';

const TOKEN = 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]';
const PAYLOAD = { title: 'New trip offer', body: 'Peenya to Hosur, ₹450', url: null, kind: 'NEW_OFFER' };

function fakeFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe('native push (L12)', () => {
  it('knows an Expo push token', () => {
    expect(EXPO_TOKEN_RE.test(TOKEN)).toBe(true);
    expect(EXPO_TOKEN_RE.test('ExpoPushToken[abcdefghij_-12]')).toBe(true);
    expect(EXPO_TOKEN_RE.test('ExponentPushToken[short]')).toBe(false);
    expect(EXPO_TOKEN_RE.test('https://evil.example/ExponentPushToken[xxxxxxxxxxxxxxxx]')).toBe(false);
    expect(EXPO_TOKEN_RE.test('ExponentPushToken[xxxxxxxxxxxx] ')).toBe(false);
  });

  it('rings offers and new trips on their own channel, and keeps an offer only briefly', () => {
    expect(androidChannel('NEW_OFFER')).toBe('offers');
    expect(androidChannel('TRIP_ASSIGNED')).toBe('offers');
    expect(androidChannel('DELIVERED')).toBe('default');
    expect(androidChannel('OFFER')).toBe('default');
    expect(ttlFor('NEW_OFFER')).toBe(60);
    expect(ttlFor('TRIP_ASSIGNED')).toBe(3600);
  });

  it('sends one message with the channel, the link and the access token', async () => {
    const { fn, calls } = fakeFetch(200, { data: { status: 'ok', id: 't-1' } });
    await new ExpoPushTransport('https://exp.host/--/api/v2/push/send', 'secret-token', fn).send(TOKEN, { ...PAYLOAD, url: '/trips/t1' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://exp.host/--/api/v2/push/send');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer secret-token');
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({ to: TOKEN, title: 'New trip offer', channelId: 'offers', priority: 'high', ttl: 60, data: { url: '/trips/t1', kind: 'NEW_OFFER' } });
  });

  it('sends no Authorization header without an access token, and takes a ticket list', async () => {
    const { fn, calls } = fakeFetch(200, { data: [{ status: 'ok', id: 't-2' }] });
    await new ExpoPushTransport('https://exp.host/--/api/v2/push/send', null, fn).send(TOKEN, PAYLOAD);
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('marks an uninstalled app as gone, and other errors as not', async () => {
    const gone = fakeFetch(200, { data: { status: 'error', message: 'not registered', details: { error: 'DeviceNotRegistered' } } });
    await expect(new ExpoPushTransport('u', null, gone.fn).send(TOKEN, PAYLOAD)).rejects.toMatchObject({ gone: true });
    const limit = fakeFetch(200, { data: { status: 'error', details: { error: 'MessageRateExceeded' } } });
    await expect(new ExpoPushTransport('u', null, limit.fn).send(TOKEN, PAYLOAD)).rejects.toMatchObject({ gone: false });
  });

  it('fails on a refused request or an answer without a ticket', async () => {
    await expect(new ExpoPushTransport('u', null, fakeFetch(500, {}).fn).send(TOKEN, PAYLOAD)).rejects.toThrow('Expo push answered 500');
    await expect(new ExpoPushTransport('u', null, fakeFetch(200, { errors: [{ code: 'X' }] }).fn).send(TOKEN, PAYLOAD)).rejects.toThrow('no ticket');
  });
});
