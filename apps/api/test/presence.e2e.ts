import { PresenceService } from '../src/modules/presence';
import { RedisService } from '../src/common/redis.service';
import { Ctx, World, start } from './helpers';

/** Driver presence and live positions (PRD DSP-1; TRD 16.4; task L6). */
describe('driver presence', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let blr: { id: string };

  const A = () => ctx.api(admin.token);
  const redis = () => ctx.app.get(RedisService).client;
  const geo = (vehicleType: string) => `geo:${blr.id}:${vehicleType}`;
  // Inside the Bengaluru shape; Malleswaram about 6 km from Peenya, MG Road about 11 km.
  const PEENYA = { lat: 13.0285, lng: 77.5197 };
  const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };
  const MG_ROAD = { lat: 12.975, lng: 77.606 };
  const MYSURU = { lat: 12.295, lng: 76.639 };

  /** An owner-driver with a vehicle (a Tata Ace by default), and their API client. */
  async function driver(vehicleType = 'TATA_ACE') {
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id, { over: { vehicleType, gvwKg: 2500 } });
    return { owner, vehicle, api: ctx.api(await ctx.tokenForParty(owner.id)) };
  }

  /** Who is in the live sets for a driver: their hash, the online set, and a geo set. */
  async function liveState(driverId: string, vehicleType: string) {
    return {
      hash: await redis().exists(`presence:driver:${driverId}`),
      online: await redis().sismember('presence:online', driverId),
      inGeo: (await redis().zscore(geo(vehicleType), driverId)) !== null,
    };
  }

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29' }).expect(201)).body;
    const square = { type: 'Polygon', coordinates: [[[77.4, 12.85], [77.75, 12.85], [77.75, 13.15], [77.4, 13.15], [77.4, 12.85]]] };
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', geometry: square }).expect(201);
  });
  afterAll(() => ctx.close());

  it('takes a driver online with their own vehicle inside a served city, and refuses everything else', async () => {
    const d = await driver();
    await d.api.post('/presence/ping', PEENYA).expect(409);
    expect((await d.api.post('/presence/online', { vehicleId: d.vehicle.id, ...MYSURU }).expect(422)).body.code).toBe('NOT_IN_SERVICE_AREA');
    const other = await driver();
    expect((await d.api.post('/presence/online', { vehicleId: other.vehicle.id, ...PEENYA }).expect(403)).body.code).toBe('NOT_YOUR_VEHICLE');
    await A().post('/presence/online', { vehicleId: d.vehicle.id, ...PEENYA }).expect(403);
    const agency = await world.agency();
    await ctx.api(await ctx.tokenForParty(agency.id)).post('/presence/online', { vehicleId: d.vehicle.id, ...PEENYA }).expect(403);

    const on = (await d.api.post('/presence/online', { vehicleId: d.vehicle.id, ...PEENYA }).expect(200)).body;
    expect(on).toMatchObject({ online: true, cityId: blr.id, vehicleType: 'TATA_ACE', pingIntervalSec: 10 });
    // Reconnecting keeps the same spell.
    expect((await d.api.post('/presence/online', { vehicleId: d.vehicle.id, ...PEENYA }).expect(200)).body.presenceId).toBe(on.presenceId);
    expect((await d.api.get('/presence/me').expect(200)).body).toMatchObject({ online: true, vehicleId: d.vehicle.id, lat: PEENYA.lat });

    const listed = (await A().get(`/presence/drivers?cityId=${blr.id}`).expect(200)).body;
    expect(listed).toEqual(expect.arrayContaining([expect.objectContaining({ driverId: d.owner.id, name: d.owner.name, stale: false })]));
    await d.api.get('/presence/drivers').expect(403);

    expect((await d.api.post('/presence/ping', { ...MALLESWARAM, speedKmph: 20 }).expect(200)).body).toMatchObject({ inServiceArea: true, tripId: null });
    // Driving out of the city keeps them online but out of reach of dispatch.
    expect((await d.api.post('/presence/ping', MYSURU).expect(200)).body).toMatchObject({ online: true, inServiceArea: false });
    expect(await ctx.app.get(PresenceService).nearby({ ...MYSURU, vehicleType: 'TATA_ACE', radiusM: 50_000 })).toEqual([]);
    expect((await liveState(d.owner.id, 'TATA_ACE')).inGeo).toBe(false);
    await d.api.post('/presence/ping', { lat: 91, lng: 0 }).expect(400);
    // Numbers only: a string that looks like one is refused, not passed on to the database.
    await d.api.post('/presence/ping', { lat: '13.0285', lng: 77.5197 }).expect(400);

    await d.api.post('/presence/offline').expect(200);
    expect((await d.api.get('/presence/me').expect(200)).body).toEqual({ online: false });
    const spells = await ctx.prisma.driverPresence.findMany({ where: { driverId: d.owner.id } });
    expect(spells).toEqual([expect.objectContaining({ vehicleType: 'TATA_ACE', offlineReason: 'DRIVER', offlineAt: expect.any(Date) })]);
  });

  it('lets an agency driver drive the agency vehicle, one driver per vehicle at a time', async () => {
    const agency = await world.agency();
    const vehicle = await world.vehicle(agency.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
    const [a, b] = await Promise.all([world.agencyDriver(agency.id), world.agencyDriver(agency.id)]);
    const apiA = ctx.api(await ctx.tokenForParty(a.id));
    const apiB = ctx.api(await ctx.tokenForParty(b.id));
    await apiA.post('/presence/online', { vehicleId: vehicle.id, ...PEENYA }).expect(200);
    expect((await apiB.post('/presence/online', { vehicleId: vehicle.id, ...PEENYA }).expect(409)).body.code).toBe('VEHICLE_IN_USE');
    await apiA.post('/presence/offline').expect(200);
    await apiB.post('/presence/online', { vehicleId: vehicle.id, ...PEENYA }).expect(200);
    await apiB.post('/presence/offline').expect(200);
  });

  it('keeps a vehicle on a trip with its trip driver', async () => {
    const agency = await world.agency();
    const truck = await world.vehicle(agency.id);
    const [a, b] = await Promise.all([world.agencyDriver(agency.id), world.agencyDriver(agency.id)]);
    const order = await world.order((await world.customer()).id);
    await A().post(`/orders/${order.id}/assign`, { vehicleId: truck.id, driverId: a.id, hirePricePaise: 48_000_00 }).expect(201);
    const apiB = ctx.api(await ctx.tokenForParty(b.id));
    expect((await apiB.post('/presence/online', { vehicleId: truck.id, ...PEENYA }).expect(409)).body.code).toBe('VEHICLE_BUSY');
    // The trip's own driver may go online in it, but is not free for dispatch.
    const apiA = ctx.api(await ctx.tokenForParty(a.id));
    await apiA.post('/presence/online', { vehicleId: truck.id, ...PEENYA }).expect(200);
    expect(await liveState(a.id, truck.vehicleType)).toEqual({ hash: 1, online: 1, inGeo: false });
    await apiA.post('/presence/offline').expect(200);
  });

  it('opens exactly one spell when the app goes online twice at once', async () => {
    const d = await driver();
    const results = await Promise.all([1, 2, 3].map(() => d.api.post('/presence/online', { vehicleId: d.vehicle.id, ...PEENYA })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await ctx.prisma.driverPresence.count({ where: { driverId: d.owner.id, offlineAt: null } })).toBe(1);
    await d.api.post('/presence/offline').expect(200);
  });

  it('finds the nearest free drivers of a vehicle type, leaving out stale, busy and other types', async () => {
    const presence = ctx.app.get(PresenceService);
    const near = await driver();
    const far = await driver();
    const stale = await driver();
    const truck = await driver('PICKUP_8FT');
    await near.api.post('/presence/online', { vehicleId: near.vehicle.id, ...MALLESWARAM }).expect(200);
    await far.api.post('/presence/online', { vehicleId: far.vehicle.id, ...MG_ROAD }).expect(200);
    await stale.api.post('/presence/online', { vehicleId: stale.vehicle.id, ...PEENYA }).expect(200);
    await truck.api.post('/presence/online', { vehicleId: truck.vehicle.id, ...PEENYA }).expect(200);
    await redis().hset(`presence:driver:${stale.owner.id}`, 'at', Date.now() - 120_000);

    const found = (await A().get(`/presence/nearby?lat=${PEENYA.lat}&lng=${PEENYA.lng}&vehicleType=TATA_ACE&radiusM=20000`).expect(200)).body;
    const ids = found.map((f: { driverId: string }) => f.driverId);
    expect(ids.indexOf(near.owner.id)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(near.owner.id)).toBeLessThan(ids.indexOf(far.owner.id));
    expect(ids).not.toContain(stale.owner.id);
    expect(ids).not.toContain(truck.owner.id);
    expect(found[ids.indexOf(near.owner.id)].distanceM).toBeGreaterThan(4000);
    expect(found[ids.indexOf(near.owner.id)].distanceM).toBeLessThan(8000);
    // Outside the radius.
    expect((await presence.nearby({ ...PEENYA, vehicleType: 'TATA_ACE', radiusM: 8000 })).map((f) => f.driverId)).not.toContain(far.owner.id);
    await ctx.api((await ctx.staff('FINANCE')).token).get(`/presence/nearby?lat=${PEENYA.lat}&lng=${PEENYA.lng}&vehicleType=TATA_ACE`).expect(403);

    // The sweep takes the silent driver offline; the others stay.
    const { timedOut } = await presence.sweep();
    expect(timedOut).toBeGreaterThanOrEqual(1);
    expect((await stale.api.get('/presence/me').expect(200)).body.online).toBe(false);
    expect(await liveState(stale.owner.id, 'TATA_ACE')).toEqual({ hash: 0, online: 0, inGeo: false });
    expect((await ctx.prisma.driverPresence.findFirstOrThrow({ where: { driverId: stale.owner.id } })).offlineReason).toBe('TIMEOUT');
    expect((await near.api.get('/presence/me').expect(200)).body.online).toBe(true);

    // Redis lost the live entry (a restart): the sweep closes the open spell, and the geo member left behind is
    // dropped the next time a search meets it.
    await redis().del(`presence:driver:${far.owner.id}`);
    await redis().srem('presence:online', far.owner.id);
    await presence.sweep();
    expect((await ctx.prisma.driverPresence.findFirstOrThrow({ where: { driverId: far.owner.id } })).offlineAt).not.toBeNull();
    expect((await liveState(far.owner.id, 'TATA_ACE')).inGeo).toBe(true);
    expect((await presence.nearby({ ...PEENYA, vehicleType: 'TATA_ACE', radiusM: 20_000 })).map((f) => f.driverId)).not.toContain(far.owner.id);
    expect((await liveState(far.owner.id, 'TATA_ACE')).inGeo).toBe(false);

    for (const d of [near, truck]) await d.api.post('/presence/offline').expect(200);
  });

  it('keeps the geo sets right when a driver changes vehicle, goes offline mid-ping, or leaves a stray entry', async () => {
    const presence = ctx.app.get(PresenceService);
    const d = await driver();
    const pickup = await world.vehicle(d.owner.id, { over: { vehicleType: 'PICKUP_8FT', gvwKg: 3500 } });
    await d.api.post('/presence/online', { vehicleId: d.vehicle.id, ...PEENYA }).expect(200);
    expect((await liveState(d.owner.id, 'TATA_ACE')).inGeo).toBe(true);
    await d.api.post('/presence/online', { vehicleId: pickup.id, ...PEENYA }).expect(200);
    expect((await liveState(d.owner.id, 'TATA_ACE')).inGeo).toBe(false);
    expect((await liveState(d.owner.id, 'PICKUP_8FT')).inGeo).toBe(true);
    const reasons = (await ctx.prisma.driverPresence.findMany({ where: { driverId: d.owner.id }, orderBy: { onlineAt: 'asc' } })).map((p) => p.offlineReason);
    expect(reasons).toEqual(['RESTARTED', null]);

    // A stray entry under the old type (whatever left it) is never offered, and is cleaned up.
    await redis().geoadd(geo('TATA_ACE'), PEENYA.lng, PEENYA.lat, d.owner.id);
    expect((await presence.nearby({ ...PEENYA, vehicleType: 'TATA_ACE', radiusM: 5000 })).map((f) => f.driverId)).not.toContain(d.owner.id);
    expect((await liveState(d.owner.id, 'TATA_ACE')).inGeo).toBe(false);

    // Pings racing the driver going offline never bring them back.
    const results = await Promise.all([
      ...[1, 2, 3, 4, 5, 6].map(() => d.api.post('/presence/ping', MALLESWARAM)),
      d.api.post('/presence/offline'),
      ...[1, 2, 3, 4, 5, 6].map(() => d.api.post('/presence/ping', MALLESWARAM)),
    ]);
    expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(await liveState(d.owner.id, 'PICKUP_8FT')).toEqual({ hash: 0, online: 0, inGeo: false });
    expect(await ctx.prisma.driverPresence.count({ where: { driverId: d.owner.id, offlineAt: null } })).toBe(0);
  });

  it('looks past the nearest drivers when they cannot take work', async () => {
    const presence = ctx.app.get(PresenceService);
    const silent = await Promise.all([1, 2, 3].map(() => driver()));
    const free = await driver();
    for (const s of silent) {
      await s.api.post('/presence/online', { vehicleId: s.vehicle.id, ...PEENYA }).expect(200);
      await redis().hset(`presence:driver:${s.owner.id}`, 'at', Date.now() - 120_000);
    }
    await free.api.post('/presence/online', { vehicleId: free.vehicle.id, ...MALLESWARAM }).expect(200);
    // One wanted: the first look (three members) finds only silent drivers, so the search widens.
    expect((await presence.nearby({ ...PEENYA, vehicleType: 'TATA_ACE', radiusM: 20_000, limit: 1 })).map((f) => f.driverId)).toEqual([free.owner.id]);
    for (const d of [...silent, free]) await d.api.post('/presence/offline').expect(200);
  });

  it('feeds the trip tracking only for the trip vehicle and once the trip is close, and keeps busy drivers out of dispatch', async () => {
    const w = await world.assigned();
    const api = ctx.api(await ctx.tokenForParty(w.owner.id));
    await api.post('/presence/online', { vehicleId: w.vehicle.id, ...PEENYA }).expect(200);
    expect((await liveState(w.owner.id, 'TRUCK_22FT')).inGeo).toBe(false);
    expect((await ctx.app.get(PresenceService).nearby({ ...PEENYA, vehicleType: 'TRUCK_22FT', radiusM: 5000 })).map((f) => f.driverId)).not.toContain(w.owner.id);

    // The trip is tomorrow: today's movements stay private.
    expect((await api.post('/presence/ping', MG_ROAD).expect(200)).body.tripId).toBeNull();
    expect(await ctx.prisma.locationPoint.count({ where: { tripId: w.trip.id } })).toBe(0);

    await ctx.prisma.trip.update({ where: { id: w.trip.id }, data: { plannedStartAt: new Date(Date.now() + 30 * 60_000) } });
    const ping = (await api.post('/presence/ping', { ...MALLESWARAM, speedKmph: 25 }).expect(200)).body;
    expect(ping.tripId).toBe(w.trip.id);
    const trip = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: w.trip.id } });
    expect(trip).toMatchObject({ lastLat: MALLESWARAM.lat, lastLng: MALLESWARAM.lng });
    // Track points are kept at most every 30 seconds, however often the app pings.
    await api.post('/presence/ping', PEENYA).expect(200);
    expect(await ctx.prisma.locationPoint.count({ where: { tripId: w.trip.id, source: 'APP' } })).toBe(1);
    expect((await liveState(w.owner.id, 'TRUCK_22FT')).inGeo).toBe(false);

    // In another vehicle, the driver's position is not the trip's.
    const other = await world.vehicle(w.owner.id);
    await api.post('/presence/online', { vehicleId: other.id, ...PEENYA }).expect(200);
    expect((await api.post('/presence/ping', MG_ROAD).expect(200)).body.tripId).toBeNull();
    await api.post('/presence/offline').expect(200);
  });

  it('takes a driver offline when staff say so, the driver or their agency is suspended, or they are erased', async () => {
    const d = await driver();
    await d.api.post('/presence/online', { vehicleId: d.vehicle.id, ...PEENYA }).expect(200);
    await ctx.api((await ctx.staff('FINANCE')).token).post(`/presence/drivers/${d.owner.id}/offline`).expect(403);
    await A().post(`/presence/drivers/${d.owner.id}/offline`).expect(200);
    expect((await d.api.get('/presence/me').expect(200)).body.online).toBe(false);

    await d.api.post('/presence/online', { vehicleId: d.vehicle.id, ...PEENYA }).expect(200);
    // A driver is suspended only by a deactivation; at once only for harm to people (L24).
    const first = (await A().post(`/parties/${d.owner.id}/deactivations`, { ground: 'HARM_TO_PEOPLE', reasons: 'Assaulted a loader at the pickup on 3 Dec; seen on the site camera.' }).expect(201)).body;
    expect((await A().get('/presence/drivers').expect(200)).body.map((x: { driverId: string }) => x.driverId)).not.toContain(d.owner.id);
    expect(await liveState(d.owner.id, 'TATA_ACE')).toEqual({ hash: 0, online: 0, inGeo: false });
    const reasons = (await ctx.prisma.driverPresence.findMany({ where: { driverId: d.owner.id }, orderBy: { onlineAt: 'asc' } })).map((p) => p.offlineReason);
    expect(reasons).toEqual(['STAFF', 'SUSPENDED']);
    const exported = (await A().get(`/parties/${d.owner.id}/export`).expect(200)).body;
    expect(exported.presence).toHaveLength(2);
    // A suspended driver cannot come back online (suspension also ends their logins, so this is a fresh token).
    const suspendedApi = ctx.api(await ctx.tokenForParty(d.owner.id));
    expect((await suspendedApi.post('/presence/online', { vehicleId: d.vehicle.id, ...PEENYA }).expect(403)).body.code).toBe('DRIVER_INACTIVE');

    // Suspension racing the app going online never leaves the driver online.
    await A().post(`/deactivations/${first.id}/withdraw`, { note: 'Camera showed someone else' }).expect(201);
    await Promise.all([
      d.api.post('/presence/online', { vehicleId: d.vehicle.id, ...PEENYA }),
      A().post(`/parties/${d.owner.id}/deactivations`, { ground: 'HARM_TO_PEOPLE', reasons: 'Assaulted a loader at the pickup on 3 Dec; seen on the site camera.' }).expect(201),
    ]);
    expect(await liveState(d.owner.id, 'TATA_ACE')).toEqual({ hash: 0, online: 0, inGeo: false });
    expect(await ctx.prisma.driverPresence.count({ where: { driverId: d.owner.id, offlineAt: null } })).toBe(0);

    // An agency's suspension takes its drivers offline and keeps them off its vehicles.
    const agency = await world.agency();
    const vehicle = await world.vehicle(agency.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
    const a = await world.agencyDriver(agency.id);
    const apiA = ctx.api(await ctx.tokenForParty(a.id));
    await apiA.post('/presence/online', { vehicleId: vehicle.id, ...PEENYA }).expect(200);
    await A().post(`/parties/${agency.id}/status`, { status: 'SUSPENDED' }).expect(201);
    expect((await apiA.get('/presence/me').expect(200)).body.online).toBe(false);
    expect((await apiA.post('/presence/online', { vehicleId: vehicle.id, ...PEENYA }).expect(403)).body.code).toBe('OWNER_INACTIVE');

    // Erasure ends the live position too.
    const e = await driver();
    await e.api.post('/presence/online', { vehicleId: e.vehicle.id, ...PEENYA }).expect(200);
    await A().post(`/parties/${e.owner.id}/anonymise`).expect(201);
    expect(await liveState(e.owner.id, 'TATA_ACE')).toEqual({ hash: 0, online: 0, inGeo: false });
    expect((await ctx.prisma.driverPresence.findFirstOrThrow({ where: { driverId: e.owner.id } })).offlineReason).toBe('ERASED');
  });

  it('refuses a ping interval the timeout cannot cover', async () => {
    expect((await A().put('/settings/presence', { value: { pingIntervalSec: 120 } }).expect(422)).body.code).toBe('BAD_SETTING');
    await A().put('/settings/presence', { value: { pingIntervalSec: 20, timeoutSec: 60 } }).expect(200);
    await A().put('/settings/presence', { value: { pingIntervalSec: 10 } }).expect(200);
  });
});
