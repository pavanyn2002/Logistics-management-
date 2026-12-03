import { Ctx, World, inDays, start } from './helpers';

describe('notifications, SOS, geofence and detention', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const sentTo = (phone: string) => ctx.notifier.sent.filter((m) => m.to === phone).map((m) => m.message);

  beforeAll(async () => {
    process.env.PUBLIC_BASE_URL = 'https://app.test.local/';
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
  });
  afterAll(async () => {
    delete process.env.PUBLIC_BASE_URL;
    await ctx.close();
  });

  it('tells the driver on assignment, the consignee and customer on dispatch, and the customer on delivery', async () => {
    const w = await world.assigned({ customer: { phone: '9811111111' } });
    const order = await ctx.prisma.order.findUniqueOrThrow({ where: { id: w.order.id } });
    expect(sentTo(w.owner.phone).at(-1)).toMatch(new RegExp(`^Trip ${w.trip.tripNo}: Pune to Bengaluru, vehicle MH12AB\\d{4}\\. Report at Plant A by `));

    const D = ctx.api(await ctx.tokenForParty(w.owner.id));
    await D.post(`/trips/${w.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    await D.post(`/trips/${w.trip.id}/transition`, { to: 'LOADED' }).expect(201);
    expect(sentTo(order.consigneePhone!)).toHaveLength(0);
    await D.post(`/trips/${w.trip.id}/transition`, { to: 'IN_TRANSIT' }).expect(201);

    const toConsignee = sentTo(order.consigneePhone!);
    expect(toConsignee).toHaveLength(1);
    expect(toConsignee[0]).toContain(`Track: https://app.test.local/track/${w.trip.trackingToken}`);
    expect(toConsignee[0]).toMatch(/Consignment LR\/\d{4}-\d{2}\/\d{6} from Pune/);
    expect(toConsignee[0]).not.toMatch(/₹|Paise|price/i);
    expect(sentTo('9811111111')).toHaveLength(1);

    await D.post(`/trips/${w.trip.id}/transition`, { to: 'AT_DROP' }).expect(201);
    await D.post(`/trips/${w.trip.id}/transition`, { to: 'UNLOADED' }).expect(201);
    const otp = await D.post(`/trips/${w.trip.id}/pod/otp`).expect(201);
    await D.post(`/trips/${w.trip.id}/pod`, { receiverName: 'Ramesh', otp: otp.body.devCode }).expect(201);
    await ctx.api(admin.token).post(`/trips/${w.trip.id}/pod/verify`, { approve: true }).expect(201);
    expect(sentTo('9811111111').at(-1)).toMatch(new RegExp(`^Delivered: order ${order.orderNo.replace(/\//g, '\\/')}`));
  });

  it('sends nothing when milestone messages are switched off, and the trip still proceeds', async () => {
    const A = ctx.api(admin.token);
    await A.put('/settings/notifications', { value: { milestones: false } }).expect(200);
    const before = ctx.notifier.sent.length;
    const w = await world.assigned();
    await A.post(`/trips/${w.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    await A.post(`/trips/${w.trip.id}/transition`, { to: 'LOADED' }).expect(201);
    await A.post(`/trips/${w.trip.id}/transition`, { to: 'IN_TRANSIT' }).expect(201);
    expect(ctx.notifier.sent.length).toBe(before);
    await A.put('/settings/notifications', { value: { milestones: true } }).expect(200);
  });

  it('SOS raises a critical alert with location, messages the control room, and does not flood on repeated taps', async () => {
    const A = ctx.api(admin.token);
    await A.put('/settings/company', { value: { controlRoomPhone: '9822222222' } }).expect(200);
    const w = await world.assigned();
    const D = ctx.api(await ctx.tokenForParty(w.owner.id));

    const res = await D.post(`/trips/${w.trip.id}/sos`, { lat: 18.5, lng: 73.9, note: 'Accident near toll' }).expect(201);
    expect(res.body).toEqual({ ok: true, controlRoomNotified: true });
    await D.post(`/trips/${w.trip.id}/sos`, {}).expect(201);
    await D.post(`/trips/${w.trip.id}/sos`, {}).expect(201);

    const alerts = await ctx.prisma.alert.findMany({ where: { subjectId: w.trip.id, type: 'SOS' } });
    expect(alerts.length).toBeLessThanOrEqual(2); // the two-minute window may roll over once mid-test
    expect(alerts[0]).toMatchObject({ severity: 'CRITICAL', status: 'OPEN' });
    expect(alerts[0].message).toContain('Accident near toll');
    expect(alerts[0].message).toContain('maps?q=18.5,73.9');
    expect(sentTo('9822222222')[0]).toContain(`trip ${w.trip.tripNo}`);
    expect(await ctx.prisma.tripEvent.count({ where: { tripId: w.trip.id, type: 'SOS' } })).toBe(3);

    // Someone else's trip, and a finished trip, cannot raise SOS.
    const other = await world.ownerDriver();
    await ctx.api(await ctx.tokenForParty(other.id)).post(`/trips/${w.trip.id}/sos`, {}).expect(404);
    await A.post(`/trips/${w.trip.id}/transition`, { to: 'CANCELLED', note: 'vehicle damaged' }).expect(201);
    await D.post(`/trips/${w.trip.id}/sos`, {}).expect(409);
  });

  it('flags an arrival marked far from the site, without blocking it', async () => {
    const pune = { pickupLat: 18.7606, pickupLng: 73.8636, dropLat: 13.0285, dropLng: 77.5197 };
    const near = await world.assigned({ order: pune });
    const D1 = ctx.api(await ctx.tokenForParty(near.owner.id));
    await D1.post(`/trips/${near.trip.id}/transition`, { to: 'AT_PICKUP', lat: 18.7650, lng: 73.8650 }).expect(201);
    expect(await ctx.prisma.alert.count({ where: { subjectId: near.trip.id, type: 'GEOFENCE_MISMATCH' } })).toBe(0);

    const far = await world.assigned({ order: pune });
    const D2 = ctx.api(await ctx.tokenForParty(far.owner.id));
    const res = await D2.post(`/trips/${far.trip.id}/transition`, { to: 'AT_PICKUP', lat: 19.0760, lng: 72.8777 }).expect(201); // Mumbai
    expect(res.body.status).toBe('AT_PICKUP');
    const alert = await ctx.prisma.alert.findFirstOrThrow({ where: { subjectId: far.trip.id, type: 'GEOFENCE_MISMATCH' } });
    expect(alert.message).toMatch(/marked AT_PICKUP 1\d\d(\.\d)? km away/);

    // No position sent, or no site coordinates on the order: nothing to compare, nothing flagged.
    const noGps = await world.assigned({ order: pune });
    await ctx.api(admin.token).post(`/trips/${noGps.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    expect(await ctx.prisma.alert.count({ where: { subjectId: noGps.trip.id } })).toBe(0);
  });

  it('reports waiting time and the billable part of it on the trip', async () => {
    const A = ctx.api(admin.token);
    const w = await world.assigned();
    await A.post(`/trips/${w.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    // Arrived 30 hours ago.
    await ctx.prisma.tripEvent.updateMany({ where: { tripId: w.trip.id, toStatus: 'AT_PICKUP' }, data: { createdAt: new Date(Date.now() - 30 * 3_600_000) } });
    const view = await A.get(`/trips/${w.trip.id}`).expect(200);
    expect(view.body.detention).toEqual({ pickupWaitHours: 30, dropWaitHours: null, billablePickupHours: 18, billableDropHours: 0 });

    await A.put('/settings/detention', { value: { freeHoursPickup: 24 } }).expect(200);
    expect((await A.get(`/trips/${w.trip.id}`)).body.detention.billablePickupHours).toBe(6);
    await A.put('/settings/detention', { value: { freeHoursPickup: 12 } }).expect(200);
  });

  it('reminds the vehicle owner once per reminder step when a document is about to expire', async () => {
    const A = ctx.api(admin.token);
    const owner = await world.ownerDriver();
    await world.vehicle(owner.id, { docOver: { INSURANCE: { expiresOn: inDays(6) } } });
    await A.post('/alerts/scan').expect(201);
    const first = sentTo(owner.phone).filter((m) => m.startsWith('Reminder:'));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatch(/Reminder: the insurance of MH12AB\d{4} expires in 6 day/);
    await A.post('/alerts/scan').expect(201);
    expect(sentTo(owner.phone).filter((m) => m.startsWith('Reminder:'))).toHaveLength(1);

    await A.put('/settings/notifications', { value: { expiryReminders: false } }).expect(200);
    const quiet = await world.ownerDriver();
    await world.vehicle(quiet.id, { docOver: { PUC: { expiresOn: inDays(3) } } });
    await A.post('/alerts/scan').expect(201);
    expect(sentTo(quiet.phone).filter((m) => m.startsWith('Reminder:'))).toHaveLength(0);
    expect(await ctx.prisma.alert.count({ where: { type: 'DOCUMENT_EXPIRY', status: 'OPEN' } })).toBeGreaterThanOrEqual(2);
  });
});
