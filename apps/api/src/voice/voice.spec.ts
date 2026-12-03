import { createHmac } from 'node:crypto';
import { settingValueProblem } from '../domain/settings';
import { CALLABLE_TRIP_STATUSES, CallStatus, advances, calleeFor, isCallable, isFinal } from '../domain/calls';
import { VoiceService } from '../modules/voice';
import { MockVoice } from './mock';
import { BridgeRequest, VoiceError, checkVirtualNumber, readInbound, readReports } from './types';
import { WebhookVoice } from './webhook';

describe('call rules', () => {
  it('allows calls from assignment until unloading', () => {
    expect([...CALLABLE_TRIP_STATUSES]).toEqual(['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING', 'RETURNED']);
    for (const s of ['POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED', 'CANCELLED']) expect(isCallable(s)).toBe(false);
  });

  it('connects the driver to the customer before loading and the consignee after, and everyone else to the driver', () => {
    expect(calleeFor('DRIVER', 'ASSIGNED', true)).toBe('CUSTOMER');
    expect(calleeFor('DRIVER', 'AT_PICKUP', true)).toBe('CUSTOMER');
    for (const s of ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED']) expect(calleeFor('DRIVER', s, true)).toBe('CONSIGNEE');
    expect(calleeFor('DRIVER', 'IN_TRANSIT', false)).toBe('CUSTOMER');
    expect(calleeFor('CONSIGNEE', 'ASSIGNED', true)).toBe('DRIVER');
    expect(calleeFor('CUSTOMER', 'IN_TRANSIT', true)).toBe('DRIVER');
  });

  it('moves a call forward only and keeps a final status', () => {
    const order: CallStatus[] = ['REQUESTED', 'RINGING', 'IN_PROGRESS', 'COMPLETED'];
    for (let i = 0; i < order.length; i++) for (let j = 0; j < order.length; j++) expect(advances(order[i], order[j])).toBe(j > i);
    expect(advances('REQUESTED', 'NO_ANSWER')).toBe(true);
    expect(advances('COMPLETED', 'FAILED')).toBe(false);
    expect(advances('BUSY', 'COMPLETED')).toBe(false);
    expect(isFinal('REFUSED')).toBe(true);
    expect(isFinal('IN_PROGRESS')).toBe(false);
  });
});

describe('voice callbacks', () => {
  it('read status reports in the shared shape, ignoring a bad length or a non-https recording', () => {
    expect(readReports({ reports: [{ id: 'c1', status: 'Completed', durationSec: 61, recordingUrl: 'https://r.example/1.mp3' }] }))
      .toEqual([{ providerRef: 'c1', reference: undefined, status: 'COMPLETED', durationSec: 61, recordingUrl: 'https://r.example/1.mp3' }]);
    expect(readReports({ reports: [{ id: 'c1', status: 'no-answer', durationSec: -3, recordingUrl: 'http://r.example/1.mp3' }] }))
      .toEqual([{ providerRef: 'c1', reference: undefined, status: 'NO_ANSWER', durationSec: undefined, recordingUrl: undefined }]);
    expect(readReports({ reports: [{ id: 'c1', reference: 'our-id', status: 'busy' }] })[0].reference).toBe('our-id');
    expect(readReports({ reports: [{ id: 'c1', status: 'canceled' }] })[0].status).toBe('FAILED');
    expect(() => readReports({ reports: [{ id: 'c1', status: 'queued' }] })).toThrow(VoiceError);
    expect(() => readReports({ reports: [{ status: 'completed' }] })).toThrow(VoiceError);
    expect(() => readReports({})).toThrow(VoiceError);
  });

  it('read an inbound call and check virtual numbers', () => {
    expect(readInbound({ callId: 'abc', from: '+919845012345' })).toEqual({ providerRef: 'abc', from: '+919845012345' });
    expect(() => readInbound({ from: '9845012345' })).toThrow(VoiceError);
    expect(() => readInbound({ callId: 'abc', from: 9845012345 })).toThrow(VoiceError);
    expect(checkVirtualNumber('080-4711 2233')).toBe('08047112233');
    expect(checkVirtualNumber('+91 80 4711 2233')).toBe('918047112233');
    expect(checkVirtualNumber('12345')).toBeNull();
  });
});

describe('voice gateway', () => {
  const raw = { url: 'https://voice.example.com/bridge', token: 'voice-token-12345678', virtualNumber: '08047112233' };
  const req: BridgeRequest = { reference: 'call-1', from: '919845012345', to: '919900011122', callerId: '08047112233', record: false, maxSeconds: 900, announce: null };

  function fake(...replies: Array<{ status: number; body?: string } | Error>) {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const http = async (url: string, init: { headers: Record<string, string>; body: string }) => {
      calls.push({ url, headers: init.headers, body: init.body });
      const r = replies.shift()!;
      if (r instanceof Error) throw r;
      return { status: r.status, text: async () => r.body ?? '' };
    };
    return { gw: new WebhookVoice(http as never), calls };
  }

  it('checks its settings', () => {
    const gw = new WebhookVoice();
    expect(gw.checkConfig(raw)).toEqual(raw);
    expect(gw.checkConfig({ ...raw, url: 'http://voice.example.com/x' })).toContain('https');
    expect(gw.checkConfig({ ...raw, token: 'short' })).toContain('token');
    expect(gw.checkConfig({ ...raw, virtualNumber: '99' })).toContain('virtualNumber');
  });

  it('asks the gateway to bridge with a bearer token and reads its id', async () => {
    const { gw, calls } = fake({ status: 200, body: '{"id":"exo-1"}' }, { status: 202, body: 'ok' });
    const config = gw.checkConfig(raw) as Record<string, unknown>;
    expect(await gw.bridge(req, config)).toEqual({ providerRef: 'exo-1' });
    expect(calls[0]).toMatchObject({ url: raw.url, headers: { authorization: 'Bearer voice-token-12345678' } });
    expect(JSON.parse(calls[0].body)).toEqual({ action: 'bridge', ...req });
    expect(await gw.bridge(req, config)).toEqual({ providerRef: 'webhook:call-1' });
  });

  it('fails on a refusal or a network error', async () => {
    for (const r of [{ status: 400 }, { status: 503 }, new Error('ECONNRESET')]) {
      const { gw } = fake(r);
      await expect(gw.bridge(req, gw.checkConfig(raw) as Record<string, unknown>)).rejects.toThrow(VoiceError);
    }
  });

  it('accepts only callbacks signed with the secret', () => {
    const gw = new WebhookVoice();
    const body = '{"callId":"a","from":"9845012345"}';
    const sig = createHmac('sha256', 'sec').update(body).digest('hex');
    expect(gw.verifyWebhook(Buffer.from(body), { 'x-webhook-signature': sig }, 'sec')).toBe(true);
    expect(gw.verifyWebhook(Buffer.from(body), { 'x-webhook-signature': sig }, 'other')).toBe(false);
    expect(gw.verifyWebhook(Buffer.from(body), {}, 'sec')).toBe(false);
    const m = new MockVoice();
    expect(m.verifyWebhook(Buffer.from(body), { 'x-mock-signature': MockVoice.sign(body, 'sec') }, 'sec')).toBe(true);
    expect(m.verifyWebhook(Buffer.from(body), { 'x-mock-signature': MockVoice.sign(body, 'x') }, 'sec')).toBe(false);
  });

  it('refuses the test provider in production', () => {
    const prod = new VoiceService(null as never, null as never, { env: 'production' } as never);
    expect(() => prod.adapter('mock')).toThrow(expect.objectContaining({ code: 'TEST_PROVIDER' }));
    expect(prod.adapter('webhook').code).toBe('webhook');
  });

  it('limits call length and log retention', () => {
    expect(settingValueProblem('voice', 'maxCallMinutes', 0)).toContain('at least 1');
    expect(settingValueProblem('voice', 'maxCallMinutes', 61)).toContain('at most 60');
    expect(settingValueProblem('voice', 'retentionDays', 6)).toContain('at least 7');
  });
});
