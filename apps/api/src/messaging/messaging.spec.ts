import { createHmac } from 'node:crypto';
import { maskCredentials } from '../common/mask';
import { loadConfig } from '../config';
import { settingGroupProblem, DEFAULT_SETTINGS } from '../domain/settings';
import { Notifier } from '../modules/notify';
import { pushEndpointProblem } from '../modules/push';
import { MockMessaging } from './mock';
import { MESSAGE_KINDS, TEMPLATES, renderMessage } from './templates';
import { MessagingError, OutboundText } from './types';
import { WebhookMessaging } from './webhook';

type Call = { url: string; method: string; headers: Record<string, string>; body: string };

function fakeGateway(...replies: Array<{ status: number; body?: string } | Error>) {
  const calls: Call[] = [];
  const http = async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    calls.push({ url, ...init });
    const r = replies.shift();
    if (!r) throw new Error('no reply prepared');
    if (r instanceof Error) throw r;
    return { status: r.status, text: async () => r.body ?? '' };
  };
  return { gw: new WebhookMessaging(http as never), calls };
}

const msg: OutboundText = { reference: 'm-1', channel: 'SMS', to: '919845012345', kind: 'LOGIN_CODE', language: 'en', text: '123456 is your login code.', params: { code: '123456' } };

describe('webhook gateway', () => {
  const raw = { url: 'https://sms.example.com/send', token: 'gateway-token-12345678', templates: { LOGIN_CODE: { dlt: '1107161234567890' } }, senderId: 'TRNSPT' };
  const config = new WebhookMessaging().checkConfig(raw) as Record<string, unknown>;

  it('checks its settings', () => {
    const gw = new WebhookMessaging();
    expect(config).toMatchObject({ channels: ['SMS'], senderId: 'TRNSPT' });
    expect(gw.checkConfig({ ...raw, url: 'http://sms.example.com/send' })).toContain('https');
    expect(typeof gw.checkConfig({ ...raw, url: 'http://localhost:9000/relay' })).toBe('object');
    expect(gw.checkConfig({ ...raw, token: 'short' })).toContain('token');
    expect(gw.checkConfig({ ...raw, channels: ['FAX'] })).toContain('channels');
    expect(gw.checkConfig({ ...raw, channels: [] })).toContain('channels');
    expect(gw.checkConfig({ ...raw, templates: { 'bad kind': {} } })).toContain('templates');
    expect(gw.checkConfig({ ...raw, templates: { LOGIN_CODE: { dlt: 5 } } })).toContain('templates');
  });

  it('posts the message with its registered template and a bearer token, and reads the gateway id', async () => {
    const { gw, calls } = fakeGateway({ status: 202, body: '{"id":"gw-77"}' });
    expect(await gw.send(msg, config)).toEqual({ providerRef: 'gw-77' });
    expect(calls[0]).toMatchObject({ url: raw.url, method: 'POST', headers: { authorization: 'Bearer gateway-token-12345678', 'content-type': 'application/json' } });
    expect(JSON.parse(calls[0].body)).toEqual({ ...msg, message: msg.text, template: { dlt: '1107161234567890' }, senderId: 'TRNSPT' });
    const noId = fakeGateway({ status: 200, body: 'ok' });
    expect(await noId.gw.send(msg, config)).toEqual({ providerRef: 'webhook:m-1' });
  });

  it('tells a permanent refusal from a failure worth trying again', async () => {
    const cases: Array<[{ status: number } | Error, boolean]> = [[{ status: 400 }, true], [{ status: 404 }, true], [{ status: 429 }, false], [{ status: 408 }, false], [{ status: 500 }, false], [{ status: 503 }, false], [new Error('ECONNREFUSED'), false]];
    for (const [reply, permanent] of cases) {
      const { gw } = fakeGateway(reply);
      await expect(gw.send(msg, config)).rejects.toMatchObject({ permanent });
    }
    const { gw, calls } = fakeGateway();
    await expect(gw.send({ ...msg, channel: 'WHATSAPP' }, config)).rejects.toMatchObject({ permanent: true });
    expect(calls).toHaveLength(0);
  });

  it('accepts reports signed with the callback secret and reads them', () => {
    const gw = new WebhookMessaging();
    const body = '{"reports":[{"id":"gw-77","status":"delivered"}]}';
    const sig = createHmac('sha256', 's3cret').update(body).digest('hex');
    expect(gw.verifyWebhook(Buffer.from(body), { 'x-webhook-signature': sig }, 's3cret')).toBe(true);
    expect(gw.verifyWebhook(Buffer.from(body), { 'x-webhook-signature': sig.toUpperCase() }, 's3cret')).toBe(true);
    expect(gw.verifyWebhook(Buffer.from(body + ' '), { 'x-webhook-signature': sig }, 's3cret')).toBe(false);
    expect(gw.verifyWebhook(Buffer.from(body), {}, 's3cret')).toBe(false);
    expect(gw.parseWebhook(JSON.parse(body))).toEqual([{ providerRef: 'gw-77', status: 'DELIVERED', error: undefined }]);
    expect(() => gw.parseWebhook({ reports: [{ id: 'x', status: 'queued' }] })).toThrow(MessagingError);
    expect(() => gw.parseWebhook({})).toThrow(MessagingError);
  });
});

describe('message templates', () => {
  it('render every kind with its parameters, and never print a missing one as "undefined"', () => {
    for (const kind of MESSAGE_KINDS) {
      const params = Object.fromEntries(TEMPLATES[kind].params.map((p) => [p, `<${p}>`]));
      const text = renderMessage(kind, params);
      for (const p of TEMPLATES[kind].params) if (p !== 'trackUrl' && p !== 'note' && p !== 'where') expect(text).toContain(`<${p}>`);
      expect(renderMessage(kind, {})).not.toContain('undefined');
    }
    expect(renderMessage('IN_TRANSIT', { consignment: 'LR/1', from: 'Pune', vehicle: 'MH12', expectedBy: '5 Dec' })).not.toContain('Track:');
    expect(MESSAGE_KINDS.filter((k) => TEMPLATES[k].oneTimeCode).sort()).toEqual(['BOOKING_CODE', 'DELIVERY_CODE', 'LOGIN_CODE']);
  });
});

describe('push and settings', () => {
  it('only sends to browser push services', () => {
    expect(pushEndpointProblem('https://fcm.googleapis.com/fcm/send/abc')).toBeNull();
    expect(pushEndpointProblem('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBeNull();
    expect(pushEndpointProblem('https://wns2-pn1p.notify.windows.com/w/?token=abc')).toBeNull();
    expect(pushEndpointProblem('https://web.push.apple.com/abc')).toBeNull();
    expect(pushEndpointProblem('https://fcm.googleapis.com.evil.com/x')).not.toBeNull();
    expect(pushEndpointProblem('https://169.254.169.254/latest')).not.toBeNull();
    expect(pushEndpointProblem('http://fcm.googleapis.com/x')).not.toBeNull();
    expect(pushEndpointProblem('not a url')).not.toBeNull();
  });

  it('needs both push keys and a contact address, or neither', () => {
    const base = { NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(40), DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), DATABASE_URL: 'postgresql://x', REDIS_URL: 'redis://x' };
    expect(loadConfig(base).vapid).toBeNull();
    expect(() => loadConfig({ ...base, VAPID_PUBLIC_KEY: 'pub' })).toThrow(/both/);
    expect(() => loadConfig({ ...base, VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' })).toThrow(/VAPID_SUBJECT/);
    expect(loadConfig({ ...base, VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:ops@example.com' }).vapid).toEqual({ publicKey: 'pub', privateKey: 'priv', subject: 'mailto:ops@example.com' });
  });

  it('takes only a mobile as the control-room number, which SOS alerts go to by SMS', () => {
    const c = DEFAULT_SETTINGS.company;
    expect(settingGroupProblem('company', c)).toBeNull();
    expect(settingGroupProblem('company', { ...c, controlRoomPhone: '+91 98450 12345' })).toBeNull();
    expect(settingGroupProblem('company', { ...c, controlRoomPhone: '080 2222 3333' })).toBeNull(); // reads as 8022223333, a mobile pattern
    expect(settingGroupProblem('company', { ...c, controlRoomPhone: '022-5555 1234' })).toContain('mobile');
    expect(settingGroupProblem('company', { ...c, controlRoomPhone: '12345' })).toContain('mobile');
  });

  it('masks credentials and the query string of an address', () => {
    expect(maskCredentials({ token: 'abcdefgh1234', apiKey: 'zzzz9999', url: 'https://x.example/send?key=secret', plain: 'https://x.example/send', n: 3 }))
      .toEqual({ token: '…1234', apiKey: '…9999', url: 'https://x.example/send?…', plain: 'https://x.example/send', n: 3 });
  });

  it('checks the retry steps', () => {
    const m = DEFAULT_SETTINGS.messaging;
    expect(settingGroupProblem('messaging', m)).toBeNull();
    expect(settingGroupProblem('messaging', { ...m, retryMinutes: [] })).toContain('1 to 6');
    expect(settingGroupProblem('messaging', { ...m, retryMinutes: [1, 2, 3, 4, 5, 6, 7] })).toContain('1 to 6');
    expect(settingGroupProblem('messaging', { ...m, retryMinutes: [0] })).toContain('whole minutes');
    expect(settingGroupProblem('messaging', { ...m, retryMinutes: [1.5] })).toContain('whole minutes');
  });
});

describe('test provider', () => {
  it('is refused in production', () => {
    const prod = new Notifier(null as never, null as never, { env: 'production' } as never);
    expect(() => prod.adapter('mock')).toThrow(expect.objectContaining({ code: 'TEST_PROVIDER' }));
    expect(prod.adapter('webhook').code).toBe('webhook');
    expect(() => new Notifier(null as never, null as never, { env: 'development' } as never).adapter('nobody')).toThrow(expect.objectContaining({ status: 404 }));
  });

  it('checks its signature and switches', async () => {
    const m = new MockMessaging();
    expect(m.checkConfig({ failChannels: ['FAX'] })).toContain('failChannels');
    const body = '{"reports":[]}';
    expect(m.verifyWebhook(Buffer.from(body), { 'x-mock-signature': MockMessaging.sign(body, 's') }, 's')).toBe(true);
    expect(m.verifyWebhook(Buffer.from(body), { 'x-mock-signature': MockMessaging.sign(body, 't') }, 's')).toBe(false);
    await expect(m.send(msg, { failChannels: [], unreachable: true })).rejects.toMatchObject({ permanent: false });
  });
});
