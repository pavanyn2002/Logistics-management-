import { haversineKm } from '../src/domain/eway';
import { TEST_ROAD_FACTOR } from '../src/maps/mock';
import { Ctx, World, inDays, phone, start } from './helpers';

/** Maps: the provider, road distance in quotes, address search and the live view (PRD RTE-1, CTL-1, BKG-2; task L17). */
describe('maps', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const A = () => ctx.api(admin.token);

  const PEENYA = { lat: 13.0285, lng: 77.5197 };
  const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };
  const quoteBody = (over: object = {}) => ({
    serviceType: 'CITY_ON_DEMAND', weightKg: 300, vehicleType: 'TATA_ACE', pickupPincode: '560058', dropPincode: '560003',
    pickupLat: PEENYA.lat, pickupLng: PEENYA.lng, dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, ...over,
  });
  const useTest = (config: object = {}, enabled = true) => A().put('/maps/providers/test', { enabled, config });
  /** The test provider's road between the two points, as quotes should show it. */
  const testRoad = () => {
    const m = Math.round(haversineKm(PEENYA.lat, PEENYA.lng, MALLESWARAM.lat, MALLESWARAM.lng) * TEST_ROAD_FACTOR * 1000);
    return { km: Math.round(m / 100) / 10, min: Math.ceil(Math.round((m / 1000 / 20) * 3600) / 60), m };
  };

  async function customerToken() {
    const ph = phone();
    const r = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
    const t = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: r.devCode, name: 'Asha Rao', termsVersion: 'v1' }).expect(200)).body;
    return { token: t.accessToken as string, partyId: t.user.partyId as string };
  }

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityOnDemand: true } }).expect(200);
    await A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', pincodes: ['560'] }).expect(201);
    await A().post('/fare-rules', { cityId: blr.id, vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFarePaise: 250_00, includedKm: 2, perKmPaise: 25_00, perMinPaise: 2_00, minFarePaise: 300_00, validFrom: inDays(-30) }).expect(201);
  });
  afterAll(() => ctx.close());

  describe('the provider', () => {
    it('lets an admin set a provider up, one switched on at a time, with its key masked', async () => {
      const ops = await ctx.staff('OPS');
      await ctx.api(ops.token).get('/maps/providers').expect(403);
      const list = (await A().get('/maps/providers').expect(200)).body;
      expect(list.map((p: { code: string }) => p.code)).toEqual(['test', 'mappls']);

      expect((await A().put('/maps/providers/mappls', { enabled: false, config: { accessToken: 'short' } }).expect(400)).body.code).toBe('BAD_MAPS_CONFIG');
      // A masked key with nothing stored behind it is refused, never saved as the key.
      expect((await A().put('/maps/providers/mappls', { enabled: false, config: { accessToken: '…1234' } }).expect(400)).body.code).toBe('MASKED_VALUE');
      const mappls = (await A().put('/maps/providers/mappls', { enabled: false, config: { accessToken: 'abcdefghijklmnop1234' } }).expect(200)).body;
      expect(mappls.config.accessToken).not.toContain('abcdefgh');
      // Sent back masked, the stored key is kept.
      expect((await A().put('/maps/providers/mappls', { enabled: false, config: { accessToken: mappls.config.accessToken } }).expect(200)).body.config).toEqual(mappls.config);
      await A().put('/maps/providers/nowhere', { enabled: true, config: {} }).expect(404);

      await useTest().expect(200);
      await A().put('/maps/providers/mappls', { enabled: false, config: { accessToken: 'abcdefghijklmnop1234', truckProfile: false } }).expect(200);
      const after = (await A().get('/maps/providers').expect(200)).body;
      expect(after.filter((p: { enabled?: boolean }) => p.enabled).map((p: { code: string }) => p.code)).toEqual(['test']);
      expect(after.find((p: { code: string }) => p.code === 'mappls').config.truckProfile).toBe(false);
      await useTest({}, false).expect(200);
    });

    it('leaves one provider on when two are switched on at the same moment', async () => {
      await Promise.all([useTest().expect(200), A().put('/maps/providers/mappls', { enabled: true, config: { accessToken: 'abcdefghijklmnop1234' } }).expect(200)]);
      expect(await ctx.prisma.mapProvider.count({ where: { enabled: true } })).toBe(1);
      await A().put('/maps/providers/mappls', { enabled: false, config: { accessToken: 'abcdefghijklmnop1234' } }).expect(200);
      await useTest({}, false).expect(200);
    });
  });

  describe('quotes', () => {
    afterEach(() => useTest({}, false).expect(200));

    it('takes the road distance and time from the provider, and the estimate without one', async () => {
      const customer = await world.customer({ stateCode: '29' });
      const estimated = (await A().post('/fares/quote', { customerId: customer.id, ...quoteBody() }).expect(200)).body;
      expect(estimated.estimated).toBe(true);

      await useTest().expect(200);
      const road = testRoad();
      const routed = (await A().post('/fares/quote', { customerId: customer.id, ...quoteBody() }).expect(200)).body;
      expect(routed).toMatchObject({ estimated: false, distanceKm: road.km, durationMin: road.min });
      expect(routed.pricePaise).not.toBe(estimated.pricePaise);
      // The booking app's quote too.
      const c = await customerToken();
      expect((await ctx.api(c.token).post('/booking/quotes', quoteBody()).expect(200)).body).toMatchObject({ distanceKm: road.km, durationMin: road.min });
      // A distance typed by staff wins over the provider.
      expect((await A().post('/fares/quote', { customerId: customer.id, ...quoteBody({ distanceKm: 20 }) }).expect(200)).body).toMatchObject({ distanceKm: 20 });
    });

    it('falls back to the estimate when the provider cannot be reached or finds no road', async () => {
      const customer = await world.customer({ stateCode: '29' });
      const estimated = (await A().post('/fares/quote', { customerId: customer.id, ...quoteBody() }).expect(200)).body;
      await useTest({ unreachable: true }).expect(200);
      const started = Date.now();
      expect((await A().post('/fares/quote', { customerId: customer.id, ...quoteBody() }).expect(200)).body).toMatchObject({ estimated: true, pricePaise: estimated.pricePaise });
      expect(Date.now() - started).toBeLessThan(5_000);
      await useTest({ noRoute: true }).expect(200);
      expect((await A().post('/fares/quote', { customerId: customer.id, ...quoteBody() }).expect(200)).body).toMatchObject({ estimated: true, pricePaise: estimated.pricePaise });
      // Settings that cannot be read (a changed data key, a damaged row) are a failure too: the quote still comes.
      await useTest().expect(200);
      const row = await ctx.prisma.mapProvider.findUniqueOrThrow({ where: { code: 'test' } });
      await ctx.prisma.mapProvider.update({ where: { code: 'test' }, data: { configEnc: 'not-encrypted' } });
      try {
        expect((await A().post('/fares/quote', { customerId: customer.id, ...quoteBody() }).expect(200)).body).toMatchObject({ estimated: true, pricePaise: estimated.pricePaise });
      } finally {
        await ctx.prisma.mapProvider.update({ where: { code: 'test' }, data: { configEnc: row.configEnc } });
      }
    });

    it('prices a per-km rate card on the road distance', async () => {
      const customer = await world.customer({ stateCode: '29' });
      await A().post('/lane-rates', { customerId: customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'TATA_ACE', basis: 'PER_KM', ratePaise: 40_00, validFrom: inDays(-1) }).expect(201);
      const body = { customerId: customer.id, ...quoteBody(), pickupCity: 'Bengaluru', dropCity: 'Bengaluru' };
      const estimated = (await A().post('/fares/quote', body).expect(200)).body;
      expect(estimated).toMatchObject({ pricing: 'RATE_CARD', estimated: true });
      await useTest().expect(200);
      const km = Math.ceil(testRoad().m / 1000);
      // Priced on whole kilometres up; the distance shown is the road's own.
      expect((await A().post('/fares/quote', body).expect(200)).body).toMatchObject({ pricing: 'RATE_CARD', estimated: false, pricePaise: km * 40_00, distanceKm: testRoad().km });
    });
  });

  describe('address search', () => {
    it('finds places for staff and customers, and the address at a point', async () => {
      const c = await customerToken();
      const C = () => ctx.api(c.token);
      expect((await C().get('/booking/places/available').expect(200)).body).toEqual({ search: false });
      expect((await C().get('/booking/places?q=peenya').expect(503)).body.code).toBe('MAPS_OFF');

      await useTest().expect(200);
      expect((await C().get('/booking/places/available').expect(200)).body).toEqual({ search: true });
      expect((await C().get('/booking/places?q=peenya').expect(200)).body).toEqual([expect.objectContaining({ name: 'Peenya 2nd Stage', pincode: '560058' })]);
      const near = (await A().get(`/places?q=bengaluru&lat=${MALLESWARAM.lat}&lng=${MALLESWARAM.lng}`).expect(200)).body;
      expect(near[0].name).toBe('Malleswaram 8th Cross');
      expect((await C().get('/booking/places/reverse?lat=13.029&lng=77.52').expect(200)).body).toMatchObject({ name: 'Peenya 2nd Stage', pincode: '560058' });
      await C().get('/booking/places?q=p').expect(400);
      // Spaces only are nothing typed.
      await C().get('/booking/places?q=%20%20%20%20').expect(400);
      await C().get('/booking/places/reverse?lat=200&lng=77').expect(400);
      // Staff routes are not the customer's, nor the other way round.
      await C().get('/places?q=peenya').expect(403);
      await A().get('/booking/places?q=peenya').expect(403);

      await useTest({ unreachable: true }).expect(200);
      expect((await C().get('/booking/places?q=peenya').expect(503)).body.code).toBe('MAPS_UNAVAILABLE');
      await useTest({}, false).expect(200);
    });
  });

  describe('the live view', () => {
    it('lists trips on the road with their position and risk, the most at risk first', async () => {
      const ago = (min: number) => new Date(Date.now() - min * 60_000);
      // On time: carrying, fresh position, due tomorrow.
      const fine = await world.assigned();
      await ctx.prisma.trip.update({ where: { id: fine.trip.id }, data: { status: 'IN_TRANSIT', lastLat: PEENYA.lat, lastLng: PEENYA.lng, lastLocationAt: ago(1) } });
      await ctx.prisma.order.update({ where: { id: fine.order.id }, data: { dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, expectedDeliveryAt: inDays(1) } });
      // Late to the pickup. It has a drop point, but carries nothing yet, so no road time to the drop is asked for.
      const late = await world.assigned();
      await ctx.prisma.order.update({ where: { id: late.order.id }, data: { reportingAt: ago(30), dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng } });
      await ctx.prisma.trip.update({ where: { id: late.trip.id }, data: { lastLat: 12.95, lastLng: 77.6, lastLocationAt: ago(2) } });
      // Not seen for a while.
      const quiet = await world.assigned();
      await ctx.prisma.trip.update({ where: { id: quiet.trip.id }, data: { status: 'AT_PICKUP', lastLat: 12.9, lastLng: 77.6, lastLocationAt: ago(25) } });
      await ctx.prisma.alert.create({ data: { type: 'TRACKING_STALE', severity: 'HIGH', subjectType: 'TRIP', subjectId: quiet.trip.id, message: 'No position', dedupeKey: `stale:${quiet.trip.id}` } });
      // Finished trips are not on the road.
      const done = await world.delivered();

      await useTest().expect(200);
      const ops = await ctx.staff('OPS');
      const view = (await ctx.api(ops.token).get('/trips/live').expect(200)).body;
      const mine = view.trips.filter((t: { tripId: string }) => [fine.trip.id, late.trip.id, quiet.trip.id, done.trip.id].includes(t.tripId));
      expect(mine.map((t: { tripId: string }) => t.tripId)).toEqual([late.trip.id, quiet.trip.id, fine.trip.id]);
      expect(mine[0]).toMatchObject({ risk: { level: 'HIGH', reasons: ['LATE_TO_PICKUP'] }, position: { lat: 12.95, lng: 77.6 }, etaAt: null });
      expect(mine[1]).toMatchObject({ risk: { level: 'MEDIUM', reasons: ['STALE_SIGNAL'] }, openAlerts: 1 });
      expect(mine[2]).toMatchObject({ risk: { level: 'OK', reasons: [] }, status: 'IN_TRANSIT', vehicleRegNo: fine.vehicle.regNo, etaAt: expect.any(String) });
      expect(new Date(mine[2].etaAt).getTime()).toBeGreaterThan(Date.now());
      expect(view.tiles).toEqual({ url: '', attribution: expect.any(String) });

      // With the provider failing, the view still comes, without road times.
      await useTest({ unreachable: true }).expect(200);
      const blind = (await ctx.api(ops.token).get('/trips/live').expect(200)).body;
      expect(blind.trips.find((t: { tripId: string }) => t.tripId === fine.trip.id)).toMatchObject({ etaAt: null, risk: { level: 'OK' } });

      const finance = await ctx.staff('FINANCE');
      await ctx.api(finance.token).get('/trips/live').expect(403);
      await useTest({}, false).expect(200);
    });
  });
});
