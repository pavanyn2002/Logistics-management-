import request from 'supertest';
import { MockMessaging } from '../src/messaging/mock';
import { MockPushTransport, PushService } from '../src/modules/push';
import { Notifier } from '../src/modules/notify';
import { Ctx, World, phone, start } from './helpers';

/** Text messages and push through a provider adapter (PRD CTL-3; task L15). */
describe('messaging', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const A = () => ctx.api(admin.token);
  const SECRET = 'messaging-callback-secret';
  const notifier = () => ctx.app.get(Notifier);
  const FCM = (n: number | string) => `https://fcm.googleapis.com/fcm/send/endpoint-${n}`;
  const KEYS = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };

  const useMock = (config: object = {}, enabled = true) => A().put('/messaging/providers/mock', { enabled, config, webhookSecret: SECRET }).expect(200);
  const setMessaging = (value: object) => A().put('/settings/messaging', { value }).expect(200);
  const rows = (where: object) => ctx.prisma.message.findMany({ where, orderBy: { createdAt: 'asc' } });
  const report = (reports: object[], secret = SECRET) => {
    const raw = JSON.stringify({ reports });
    return request(ctx.app.getHttpServer()).post('/api/v1/messaging/mock/webhook').set('Content-Type', 'application/json').set('X-Mock-Signature', MockMessaging.sign(raw, secret)).send(raw);
  };
  /** The audit row for a path (written just after the answer, so it is waited for). */
  async function auditOf(path: string) {
    for (let i = 0; i < 20; i++) {
      const row = await ctx.prisma.auditLog.findFirst({ where: { path: { endsWith: path } }, orderBy: { createdAt: 'desc' } });
      if (row) return row;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  }
  /** Sends a milestone-free message straight through the notifier. */
  const sendTo = (to: string, kind: 'PARTNER_NUMBER' | 'TRIP_ASSIGNED' = 'PARTNER_NUMBER') => notifier().send(kind, to, {});

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
  });
  afterAll(() => ctx.close());
  afterEach(async () => {
    await setMessaging({ whatsappFirst: false, codesOverWhatsapp: false, maxAttempts: 3, retryMinutes: [1, 5, 15], push: true });
  });

  describe('providers', () => {
    it('lets an admin set one provider up, keeps its token hidden, and switches the others off', async () => {
      const ops = await ctx.staff('OPS');
      await ctx.api(ops.token).put('/messaging/providers/mock', { enabled: true, config: {} }).expect(403);
      await A().put('/messaging/providers/nobody', { enabled: true, config: {} }).expect(404);
      expect((await A().put('/messaging/providers/webhook', { enabled: false, config: { url: 'http://example.com/x', token: 'x'.repeat(20) } }).expect(400)).body.code).toBe('BAD_PROVIDER_CONFIG');
      await A().put('/messaging/providers/webhook', { enabled: false, config: { url: 'https://sms.example.com/send', token: 'short' } }).expect(400);
      await A().put('/messaging/providers/webhook', { enabled: true, config: { url: 'https://sms.example.com/send', token: 'gateway-token-12345678', templates: { LOGIN_CODE: { dlt: '1107' } } } }).expect(200);
      await useMock();
      const list = (await ctx.api(ops.token).get('/messaging/providers').expect(200)).body;
      expect(list.find((p: { code: string }) => p.code === 'webhook')).toMatchObject({ enabled: false, config: { token: '…5678', url: 'https://sms.example.com/send' } });
      expect(list.find((p: { code: string }) => p.code === 'mock')).toMatchObject({ enabled: true, hasWebhookSecret: true });
      expect(JSON.stringify(list)).not.toContain('gateway-token-12345678');
      const audit = (await A().get('/audit-logs?pageSize=200').expect(200)).body;
      expect(JSON.stringify(audit)).not.toContain('gateway-token-12345678');
      expect(JSON.stringify(audit)).not.toContain(SECRET);
      // Setting up the provider called "webhook" is audited (its address decides where every code goes), token hidden.
      const row = await auditOf('/messaging/providers/webhook');
      expect(row).toMatchObject({ method: 'PUT', actorId: admin.id, data: { enabled: true, config: { url: 'https://sms.example.com/send', token: '[redacted]' } } });
    });

    it('shows a gateway address without its query string, which can carry a key', async () => {
      await A().put('/messaging/providers/webhook', { enabled: false, config: { url: 'https://sms.example.com/send?apikey=abcd1234secret', token: 'gateway-token-12345678' } }).expect(200);
      const list = (await A().get('/messaging/providers').expect(200)).body;
      expect(list.find((p: { code: string }) => p.code === 'webhook').config.url).toBe('https://sms.example.com/send?…');
      expect(JSON.stringify(list)).not.toContain('abcd1234secret');
    });
  });

  describe('sending', () => {
    beforeAll(() => useMock());

    it('logs every message by kind with the number masked, never shows its parameters, and keeps codes encrypted', async () => {
      const driver = await world.ownerDriver();
      const code = (await ctx.api().post('/auth/otp/request', { phone: driver.phone }).expect(200)).body.devCode as string;
      const [row] = await rows({ toPhone: driver.phone });
      expect(row).toMatchObject({ kind: 'LOGIN_CODE', channel: 'SMS', status: 'SENT', providerCode: 'mock', attempts: 1, relatedType: 'OTP' });
      expect(row.expiresAt).not.toBeNull();
      expect(row.paramsEnc).not.toContain(code);
      expect(MockMessaging.outbox.at(-1)).toMatchObject({ to: driver.phone, kind: 'LOGIN_CODE', channel: 'SMS', message: expect.stringContaining(code) });

      const ops = await ctx.staff('OPS');
      const log = (await ctx.api(ops.token).get(`/messages?phone=${driver.phone}`).expect(200)).body;
      expect(log.total).toBe(1);
      expect(log.items[0]).toMatchObject({ kind: 'LOGIN_CODE', to: `******${driver.phone.slice(-4)}`, status: 'SENT' });
      expect(JSON.stringify(log)).not.toContain(code);
      expect(JSON.stringify(log)).not.toContain(driver.phone);
      const finance = await ctx.staff('FINANCE');
      await ctx.api(finance.token).get('/messages').expect(403);
    });

    it('sends by WhatsApp first when the install chooses it, keeping codes on SMS unless allowed', async () => {
      await setMessaging({ whatsappFirst: true });
      const to = phone();
      expect(await sendTo(to)).toBe(true);
      expect((await rows({ toPhone: to }))[0].channel).toBe('WHATSAPP');
      const driver = await world.ownerDriver();
      await ctx.api().post('/auth/otp/request', { phone: driver.phone }).expect(200);
      expect((await rows({ toPhone: driver.phone }))[0].channel).toBe('SMS');
      await setMessaging({ whatsappFirst: true, codesOverWhatsapp: true });
      await ctx.api().post('/auth/otp/request', { phone: driver.phone }).expect(200);
      expect((await rows({ toPhone: driver.phone })).map((r) => r.channel)).toEqual(['SMS', 'WHATSAPP']);
    });

    it('keeps a message as sent when the provider repeats an id it gave before, without sending it again', async () => {
      const spy = jest.spyOn(MockMessaging.prototype, 'send').mockResolvedValue({ providerRef: `MOCK-same-${phone()}` });
      try {
        const [a, b] = [phone(), phone()];
        expect(await sendTo(a)).toBe(true);
        expect(await sendTo(b)).toBe(true);
        expect(spy).toHaveBeenCalledTimes(2);
        expect((await rows({ toPhone: b }))[0]).toMatchObject({ status: 'SENT', attempts: 1, providerRef: null, providerCode: 'mock' });
        expect((await rows({ toPhone: a }))[0].providerRef).toMatch(/^MOCK-same-/);
      } finally {
        spy.mockRestore();
      }
    });

    it('records a number that is not a mobile as failed without throwing', async () => {
      expect(await notifier().send('PARTNER_NUMBER', '022-5555 1234')).toBe(false);
      const [row] = await rows({ toPhone: '02255551234' });
      expect(row).toMatchObject({ status: 'FAILED', lastError: 'Not an Indian mobile number', attempts: 0 });
    });
  });

  describe('failures', () => {
    afterEach(() => useMock());

    it('tries a temporary failure again on the configured steps, then gives up, and staff can send it again', async () => {
      await useMock({ unreachable: true });
      const to = phone();
      expect(await sendTo(to)).toBe(false);
      let [m] = await rows({ toPhone: to });
      expect(m).toMatchObject({ status: 'QUEUED', attempts: 1, lastError: expect.stringContaining('unreachable') });
      const wait = m.nextAttemptAt!.getTime() - Date.now();
      expect(wait).toBeGreaterThan(50_000);
      expect(wait).toBeLessThanOrEqual(60_000);
      // Not yet due: nothing happens.
      await notifier().runDue(new Date());
      expect((await rows({ toPhone: to }))[0].attempts).toBe(1);
      await notifier().runDue(new Date(Date.now() + 2 * 60_000));
      [m] = await rows({ toPhone: to });
      expect(m).toMatchObject({ status: 'QUEUED', attempts: 2 });
      expect(m.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(4 * 60_000);
      await notifier().runDue(new Date(Date.now() + 10 * 60_000));
      [m] = await rows({ toPhone: to });
      expect(m).toMatchObject({ status: 'FAILED', attempts: 3, nextAttemptAt: null });

      await useMock();
      const ops = await ctx.staff('OPS');
      const again = (await ctx.api(ops.token).post(`/messages/${m.id}/retry`).expect(200)).body;
      expect(again).toMatchObject({ status: 'SENT', attempts: 1 });
      expect((await ctx.api(ops.token).post(`/messages/${m.id}/retry`).expect(409)).body.code).toBe('NOT_FAILED');
    });

    it('fails at once when the provider refuses for good, and moves a failed WhatsApp message to SMS once', async () => {
      await useMock({ failChannels: ['SMS'] });
      const smsOnly = phone();
      expect(await sendTo(smsOnly)).toBe(false);
      expect(await rows({ toPhone: smsOnly })).toMatchObject([{ status: 'FAILED', attempts: 1, channel: 'SMS' }]);

      await useMock({ failChannels: ['WHATSAPP'] });
      await setMessaging({ whatsappFirst: true });
      const to = phone();
      expect(await sendTo(to)).toBe(true);
      const [wa, sms] = await rows({ toPhone: to });
      expect(wa).toMatchObject({ channel: 'WHATSAPP', status: 'FAILED' });
      expect(sms).toMatchObject({ channel: 'SMS', status: 'SENT', fallbackOfId: wa.id, paramsEnc: wa.paramsEnc });
      expect(MockMessaging.outbox.filter((o) => o.to === to).map((o) => o.channel)).toEqual(['SMS']);
      // The WhatsApp row stays failed, but the person has the SMS: retrying it would send a second copy.
      expect((await A().post(`/messages/${wa.id}/retry`).expect(409)).body.code).toBe('FELL_BACK');
    });

    it('drops an older code still waiting to be retried when a newer one is sent', async () => {
      await useMock({ unreachable: true });
      const driver = await world.ownerDriver();
      await ctx.api().post('/auth/otp/request', { phone: driver.phone }).expect(200);
      await ctx.api().post('/auth/otp/request', { phone: driver.phone }).expect(200);
      const [older, newer] = await rows({ toPhone: driver.phone });
      expect(older).toMatchObject({ status: 'FAILED', lastError: 'A newer code was sent' });
      expect(newer).toMatchObject({ status: 'QUEUED', attempts: 1 });
    });

    it('fails a message it cannot read instead of leaving it mid-send', async () => {
      await ctx.prisma.messagingAccount.update({ where: { code: 'mock' }, data: { configEnc: 'not-a-sealed-value' } });
      const to = phone();
      expect(await sendTo(to)).toBe(false);
      expect((await rows({ toPhone: to }))[0]).toMatchObject({ status: 'FAILED', lastError: 'The message or the provider settings could not be read' });
    });

    it('does not resend a one-time code', async () => {
      await useMock({ failChannels: ['SMS'] });
      const driver = await world.ownerDriver();
      await ctx.api().post('/auth/otp/request', { phone: driver.phone }).expect(200);
      const [m] = await rows({ toPhone: driver.phone });
      expect(m.status).toBe('FAILED');
      expect((await A().post(`/messages/${m.id}/retry`).expect(409)).body.code).toBe('CODE_NOT_RESENT');
    });

    it('frees a message left mid-send by a crash, skips an expired code, and drops log rows past the retention period', async () => {
      const to = phone();
      await sendTo(to);
      const [m] = await rows({ toPhone: to });
      await ctx.prisma.message.update({ where: { id: m.id }, data: { status: 'SENDING' } });
      await ctx.prisma.$executeRaw`UPDATE "Message" SET "updatedAt" = now() - interval '5 minutes' WHERE id = ${m.id}`;
      await notifier().runDue(new Date());
      expect((await ctx.prisma.message.findUniqueOrThrow({ where: { id: m.id } })).status).toBe('SENT');

      // Freed after a crash once too often: it stops rather than loop for ever.
      const looping = phone();
      await sendTo(looping);
      const [l] = await rows({ toPhone: looping });
      await ctx.prisma.message.update({ where: { id: l.id }, data: { status: 'SENDING', attempts: 3 } });
      await ctx.prisma.$executeRaw`UPDATE "Message" SET "updatedAt" = now() - interval '5 minutes' WHERE id = ${l.id}`;
      const outboxBefore = MockMessaging.outbox.length;
      await notifier().runDue(new Date());
      expect(await ctx.prisma.message.findUniqueOrThrow({ where: { id: l.id } })).toMatchObject({ status: 'FAILED', lastError: 'Tried too many times', attempts: 4 });
      expect(MockMessaging.outbox.length).toBe(outboxBefore);

      // A push left mid-send is closed (push is not retried).
      const p = await ctx.prisma.message.create({ data: { kind: 'NEW_OFFER', channel: 'PUSH', userId: admin.id, paramsEnc: m.paramsEnc, status: 'SENDING', attempts: 1 } });
      await ctx.prisma.$executeRaw`UPDATE "Message" SET "updatedAt" = now() - interval '5 minutes' WHERE id = ${p.id}`;
      await notifier().runDue(new Date());
      expect(await ctx.prisma.message.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: 'FAILED', lastError: 'Interrupted while sending' });

      const code = await ctx.prisma.message.create({ data: { kind: 'LOGIN_CODE', channel: 'SMS', toPhone: phone(), paramsEnc: m.paramsEnc, expiresAt: new Date(Date.now() - 1000), nextAttemptAt: new Date() } });
      await notifier().runDue(new Date());
      expect(await ctx.prisma.message.findUniqueOrThrow({ where: { id: code.id } })).toMatchObject({ status: 'FAILED', lastError: expect.stringContaining('expired') });

      await ctx.prisma.message.update({ where: { id: m.id }, data: { createdAt: new Date(Date.now() - 91 * 86_400_000) } });
      const { purged } = await notifier().runDue(new Date());
      expect(purged).toBeGreaterThanOrEqual(1);
      expect(await ctx.prisma.message.findUnique({ where: { id: m.id } })).toBeNull();
    });
  });

  describe('delivery reports', () => {
    beforeAll(() => useMock());

    it('moves status forward on signed reports, once each, and falls back to SMS when WhatsApp reports a failure', async () => {
      const to = phone();
      await sendTo(to);
      const ref = (await rows({ toPhone: to }))[0].providerRef!;
      expect((await report([{ ref, status: 'delivered' }], 'wrong').expect(401)).body.code).toBe('BAD_SIGNATURE');
      expect((await report([{ ref, status: 'delivered' }]).expect(200)).body).toEqual({ received: 1, applied: 1 });
      expect((await report([{ ref, status: 'delivered' }]).expect(200)).body).toEqual({ received: 1, applied: 0 });
      // A failure after delivery is ignored; read moves on.
      await report([{ ref, status: 'failed' }]).expect(200);
      await report([{ ref, status: 'read' }, { ref: 'MOCK-unknown', status: 'read' }]).expect(200);
      const [m] = await rows({ toPhone: to });
      expect(m.status).toBe('READ');
      expect(m.deliveredAt).not.toBeNull();

      await setMessaging({ whatsappFirst: true });
      const wa = phone();
      await sendTo(wa);
      const waRef = (await rows({ toPhone: wa }))[0].providerRef!;
      await report([{ ref: waRef, status: 'failed', error: 'User is not on WhatsApp' }]).expect(200);
      expect((await rows({ toPhone: wa })).map((r) => [r.channel, r.status, r.lastError])).toEqual([['WHATSAPP', 'FAILED', 'User is not on WhatsApp'], ['SMS', 'SENT', null]]);
      // A repeated failure report does not send a second SMS.
      await report([{ ref: waRef, status: 'failed' }]).expect(200);
      expect(await rows({ toPhone: wa })).toHaveLength(2);
    });

    it('answers an unknown or switched-off provider like a bad signature, and refuses a body it cannot read', async () => {
      await request(ctx.app.getHttpServer()).post('/api/v1/messaging/nobody/webhook').send({}).expect(401);
      await request(ctx.app.getHttpServer()).post('/api/v1/messaging/webhook/webhook').send({}).expect(401);
      await request(ctx.app.getHttpServer()).post('/api/v1/messaging/NOT!VALID/webhook').send({}).expect(401);
      // Switched off, though it has a secret and the report is signed with it.
      const to = phone();
      await sendTo(to);
      const ref = (await rows({ toPhone: to }))[0].providerRef!;
      await useMock({}, false);
      try {
        expect((await report([{ ref, status: 'delivered' }]).expect(401)).body.code).toBe('BAD_SIGNATURE');
      } finally {
        await useMock();
      }
      expect((await rows({ toPhone: to }))[0].status).toBe('SENT');
      const raw = JSON.stringify({ nothing: true });
      const bad = await request(ctx.app.getHttpServer()).post('/api/v1/messaging/mock/webhook').set('Content-Type', 'application/json').set('X-Mock-Signature', MockMessaging.sign(raw, SECRET)).send(raw);
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('BAD_EVENT');
    });
  });

  describe('push', () => {
    async function bookingLogin() {
      await A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
      const ph = phone();
      const r = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
      const t = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: r.devCode, name: 'Asha Rao', termsVersion: 'v1' }).expect(200)).body;
      const user = await ctx.prisma.user.findUniqueOrThrow({ where: { phone: ph } });
      return { token: t.accessToken as string, refresh: t.refreshToken as string, user };
    }

    it('takes subscriptions from any login, only for browser push services, and lets each login remove only its own', async () => {
      const customer = await bookingLogin();
      const C = ctx.api(customer.token);
      expect((await C.get('/push/key').expect(200)).body).toMatchObject({ enabled: true });
      for (const endpoint of ['https://evil.example.com/push', 'http://fcm.googleapis.com/x/abcdefghijklmnop', 'https://fcm.googleapis.com:8443/x/abcdefghij', 'https://user:pw@fcm.googleapis.com/x/abcdefghij']) {
        expect((await C.post('/me/push-subscriptions', { endpoint, keys: KEYS }).expect(400)).body.code).toBe('BAD_PUSH_ENDPOINT');
      }
      await C.post('/me/push-subscriptions', { endpoint: FCM('c1'), keys: { p256dh: 'not base64!', auth: KEYS.auth } }).expect(400);
      await C.post('/me/push-subscriptions', { endpoint: FCM('c1'), keys: KEYS }).expect(201);
      await C.post('/me/push-subscriptions', { endpoint: FCM('c1'), keys: KEYS }).expect(201);
      expect(await ctx.prisma.pushSubscription.count({ where: { userId: customer.user.id } })).toBe(1);
      const ops = await ctx.staff('OPS');
      expect((await ctx.api(ops.token).del('/me/push-subscriptions').send({ endpoint: FCM('c1') }).expect(200)).body).toEqual({ removed: 0 });
      // A login keeps at most ten browsers: the oldest go.
      for (let i = 0; i < 11; i++) await C.post('/me/push-subscriptions', { endpoint: FCM(`many-${i}`), keys: KEYS }).expect(201);
      expect(await ctx.prisma.pushSubscription.count({ where: { userId: customer.user.id } })).toBe(10);
      expect(await ctx.prisma.pushSubscription.findUnique({ where: { endpoint: FCM('c1') } })).toBeNull();
      expect((await C.del('/me/push-subscriptions').send({ endpoint: FCM('many-10') }).expect(200)).body).toEqual({ removed: 1 });
      // The audit log keeps neither the address nor the keys (with them anyone could take the subscription over).
      const row = await auditOf('/me/push-subscriptions');
      expect(JSON.stringify(row?.data)).not.toContain('fcm.googleapis.com');
      expect(JSON.stringify(row?.data)).not.toContain(KEYS.p256dh);
    });

    it("forgets this browser's subscription when the login signs out on it", async () => {
      const customer = await bookingLogin();
      await ctx.api(customer.token).post('/me/push-subscriptions', { endpoint: FCM('shared'), keys: KEYS }).expect(201);
      await ctx.api(customer.token).post('/me/push-subscriptions', { endpoint: FCM('own-phone'), keys: KEYS }).expect(201);
      await ctx.api().post('/auth/logout', { refreshToken: customer.refresh, pushEndpoint: FCM('shared') }).expect(200);
      const left = await ctx.prisma.pushSubscription.findMany({ where: { userId: customer.user.id } });
      expect(left.map((s) => s.endpoint)).toEqual([FCM('own-phone')]);
    });

    it("pushes the customer's milestones and the driver's new trip, forgets a browser that has gone, and stops when switched off", async () => {
      const customer = await bookingLogin();
      await ctx.api(customer.token).post('/me/push-subscriptions', { endpoint: FCM('cust-a'), keys: KEYS }).expect(201);
      await ctx.api(customer.token).post('/me/push-subscriptions', { endpoint: FCM('cust-gone'), keys: KEYS }).expect(201);
      MockPushTransport.gone.add(FCM('cust-gone'));
      const owner = await world.ownerDriver();
      const driverToken = await ctx.tokenForParty(owner.id);
      await ctx.api(driverToken).post('/me/push-subscriptions', { endpoint: FCM('driver'), keys: KEYS }).expect(201);
      const vehicle = await world.vehicle(owner.id);
      const order = await world.order(customer.user.partyId!);
      const { trip } = (await A().post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1_000_00 }).expect(201)).body;
      const push = ctx.app.get(PushService);
      await push.settled();
      expect(MockPushTransport.sent.filter((s) => s.endpoint === FCM('driver')).map((s) => s.payload)).toEqual([expect.objectContaining({ kind: 'TRIP_ASSIGNED', title: 'New trip', body: expect.stringContaining(trip.tripNo) })]);

      const D = ctx.api(driverToken);
      for (const to of ['AT_PICKUP', 'LOADED', 'IN_TRANSIT']) await D.post(`/trips/${trip.id}/transition`, { to }).expect(201);
      await push.settled();
      expect(MockPushTransport.sent.filter((s) => s.endpoint === FCM('cust-a')).map((s) => s.payload.kind)).toEqual(['IN_TRANSIT']);
      expect(await ctx.prisma.pushSubscription.findUnique({ where: { endpoint: FCM('cust-gone') } })).toBeNull();
      const pushRows = await rows({ channel: 'PUSH', userId: customer.user.id });
      expect(pushRows).toMatchObject([{ kind: 'IN_TRANSIT', status: 'SENT', toPhone: null }]);

      await setMessaging({ push: false });
      const before = MockPushTransport.sent.length;
      expect(await push.send([customer.user.id], 'DELIVERED', { orderNo: order.orderNo })).toBe(0);
      expect(MockPushTransport.sent.length).toBe(before);
      expect(await rows({ channel: 'PUSH', userId: customer.user.id })).toHaveLength(1);
    });
  });
});
