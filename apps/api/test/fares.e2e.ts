import { Ctx, World, inDays, start, uniq } from './helpers';

/** Fare rules, stored quotes, channel pricing, waiting and driver earnings (PRD FARE-1 to FARE-4, CHN-5; TRD 16.6). */
describe('fares and quotes', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let finance: { id: string; token: string };
  let world: World;
  let blr: { id: string };

  const A = () => ctx.api(admin.token);
  const F = () => ctx.api(finance.token);
  const P = (key: string) => ({
    get: (p: string) => ctx.api().get(p).set('X-Api-Key', key),
    post: (p: string, b: object = {}) => ctx.api().post(p, b).set('X-Api-Key', key),
  });

  // About 10 km apart inside Bengaluru; estimated road distance about 13 km.
  const PEENYA = { lat: 13.0285, lng: 77.5197 };
  const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };

  /** A time tomorrow, India time. */
  const tomorrowIst = (h: number, m = 0) => {
    const d = new Date(Date.now() + 86_400_000 + 5.5 * 3_600_000);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m) - 5.5 * 3_600_000).toISOString();
  };

  const rule = (over: object = {}) => ({
    cityId: blr.id, vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND',
    baseFarePaise: 250_00, includedKm: 2, perKmPaise: 25_00, perMinPaise: 2_00, minFarePaise: 300_00,
    helperPaise: 200_00, waitingFreeMin: 20, waitingPerMinPaise: 3_00,
    nightStartMin: 22 * 60, nightEndMin: 6 * 60, nightSurchargeBps: 2000, validFrom: inDays(-30),
    ...over,
  });

  const quoteBody = (over: object = {}) => ({
    pickupPincode: '560058', dropPincode: '560003', serviceType: 'CITY_ON_DEMAND', weightKg: 300, vehicleType: 'TATA_ACE',
    pickupLat: PEENYA.lat, pickupLng: PEENYA.lng, dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng,
    ...over,
  });

  const orderBody = (ref: string, over: object = {}) => ({
    externalRef: ref, serviceType: 'CITY_ON_DEMAND',
    pickupName: 'Yard', pickupAddress: 'Peenya 2nd Stage', pickupCity: 'Bengaluru', pickupState: '29', pickupPincode: '560058',
    pickupLat: PEENYA.lat, pickupLng: PEENYA.lng,
    dropName: 'Site', dropAddress: 'Sampige Road', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560003',
    dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng,
    material: 'Tiles', weightKg: 300, vehicleType: 'TATA_ACE', reportingAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    ...over,
  });

  /** A platform with its own customer account and key. */
  async function platform() {
    const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZO' });
    const client = (await A().post('/api-clients', { name: `Shop ${uniq()}`, customerId: customer.id }).expect(201)).body;
    const { key } = (await A().post(`/api-clients/${client.id}/keys`, { label: 'live' }).expect(201)).body;
    return { customer, client, key: key as string };
  }

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    finance = await ctx.staff('FINANCE');
    world = new World(ctx, admin.token);
    await A().put('/settings/channels', { value: { apiEnabled: true } }).expect(200);
    await A().put('/settings/serviceTypes', { value: { cityOnDemand: true, cityScheduled: true } }).expect(200);
    blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', pincodes: ['560'] }).expect(201);
  });
  afterAll(() => ctx.close());

  describe('fare rules', () => {
    it('lets admin and finance write them, staff read them, and refuses bad ones', async () => {
      const ops = await ctx.staff('OPS');
      await ctx.api(ops.token).post('/fare-rules', rule({ vehicleType: 'PICKUP_8FT' })).expect(403);

      const bad = async (over: object, status: number, code: string) =>
        expect((await F().post('/fare-rules', rule({ vehicleType: 'PICKUP_8FT', ...over })).expect(status)).body.code).toBe(code);
      await bad({ serviceType: 'INTERCITY_FTL' }, 422, 'SAME_CITY_ONLY');
      await bad({ vehicleType: 'CONTAINER_32FT_SXL' }, 422, 'VEHICLE_NOT_OFFERED');
      await bad({ vehicleType: 'HOVERCRAFT' }, 422, 'BAD_VEHICLE_TYPE');
      await bad({ nightEndMin: undefined }, 400, 'BAD_NIGHT_WINDOW');
      await bad({ nightStartMin: 60, nightEndMin: 60 }, 400, 'BAD_NIGHT_WINDOW');
      await bad({ nightStartMin: undefined, nightEndMin: undefined }, 400, 'BAD_NIGHT_WINDOW'); // surcharge without a window
      await bad({ validTo: inDays(-31) }, 400, 'BAD_DATES');
      await bad({ cityId: '00000000-0000-4000-8000-000000000000' }, 404, 'NOT_FOUND');
      await F().post('/fare-rules', rule({ vehicleType: 'PICKUP_8FT', nightStartMin: 1440 })).expect(400);
      await F().post('/fare-rules', rule({ vehicleType: 'PICKUP_8FT', perKmPaise: 10.5 })).expect(400);
      await F().post('/fare-rules', rule({ vehicleType: 'PICKUP_8FT', nightSurchargeBps: 10_001 })).expect(400);

      const created = (await F().post('/fare-rules', rule()).expect(201)).body;
      expect(created).toMatchObject({ vehicleType: 'TATA_ACE', baseFarePaise: 250_00, validTo: null });
      const listed = (await ctx.api(ops.token).get(`/fare-rules?cityId=${blr.id}&current=true`).expect(200)).body;
      expect(listed.map((r: { id: string }) => r.id)).toContain(created.id);
      expect(listed[0].city).toMatchObject({ code: 'bengaluru' });
    });
  });

  describe('quotes', () => {
    it('quotes a platform trip line by line from the fare rule, and a booking keeps the quoted price', async () => {
      const { key } = await platform();
      const q = (await P(key).post('/platform/quotes', quoteBody({ helpers: 1, pickupAt: tomorrowIst(11) })).expect(200)).body;
      expect(q).toMatchObject({ pricing: 'FARE_ENGINE', vehicleType: 'TATA_ACE', estimated: true, city: 'Bengaluru', cityCode: 'bengaluru', serviceType: 'CITY_ON_DEMAND' });
      expect(q.lines.map((l: { code: string }) => l.code)).toEqual(['BASE', 'DISTANCE', 'TIME', 'HELPERS']);
      expect(q.pricePaise).toBe(q.lines.reduce((s: number, l: { amountPaise: number }) => s + l.amountPaise, 0));
      expect(q.distanceKm).toBeGreaterThan(5);
      const ttl = new Date(q.expiresAt).getTime() - Date.now();
      expect(ttl).toBeGreaterThan(9 * 60_000);
      expect(ttl).toBeLessThanOrEqual(10 * 60_000);

      // The fare goes up after the quote; the booking keeps the quoted price.
      const old = (await F().get(`/fare-rules?cityId=${blr.id}&vehicleType=TATA_ACE&serviceType=CITY_ON_DEMAND&current=true`).expect(200)).body[0];
      await F().post(`/fare-rules/${old.id}/end`).expect(200);
      const dearer = (await F().post('/fare-rules', rule({ baseFarePaise: 900_00, validFrom: new Date().toISOString() })).expect(201)).body;

      const order = (await P(key).post('/platform/orders', orderBody(`Q-${uniq()}`, { quoteId: q.quoteId, helpers: 1, reportingAt: tomorrowIst(11) })).expect(201)).body;
      expect(order).toMatchObject({ pricePaise: q.pricePaise, pricing: 'FARE_ENGINE', quoteId: q.quoteId, helpers: 1 });
      expect(order.fareLines).toEqual(q.lines);

      // Without a quote, the order is priced now, from the dearer rule.
      const unquoted = (await P(key).post('/platform/orders', orderBody(`NQ-${uniq()}`, { reportingAt: tomorrowIst(11) })).expect(201)).body;
      expect(unquoted.pricing).toBe('FARE_ENGINE');
      expect(unquoted.fareLines[0]).toMatchObject({ code: 'BASE', amountPaise: 900_00 });
      const stored = await ctx.prisma.order.findFirstOrThrow({ where: { externalRef: unquoted.externalRef } });
      expect(stored.fareRuleId).toBe(dearer.id);
    });

    it('refuses a quote that was used, has expired, belongs to someone else or is for another trip', async () => {
      const { key, customer } = await platform();
      const other = await platform();
      const newQuote = async (over: object = {}) => (await P(key).post('/platform/quotes', quoteBody({ pickupAt: tomorrowIst(11), ...over })).expect(200)).body.quoteId as string;

      const used = await newQuote();
      await P(key).post('/platform/orders', orderBody(`U1-${uniq()}`, { reportingAt: tomorrowIst(11), quoteId: used })).expect(201);
      expect((await P(key).post('/platform/orders', orderBody(`U2-${uniq()}`, { reportingAt: tomorrowIst(11), quoteId: used })).expect(409)).body.code).toBe('QUOTE_USED');

      const expired = await newQuote();
      await ctx.prisma.quote.update({ where: { id: expired }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await P(key).post('/platform/orders', orderBody(`E-${uniq()}`, { reportingAt: tomorrowIst(11), quoteId: expired })).expect(422)).body.code).toBe('QUOTE_EXPIRED');

      const mine = await newQuote();
      await P(other.key).post('/platform/orders', orderBody(`O-${uniq()}`, { reportingAt: tomorrowIst(11), quoteId: mine })).expect(404);

      const mismatch = await P(key).post('/platform/orders', orderBody(`M-${uniq()}`, { reportingAt: tomorrowIst(11), quoteId: mine, vehicleType: 'PICKUP_8FT', helpers: 2 })).expect(422);
      expect(mismatch.body).toMatchObject({ code: 'QUOTE_MISMATCH' });
      expect(mismatch.body.message).toMatch(/vehicleType, .*helpers/);
      const moved = await P(key).post('/platform/orders', orderBody(`M2-${uniq()}`, { reportingAt: tomorrowIst(11), quoteId: mine, dropPincode: '560066' })).expect(422);
      expect(moved.body.message).toMatch(/dropPincode/);

      // A quote is for a pickup time: it cannot be priced in the past, nor booked for another time.
      expect((await P(key).post('/platform/quotes', quoteBody({ pickupAt: inDays(-150) })).expect(422)).body.code).toBe('PICKUP_IN_PAST');
      const at11 = await newQuote({ pickupAt: tomorrowIst(11) });
      const later = await P(key).post('/platform/orders', orderBody(`T-${uniq()}`, { quoteId: at11, reportingAt: tomorrowIst(15) })).expect(422);
      expect(later.body).toMatchObject({ code: 'QUOTE_MISMATCH', details: { fields: ['reportingAt'] } });
      await P(key).post('/platform/orders', orderBody(`T2-${uniq()}`, { quoteId: at11, reportingAt: tomorrowIst(12) })).expect(201);

      // A daytime quote cannot book a night trip at the daytime price.
      const day = await newQuote({ pickupAt: tomorrowIst(11) });
      const night = await P(key).post('/platform/orders', orderBody(`N-${uniq()}`, { quoteId: day, reportingAt: tomorrowIst(23) })).expect(422);
      expect(night.body.message).toMatch(/reportingAt/);

      // A quote and a price together make no sense on the console.
      const { externalRef: _ref, ...fields } = orderBody('x');
      await A().post('/orders', { ...fields, customerId: customer.id, quoteId: mine, pricePaise: 100_00 }).expect(400);
      // Nor can the console book on a platform's quote.
      await A().post('/orders', { ...fields, customerId: customer.id, quoteId: mine }).expect(404);
    });

    it('books exactly one order when two use the same quote at once', async () => {
      const { key } = await platform();
      const quoteId = (await P(key).post('/platform/quotes', quoteBody({ pickupAt: tomorrowIst(11) })).expect(200)).body.quoteId;
      const results = await Promise.all([
        P(key).post('/platform/orders', orderBody(`R1-${uniq()}`, { reportingAt: tomorrowIst(11), quoteId })),
        P(key).post('/platform/orders', orderBody(`R2-${uniq()}`, { reportingAt: tomorrowIst(11), quoteId })),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await ctx.prisma.order.count({ where: { quoteId } })).toBe(1);
    });

    it('refuses a distance shorter than the straight line between the two ends', async () => {
      const { key, customer } = await platform();
      expect((await P(key).post('/platform/quotes', quoteBody({ distanceKm: 1 })).expect(422)).body.code).toBe('DISTANCE_TOO_SHORT');
      expect((await P(key).post('/platform/orders', orderBody(`D-${uniq()}`, { distanceKm: 1 })).expect(422)).body.code).toBe('DISTANCE_TOO_SHORT');
      const { externalRef: _r, ...fields } = orderBody('x', { distanceKm: 2 });
      expect((await A().post('/orders', { ...fields, customerId: customer.id }).expect(422)).body.code).toBe('DISTANCE_TOO_SHORT');
      // A longer road distance than the estimate is fine: roads wind.
      expect((await P(key).post('/platform/quotes', quoteBody({ distanceKm: 30 })).expect(200)).body.distanceKm).toBe(30);
    });

    it('quotes only same-city trips to a platform, and not past the price limit', async () => {
      const { key } = await platform();
      expect((await P(key).post('/platform/quotes', quoteBody({ serviceType: 'INTERCITY_FTL' })).expect(422)).body.code).toBe('SAME_CITY_ONLY');
      await F().post('/fare-rules', rule({ vehicleType: 'LCV_14FT', perKmPaise: 2_000_000_000 })).expect(201);
      expect((await P(key).post('/platform/quotes', quoteBody({ vehicleType: 'LCV_14FT' })).expect(422)).body.code).toBe('PRICE_TOO_LARGE');
    });

    it('asks for the distance when neither coordinates nor a distance are sent', async () => {
      const { key } = await platform();
      const noPlace = quoteBody({ pickupLat: undefined, pickupLng: undefined, dropLat: undefined, dropLng: undefined });
      expect((await P(key).post('/platform/quotes', noPlace).expect(422)).body.code).toBe('DISTANCE_REQUIRED');
      const withKm = (await P(key).post('/platform/quotes', { ...noPlace, distanceKm: 12 }).expect(200)).body;
      expect(withKm).toMatchObject({ distanceKm: 12, pricing: 'FARE_ENGINE' });
      expect(withKm.lines.find((l: { code: string }) => l.code === 'DISTANCE').amountPaise).toBe(10 * 25_00); // 10 km beyond the 2 included, at ₹25
    });

    it('prices from the rule in force at the pickup time, and stops when the rule ends', async () => {
      const { key } = await platform();
      await F().post('/fare-rules', rule({ vehicleType: 'THREE_WHEELER', baseFarePaise: 100_00, minFarePaise: 0 })).expect(201);
      const later = (await F().post('/fare-rules', rule({ vehicleType: 'THREE_WHEELER', baseFarePaise: 150_00, minFarePaise: 0, validFrom: inDays(2) })).expect(201)).body;
      const base = (over: object) => P(key).post('/platform/quotes', quoteBody({ vehicleType: 'THREE_WHEELER', ...over }));
      expect((await base({}).expect(200)).body.lines[0].amountPaise).toBe(100_00);
      expect((await base({ pickupAt: inDays(3) }).expect(200)).body.lines[0].amountPaise).toBe(150_00);

      const current = (await F().get(`/fare-rules?vehicleType=THREE_WHEELER&current=true`).expect(200)).body;
      expect(current).toHaveLength(1);
      await F().post(`/fare-rules/${current[0].id}/end`).expect(200);
      expect((await F().post(`/fare-rules/${current[0].id}/end`).expect(409)).body.code).toBe('RULE_ENDED');
      expect((await base({}).expect(422)).body.code).toBe('NO_RATE');

      // Withdrawing a rule that has not started yet: it never applies.
      await F().post(`/fare-rules/${later.id}/end`).expect(200);
      expect((await base({ pickupAt: inDays(3) }).expect(422)).body.code).toBe('NO_RATE');
    });
  });

  describe('which price a channel uses', () => {
    it('follows the channel rule between the rate card and the fare engine; intercity stays on the rate card', async () => {
      const { key, customer } = await platform();
      await A().post('/lane-rates', { customerId: customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'TATA_ACE', basis: 'PER_TRIP', ratePaise: 777_00, validFrom: inDays(-1) }).expect(201);
      const quote = async () => (await P(key).post('/platform/quotes', quoteBody()).expect(200)).body;

      expect(await quote()).toMatchObject({ pricing: 'RATE_CARD', pricePaise: 777_00, estimated: false, lines: [{ code: 'FREIGHT', amountPaise: 777_00 }] });
      await A().put('/settings/channelPricing', { value: { api: 'FARE_ENGINE' } }).expect(200);
      expect((await quote()).pricing).toBe('FARE_ENGINE');
      await A().put('/settings/channelPricing', { value: { api: 'RATE_CARD' } }).expect(200);
      expect((await P(key).post('/platform/quotes', quoteBody({ vehicleType: 'PICKUP_8FT' })).expect(422)).body.code).toBe('NO_RATE');
      expect((await A().put('/settings/channelPricing', { value: { api: 'CHEAPEST' } }).expect(422)).body.code).toBe('BAD_SETTING');
      await A().put('/settings/channelPricing', { value: { api: 'RATE_CARD_THEN_FARE' } }).expect(200);

      // Fare rules are per city: an intercity console order without a rate card price is refused.
      const intercity = { ...orderBody('x'), serviceType: 'INTERCITY_FTL', dropCity: 'Chennai', dropState: '33', dropPincode: '600001', customerId: customer.id };
      delete (intercity as { externalRef?: string }).externalRef;
      expect((await A().post('/orders', intercity).expect(422)).body.code).toBe('NO_RATE');
    });

    it('prices a console order at night with helpers from the fare rule', async () => {
      const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZO' });
      const { externalRef: _r, ...fields } = orderBody('x', { helpers: 2, reportingAt: tomorrowIst(23, 30) });
      const order = (await A().post('/orders', { ...fields, customerId: customer.id }).expect(201)).body;
      expect(order.pricing).toBe('FARE_ENGINE');
      expect(order.fareLines.map((l: { code: string }) => l.code)).toEqual(['BASE', 'DISTANCE', 'TIME', 'NIGHT', 'HELPERS']);
      expect(order.pricePaise).toBe(order.fareLines.reduce((s: number, l: { amountPaise: number }) => s + l.amountPaise, 0));
      expect(order.distanceKm).toBeGreaterThan(5);

      const manual = (await A().post('/orders', { ...fields, customerId: customer.id, pricePaise: 999_00 }).expect(201)).body;
      expect(manual).toMatchObject({ pricing: 'MANUAL', pricePaise: 999_00, fareLines: null });

      // The console can quote too, while the console channel is open, and book on its quote.
      await A().put('/settings/channels', { value: { consoleEnabled: false } }).expect(200);
      expect((await A().post('/fares/quote', { customerId: customer.id, ...quoteBody() }).expect(403)).body.code).toBe('CHANNEL_CLOSED');
      await A().put('/settings/channels', { value: { consoleEnabled: true } }).expect(200);
      const q = (await A().post('/fares/quote', { customerId: customer.id, ...quoteBody({ helpers: 2, pickupAt: tomorrowIst(23, 30) }) }).expect(200)).body;
      expect(q.pricePaise).toBe(order.pricePaise);
      const booked = (await A().post('/orders', { ...fields, customerId: customer.id, quoteId: q.quoteId }).expect(201)).body;
      expect(booked).toMatchObject({ quoteId: q.quoteId, pricePaise: q.pricePaise });
    });
  });

  describe('at trip end and for the driver', () => {
    /** A fare-priced same-city order, assigned to an owner-driver's Tata Ace. */
    async function fareTrip(hirePricePaise?: number) {
      const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZO' });
      const { externalRef: _r, ...fields } = orderBody('x');
      const order = (await A().post('/orders', { ...fields, customerId: customer.id }).expect(201)).body;
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
      const assigned = await A().post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, ...(hirePricePaise ? { hirePricePaise } : {}) });
      return { order, owner, vehicle, assigned };
    }

    it('pays the driver from the earning rule when staff leave the hire price empty', async () => {
      const ops = await ctx.staff('OPS');
      await ctx.api(ops.token).post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, validFrom: inDays(-1) }).expect(403);

      const none = await fareTrip();
      expect(none.assigned.status).toBe(422);
      expect(none.assigned.body.code).toBe('HIRE_PRICE_REQUIRED');

      await F().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', validFrom: inDays(-1) }).expect(400);
      await F().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, fixedPaise: 100_00, validFrom: inDays(-1) }).expect(400);
      await F().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'FIXED_PLUS_KM', shareBps: 8000, validFrom: inDays(-1) }).expect(400);
      await F().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 10_001, validFrom: inDays(-1) }).expect(400);
      const share = (await F().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, validFrom: inDays(-1) }).expect(201)).body;

      const paid = await fareTrip();
      expect(paid.assigned.status).toBe(201);
      const trip = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: paid.assigned.body.trip.id } });
      expect(trip.hirePricePaise).toBe(Math.round((paid.order.pricePaise * 8000) / 10_000));
      expect(trip.earningRuleId).toBe(share.id);
      const pnl = (await F().get(`/trips/${trip.id}/pnl`).expect(200)).body;
      expect(pnl.marginPaise).toBe(paid.order.pricePaise - trip.hirePricePaise); // the operator's commission

      // The driver sees the trip and their own pay, never the customer's fare or how it was made up.
      const driverView = (await ctx.api(await ctx.tokenForParty(paid.owner.id)).get(`/trips/${trip.id}`).expect(200)).body;
      expect(driverView.hirePricePaise).toBe(trip.hirePricePaise);
      for (const field of ['pricePaise', 'fareLines', 'pricing', 'fareRuleId', 'quoteId', 'declaredValueRupees']) expect(driverView.order).not.toHaveProperty(field);
      expect(driverView.order.helpers).toBe(0);

      // A hire price entered by staff wins over the rule.
      const entered = await fareTrip(123_00);
      const t2 = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: entered.assigned.body.trip.id } });
      expect(t2).toMatchObject({ hirePricePaise: 123_00, earningRuleId: null });

      // Fixed plus per km, from the order's distance.
      await F().post(`/earning-rules/${share.id}/end`).expect(200);
      await F().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'FIXED_PLUS_KM', fixedPaise: 100_00, perKmPaise: 10_00, validFrom: new Date(Date.now() - 1000).toISOString() }).expect(201);
      const perKm = await fareTrip();
      const t3 = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: perKm.assigned.body.trip.id } });
      expect(t3.hirePricePaise).toBe(100_00 + 10_00 * perKm.order.distanceKm);
    });

    it('charges waiting beyond the free minutes once, from the order fare rule', async () => {
      const { assigned } = await fareTrip(200_00);
      const tripId = assigned.body.trip.id;
      expect((await A().post(`/trips/${tripId}/waiting`, { minutes: 20 }).expect(422)).body.code).toBe('WITHIN_FREE_WAITING');
      const charge = (await A().post(`/trips/${tripId}/waiting`, { minutes: 45 }).expect(201)).body;
      expect(charge).toMatchObject({ side: 'CUSTOMER', effect: 'ADD', kind: 'WAITING', amountPaise: 75_00 });
      expect(charge.note).toMatch(/25 min after 20 free/);
      expect((await A().post(`/trips/${tripId}/waiting`, { minutes: 50 }).expect(409)).body.code).toBe('ALREADY_CHARGED');
      await A().post(`/trips/${tripId}/waiting`, { minutes: 0 }).expect(400);
      await A().post(`/trips/${tripId}/charges`, { side: 'CUSTOMER', effect: 'ADD', kind: 'WAITING', amountPaise: 200_00 }).expect(400);

      // A trip priced from the rate card has no fare rule to charge from.
      const w = await world.assigned();
      expect((await A().post(`/trips/${w.trip.id}/waiting`, { minutes: 45 }).expect(422)).body.code).toBe('NOT_FARE_PRICED');
    });
  });
});
