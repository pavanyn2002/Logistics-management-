import { MAX_ATTEMPTS, delivered, endpointUrlProblem, isPrivateAddress, newWebhookSecret, nextAttemptAt, signWebhook, subscribes, verifyWebhook } from './webhooks';

describe('signing webhooks (Standard Webhooks)', () => {
  // The specification's own test vector.
  const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
  const id = 'msg_p5jXN8AQM9LWM0D4loKWxJek';
  const ts = 1614265330;
  const body = '{"test": 2432232314}';

  it('signs as the specification does', () => {
    expect(signWebhook(secret, id, ts, body)).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  });

  it('verifies a signature among several, and refuses a changed body, another secret or an old timestamp', () => {
    const now = new Date(ts * 1000 + 60_000);
    const signature = `v1,bm90IGl0 ${signWebhook(secret, id, ts, body)}`;
    expect(verifyWebhook(secret, { id, timestamp: String(ts), signature }, body, now)).toBe(true);
    expect(verifyWebhook(secret, { id, timestamp: String(ts), signature }, `${body} `, now)).toBe(false);
    expect(verifyWebhook(newWebhookSecret(), { id, timestamp: String(ts), signature }, body, now)).toBe(false);
    expect(verifyWebhook(secret, { id, timestamp: String(ts), signature }, body, new Date(ts * 1000 + 6 * 60_000))).toBe(false);
    expect(verifyWebhook(secret, { id, timestamp: 'soon', signature }, body, now)).toBe(false);
    expect(verifyWebhook(secret, { id, timestamp: String(ts) }, body, now)).toBe(false);
  });

  it('makes a new secret in the whsec_ form, different each time', () => {
    const a = newWebhookSecret();
    expect(a).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(newWebhookSecret()).not.toBe(a);
  });
});

describe('delivering webhooks', () => {
  it('tries again on the schedule, then gives up', () => {
    const now = new Date('2026-12-06T00:00:00Z');
    expect(nextAttemptAt(1, now)?.getTime()).toBe(now.getTime() + 5_000);
    expect(nextAttemptAt(2, now)?.getTime()).toBe(now.getTime() + 5 * 60_000);
    expect(nextAttemptAt(MAX_ATTEMPTS - 1, now)?.getTime()).toBe(now.getTime() + 10 * 3600_000);
    expect(nextAttemptAt(MAX_ATTEMPTS, now)).toBeNull();
    expect(nextAttemptAt(0, now)).toBeNull();
  });

  it('counts a 2xx as delivered and nothing else, redirects included', () => {
    expect([200, 204, 299].every(delivered)).toBe(true);
    expect([199, 301, 302, 400, 410, 500].some(delivered)).toBe(false);
  });

  it('sends an event to endpoints that took every type or this one', () => {
    expect(subscribes([], 'order.created')).toBe(true);
    expect(subscribes(['trip.status_changed'], 'order.created')).toBe(false);
    expect(subscribes(['order.created'], 'order.created')).toBe(true);
  });
});

describe('where webhooks may go', () => {
  it('takes https, and plain http to this machine only outside production', () => {
    expect(endpointUrlProblem('https://shop.example.in/hooks/logistics', true)).toBeNull();
    expect(endpointUrlProblem('http://shop.example.in/hooks', true)).toMatch(/https/);
    expect(endpointUrlProblem('http://127.0.0.1:4000/hooks', false)).toBeNull();
    expect(endpointUrlProblem('http://127.0.0.1:4000/hooks', true)).toMatch(/https/);
    expect(endpointUrlProblem('https://user:pw@shop.example.in/', true)).toMatch(/user name/);
    expect(endpointUrlProblem('ftp://shop.example.in/', false)).toMatch(/https/);
    expect(endpointUrlProblem('not a url', false)).toMatch(/not a web address/);
  });

  it('refuses private, loopback, link-local and other non-public addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', '::ffff:7f00:1', '64:ff9b::a9fe:a9fe', '::7f00:1', '2002:a00:1::', 'nonsense']) {
      expect([ip, isPrivateAddress(ip)]).toEqual([ip, true]);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '13.234.1.1', '2404:6800:4009::200e', '::ffff:8.8.4.4', '::ffff:808:404']) {
      expect([ip, isPrivateAddress(ip)]).toEqual([ip, false]);
    }
  });
});
