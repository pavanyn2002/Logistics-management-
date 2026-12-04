import { MockPushTransport, PushService } from '../src/modules/push';
import { Ctx, World, inDays, phone, start } from './helpers';

/** Trip safeguards (PRD TRP-11 to TRP-15; task L21). */
describe('trip safeguards', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let blr: { id: string };
  let fareRuleId: string;

  const A = () => ctx.api(admin.token);
  const C = (token: string) => ctx.api(token);
  const KEYS = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };

  const PEENYA = { lat: 13.0285, lng: 77.5197 };
  const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };
  const JAYANAGAR = { lat: 12.925, lng: 77.5938 };
  /** About 110 m north of a place, and about 500 m north. */
  const near = (p: { lat: number; lng: number }) => ({ lat: p.lat + 0.001, lng: p.lng });
  const far = (p: { lat: number; lng: number }) => ({ lat: p.lat + 0.0045, lng: p.lng });
  const fix = (p: { lat: number; lng: number }, ageSec = 5) => ({ ...p, positionAt: new Date(Date.now() - ageSec * 1000).toISOString() });

  const SAFEGUARDS = { pickupCodeCity: true, pickupCodeIntercity: false, codeAttempts: 5, arrivalCheck: true, arrivalRadiusM: 200, positionMaxAgeSec: 90, failedDeliveryWaitMin: 20, dropChangeMinutes: 10 };
  const setSafeguards = (over: object = {}) => A().put('/settings/safeguards', { value: { ...SAFEGUARDS, ...over } }).expect(200);

  const sentTo = (to: string, kind?: string) => ctx.notifier.sent.filter((m) => m.to === to && (!kind || m.kind === kind));
  const lastTo = (to: string, kind?: string) => sentTo(to, kind).at(-1);

  async function signUp(over: object = {}) {
    const ph = phone();
    const r = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
    const t = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: r.devCode, name: 'Asha Rao', termsVersion: 'v1', ...over }).expect(200)).body;
    return { phone: ph, token: t.accessToken as string, partyId: t.user.partyId as string };
  }

  /** A same-city booking by a new customer, assigned to an owner-driver's Tata Ace. */
  async function cityTrip(opts: { customer?: object; driver?: object; consigneePhone?: string; hirePricePaise?: number | null } = {}) {
    const c = await signUp(opts.customer);
    const q = (await C(c.token).post('/booking/quotes', {
      serviceType: 'CITY_ON_DEMAND', weightKg: 300, vehicleType: 'TATA_ACE',
      pickupLat: PEENYA.lat, pickupLng: PEENYA.lng, pickupPincode: '560058', dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, dropPincode: '560003',
    }).expect(200)).body;
    const consigneePhone = opts.consigneePhone ?? phone();
    const order = (await C(c.token).post('/booking/orders', {
      quoteId: q.quoteId, pickupName: 'Asha', pickupAddress: '12, 2nd Stage, Peenya', dropName: 'Ravi', dropAddress: '4, Sampige Road', consigneePhone, material: 'Household goods', goodsAccepted: 'v1',
    }).expect(201)).body;
    const owner = await world.ownerDriver(opts.driver);
    const vehicle = await world.vehicle(owner.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
    const hire = opts.hirePricePaise === null ? {} : { hirePricePaise: opts.hirePricePaise ?? 400_00 };
    const res = (await A().post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, ...hire }).expect(201)).body;
    const D = C(await ctx.tokenForParty(owner.id));
    return { c, q, order, owner, vehicle, consigneePhone, tripId: res.trip.id as string, trackingToken: res.trip.trackingToken as string, D };
  }

  const code = async (tripId: string) => (await ctx.prisma.pickupCode.findUniqueOrThrow({ where: { tripId } })).code;
  const wrong = (right: string) => (right === '0000' ? '1111' : '0000');
  const status = async (tripId: string) => (await ctx.prisma.trip.findUniqueOrThrow({ where: { id: tripId } })).status;
  const events = async (tripId: string, type: string) => ctx.prisma.tripEvent.findMany({ where: { tripId, type }, orderBy: { createdAt: 'asc' } });

  /** Drives a city trip from assigned to the drop with a real-looking phone. */
  async function toDrop(t: Awaited<ReturnType<typeof cityTrip>>) {
    await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP', ...fix(near(PEENYA)) }).expect(201);
    await t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED', code: await code(t.tripId) }).expect(201);
    await t.D.post(`/trips/${t.tripId}/transition`, { to: 'IN_TRANSIT' }).expect(201);
    await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_DROP', ...fix(near(MALLESWARAM)) }).expect(201);
  }
  const waitAtDrop = (tripId: string, minutes: number) =>
    ctx.prisma.tripEvent.updateMany({ where: { tripId, toStatus: 'AT_DROP' }, data: { createdAt: new Date(Date.now() - minutes * 60_000) } });

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityOnDemand: true, cityScheduled: true } }).expect(200);
    await A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
    blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', pincodes: ['560'] }).expect(201);
    fareRuleId = (await A().post('/fare-rules', {
      cityId: blr.id, vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFarePaise: 250_00, includedKm: 2, perKmPaise: 25_00,
      perMinPaise: 2_00, minFarePaise: 300_00, waitingFreeMin: 20, waitingPerMinPaise: 3_00, returnChargeBps: 5000, validFrom: inDays(-30),
    }).expect(201)).body.id;
    await setSafeguards();
  });
  afterAll(() => ctx.close());

  describe('pickup handover code (TRP-11)', () => {
    it('gives a same-city trip a code that the sender gets and the driver never sees', async () => {
      const t = await cityTrip();
      const right = await code(t.tripId);
      expect(right).toMatch(/^\d{4}$/);
      expect(lastTo(t.c.phone, 'PICKUP_CODE')!.message).toContain(`: ${right}.`);
      expect((await C(t.c.token).get(`/booking/orders/${t.order.id}`).expect(200)).body.trip.pickupCode).toBe(right);

      const seen = (await t.D.get(`/trips/${t.tripId}`).expect(200)).body;
      expect(seen.pickupCode).toEqual({ required: true, attemptsLeft: 5 });
      const listed = (await t.D.get('/trips').expect(200)).body.items[0];
      expect(listed).not.toHaveProperty('pickupCode');
      const arrived = (await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP', ...fix(near(PEENYA)) }).expect(201)).body;
      expect(arrived).not.toHaveProperty('pickupCode');
      expect((await A().get(`/trips/${t.tripId}`).expect(200)).body.pickupCode).toEqual({ required: true, attemptsLeft: 5 });

      expect((await t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED' }).expect(422)).body.code).toBe('PICKUP_CODE_REQUIRED');
      expect((await t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED', code: wrong(right) }).expect(422)).body).toMatchObject({ code: 'BAD_PICKUP_CODE', details: { attemptsLeft: 4 } });
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED', code: '12345' }).expect(400);
      expect(await status(t.tripId)).toBe('AT_PICKUP');
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED', code: right }).expect(201);
      // Once loaded the customer no longer needs it shown.
      expect((await C(t.c.token).get(`/booking/orders/${t.order.id}`).expect(200)).body.trip.pickupCode).toBeNull();
      expect(await events(t.tripId, 'PICKUP_CODE_WRONG')).toHaveLength(1);
    });

    it('locks the code after too many wrong tries, and staff can only override with a reason', async () => {
      await setSafeguards({ codeAttempts: 3 });
      const t = await cityTrip();
      const right = await code(t.tripId);
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP', ...fix(near(PEENYA)) }).expect(201);
      // Guesses sent at once still count one by one: never more than the limit.
      const tries = await Promise.all([1, 2, 3, 4, 5].map(() => t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED', code: wrong(right) })));
      expect(tries.every((r) => ['BAD_PICKUP_CODE', 'PICKUP_CODE_LOCKED'].includes(r.body.code))).toBe(true);
      expect((await ctx.prisma.pickupCode.findUniqueOrThrow({ where: { tripId: t.tripId } })).fails).toBe(3);
      expect((await t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED', code: right }).expect(409)).body.code).toBe('PICKUP_CODE_LOCKED');
      // Locked says so, rather than asking for a code that would not be read.
      expect((await t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED' }).expect(409)).body.code).toBe('PICKUP_CODE_LOCKED');
      expect(await ctx.prisma.alert.count({ where: { type: 'PICKUP_CODE_LOCKED', subjectId: t.tripId } })).toBe(1);
      expect((await t.D.get(`/trips/${t.tripId}`).expect(200)).body.pickupCode).toEqual({ required: true, attemptsLeft: 0 });

      expect((await A().post(`/trips/${t.tripId}/transition`, { to: 'LOADED' }).expect(422)).body).toMatchObject({ code: 'OVERRIDE_REQUIRED', details: { safeguard: 'PICKUP_CODE' } });
      await A().post(`/trips/${t.tripId}/transition`, { to: 'LOADED', override: true }).expect(422);
      await A().post(`/trips/${t.tripId}/transition`, { to: 'LOADED', note: 'Sender confirmed by phone' }).expect(422);
      await A().post(`/trips/${t.tripId}/transition`, { to: 'LOADED', override: true, note: 'Sender confirmed by phone' }).expect(201);
      expect((await events(t.tripId, 'PICKUP_CODE_OVERRIDE'))[0]).toMatchObject({ actorId: admin.id, note: 'Loaded without the pickup code: Sender confirmed by phone' });
      await setSafeguards();
    });

    it('compares no more codes than the limit when guesses arrive at once, even with the right one among them', async () => {
      await setSafeguards({ codeAttempts: 3 });
      const t = await cityTrip();
      const right = await code(t.tripId);
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP', ...fix(near(PEENYA)) }).expect(201);
      const guesses = Array.from({ length: 29 }, (_, i) => String((Number(right) + 1 + i) % 10_000).padStart(4, '0'));
      const tries = await Promise.all([...guesses, right].map((c) => t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED', code: c })));
      const by = (code: string) => tries.filter((r) => r.body.code === code).length;
      const loaded = tries.filter((r) => r.status === 201).length;
      // At most three codes are compared; the rest are refused unread.
      expect(by('BAD_PICKUP_CODE') + loaded).toBeLessThanOrEqual(3);
      // The others are refused as locked (or, once loaded, as a step the trip has passed).
      expect(tries.filter((r) => r.status !== 201 && r.body.code !== 'BAD_PICKUP_CODE').every((r) => r.status === 409)).toBe(true);
      await setSafeguards();
    });

    it('lets staff load with the right code without an override, and resend the code until loading', async () => {
      const t = await cityTrip();
      const before = sentTo(t.c.phone, 'PICKUP_CODE').length;
      expect((await A().post(`/trips/${t.tripId}/pickup-code/resend`).expect(201)).body).toEqual({ sent: true, to: `******${t.c.phone.slice(-4)}` });
      expect(sentTo(t.c.phone, 'PICKUP_CODE')).toHaveLength(before + 1);
      await t.D.post(`/trips/${t.tripId}/pickup-code/resend`).expect(403);
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP', ...fix(near(PEENYA)) }).expect(201);
      await A().post(`/trips/${t.tripId}/transition`, { to: 'LOADED', code: await code(t.tripId) }).expect(201);
      expect(await events(t.tripId, 'PICKUP_CODE_OVERRIDE')).toHaveLength(0);
      expect((await A().post(`/trips/${t.tripId}/pickup-code/resend`).expect(409)).body.code).toBe('PICKUP_DONE');
    });

    it('sends the code even with milestone messages off, and gives intercity trips one only when switched on', async () => {
      await A().put('/settings/notifications', { value: { milestones: false } }).expect(200);
      const t = await cityTrip();
      expect(lastTo(t.c.phone, 'PICKUP_CODE')).toBeDefined();
      await A().put('/settings/notifications', { value: { milestones: true } }).expect(200);

      const plain = await world.assigned();
      expect(await ctx.prisma.pickupCode.count({ where: { tripId: plain.trip.id } })).toBe(0);
      expect((await A().post(`/trips/${plain.trip.id}/pickup-code/resend`).expect(409)).body.code).toBe('NO_PICKUP_CODE');
      await setSafeguards({ pickupCodeIntercity: true });
      const coded = await world.assigned({ customer: { phone: phone() } });
      expect(await ctx.prisma.pickupCode.count({ where: { tripId: coded.trip.id } })).toBe(1);
      expect(lastTo(coded.customer.phone, 'PICKUP_CODE')).toBeDefined();
      await setSafeguards();
    });
  });

  describe('arrival check (TRP-12)', () => {
    it('accepts a fresh position near the site and refuses a far, missing, old or future one', async () => {
      const t = await cityTrip();
      const go = (body: object) => t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP', ...body });
      expect((await go(fix(far(PEENYA))).expect(422)).body).toMatchObject({ code: 'TOO_FAR_FROM_SITE', details: { allowedM: 200, distanceM: expect.any(Number) } });
      expect((await go(fix(far(PEENYA))).expect(422)).body.details.distanceM).toBeGreaterThan(450);
      expect((await go({}).expect(422)).body.code).toBe('POSITION_REQUIRED');
      expect((await go(near(PEENYA)).expect(422)).body.code).toBe('POSITION_REQUIRED');
      expect((await go(fix(near(PEENYA), 120)).expect(422)).body.code).toBe('POSITION_STALE');
      expect((await go(fix(near(PEENYA), -120)).expect(422)).body.code).toBe('POSITION_STALE');
      expect(await status(t.tripId)).toBe('ASSIGNED');
      const refused = await events(t.tripId, 'ARRIVAL_REFUSED');
      expect(refused.map((e) => (e.data as { code: string }).code)).toEqual(['TOO_FAR_FROM_SITE', 'TOO_FAR_FROM_SITE', 'POSITION_REQUIRED', 'POSITION_REQUIRED', 'POSITION_STALE', 'POSITION_STALE']);
      await go(fix(near(PEENYA), 80)).expect(201);
      // The drop is checked against the drop.
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED', code: await code(t.tripId) }).expect(201);
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'IN_TRANSIT' }).expect(201);
      expect((await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_DROP', ...fix(near(PEENYA)) }).expect(422)).body.code).toBe('TOO_FAR_FROM_SITE');
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_DROP', ...fix(near(MALLESWARAM)) }).expect(201);
    });

    it('refuses and flags a mock location, wherever the phone sends it', async () => {
      const t = await cityTrip();
      expect((await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP', ...fix(near(PEENYA)), mock: true }).expect(422)).body.code).toBe('MOCK_LOCATION');
      expect(await ctx.prisma.alert.count({ where: { type: 'MOCK_LOCATION', subjectId: t.tripId } })).toBe(1);
      expect(await events(t.tripId, 'MOCK_LOCATION')).toHaveLength(1);

      // Tracking points marked mock are kept as evidence but never become the trip's position.
      const now = Date.now();
      await t.D.post(`/trips/${t.tripId}/locations`, { points: [{ recordedAt: new Date(now - 20).toISOString(), ...near(PEENYA) }, { recordedAt: new Date(now - 10).toISOString(), lat: 19.07, lng: 72.87, mock: true }] }).expect(201);
      const trip = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t.tripId } });
      expect(trip.lastLat).toBeCloseTo(near(PEENYA).lat, 5);
      expect(await ctx.prisma.locationPoint.count({ where: { tripId: t.tripId, source: 'MOCK' } })).toBe(1);
      await t.D.post(`/trips/${t.tripId}/locations`, { points: [{ recordedAt: new Date(now).toISOString(), lat: 19.07, lng: 72.87, mock: true }] }).expect(201);
      expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t.tripId } })).lastLat).toBeCloseTo(near(PEENYA).lat, 5);
      expect(await ctx.prisma.alert.count({ where: { type: 'MOCK_LOCATION', subjectId: t.tripId } })).toBe(1); // one a day

      // A mock position cannot take a driver online either.
      const driver = await world.ownerDriver();
      const v = await world.vehicle(driver.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
      const DD = C(await ctx.tokenForParty(driver.id));
      expect((await DD.post('/presence/online', { vehicleId: v.id, ...PEENYA, mock: true }).expect(422)).body.code).toBe('MOCK_LOCATION');
      expect(await ctx.prisma.alert.count({ where: { type: 'MOCK_LOCATION', subjectId: driver.id } })).toBe(1);
      // A ping is refused before anything else is looked at.
      expect((await DD.post('/presence/ping', { ...PEENYA, mock: true }).expect(422)).body.code).toBe('MOCK_LOCATION');
      expect((await DD.post('/presence/ping', PEENYA).expect(409)).body.code).toBe('NOT_ONLINE');
    });

    it('takes staff arrival marks only as overrides with a reason, and follows the settings', async () => {
      const t = await cityTrip();
      expect((await A().post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP' }).expect(422)).body).toMatchObject({ code: 'OVERRIDE_REQUIRED', details: { safeguard: 'ARRIVAL' } });
      await A().post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP', override: true, note: 'Driver phone dead, sender called' }).expect(201);
      expect((await events(t.tripId, 'ARRIVAL_OVERRIDE'))[0]).toMatchObject({ note: 'Marked AT_PICKUP by staff: Driver phone dead, sender called', actorId: admin.id });

      // A wider radius lets the far position through; with the check off, nothing is asked.
      await setSafeguards({ arrivalRadiusM: 1000 });
      const wide = await cityTrip();
      await wide.D.post(`/trips/${wide.tripId}/transition`, { to: 'AT_PICKUP', ...fix(far(PEENYA)) }).expect(201);
      await setSafeguards({ arrivalCheck: false });
      const off = await cityTrip();
      await off.D.post(`/trips/${off.tripId}/transition`, { to: 'AT_PICKUP' }).expect(201);
      await A().post(`/trips/${off.tripId}/transition`, { to: 'LOADED', override: true, note: 'Code not needed for this test' }).expect(201);
      await setSafeguards();

      // A site with no coordinates (an intercity order) checks only that the position is real and fresh.
      const ftl = await world.assigned();
      const FD = C(await ctx.tokenForParty(ftl.owner.id));
      expect((await FD.post(`/trips/${ftl.trip.id}/transition`, { to: 'AT_PICKUP', lat: 18.76, lng: 73.86 }).expect(422)).body.code).toBe('POSITION_REQUIRED');
      await FD.post(`/trips/${ftl.trip.id}/transition`, { to: 'AT_PICKUP', ...fix({ lat: 18.76, lng: 73.86 }) }).expect(201);
      await A().put('/settings/safeguards', { value: { arrivalRadiusM: 20 } }).expect(422);
      await A().put('/settings/safeguards', { value: { positionMaxAgeSec: 5 } }).expect(422);
    });
  });

  describe('preset messages (TRP-13)', () => {
    it("carries a driver's preset to the sender before loading and to the consignee after, each in their language", async () => {
      const consigneePhone = phone();
      await world.customer({ phone: consigneePhone, preferredLanguage: 'kn' });
      const t = await cityTrip({ customer: { language: 'hi' }, consigneePhone, driver: { preferredLanguage: 'kn' } });
      const thread = (await t.D.get(`/trips/${t.tripId}/messages`).expect(200)).body;
      expect(thread.presets.map((p: { code: string }) => p.code)).toContain('OUTSIDE');
      expect(thread.presets[0].text).toBe('ನಾನು ದಾರಿಯಲ್ಲಿದ್ದೇನೆ.');

      await t.D.post(`/trips/${t.tripId}/messages`, { preset: 'OUTSIDE' }).expect(201);
      expect(lastTo(t.c.phone, 'TRIP_MESSAGE')).toMatchObject({ language: 'hi', message: expect.stringContaining('आपका ड्राइवर') });
      expect(lastTo(t.c.phone, 'TRIP_MESSAGE')!.message).toContain('मैं बाहर हूँ।');
      expect(sentTo(consigneePhone, 'TRIP_MESSAGE')).toHaveLength(0);
      // Nobody's number travels in a message.
      expect(lastTo(t.c.phone, 'TRIP_MESSAGE')!.message).not.toContain(t.owner.phone);

      const mine = (await C(t.c.token).get(`/booking/orders/${t.order.id}/messages`).expect(200)).body;
      expect(mine.items).toEqual([expect.objectContaining({ side: 'DRIVER', preset: 'OUTSIDE', text: 'मैं बाहर हूँ।', from: 'आपका ड्राइवर', mine: false })]);
      expect((await C(t.c.token).get(`/booking/orders/${t.order.id}/messages?lang=en`).expect(200)).body.items[0].text).toBe("I'm outside.");

      await toDrop(t);
      await t.D.post(`/trips/${t.tripId}/messages`, { preset: 'AT_GATE' }).expect(201);
      expect(lastTo(consigneePhone, 'TRIP_MESSAGE')).toMatchObject({ language: 'kn', message: expect.stringContaining('ನಾನು ಗೇಟ್ ಬಳಿ ಇದ್ದೇನೆ.') });
    });

    it('carries the customer and consignee presets to the driver, and only while the trip is live', async () => {
      const t = await cityTrip({ driver: { preferredLanguage: 'hi' } });
      await t.D.post('/me/push-subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/safeguards-driver', keys: KEYS }).expect(201);
      // The consignee joins once the goods are on board.
      expect((await ctx.api().post(`/public/track/${t.trackingToken}/messages`, { preset: 'COMING' }).expect(409)).body.code).toBe('TRIP_NOT_LIVE');
      await C(t.c.token).post(`/booking/orders/${t.order.id}/messages`, { preset: 'USE_SIDE_GATE' }).expect(201);
      await ctx.app.get(PushService).settled();
      const pushed = MockPushTransport.sent.filter((x) => x.endpoint.endsWith('safeguards-driver')).map((x) => x.payload);
      expect(pushed).toEqual([expect.objectContaining({ body: expect.stringContaining('कृपया साइड गेट पर आइए।') })]);

      await toDrop(t);
      await ctx.api().post(`/public/track/${t.trackingToken}/messages`, { preset: 'COMING' }).expect(201);
      const seen = (await t.D.get(`/trips/${t.tripId}/messages?lang=en`).expect(200)).body.items;
      expect(seen.map((m: { side: string; text: string }) => [m.side, m.text])).toEqual([['CUSTOMER', 'Please come to the side gate.'], ['CONSIGNEE', "We're coming."]]);
      const consignee = (await ctx.api().get(`/public/track/${t.trackingToken}/messages?lang=kn`).expect(200)).body;
      expect(consignee.items.at(-1)).toMatchObject({ side: 'CONSIGNEE', text: 'ನಾವು ಬರುತ್ತಿದ್ದೇವೆ.', mine: true });
      // Staff read the thread.
      expect((await A().get(`/trips/${t.tripId}/messages`).expect(200)).body.items).toHaveLength(2);

      // Only the presets of one's own side, and no free text.
      expect((await C(t.c.token).post(`/booking/orders/${t.order.id}/messages`, { preset: 'OUTSIDE' }).expect(400)).body.code).toBe('UNKNOWN_PRESET');
      expect((await t.D.post(`/trips/${t.tripId}/messages`, { preset: 'COMING' }).expect(400)).body.code).toBe('UNKNOWN_PRESET');
      await t.D.post(`/trips/${t.tripId}/messages`, { preset: 'OUTSIDE', text: 'call 9876543210' }).expect(400);

      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'UNLOADED' }).expect(201);
      expect((await t.D.post(`/trips/${t.tripId}/messages`, { preset: 'OUTSIDE' }).expect(409)).body.code).toBe('TRIP_NOT_LIVE');
      expect((await C(t.c.token).post(`/booking/orders/${t.order.id}/messages`, { preset: 'COMING' }).expect(409)).body.code).toBe('TRIP_NOT_LIVE');
    });

    it("keeps each thread to the trip's own people", async () => {
      const t = await cityTrip();
      const stranger = await world.ownerDriver();
      const S = C(await ctx.tokenForParty(stranger.id));
      await S.get(`/trips/${t.tripId}/messages`).expect(404);
      await S.post(`/trips/${t.tripId}/messages`, { preset: 'OUTSIDE' }).expect(404);
      const other = await signUp();
      await C(other.token).get(`/booking/orders/${t.order.id}/messages`).expect(404);
      await C(other.token).post(`/booking/orders/${t.order.id}/messages`, { preset: 'COMING' }).expect(404);
      await ctx.api().get('/public/track/not-a-token/messages').expect(404);
      await A().post(`/trips/${t.tripId}/messages`, { preset: 'OUTSIDE' }).expect(403);
      await ctx.prisma.trip.update({ where: { id: t.tripId }, data: { trackingExpiresAt: new Date(Date.now() - 1000) } });
      await ctx.api().get(`/public/track/${t.trackingToken}/messages`).expect(404);
    });
  });

  describe('failed delivery (TRP-14)', () => {
    it('lets the driver return the goods after the wait, charges the return and tells the customer', async () => {
      const t = await cityTrip();
      await toDrop(t);
      const early = (await t.D.post(`/trips/${t.tripId}/delivery-failed`, { action: 'RETURN' }).expect(409)).body;
      expect(early).toMatchObject({ code: 'WAIT_NOT_OVER', details: { minutesLeft: 20 } });
      await waitAtDrop(t.tripId, 21);
      const res = (await t.D.post(`/trips/${t.tripId}/delivery-failed`, { action: 'RETURN' }).expect(201)).body;
      const fare = t.order.pricePaise as number;
      expect(res.trip).toMatchObject({ status: 'RETURNING', returnToSender: true });
      expect(res.returnCharge).toEqual({ customerPaise: Math.round(fare / 2), supplierPaise: Math.round((Math.round(fare / 2) * 400_00) / fare) });
      const charges = await ctx.prisma.tripCharge.findMany({ where: { tripId: t.tripId, kind: 'RETURN' } });
      expect(Object.fromEntries(charges.map((c) => [c.side, c.amountPaise]))).toEqual({ SUPPLIER: res.returnCharge.supplierPaise, CUSTOMER: res.returnCharge.customerPaise });
      expect(lastTo(t.c.phone, 'DELIVERY_RETURNING')!.message).toMatch(/being returned to Asha\. Return charge: Rs [\d,.]+\./);
      expect((await events(t.tripId, 'DELIVERY_FAILED'))[0].data).toMatchObject({ action: 'RETURN', waitedMin: 21, from: 'AT_DROP' });
      // Waiting at the drop ended when the failure was reported.
      expect((await A().get(`/trips/${t.tripId}`).expect(200)).body.detention.dropWaitHours).toBeCloseTo(0.4, 1);
      // The tracking link says the goods are going back, so its page never reads "delivered".
      const token = (await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t.tripId } })).trackingToken;
      expect((await ctx.api().get(`/public/track/${token}`).expect(200)).body).toMatchObject({ status: 'RETURNING', returned: true });

      // Back at the pickup (checked against the pickup), the sender confirms the return with a code.
      expect((await t.D.post(`/trips/${t.tripId}/transition`, { to: 'RETURNED', ...fix(near(MALLESWARAM)) }).expect(422)).body.code).toBe('TOO_FAR_FROM_SITE');
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'RETURNED', ...fix(near(PEENYA)) }).expect(201);
      const otp = (await t.D.post(`/trips/${t.tripId}/pod/otp`).expect(201)).body;
      expect(otp.to).toBe(`******${t.c.phone.slice(-4)}`);
      await t.D.post(`/trips/${t.tripId}/pod`, { receiverName: 'Asha', otp: otp.devCode }).expect(201);
      // A rejected return goes back to RETURNED, not to UNLOADED.
      await A().post(`/trips/${t.tripId}/pod/verify`, { approve: false, note: 'Wrong person signed' }).expect(201);
      expect(await status(t.tripId)).toBe('RETURNED');
      const again = (await t.D.post(`/trips/${t.tripId}/pod/otp`).expect(201)).body;
      await t.D.post(`/trips/${t.tripId}/pod`, { receiverName: 'Asha Rao', otp: again.devCode }).expect(201);
      const delivered = sentTo(t.c.phone, 'DELIVERED').length;
      await A().post(`/trips/${t.tripId}/pod/verify`, { approve: true }).expect(201);
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: t.order.id } })).status).toBe('RETURNED');
      expect(sentTo(t.c.phone, 'DELIVERED')).toHaveLength(delivered);
      expect((await events(t.tripId, 'STATE_CHANGE')).find((e) => e.toStatus === 'POD_SUBMITTED' && e.note === 'Return confirmed by sender code')).toBeDefined();
    });

    it('holds the goods for another attempt, which staff arrange, or send back later', async () => {
      const t = await cityTrip();
      await toDrop(t);
      await waitAtDrop(t.tripId, 30);
      await t.D.post(`/trips/${t.tripId}/delivery-failed`, { action: 'HOLD' }).expect(201);
      expect(await status(t.tripId)).toBe('HELD');
      expect(lastTo(t.c.phone, 'DELIVERY_HELD')).toBeDefined();
      expect((await ctx.api().get(`/public/track/${t.trackingToken}`).expect(200)).body.returned).toBe(false);
      // The receiver can still message the driver while the next attempt is arranged.
      await ctx.api().post(`/public/track/${t.trackingToken}/messages`, { preset: 'USE_SIDE_GATE' }).expect(201);
      expect(await ctx.prisma.tripCharge.count({ where: { tripId: t.tripId } })).toBe(0);
      // The driver cannot decide the next step; staff can.
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'IN_TRANSIT' }).expect(409);
      await t.D.post(`/trips/${t.tripId}/delivery-failed`, { action: 'RETURN' }).expect(409);
      expect((await A().post(`/trips/${t.tripId}/delivery-failed`, { action: 'RETURN' }).expect(400)).body.code).toBe('REASON_REQUIRED');
      await A().post(`/trips/${t.tripId}/delivery-failed`, { action: 'HOLD', note: 'Again' }).expect(409);
      // A driver payment already approved does not stop the return: that share is left to staff, with an alert.
      const held = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t.tripId } });
      await ctx.prisma.settlement.create({
        data: { tripId: t.tripId, supplierId: held.supplierId, hirePaise: held.hirePricePaise, additionsPaise: 0, deductionsPaise: 0, advancesPaise: 0, tdsRateBps: 0, tdsPaise: 0, netPayablePaise: held.hirePricePaise, status: 'APPROVED', createdById: admin.id },
      });
      const back = (await A().post(`/trips/${t.tripId}/delivery-failed`, { action: 'RETURN', note: 'Customer asked for the goods back' }).expect(201)).body;
      expect(back.trip.status).toBe('RETURNING');
      expect(back.returnCharge.customerPaise).toBeGreaterThan(0);
      expect(back.returnCharge.supplierPaise).toBe(0);
      expect(await ctx.prisma.tripCharge.findMany({ where: { tripId: t.tripId }, select: { side: true } })).toEqual([{ side: 'CUSTOMER' }]);
      expect(await ctx.prisma.alert.count({ where: { type: 'RETURN_CHARGE_NOT_ADDED', subjectId: t.tripId } })).toBe(1);
      expect(lastTo(t.c.phone, 'DELIVERY_RETURNING')).toBeDefined();

      // A second held trip goes out again.
      const r = await cityTrip();
      await toDrop(r);
      await A().post(`/trips/${r.tripId}/delivery-failed`, { action: 'HOLD', note: 'Receiver asked for tomorrow' }).expect(201);
      await A().post(`/trips/${r.tripId}/transition`, { to: 'IN_TRANSIT' }).expect(201);
      await r.D.post(`/trips/${r.tripId}/transition`, { to: 'AT_DROP', ...fix(near(MALLESWARAM)) }).expect(201);
    });

    it('is reported only at the drop, and charges nothing when the order has no return rate', async () => {
      const t = await cityTrip();
      expect((await t.D.post(`/trips/${t.tripId}/delivery-failed`, { action: 'RETURN' }).expect(409)).body.code).toBe('NOT_AT_DROP');
      await A().post(`/trips/${t.tripId}/delivery-failed`, { action: 'RETURN', note: 'x' }).expect(400);
      expect((await A().post(`/trips/${t.tripId}/delivery-failed`, { action: 'RETURN', note: 'Too early' }).expect(409)).body.code).toBe('NOT_AT_DROP');
      await t.D.post(`/trips/${t.tripId}/delivery-failed`, { action: 'LOSE' }).expect(400);

      const ftl = await world.assigned();
      const FD = C(await ctx.tokenForParty(ftl.owner.id));
      await setSafeguards({ arrivalCheck: false, failedDeliveryWaitMin: 0 });
      for (const to of ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP']) await FD.post(`/trips/${ftl.trip.id}/transition`, { to }).expect(201);
      const res = (await FD.post(`/trips/${ftl.trip.id}/delivery-failed`, { action: 'RETURN' }).expect(201)).body;
      expect(res.returnCharge).toBeNull();
      await setSafeguards();
    });
  });

  describe('changing the drop (TRP-15)', () => {
    const JAYANAGAR_DROP = { dropName: 'Meena', dropAddress: '9, 4th Block, Jayanagar', dropLat: JAYANAGAR.lat, dropLng: JAYANAGAR.lng, dropPincode: '560011' };

    it('prices a new drop for acceptance, then moves the order, the trip and the driver to it', async () => {
      await A().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, validFrom: inDays(-30) }).expect(201);
      const t = await cityTrip({ hirePricePaise: null });
      const before = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t.tripId } });
      expect(before.earningRuleId).not.toBeNull();
      const proposal = (await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change`, JAYANAGAR_DROP).expect(201)).body;
      expect(proposal).toMatchObject({ status: 'PROPOSED', oldPricePaise: t.order.pricePaise, differencePaise: proposal.newPricePaise - t.order.pricePaise });
      expect(proposal.newPricePaise).toBeGreaterThan(t.order.pricePaise); // Jayanagar is further from Peenya
      expect(proposal).not.toHaveProperty('newHirePaise');
      // Nothing changes until accepted.
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: t.order.id } })).dropName).toBe('Ravi');

      const accepted = (await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change/${proposal.id}/accept`).expect(201)).body;
      expect(accepted).toMatchObject({ status: 'ACCEPTED', acceptedAt: expect.any(String) });
      const order = await ctx.prisma.order.findUniqueOrThrow({ where: { id: t.order.id } });
      expect(order).toMatchObject({ dropName: 'Meena', dropAddress: '9, 4th Block, Jayanagar', dropPincode: '560011', pricePaise: proposal.newPricePaise, consigneePhone: t.consigneePhone });
      const trip = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t.tripId } });
      expect(trip).toMatchObject({ customerPricePaise: proposal.newPricePaise, hirePricePaise: Math.round((proposal.newPricePaise * 8000) / 10_000) });
      expect((await events(t.tripId, 'DROP_CHANGED'))[0].data).toMatchObject({ from: { dropName: 'Ravi' }, to: { dropName: 'Meena', pricePaise: proposal.newPricePaise } });
      expect(lastTo(t.owner.phone, 'DROP_CHANGED')!.message).toContain('Meena, 9, 4th Block, Jayanagar');
      await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change/${proposal.id}/accept`).expect(409);

      // The arrival check follows the new drop.
      await toDropAt(t, JAYANAGAR);
    });

    it('keeps a hire price set by hand after the new drop was priced', async () => {
      const t = await cityTrip({ hirePricePaise: null });
      const proposal = (await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change`, JAYANAGAR_DROP).expect(201)).body;
      await ctx.prisma.trip.update({ where: { id: t.tripId }, data: { hirePricePaise: 123_45 } });
      await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change/${proposal.id}/accept`).expect(201);
      expect(await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t.tripId } })).toMatchObject({ customerPricePaise: proposal.newPricePaise, hirePricePaise: 123_45 });
    });

    async function toDropAt(t: Awaited<ReturnType<typeof cityTrip>>, drop: { lat: number; lng: number }) {
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP', ...fix(near(PEENYA)) }).expect(201);
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED', code: await code(t.tripId) }).expect(201);
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'IN_TRANSIT' }).expect(201);
      expect((await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_DROP', ...fix(near(MALLESWARAM)) }).expect(422)).body.code).toBe('TOO_FAR_FROM_SITE');
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_DROP', ...fix(near(drop)) }).expect(201);
    }

    it('refuses an expired, replaced or late change, and other people', async () => {
      const t = await cityTrip();
      // A drop that had coordinates keeps them, so the arrival check still has a site to measure against.
      const unplaced = { dropName: JAYANAGAR_DROP.dropName, dropAddress: JAYANAGAR_DROP.dropAddress, dropPincode: JAYANAGAR_DROP.dropPincode };
      expect((await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change`, unplaced).expect(422)).body.code).toBe('DROP_LOCATION_REQUIRED');
      const first = (await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change`, JAYANAGAR_DROP).expect(201)).body;
      const second = (await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change`, { ...JAYANAGAR_DROP, consigneePhone: '98450 12345' }).expect(201)).body;
      expect((await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change/${first.id}/accept`).expect(409)).body.code).toBe('DROP_CHANGE_CLOSED');
      await ctx.prisma.dropChange.update({ where: { id: second.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change/${second.id}/accept`).expect(409)).body.code).toBe('DROP_CHANGE_EXPIRED');

      const other = await signUp();
      await C(other.token).post(`/booking/orders/${t.order.id}/drop-change`, JAYANAGAR_DROP).expect(404);
      await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change`, { ...JAYANAGAR_DROP, dropLat: 19.07, dropLng: 72.87, dropPincode: '400001' }).expect(422);
      await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change`, { ...JAYANAGAR_DROP, consigneePhone: '12345678901' }).expect(400);

      // Paid in cash already: staff settle a new price by hand.
      const cash = await ctx.prisma.cashCollection.create({ data: { tripId: t.tripId, driverId: t.owner.id, supplierId: t.owner.id, customerId: t.c.partyId, amountPaise: 100_00, outstandingPaise: 100_00, recordedById: admin.id } });
      expect((await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change`, JAYANAGAR_DROP).expect(409)).body.code).toBe('CASH_COLLECTED');
      await ctx.prisma.cashCollection.delete({ where: { id: cash.id } });

      await toDrop(t);
      expect((await C(t.c.token).post(`/booking/orders/${t.order.id}/drop-change`, JAYANAGAR_DROP).expect(409)).body.code).toBe('DROP_LOCKED');

      const ftl = await world.assigned();
      expect((await A().post(`/orders/${ftl.order.id}/drop-change`, JAYANAGAR_DROP).expect(422)).body.code).toBe('SAME_CITY_ONLY');

      // A trip with a carrier's courier (no driver of ours) changes its drop through the carrier, by phone.
      const courier = await cityTrip();
      await ctx.prisma.trip.update({ where: { id: courier.tripId }, data: { driverId: null, vehicleId: null } });
      expect((await C(courier.c.token).post(`/booking/orders/${courier.order.id}/drop-change`, JAYANAGAR_DROP).expect(409)).body.code).toBe('CARRIER_TRIP');
    });

    it('lets staff change the drop on the customer\'s word, with a note, before or after assignment', async () => {
      const c = await signUp();
      const q = (await C(c.token).post('/booking/quotes', {
        serviceType: 'CITY_ON_DEMAND', weightKg: 300, vehicleType: 'TATA_ACE',
        pickupLat: PEENYA.lat, pickupLng: PEENYA.lng, pickupPincode: '560058', dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, dropPincode: '560003',
      }).expect(200)).body;
      const order = (await C(c.token).post('/booking/orders', { quoteId: q.quoteId, pickupName: 'Asha', pickupAddress: 'Peenya', dropName: 'Ravi', dropAddress: 'Sampige Road', material: 'Boxes', goodsAccepted: 'v1' }).expect(201)).body;
      const proposal = (await A().post(`/orders/${order.id}/drop-change`, { ...JAYANAGAR_DROP, consigneePhone: '98450 12345' }).expect(201)).body;
      expect(proposal).toMatchObject({ oldHirePaise: null, newHirePaise: null });
      expect((await A().post(`/orders/${order.id}/drop-change/${proposal.id}/accept`, {}).expect(400)).body.code).toBe('REASON_REQUIRED');
      // A driver offered the order at the old fare loses the offer; the search offers the new fare.
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
      const search = await ctx.prisma.dispatch.create({ data: { orderId: order.id, status: 'OFFERED' } });
      const offer = await ctx.prisma.driverOffer.create({ data: { dispatchId: search.id, orderId: order.id, driverId: owner.id, vehicleId: vehicle.id, distanceM: 900, earningPaise: 300_00, expiresAt: new Date(Date.now() + 60_000) } });
      await A().post(`/orders/${order.id}/drop-change/${proposal.id}/accept`, { note: 'Customer called at 10:05' }).expect(201);
      expect((await ctx.prisma.driverOffer.findUniqueOrThrow({ where: { id: offer.id } })).status).toBe('WITHDRAWN');
      expect((await ctx.prisma.dispatch.findUniqueOrThrow({ where: { id: search.id } })).status).toBe('SEARCHING');
      expect((await C(await ctx.tokenForParty(owner.id)).post(`/dispatch/offers/${offer.id}/accept`).expect(409)).body.code).toBe('OFFER_CLOSED');
      expect(await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ dropName: 'Meena', consigneePhone: '9845012345', pricePaise: proposal.newPricePaise });
      expect((await A().get(`/orders/${order.id}/drop-changes`).expect(200)).body).toEqual([expect.objectContaining({ status: 'ACCEPTED', acceptedNote: 'Customer called at 10:05' })]);
    });
  });

  it('keeps the fare rule return rate within bounds', async () => {
    await A().post('/fare-rules', { cityId: blr.id, vehicleType: 'TATA_ACE', serviceType: 'CITY_SCHEDULED', baseFarePaise: 1, perKmPaise: 1, returnChargeBps: 10_001, validFrom: inDays(1) }).expect(400);
    expect((await ctx.prisma.fareRule.findUniqueOrThrow({ where: { id: fareRuleId } })).returnChargeBps).toBe(5000);
  });
});
