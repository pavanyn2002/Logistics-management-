import request from 'supertest';
import { MockVoice } from '../src/voice/mock';
import { VoiceService } from '../src/modules/voice';
import { Ctx, World, phone, start } from './helpers';

/** Masked calling between a trip's driver and its customer or consignee (PRD CTL-5; task L15b). */
describe('masked calling', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const A = () => ctx.api(admin.token);
  const SECRET = 'voice-callback-secret-123';
  const VIRTUAL = '08047112233';

  const useMock = (config: object = {}, enabled = true) => A().put('/voice/providers/mock', { enabled, config: { virtualNumber: VIRTUAL, ...config }, webhookSecret: SECRET }).expect(200);
  const setVoice = (value: object) => A().put('/settings/voice', { value }).expect(200);
  const signed = (path: string, body: object, secret = SECRET) => {
    const raw = JSON.stringify(body);
    return request(ctx.app.getHttpServer()).post(`/api/v1/voice/mock/${path}`).set('Content-Type', 'application/json').set('X-Mock-Signature', MockVoice.sign(raw, secret)).send(raw);
  };
  const dialIn = (from: string, callId = `IN-${phone()}`) => signed('connect', { callId, from: `+91${from}` });
  const lastBridge = () => MockVoice.bridged.at(-1)!;

  /** A trip with a driver, a customer with a phone, and a consignee. */
  async function liveTrip() {
    const customerPhone = phone();
    const t = await world.assigned({ customer: { phone: customerPhone } });
    const order = await ctx.prisma.order.findUniqueOrThrow({ where: { id: t.order.id } });
    const driverToken = await ctx.tokenForParty(t.owner.id);
    return { ...t, customerPhone, consigneePhone: order.consigneePhone!, driverPhone: t.owner.phone as string, D: ctx.api(driverToken) };
  }
  const setTrip = (id: string, status: string) => ctx.prisma.trip.update({ where: { id }, data: { status: status as never } });

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
  });
  afterAll(() => ctx.close());
  afterEach(() => setVoice({ recording: false, maxCallMinutes: 15 }));

  it('lets an admin set a provider up with its virtual number, audited, token hidden', async () => {
    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).put('/voice/providers/mock', { enabled: true, config: { virtualNumber: VIRTUAL } }).expect(403);
    expect((await A().put('/voice/providers/mock', { enabled: true, config: { virtualNumber: '123' } }).expect(400)).body.code).toBe('BAD_PROVIDER_CONFIG');
    await A().put('/voice/providers/webhook', { enabled: true, config: { url: 'https://voice.example.com/bridge?key=abc123', token: 'voice-token-12345678', virtualNumber: VIRTUAL } }).expect(200);
    await useMock();
    const list = (await ctx.api(ops.token).get('/voice/providers').expect(200)).body;
    expect(list.find((p: { code: string }) => p.code === 'webhook')).toMatchObject({ enabled: false, config: { token: '…5678', url: 'https://voice.example.com/bridge?…', virtualNumber: VIRTUAL } });
    expect(list.find((p: { code: string }) => p.code === 'mock')).toMatchObject({ enabled: true, hasWebhookSecret: true });
    expect(JSON.stringify(list)).not.toContain('voice-token-12345678');
    await new Promise((r) => setTimeout(r, 200));
    const row = await ctx.prisma.auditLog.findFirst({ where: { path: { endsWith: '/voice/providers/webhook' } } });
    expect(row?.data).toMatchObject({ config: { token: '[redacted]' } });
  });

  describe('from the apps', () => {
    beforeAll(() => useMock());

    it("rings the driver, then the customer or consignee, through the virtual number, without telling either the other's number", async () => {
      const t = await liveTrip();
      const res = (await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CONSIGNEE' }).expect(201)).body;
      expect(res).toMatchObject({ status: 'REQUESTED', callerId: VIRTUAL });
      expect(JSON.stringify(res)).not.toContain(t.consigneePhone);
      expect(lastBridge()).toMatchObject({ from: `91${t.driverPhone}`, to: `91${t.consigneePhone}`, callerId: VIRTUAL, record: false, maxSeconds: 900, announce: null, reference: res.callId });
      await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CUSTOMER' }).expect(201);
      expect(lastBridge().to).toBe(`91${t.customerPhone}`);
      expect(await ctx.prisma.call.findUniqueOrThrow({ where: { id: res.callId } })).toMatchObject({ tripId: t.trip.id, direction: 'BRIDGE', fromParty: 'DRIVER', toParty: 'CONSIGNEE', status: 'REQUESTED', providerCode: 'mock' });
      await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'DRIVER' }).expect(400);
    });

    it("refuses another driver's trip, and any trip that is not in progress", async () => {
      const t = await liveTrip();
      const other = await world.ownerDriver();
      await ctx.api(await ctx.tokenForParty(other.id)).post(`/trips/${t.trip.id}/calls`, { to: 'CUSTOMER' }).expect(404);
      const staff = await ctx.staff('OPS');
      await ctx.api(staff.token).post(`/trips/${t.trip.id}/calls`, { to: 'CUSTOMER' }).expect(403);
      for (const status of ['POD_SUBMITTED', 'CANCELLED']) {
        await setTrip(t.trip.id, status);
        expect((await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CUSTOMER' }).expect(409)).body.code).toBe('TRIP_NOT_LIVE');
      }
      await setTrip(t.trip.id, 'UNLOADED');
      await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CUSTOMER' }).expect(201);
    });

    it('says so when the other side has no mobile number, calling is not set up, or the provider fails', async () => {
      const t = await world.assigned();
      const D = ctx.api(await ctx.tokenForParty(t.owner.id));
      expect((await D.post(`/trips/${t.trip.id}/calls`, { to: 'CUSTOMER' }).expect(409)).body.code).toBe('NO_NUMBER');

      const live = await liveTrip();
      await useMock({ unreachable: true });
      expect((await live.D.post(`/trips/${live.trip.id}/calls`, { to: 'CUSTOMER' }).expect(502)).body.code).toBe('CALL_FAILED');
      const [failed] = await ctx.prisma.call.findMany({ where: { tripId: live.trip.id } });
      expect(failed).toMatchObject({ status: 'FAILED', lastError: expect.stringContaining('unreachable') });
      expect(failed.endedAt).not.toBeNull();

      await useMock({}, false);
      expect((await live.D.post(`/trips/${live.trip.id}/calls`, { to: 'CUSTOMER' }).expect(503)).body.code).toBe('VOICE_NOT_SET_UP');
      await useMock();
    });

    it("lets a booking customer call their order's driver, and nobody else's", async () => {
      await A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
      const ph = phone();
      const r = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
      const tokens = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: r.devCode, name: 'Asha Rao', termsVersion: 'v1' }).expect(200)).body;
      const C = ctx.api(tokens.accessToken);
      const user = await ctx.prisma.user.findUniqueOrThrow({ where: { phone: ph } });
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      const order = await world.order(user.partyId!);
      expect((await C.post(`/booking/orders/${order.id}/call`).expect(409)).body.code).toBe('TRIP_NOT_LIVE');
      await A().post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1_000_00 }).expect(201);
      const res = (await C.post(`/booking/orders/${order.id}/call`).expect(201)).body;
      expect(res).toMatchObject({ callerId: VIRTUAL });
      expect(lastBridge()).toMatchObject({ from: `91${ph}`, to: `91${owner.phone}` });
      expect(JSON.stringify(res)).not.toContain(owner.phone);

      const other = await liveTrip();
      await C.post(`/booking/orders/${other.order.id}/call`).expect(404);
      // Partner logins cannot use the booking route.
      await other.D.post(`/booking/orders/${other.order.id}/call`).expect(403);

      // Booking closed, or the login deactivated: stopped at once, not when its access token runs out.
      await A().put('/settings/channels', { value: { bookingEnabled: false } }).expect(200);
      expect((await C.post(`/booking/orders/${order.id}/call`).expect(403)).body.code).toBe('CHANNEL_CLOSED');
      await A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
      await ctx.prisma.user.update({ where: { id: user.id }, data: { active: false } });
      await C.post(`/booking/orders/${order.id}/call`).expect(401);
    });
  });

  describe('dialling the virtual number', () => {
    beforeAll(() => useMock());

    it('connects the consignee and the customer to the driver, and the driver to the customer before loading and the consignee after', async () => {
      const t = await liveTrip();
      // The driver's phone shows the virtual number, never the consignee's.
      expect((await dialIn(t.consigneePhone).expect(200)).body).toEqual({ connect: `91${t.driverPhone}`, callerId: VIRTUAL, record: false, maxSeconds: 900, announce: null });
      expect((await dialIn(t.customerPhone).expect(200)).body.connect).toBe(`91${t.driverPhone}`);
      expect((await dialIn(t.driverPhone).expect(200)).body.connect).toBe(`91${t.customerPhone}`);
      await setTrip(t.trip.id, 'IN_TRANSIT');
      expect((await dialIn(t.driverPhone).expect(200)).body.connect).toBe(`91${t.consigneePhone}`);
      const calls = await ctx.prisma.call.findMany({ where: { tripId: t.trip.id, direction: 'INBOUND' }, orderBy: { createdAt: 'asc' } });
      expect(calls.map((c) => [c.fromParty, c.toParty])).toEqual([['CONSIGNEE', 'DRIVER'], ['CUSTOMER', 'DRIVER'], ['DRIVER', 'CUSTOMER'], ['DRIVER', 'CONSIGNEE']]);
    });

    it('refuses a stranger and a finished trip, logging the attempt, and answers a repeated question the same way', async () => {
      const stranger = phone();
      expect((await dialIn(stranger).expect(200)).body).toMatchObject({ connect: null, announce: expect.stringContaining('trips in progress') });
      expect(await ctx.prisma.call.findFirst({ where: { fromPhone: stranger } })).toMatchObject({ status: 'REFUSED', tripId: null, toPhone: null });

      const t = await liveTrip();
      await setTrip(t.trip.id, 'POD_SUBMITTED');
      expect((await dialIn(t.consigneePhone).expect(200)).body.connect).toBeNull();

      await setTrip(t.trip.id, 'AT_DROP');
      const callId = `IN-repeat-${phone()}`;
      const first = (await dialIn(t.consigneePhone, callId).expect(200)).body;
      await setTrip(t.trip.id, 'POD_SUBMITTED');
      expect((await dialIn(t.consigneePhone, callId).expect(200)).body).toEqual(first);
      expect(await ctx.prisma.call.count({ where: { providerRef: callId } })).toBe(1);
      // The same call id from another number is not given the first caller's connection.
      expect((await dialIn(phone(), callId).expect(200)).body.connect).toBeNull();
    });

    it('stops a number that keeps calling', async () => {
      const t = await liveTrip();
      await ctx.prisma.call.createMany({ data: Array.from({ length: 30 }, () => ({ direction: 'INBOUND' as const, fromPhone: t.consigneePhone, providerCode: 'mock', status: 'REFUSED' as const })) });
      expect((await dialIn(t.consigneePhone).expect(200)).body.connect).toBeNull();
      expect((await ctx.prisma.call.findFirst({ where: { fromPhone: t.consigneePhone, providerRef: { not: null } } }))?.lastError).toBe('Too many calls from this number');
    });

    it('skips a live trip with no driver of ours (run by a carrier) and reaches the next', async () => {
      const a = await liveTrip();
      const b = await liveTrip();
      await ctx.prisma.order.update({ where: { id: b.order.id }, data: { consigneePhone: a.consigneePhone } });
      await ctx.prisma.trip.update({ where: { id: b.trip.id }, data: { driverId: null, vehicleId: null, status: 'AT_PICKUP' } });
      expect((await dialIn(a.consigneePhone).expect(200)).body.connect).toBe(`91${a.driverPhone}`);
    });

    it('reaches the most recently active of several live trips', async () => {
      const a = await liveTrip();
      const b = await liveTrip();
      // The same consignee on both; trip b moved last.
      await ctx.prisma.order.update({ where: { id: a.order.id }, data: { consigneePhone: b.consigneePhone } });
      await setTrip(b.trip.id, 'AT_PICKUP');
      expect((await dialIn(b.consigneePhone).expect(200)).body.connect).toBe(`91${b.driverPhone}`);
      await setTrip(a.trip.id, 'AT_PICKUP');
      expect((await dialIn(b.consigneePhone).expect(200)).body.connect).toBe(`91${a.driverPhone}`);
    });

    it('records only when the install says so, and then tells the caller first', async () => {
      await setVoice({ recording: true, maxCallMinutes: 5 });
      const t = await liveTrip();
      expect((await dialIn(t.consigneePhone).expect(200)).body).toMatchObject({ record: true, maxSeconds: 300, announce: expect.stringContaining('recorded') });
      await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CUSTOMER' }).expect(201);
      expect(lastBridge()).toMatchObject({ record: true, maxSeconds: 300, announce: expect.stringContaining('recorded') });
    });

    it('answers an unknown, switched-off or wrongly signed provider like a bad signature, and refuses a body it cannot read', async () => {
      await request(ctx.app.getHttpServer()).post('/api/v1/voice/nobody/connect').send({}).expect(401);
      await request(ctx.app.getHttpServer()).post('/api/v1/voice/NOT!VALID/connect').send({}).expect(401);
      expect((await signed('connect', { callId: 'x', from: '9845012345' }, 'wrong-secret').expect(401)).body.code).toBe('BAD_SIGNATURE');
      expect((await signed('connect', { from: '9845012345' }).expect(400)).body.code).toBe('BAD_EVENT');
      await useMock({}, false);
      try {
        await dialIn(phone()).expect(401);
      } finally {
        await useMock();
      }
    });
  });

  describe('status reports and the log', () => {
    beforeAll(() => useMock());

    it('moves a call forward only, keeps its length, and keeps a recording link only when recording was on', async () => {
      const t = await liveTrip();
      const { callId } = (await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CONSIGNEE' }).expect(201)).body;
      const ref = lastBridge().providerRef;
      expect((await signed('webhook', { reports: [{ id: ref, status: 'ringing' }] }).expect(200)).body).toEqual({ received: 1, applied: 1 });
      await signed('webhook', { reports: [{ id: ref, status: 'answered' }] }).expect(200);
      await signed('webhook', { reports: [{ id: ref, status: 'completed', durationSec: 74, recordingUrl: 'https://rec.example.com/1.mp3' }] }).expect(200);
      expect((await signed('webhook', { reports: [{ id: ref, status: 'ringing' }, { id: ref, status: 'failed' }, { id: 'unknown', status: 'completed' }] }).expect(200)).body).toEqual({ received: 3, applied: 0 });
      const call = await ctx.prisma.call.findUniqueOrThrow({ where: { id: callId } });
      expect(call).toMatchObject({ status: 'COMPLETED', durationSec: 74, recordingUrl: null });
      expect(call.answeredAt).not.toBeNull();
      expect(call.endedAt).not.toBeNull();

      await setVoice({ recording: true });
      await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CONSIGNEE' }).expect(201);
      const rec = lastBridge();
      await signed('webhook', { reports: [{ id: rec.providerRef, status: 'completed', durationSec: 12, recordingUrl: 'https://rec.example.com/2.mp3' }] }).expect(200);
      expect(await ctx.prisma.call.findUniqueOrThrow({ where: { id: rec.reference } })).toMatchObject({ recorded: true, recordingUrl: 'https://rec.example.com/2.mp3', answeredAt: expect.any(Date) });
      expect((await signed('webhook', { reports: [{ id: ref, status: 'exploded' }] }).expect(400)).body.code).toBe('BAD_EVENT');

      // The length and the recording often come in a later report, after the final status.
      await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CONSIGNEE' }).expect(201);
      const late = lastBridge();
      await signed('webhook', { reports: [{ id: late.providerRef, status: 'completed' }] }).expect(200);
      expect((await signed('webhook', { reports: [{ id: late.providerRef, status: 'completed', durationSec: 40, recordingUrl: 'https://rec.example.com/3.mp3' }] }).expect(200)).body).toEqual({ received: 1, applied: 1 });
      expect(await ctx.prisma.call.findUniqueOrThrow({ where: { id: late.reference } })).toMatchObject({ durationSec: 40, recordingUrl: 'https://rec.example.com/3.mp3' });

      // "Completed" with no length was never answered.
      await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CONSIGNEE' }).expect(201);
      const unanswered = lastBridge();
      await signed('webhook', { reports: [{ id: unanswered.providerRef, status: 'completed', durationSec: 0 }] }).expect(200);
      expect((await ctx.prisma.call.findUniqueOrThrow({ where: { id: unanswered.reference } })).answeredAt).toBeNull();

      // A report that comes before the provider's id was saved still matches by our call id.
      await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CONSIGNEE' }).expect(201);
      const early = lastBridge();
      await ctx.prisma.call.update({ where: { id: early.reference }, data: { providerRef: null } });
      expect((await signed('webhook', { reports: [{ id: 'not-saved-yet', reference: early.reference, status: 'busy' }] }).expect(200)).body.applied).toBe(1);
      expect((await ctx.prisma.call.findUniqueOrThrow({ where: { id: early.reference } })).status).toBe('BUSY');

      // Operations see that there is a recording; only admins get the link.
      const ops = await ctx.staff('OPS');
      const opsView = (await ctx.api(ops.token).get(`/calls?tripId=${t.trip.id}`).expect(200)).body.items.find((c: { id: string }) => c.id === rec.reference);
      expect(opsView).toMatchObject({ hasRecording: true, recordingUrl: null });
      const adminView = (await A().get(`/calls?tripId=${t.trip.id}`).expect(200)).body.items.find((c: { id: string }) => c.id === rec.reference);
      expect(adminView.recordingUrl).toBe('https://rec.example.com/2.mp3');
    });

    it('shows staff the log with numbers masked, and the tracking page the number to dial only while the trip is live', async () => {
      const t = await liveTrip();
      await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CONSIGNEE' }).expect(201);
      const ops = await ctx.staff('OPS');
      const log = (await ctx.api(ops.token).get(`/calls?tripId=${t.trip.id}`).expect(200)).body;
      expect(log.total).toBe(1);
      expect(log.items[0]).toMatchObject({ from: `******${t.driverPhone.slice(-4)}`, to: `******${t.consigneePhone.slice(-4)}`, fromParty: 'DRIVER', toParty: 'CONSIGNEE' });
      expect(JSON.stringify(log)).not.toContain(t.consigneePhone);
      const finance = await ctx.staff('FINANCE');
      await ctx.api(finance.token).get('/calls').expect(403);

      expect((await ctx.api().get(`/public/track/${t.trip.trackingToken}`).expect(200)).body.callNumber).toBe(VIRTUAL);
      await setTrip(t.trip.id, 'POD_SUBMITTED');
      expect((await ctx.api().get(`/public/track/${t.trip.trackingToken}`).expect(200)).body.callNumber).toBeNull();
    });

    it('drops call log rows past the retention period', async () => {
      const t = await liveTrip();
      const { callId } = (await t.D.post(`/trips/${t.trip.id}/calls`, { to: 'CUSTOMER' }).expect(201)).body;
      await ctx.prisma.call.update({ where: { id: callId }, data: { createdAt: new Date(Date.now() - 181 * 86_400_000) } });
      expect(await ctx.app.get(VoiceService).purge()).toBeGreaterThanOrEqual(1);
      expect(await ctx.prisma.call.findUnique({ where: { id: callId } })).toBeNull();
    });
  });
});
