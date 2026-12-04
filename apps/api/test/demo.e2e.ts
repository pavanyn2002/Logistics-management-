import { AppConfig, CONFIG } from '../src/config';
import { demoRegNo, demoTypeTag } from '../src/domain/demo';
import { DemoService } from '../src/modules/demo';
import { DispatchService } from '../src/modules/dispatch';
import { PresenceService } from '../src/modules/presence';
import { Ctx, World, inDays, start } from './helpers';

/** Demo mode: simulated drivers take offers and drive trips through every step (PRD ADM-5; task L26). */
describe('demo mode', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const A = () => ctx.api(admin.token);
  const demo = () => ctx.app.get(DemoService);
  const PEENYA = { lat: 13.0285, lng: 77.5197 };
  const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };
  const CENTRE = { lat: 13.0, lng: 77.55 };

  async function parcel(over: object = {}) {
    const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZO' });
    return world.order(customer.id, {
      serviceType: 'CITY_ON_DEMAND',
      pickupName: 'Shop', pickupAddress: 'Peenya 2nd Stage', pickupCity: 'Bengaluru', pickupState: '29', pickupPincode: '560058', pickupLat: PEENYA.lat, pickupLng: PEENYA.lng,
      dropName: 'Office', dropAddress: 'Sampige Road', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560003', dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng,
      material: 'Documents', weightKg: 5, vehicleType: 'TWO_WHEELER', reportingAt: new Date(Date.now() + 5 * 60_000).toISOString(), distanceKm: 7, pricePaise: 150_00,
      declaredValueRupees: 2_000, ...over,
    });
  }
  /** The vehicle type each demo driver is online with. */
  async function onlineTypes() {
    const parties = await ctx.prisma.party.findMany({ where: { isDemo: true } });
    const types: string[] = [];
    for (const p of parties) {
      const live = await ctx.app.get(PresenceService).live(p.id);
      if (live) types.push((await ctx.prisma.vehicle.findUniqueOrThrow({ where: { id: live.vehicleId } })).vehicleType);
    }
    return types;
  }

  /** Runs the engine and the simulation until the trip reaches the status, or gives up. */
  async function until(orderId: string, status: string, beats = 80) {
    for (let i = 0; i < beats; i++) {
      await ctx.app.get(DispatchService).tick();
      // Offers are taken a few seconds after they arrive: the simulation's clock is moved on instead of waiting.
      await demo().tick(new Date(Date.now() + 10_000));
      const trip = await ctx.prisma.trip.findFirst({ where: { orderId }, orderBy: { createdAt: 'desc' } });
      if (trip?.status === status) return trip;
    }
    const trip = await ctx.prisma.trip.findFirst({ where: { orderId }, include: { events: true } });
    throw new Error(`Trip did not reach ${status}: ${JSON.stringify({ status: trip?.status, events: trip?.events.map((e) => [e.type, e.toStatus, e.note]) })}`);
  }

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityOnDemand: true } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: CENTRE.lat, centreLng: CENTRE.lng }).expect(201)).body;
    const square = { type: 'Polygon', coordinates: [[[77.4, 12.85], [77.75, 12.85], [77.75, 13.15], [77.4, 13.15], [77.4, 12.85]]] };
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', geometry: square }).expect(201);
    await A().post('/earning-rules', { vehicleType: 'TWO_WHEELER', kind: 'SHARE', shareBps: 8000, validFrom: inDays(-1) }).expect(201);
    await A().put('/settings/dispatch', { value: { autoCityOnDemand: true, radiusStepsM: [5000, 15000] } }).expect(200);
    // As a real install has them: arrival near the site, and the sender's pickup code.
    await A().put('/settings/safeguards', { value: { arrivalCheck: true, pickupCodeCity: true } }).expect(200);
  });
  afterAll(async () => {
    await demo().stop();
    await ctx.close();
  });

  it('is for admins only, and starts drivers online around the city centre', async () => {
    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).get('/demo').expect(403);
    await ctx.api(ops.token).post('/demo/start', {}).expect(403);
    expect((await A().get('/demo').expect(200)).body).toMatchObject({ allowed: true, running: false });
    await A().post('/demo/start', { drivers: 0 }).expect(400);
    await A().post('/demo/start', { drivers: 21 }).expect(400);
    expect((await A().post('/demo/start', { vehicleType: 'NO_SUCH' }).expect(409)).body.code).toBe('DEMO_NO_VEHICLE_TYPE');

    const started = (await A().post('/demo/start', { drivers: 3 }).expect(200)).body;
    expect(started).toMatchObject({ running: true, drivers: expect.any(Array), vehicleType: 'TWO_WHEELER', skipped: [] });
    expect(started.drivers).toHaveLength(3);
    expect(started.drivers.every((d: { online: boolean }) => d.online)).toBe(true);
    const parties = await ctx.prisma.party.findMany({ where: { isDemo: true } });
    expect(parties.map((p) => p.phone).sort()).toEqual(['5550000001', '5550000002', '5550000003']);
    expect(new Set(parties.map((p) => p.pan)).size).toBe(3);
    // The documents are recorded as checked by the admin who started the demo.
    expect(await ctx.prisma.document.count({ where: { partyId: { in: parties.map((p) => p.id) }, verifiedById: admin.id } })).toBe(3);
    // Starting again reuses them, and a smaller demo takes the rest offline.
    const again = (await A().post('/demo/start', { drivers: 2 }).expect(200)).body;
    expect(await ctx.prisma.party.count({ where: { isDemo: true } })).toBe(3);
    expect(again.drivers.filter((d: { online: boolean }) => d.online)).toHaveLength(2);
  });

  it('takes an offer and drives the trip through every step to the proof of delivery, as a phone would', async () => {
    await A().post('/demo/start', { drivers: 2 }).expect(200);
    const order = await parcel();
    // As an install that does not echo codes: the receiver's code is still handed to the simulation, once.
    const config = ctx.app.get<AppConfig>(CONFIG);
    config.otpDevEcho = false;
    let trip;
    try {
      trip = await until(order.id, 'POD_SUBMITTED');
    } finally {
      config.otpDevEcho = true;
    }
    expect(await ctx.prisma.otpChallenge.count({ where: { purpose: 'POD', refId: trip.id } })).toBe(1);
    const driver = await ctx.prisma.party.findUniqueOrThrow({ where: { id: trip.driverId! } });
    expect(driver.isDemo).toBe(true);
    const events = await ctx.prisma.tripEvent.findMany({ where: { tripId: trip.id }, orderBy: { createdAt: 'asc' } });
    expect(events.filter((e) => e.type === 'STATE_CHANGE').map((e) => e.toStatus)).toEqual(['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'POD_SUBMITTED']);
    // Through the safeguards, not around them: no override, no refusal left on the trip.
    expect(events.map((e) => e.type)).not.toEqual(expect.arrayContaining(['ARRIVAL_OVERRIDE', 'PICKUP_CODE_OVERRIDE', 'PICKUP_CODE_WRONG']));
    const pod = await ctx.prisma.pod.findUniqueOrThrow({ where: { tripId: trip.id } });
    expect(pod).toMatchObject({ otpVerified: true, receiverName: 'Demo receiver' });
    // It was tracked on the way.
    expect(await ctx.prisma.locationPoint.count({ where: { tripId: trip.id } })).toBeGreaterThan(0);
    // Staff finish it as any other.
    await A().post(`/trips/${trip.id}/pod/verify`, { approve: true }).expect(201);
  });

  it('reports arriving with its position when the order has no drop point, so the arrival check lets it through', async () => {
    await A().post('/demo/start', { drivers: 2 }).expect(200);
    // An order taken in before points were kept, say: its drop point is gone.
    const order = await parcel();
    await ctx.prisma.order.update({ where: { id: order.id }, data: { dropLat: null, dropLng: null } });
    const trip = await until(order.id, 'POD_SUBMITTED');
    const types = (await ctx.prisma.tripEvent.findMany({ where: { tripId: trip.id } })).map((e) => e.type);
    expect(types).not.toContain('ARRIVAL_REFUSED');
  });

  it('restarts with another vehicle type on vehicles of that type, even when the types share a prefix', async () => {
    await A().post('/demo/start', { drivers: 2, vehicleType: 'LCV_14FT' }).expect(200);
    expect(await onlineTypes()).toEqual(['LCV_14FT', 'LCV_14FT']);
    await A().post('/demo/start', { drivers: 2, vehicleType: 'LCV_17FT' }).expect(200);
    expect(await onlineTypes()).toEqual(['LCV_17FT', 'LCV_17FT']);
    const mine = await ctx.prisma.vehicle.findMany({ where: { owner: { isDemo: true }, vehicleType: { in: ['LCV_14FT', 'LCV_17FT'] } } });
    expect(new Set(mine.map((v) => v.regNo)).size).toBe(mine.length);
    await A().post('/demo/start', { drivers: 2 }).expect(200);
    expect(await onlineTypes()).toEqual(['TWO_WHEELER', 'TWO_WHEELER']);

    // A real vehicle already holds the number the first demo LCV_19FT would take: the demo takes the next one.
    const taken = `${demoRegNo(1)}${demoTypeTag('LCV_19FT')}`;
    const owner = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZO' });
    await ctx.prisma.vehicle.create({ data: { regNo: taken, ownerId: owner.id, vehicleType: 'LCV_19FT', payloadKg: 3000, gvwKg: 6000, status: 'ACTIVE' } });
    await A().post('/demo/start', { drivers: 1, vehicleType: 'LCV_19FT' }).expect(200);
    const first = await ctx.prisma.party.findFirstOrThrow({ where: { isDemo: true, phone: '5550000001' } });
    expect((await ctx.prisma.vehicle.findFirstOrThrow({ where: { ownerId: first.id, vehicleType: 'LCV_19FT' } })).regNo).toBe(`${taken}1`);
    await A().post('/demo/start', { drivers: 2 }).expect(200);
  });

  it('makes each driver once when started twice at the same moment, and goes on without one that cannot go online', async () => {
    const [a, b] = await Promise.all([A().post('/demo/start', { drivers: 4 }), A().post('/demo/start', { drivers: 4 })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await ctx.prisma.party.count({ where: { isDemo: true } })).toBe(4);
    expect(await ctx.prisma.user.count({ where: { party: { isDemo: true } } })).toBe(4);

    const fourth = await ctx.prisma.party.findFirstOrThrow({ where: { isDemo: true, phone: '5550000004' } });
    await ctx.prisma.party.update({ where: { id: fourth.id }, data: { status: 'SUSPENDED' } });
    try {
      const started = (await A().post('/demo/start', { drivers: 4 }).expect(200)).body;
      expect(started.skipped).toEqual([{ name: fourth.name, reason: expect.stringContaining('SUSPENDED') }]);
      expect(started.drivers.filter((d: { online: boolean }) => d.online)).toHaveLength(3);
    } finally {
      await ctx.prisma.party.update({ where: { id: fourth.id }, data: { status: 'ACTIVE' } });
    }
  });

  it('stops: the drivers go offline and take no more offers', async () => {
    await A().post('/demo/start', { drivers: 1 }).expect(200);
    const stopped = (await A().post('/demo/stop').expect(200)).body;
    expect(stopped.running).toBe(false);
    expect(stopped.drivers.every((d: { online: boolean }) => !d.online)).toBe(true);
    // A stop sent while a beat is under way waits for it: no driver is brought back online by that beat.
    await A().post('/demo/start', { drivers: 3 }).expect(200);
    const [, during] = await Promise.all([demo().tick(new Date(Date.now() + 10_000)), A().post('/demo/stop').expect(200)]);
    expect(during.body.drivers.every((d: { online: boolean }) => !d.online)).toBe(true);
    await demo().tick(new Date(Date.now() + 10_000));
    expect((await A().get('/demo').expect(200)).body.drivers.every((d: { online: boolean }) => !d.online)).toBe(true);
    const order = await parcel();
    await ctx.app.get(DispatchService).tick();
    await demo().tick(new Date(Date.now() + 10_000));
    expect(await ctx.prisma.trip.count({ where: { orderId: order.id } })).toBe(0);
  });
});
