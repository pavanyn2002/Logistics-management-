import { DispatchService } from '../src/modules/dispatch';
import { PresenceService } from '../src/modules/presence';
import { Ctx, World, inDays, start } from './helpers';

/** Auto-dispatch: offers, timeouts, radius steps, fallback, atomic acceptance (PRD DSP-2 to DSP-4; TRD 16.7; L7). */
describe('auto-dispatch', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let blr: { id: string };

  const A = () => ctx.api(admin.token);
  const D = () => ctx.app.get(DispatchService);
  const later = (sec: number) => new Date(Date.now() + sec * 1000);
  // The pickup is in Peenya; NEAR is about 1 km away, Malleswaram about 6 km, MG Road about 11 km.
  const PEENYA = { lat: 13.0285, lng: 77.5197 };
  const NEAR = { lat: 13.0375, lng: 77.5197 };
  const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };
  const MG_ROAD = { lat: 12.975, lng: 77.606 };

  type Driver = { owner: { id: string; name: string }; vehicle: { id: string; regNo: string }; api: ReturnType<Ctx['api']> };

  /** An owner-driver online in their own vehicle at a position. */
  async function online(at: { lat: number; lng: number }, vehicleType = 'TATA_ACE', opts: { skipDocs?: string[] } = {}): Promise<Driver> {
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id, { over: { vehicleType, gvwKg: 2500 }, skipDocs: opts.skipDocs });
    const api = ctx.api(await ctx.tokenForParty(owner.id));
    await api.post('/presence/online', { vehicleId: vehicle.id, ...at }).expect(200);
    return { owner, vehicle, api };
  }
  const offline = async (...ds: Driver[]) => {
    for (const d of ds) await d.api.post('/presence/offline').expect(200);
  };
  const offersOf = async (d: Driver) => (await d.api.get('/dispatch/offers').expect(200)).body;
  const dispatchOf = async (orderId: string) => (await A().get(`/orders/${orderId}/dispatch`).expect(200)).body;

  /** A console order for a Tata Ace picking up in Peenya in ten minutes. */
  async function cityOrder(over: object = {}) {
    const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZO' });
    return world.order(customer.id, {
      serviceType: 'CITY_ON_DEMAND',
      pickupName: 'Yard', pickupAddress: 'Peenya 2nd Stage', pickupCity: 'Bengaluru', pickupState: '29', pickupPincode: '560058', ...{ pickupLat: PEENYA.lat, pickupLng: PEENYA.lng },
      dropName: 'Site', dropAddress: 'Sampige Road', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560003', dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng,
      material: 'Tiles', weightKg: 300, vehicleType: 'TATA_ACE', reportingAt: later(10 * 60).toISOString(), distanceKm: 8, pricePaise: 1_000_00,
      ...over,
    });
  }
  const cancel = (orderId: string) => A().post(`/orders/${orderId}/cancel`, { reason: 'Test finished with it' });

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityOnDemand: true, cityScheduled: true } }).expect(200);
    blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29' }).expect(201)).body;
    const square = { type: 'Polygon', coordinates: [[[77.4, 12.85], [77.75, 12.85], [77.75, 13.15], [77.4, 13.15], [77.4, 12.85]]] };
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', geometry: square }).expect(201);
    // Orders that come with PIN codes only (no position) are served too, but cannot be searched for.
    await A().post(`/cities/${blr.id}/zones`, { name: 'PIN codes', pincodes: ['560'] }).expect(201);
    await A().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, validFrom: inDays(-1) }).expect(201);
    await A().put('/settings/dispatch', { value: { autoCityOnDemand: true, radiusStepsM: [2000, 8000] } }).expect(200);
  });
  afterAll(() => ctx.close());

  it('offers a new same-city order to the nearest free driver, and books the trip when they accept', async () => {
    const near = await online(NEAR);
    const mid = await online(MALLESWARAM);
    const order = await cityOrder();
    await D().tick();

    const offers = await offersOf(near);
    expect(offers).toHaveLength(1);
    const [offer] = offers;
    expect(offer).toMatchObject({ earningPaise: 800_00, vehicleRegNo: near.vehicle.regNo, order: { orderNo: order.orderNo, pickupAddress: 'Peenya 2nd Stage', material: 'Tiles' } });
    expect(offer.distanceM).toBeLessThan(2000);
    // The driver sees their earning, never the customer's price, names or numbers.
    expect(Object.keys(offer.order)).not.toEqual(expect.arrayContaining(['pricePaise']));
    expect(JSON.stringify(offer)).not.toMatch(/pricePaise|consigneePhone|pickupName|"customer/);
    expect(await offersOf(mid)).toEqual([]);
    await mid.api.post(`/dispatch/offers/${offer.id}/accept`).expect(404);
    await mid.api.post(`/dispatch/offers/${offer.id}/decline`).expect(404);
    const agencyLogin = ctx.api(await ctx.tokenForParty((await world.agency()).id));
    await agencyLogin.post(`/dispatch/offers/${offer.id}/accept`).expect(404);

    const accepted = (await near.api.post(`/dispatch/offers/${offer.id}/accept`).expect(200)).body;
    const trip = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: accepted.tripId } });
    expect(trip).toMatchObject({ orderId: order.id, driverId: near.owner.id, vehicleId: near.vehicle.id, hirePricePaise: 800_00, status: 'ASSIGNED' });
    // Priced by the earning rule, and the trip says so (PRD FARE-4).
    expect(trip.earningRuleId).not.toBeNull();
    expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('ASSIGNED');
    const d = await dispatchOf(order.id);
    expect(d).toMatchObject({ status: 'ASSIGNED', outcome: 'ACCEPTED', offersMade: 1 });
    expect(d.offers).toEqual([expect.objectContaining({ status: 'ACCEPTED', driverName: near.owner.name })]);
    expect((await A().get('/dispatch?status=ASSIGNED').expect(200)).body.map((x: { orderId: string }) => x.orderId)).toContain(order.id);
    expect((await near.api.post(`/dispatch/offers/${offer.id}/accept`).expect(409)).body.code).toBe('OFFER_CLOSED');
    // Now on a trip, the driver is not offered more.
    expect((await ctx.app.get(PresenceService).nearby({ ...PEENYA, vehicleType: 'TATA_ACE', radiusM: 2000 })).map((x) => x.driverId)).not.toContain(near.owner.id);
    expect((await A().get(`/parties/${near.owner.id}/export`).expect(200)).body.driverOffers).toEqual([expect.objectContaining({ orderId: order.id, status: 'ACCEPTED' })]);
    await offline(near, mid);
  });

  it('moves on after a decline or a timeout, widening the radius, and leaves the order to staff when nobody takes it', async () => {
    const a = await online(NEAR);
    const b = await online(MALLESWARAM);
    const far = await online(MG_ROAD);
    const order = await cityOrder();
    await D().tick();
    const [oa] = await offersOf(a);
    expect(await dispatchOf(order.id)).toMatchObject({ status: 'OFFERED', radiusStep: 0, offersMade: 1 });

    await a.api.post(`/dispatch/offers/${oa.id}/decline`).expect(200);
    // Offered to the next driver at once, the radius widened to reach them.
    const [ob] = await offersOf(b);
    expect(ob).toBeDefined();
    expect(await dispatchOf(order.id)).toMatchObject({ status: 'OFFERED', radiusStep: 1, offersMade: 2 });

    // The offer times out; nobody else is within the widest radius (MG Road is outside it), so the search waits.
    await D().tick(later(31));
    const waiting = await dispatchOf(order.id);
    expect(waiting.status).toBe('SEARCHING');
    expect(waiting.offers.map((o: { status: string }) => o.status)).toEqual(['DECLINED', 'EXPIRED']);
    expect(await offersOf(far)).toEqual([]);
    expect((await b.api.post(`/dispatch/offers/${ob.id}/accept`).expect(409)).body.code).toBe('OFFER_CLOSED');

    // When the search time runs out, the order stays open for staff.
    await D().tick(later(11 * 60));
    expect(await dispatchOf(order.id)).toMatchObject({ status: 'FAILED', outcome: 'NO_DRIVER' });
    expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('OPEN');
    expect((await A().get('/dispatch?status=FAILED').expect(200)).body.map((x: { orderId: string }) => x.orderId)).toContain(order.id);

    // Staff restart it: the same drivers are asked again. They can stop it too.
    expect((await A().post(`/orders/${order.id}/dispatch/start`).expect(200)).body).toMatchObject({ status: 'OFFERED', offersMade: 1, outcome: null });
    expect(await offersOf(a)).toHaveLength(1);
    expect((await A().post(`/orders/${order.id}/dispatch/start`).expect(409)).body.code).toBe('DISPATCH_RUNNING');
    expect((await A().post(`/orders/${order.id}/dispatch/stop`).expect(200)).body).toMatchObject({ status: 'STOPPED', outcome: 'STOPPED' });
    expect(await offersOf(a)).toEqual([]);
    expect((await A().post(`/orders/${order.id}/dispatch/stop`).expect(409)).body.code).toBe('DISPATCH_NOT_RUNNING');
    await cancel(order.id).expect(201);
    await offline(a, b, far);
  });

  describe('accepting is atomic', () => {
    it('makes one trip when a driver taps accept several times at once', async () => {
      const d = await online(NEAR);
      const order = await cityOrder();
      await D().tick();
      const [offer] = await offersOf(d);
      const results = await Promise.all([1, 2, 3].map(() => d.api.post(`/dispatch/offers/${offer.id}/accept`)));
      expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
      expect(await ctx.prisma.trip.count({ where: { orderId: order.id } })).toBe(1);
      await offline(d);
    });

    it('makes one trip when a driver accepts while staff assign another vehicle', async () => {
      const d = await online(NEAR);
      const other = await world.ownerDriver();
      const otherVehicle = await world.vehicle(other.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
      const order = await cityOrder();
      await D().tick();
      const [offer] = await offersOf(d);
      const [acc, man] = await Promise.all([
        d.api.post(`/dispatch/offers/${offer.id}/accept`),
        A().post(`/orders/${order.id}/assign`, { vehicleId: otherVehicle.id, driverId: other.id, hirePricePaise: 700_00 }),
      ]);
      expect(await ctx.prisma.trip.count({ where: { orderId: order.id } })).toBe(1);
      expect((acc.status === 200) !== (man.status === 201)).toBe(true);
      await D().tick();
      const after = await dispatchOf(order.id);
      if (acc.status === 200) {
        expect(after).toMatchObject({ status: 'ASSIGNED', outcome: 'ACCEPTED' });
      } else {
        expect(acc.body).toMatchObject({ code: 'OFFER_FAILED', details: { reason: 'ORDER_NOT_OPEN' } });
        expect(after).toMatchObject({ status: 'ASSIGNED', outcome: 'ASSIGNED_BY_STAFF' });
      }
      await offline(d);
    });

    it('never both accepts and expires an offer', async () => {
      const d = await online(NEAR);
      const order = await cityOrder();
      await D().tick();
      const [offer] = await offersOf(d);
      await Promise.all([d.api.post(`/dispatch/offers/${offer.id}/accept`), D().tick(later(31))]);
      const status = (await ctx.prisma.driverOffer.findUniqueOrThrow({ where: { id: offer.id } })).status;
      const trips = await ctx.prisma.trip.count({ where: { orderId: order.id } });
      expect([['ACCEPTED', 1], ['EXPIRED', 0]]).toContainEqual([status, trips]);
      if (trips === 0) await cancel(order.id).expect(201);
      await offline(d);
    });
  });

  it('offers only to drivers who can be given the order, one offer per driver at a time', async () => {
    // Nearest, but the vehicle has no insurance: the compliance gate would refuse it, so it is skipped.
    const uninsured = await online(NEAR, 'TATA_ACE', { skipDocs: ['INSURANCE'] });
    const busy = await online(PEENYA);
    const next = await online(MALLESWARAM);
    const first = await cityOrder();
    await D().tick();
    expect(await offersOf(uninsured)).toEqual([]);
    expect(await offersOf(busy)).toHaveLength(1);
    // A second order goes past the driver already holding an offer.
    const second = await cityOrder();
    await D().tick();
    expect(await offersOf(busy)).toHaveLength(1);
    expect((await offersOf(next))[0].order.orderNo).toBe(second.orderNo);
    for (const o of [first, second]) await cancel(o.id).expect(201);
    await D().tick();
    expect(await offersOf(busy)).toEqual([]);
    expect(await dispatchOf(first.id)).toMatchObject({ status: 'STOPPED', outcome: 'ORDER_CLOSED' });

    // Cash orders skip drivers at their cash limit (here everyone: the limit is set to nothing).
    await A().put('/settings/cash', { value: { driverCashLimitPaise: 0 } }).expect(200);
    const cash = await cityOrder({ paymentMode: 'CASH' });
    await D().tick();
    expect((await dispatchOf(cash.id)).offersMade).toBe(0);
    await A().put('/settings/cash', { value: { driverCashLimitPaise: 10_000_00 } }).expect(200);
    await cancel(cash.id).expect(201);

    // An agency driver is offered the order without seeing what it pays the agency.
    const agency = await world.agency();
    const vehicle = await world.vehicle(agency.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
    const ad = await world.agencyDriver(agency.id);
    const adApi = ctx.api(await ctx.tokenForParty(ad.id));
    await offline(uninsured, busy, next);
    await adApi.post('/presence/online', { vehicleId: vehicle.id, ...NEAR }).expect(200);
    const agencyOrder = await cityOrder();
    await D().tick();
    const [agencyOffer] = (await adApi.get('/dispatch/offers').expect(200)).body;
    expect(agencyOffer).toMatchObject({ earningPaise: null, vehicleId: vehicle.id });
    await adApi.post(`/dispatch/offers/${agencyOffer.id}/accept`).expect(200);
    const trip = await ctx.prisma.trip.findFirstOrThrow({ where: { orderId: agencyOrder.id } });
    expect(trip).toMatchObject({ driverId: ad.id, supplierId: agency.id, hirePricePaise: 800_00 });
    // Nor in their data export.
    expect((await A().get(`/parties/${ad.id}/export`).expect(200)).body.driverOffers).toEqual([expect.objectContaining({ status: 'ACCEPTED', earningPaise: null })]);
    await adApi.post('/presence/offline').expect(200);
  });

  it('never offers a job to an employed driver, who is given routes in shifts (PRD FLT-1)', async () => {
    const employed = await online(NEAR);
    await A().put(`/parties/${employed.owner.id}/employment`, { employment: 'EMPLOYED' }).expect(200);
    const gig = await online(PEENYA);
    const order = await cityOrder();
    await D().tick();
    expect(await offersOf(employed)).toEqual([]);
    expect((await offersOf(gig))[0].order.orderNo).toBe(order.orderNo);
    await cancel(order.id).expect(201);
    await D().tick();
    await offline(employed, gig);

    // A job offered while still a gig driver is withdrawn when they are made employed, and cannot be accepted.
    const flip = await online(NEAR);
    const next = await cityOrder();
    await D().tick();
    const [offer] = await offersOf(flip);
    expect(offer.order.orderNo).toBe(next.orderNo);
    await A().put(`/parties/${flip.owner.id}/employment`, { employment: 'EMPLOYED' }).expect(200);
    expect((await ctx.prisma.driverOffer.findUniqueOrThrow({ where: { id: offer.id } })).status).toBe('WITHDRAWN');
    expect((await flip.api.post(`/dispatch/offers/${offer.id}/accept`).expect(409)).body.code).toBe('OFFER_CLOSED');
    await cancel(next.id).expect(201);
    await D().tick();
    await offline(flip);
  });

  it('ends the search when there is no earning rule or after the most offers allowed', async () => {
    const pickup = await online(NEAR, 'PICKUP_8FT');
    const noRule = await cityOrder({ vehicleType: 'PICKUP_8FT' });
    await D().tick();
    expect(await dispatchOf(noRule.id)).toMatchObject({ status: 'FAILED', outcome: 'NO_EARNING_RULE', offersMade: 0 });
    await cancel(noRule.id).expect(201);
    await offline(pickup);

    await A().put('/settings/dispatch', { value: { maxOffers: 1 } }).expect(200);
    const a = await online(NEAR);
    const b = await online(MALLESWARAM);
    const order = await cityOrder();
    await D().tick();
    const [offer] = await offersOf(a);
    await a.api.post(`/dispatch/offers/${offer.id}/decline`).expect(200);
    expect(await dispatchOf(order.id)).toMatchObject({ status: 'FAILED', outcome: 'MAX_OFFERS' });
    expect(await offersOf(b)).toEqual([]);
    await A().put('/settings/dispatch', { value: { maxOffers: 10 } }).expect(200);
    await cancel(order.id).expect(201);
    await offline(a, b);
  });

  it('starts searching only for the service types switched on, from the lead time before pickup', async () => {
    const scheduled = await cityOrder({ serviceType: 'CITY_SCHEDULED', reportingAt: later(3 * 3600).toISOString() });
    const intercity = await world.order((await world.customer()).id);
    const unplaced = await cityOrder({ pickupLat: undefined, pickupLng: undefined, dropLat: undefined, dropLng: undefined });
    await D().tick();
    for (const o of [scheduled, intercity, unplaced]) await A().get(`/orders/${o.id}/dispatch`).expect(404);

    await A().put('/settings/dispatch', { value: { autoCityScheduled: true } }).expect(200);
    await D().tick();
    await A().get(`/orders/${scheduled.id}/dispatch`).expect(404);
    await D().tick(later(3 * 3600 - 40 * 60));
    expect((await dispatchOf(scheduled.id)).status).toBe('SEARCHING');

    // Staff can start any open order with a pickup position, but not one without.
    expect((await A().post(`/orders/${unplaced.id}/dispatch/start`).expect(422)).body.code).toBe('NO_PICKUP_POSITION');
    expect((await A().post(`/orders/${intercity.id}/dispatch/start`).expect(422)).body.code).toBe('SAME_CITY_ONLY');
    await ctx.api((await ctx.staff('FINANCE')).token).post(`/orders/${scheduled.id}/dispatch/stop`).expect(403);
    const d = await online(NEAR);
    await d.api.get('/dispatch').expect(403);
    await d.api.post(`/orders/${scheduled.id}/dispatch/stop`).expect(403);
    await A().post(`/orders/${scheduled.id}/dispatch/stop`).expect(200);
    for (const o of [scheduled, intercity, unplaced]) await cancel(o.id).expect(201);
    await offline(d);
    await A().put('/settings/dispatch', { value: { autoCityScheduled: false } }).expect(200);
  });

  it('looks past drivers it cannot use, however many are nearer', async () => {
    // One driver per look, so the nearest unusable drivers would fill every look if they were not left out first.
    DispatchService.candidatesPerLook = 1;
    try {
      const holder = await online(PEENYA);
      const held = await cityOrder();
      await D().tick();
      expect(await offersOf(holder)).toHaveLength(1);
      const uninsured = await online(NEAR, 'TATA_ACE', { skipDocs: ['INSURANCE'] });
      const free = await online(MALLESWARAM);
      const order = await cityOrder();
      await D().tick();
      expect((await offersOf(free))[0]?.order.orderNo).toBe(order.orderNo);
      expect(await offersOf(uninsured)).toEqual([]);
      for (const o of [held, order]) await cancel(o.id).expect(201);
      await offline(holder, uninsured, free);
    } finally {
      DispatchService.candidatesPerLook = 20;
    }
  });

  it('times offers from the real clock when a pass started late', async () => {
    const d = await online(NEAR);
    const order = await cityOrder();
    await D().tick(new Date(Date.now() - 60_000));
    const [offer] = await offersOf(d);
    expect(new Date(offer.expiresAt).getTime()).toBeGreaterThan(Date.now() + 20_000);
    await cancel(order.id).expect(201);
    await offline(d);
  });

  it('gives each driver one offer when several passes run at once, and one failing order does not hold up the rest', async () => {
    const [a, b] = [await online(NEAR), await online(MALLESWARAM)];
    const [x, y] = [await cityOrder(), await cityOrder()];
    await Promise.all([D().tick(), D().tick(), D().tick()]);
    expect(await ctx.prisma.driverOffer.count({ where: { orderId: { in: [x.id, y.id] }, status: 'OFFERED' } })).toBe(2);
    for (const d of [a, b]) expect(await offersOf(d)).toHaveLength(1);
    for (const o of [x, y]) await cancel(o.id).expect(201);
    await D().tick();

    const spy = jest.spyOn(D(), 'advance').mockImplementationOnce(async () => {
      throw new Error('a broken order');
    });
    try {
      const [p, q] = [await cityOrder(), await cityOrder()];
      await D().tick();
      const offered = await ctx.prisma.driverOffer.count({ where: { orderId: { in: [p.id, q.id] }, status: 'OFFERED' } });
      expect(offered).toBe(1);
      // The broken one is looked at again after the retry wait.
      await D().tick(later(25));
      expect(await ctx.prisma.driverOffer.count({ where: { orderId: { in: [p.id, q.id] }, status: 'OFFERED' } })).toBe(2);
      for (const o of [p, q]) await cancel(o.id).expect(201);
    } finally {
      spy.mockRestore();
    }
    await offline(a, b);
  });

  it('searches again when the trip a driver took is cancelled', async () => {
    const d = await online(NEAR);
    const order = await cityOrder();
    await D().tick();
    const [offer] = await offersOf(d);
    const { tripId } = (await d.api.post(`/dispatch/offers/${offer.id}/accept`).expect(200)).body;
    await A().post(`/trips/${tripId}/transition`, { to: 'CANCELLED', note: 'Vehicle broke down' }).expect(201);
    expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('OPEN');
    await D().tick();
    expect(await dispatchOf(order.id)).toMatchObject({ status: 'OFFERED', offersMade: 1, outcome: null, startedById: null });
    expect(await offersOf(d)).toHaveLength(1);
    await cancel(order.id).expect(201);
    await offline(d);
  });

  it('refuses radius steps that do not grow', async () => {
    expect((await A().put('/settings/dispatch', { value: { radiusStepsM: [4000, 2000] } }).expect(422)).body.code).toBe('BAD_SETTING');
    await A().put('/settings/dispatch', { value: { radiusStepsM: [50] } }).expect(422);
  });
});
