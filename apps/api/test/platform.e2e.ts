import { hashApiKey } from '../src/common/api-keys';
import { Ctx, World, inDays, phone, start } from './helpers';

/** Platform API: clients, keys, channel switches and idempotent order intake (PRD CHN-1, CHN-2, CHN-3, SVC-1). */
describe('platform API', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;

  const orderBody = (externalRef: string, over: object = {}) => ({
    externalRef,
    pickupName: 'Supplier yard', pickupAddress: 'Peenya 2nd Stage', pickupCity: 'Bengaluru', pickupState: '29',
    dropName: 'Site office', dropAddress: 'Whitefield', dropCity: 'Bengaluru', dropState: '29', consigneePhone: phone(),
    material: 'Cement bags', weightKg: 900, vehicleType: 'TRUCK_22FT', reportingAt: inDays(1), distanceKm: 30,
    serviceType: 'INTERCITY_FTL',
    ...over,
  });

  const setChannels = (value: object) => ctx.api(admin.token).put('/settings/channels', { value }).expect(200);

  /** A customer with a per-trip lane rate, an API client for it and one key. */
  async function platform(name = 'Materials marketplace') {
    const customer = await world.customer();
    await ctx.api(admin.token).post('/lane-rates', { customerId: customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'TRUCK_22FT', basis: 'PER_TRIP', ratePaise: 2_500_00, validFrom: inDays(-10) }).expect(201);
    const client = (await ctx.api(admin.token).post('/api-clients', { name, customerId: customer.id }).expect(201)).body;
    // Key creation is rate limited per admin; setup uses its own admin so it never eats into a limit under test.
    const setupAdmin = await ctx.staff('ADMIN');
    const key = (await ctx.api(setupAdmin.token).post(`/api-clients/${client.id}/keys`, { label: 'production' }).expect(201)).body;
    return { customer, client, key: key.key as string, keyId: key.id as string };
  }

  const P = (key: string) => {
    const api = ctx.api();
    return {
      get: (p: string) => api.get(p).set('X-Api-Key', key),
      post: (p: string, b: object = {}) => api.post(p, b).set('X-Api-Key', key),
    };
  };

  let zoneId: string;

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    // Same-city orders and quotes need the city's zones (PRD SVC-2): Bengaluru by its PIN codes.
    const city = (await ctx.api(admin.token).post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29' }).expect(201)).body;
    zoneId = (await ctx.api(admin.token).post(`/cities/${city.id}/zones`, { name: 'Bengaluru urban', pincodes: ['560'] }).expect(201)).body.id;
  });
  afterAll(() => ctx.close());

  describe('clients and keys', () => {
    it('only an admin manages API clients', async () => {
      const ops = await ctx.staff('OPS');
      const customer = await world.customer();
      await ctx.api(ops.token).post('/api-clients', { name: 'Client X', customerId: customer.id }).expect(403);
      await ctx.api(ops.token).get('/api-clients').expect(403);
    });

    it('ties a client to an active customer only', async () => {
      const agency = await world.agency();
      await ctx.api(admin.token).post('/api-clients', { name: 'Client X', customerId: agency.id }).expect(422);
      const pending = (await ctx.api(admin.token).post('/parties', { kind: 'ORG', roles: ['CUSTOMER'], name: 'Pending Co', stateCode: '29' }).expect(201)).body;
      const res = await ctx.api(admin.token).post('/api-clients', { name: 'Client X', customerId: pending.id }).expect(422);
      expect(res.body.code).toBe('CUSTOMER_INACTIVE');
    });

    it('shows a key once and stores only its hash', async () => {
      const { client, key, keyId } = await platform();
      const row = await ctx.prisma.apiKey.findUniqueOrThrow({ where: { id: keyId } });
      expect(row.keyHash).toBe(hashApiKey(key));
      expect(JSON.stringify(row)).not.toContain(key);
      const listed = (await ctx.api(admin.token).get('/api-clients').expect(200)).body.find((c: { id: string }) => c.id === client.id);
      expect(listed.keys).toHaveLength(1);
      expect(listed.keys[0].prefix).toBe(row.prefix);
      expect(JSON.stringify(listed)).not.toContain(key);
      expect(JSON.stringify(listed)).not.toContain(row.keyHash);
    });

    it('caps live keys per client', async () => {
      const { client } = await platform();
      for (let i = 0; i < 4; i++) await ctx.api(admin.token).post(`/api-clients/${client.id}/keys`, { label: `k${i}` }).expect(201);
      const res = await ctx.api(admin.token).post(`/api-clients/${client.id}/keys`, { label: 'one too many' }).expect(409);
      expect(res.body.code).toBe('TOO_MANY_KEYS');
    });
  });

  describe('authentication', () => {
    it('refuses missing, malformed, unknown and revoked keys', async () => {
      await setChannels({ apiEnabled: true });
      const { client, key, keyId } = await platform();
      await ctx.api().get('/platform/orders').expect(401);
      await P('not-a-key').get('/platform/orders').expect(401);
      await P(key.slice(0, -1) + (key.endsWith('a') ? 'b' : 'a')).get('/platform/orders').expect(401);
      await P(key).get('/platform/orders').expect(200);
      await ctx.api(admin.token).post(`/api-clients/${client.id}/keys/${keyId}/revoke`).expect(201);
      const res = await P(key).get('/platform/orders').expect(401);
      expect(res.body.code).toBe('API_KEY_INVALID');
    });

    it('refuses every key of a deactivated client', async () => {
      const { client, key } = await platform();
      await ctx.api(admin.token).patch(`/api-clients/${client.id}`, { active: false }).expect(200);
      await P(key).get('/platform/orders').expect(401);
    });

    it('cuts off a platform when its customer is suspended or erased', async () => {
      const suspended = await platform();
      await P(suspended.key).get('/platform/orders').expect(200);
      await ctx.api(admin.token).post(`/parties/${suspended.customer.id}/status`, { status: 'SUSPENDED' }).expect(201);
      await P(suspended.key).get('/platform/orders').expect(401);

      const erased = await platform();
      await ctx.api(admin.token).post(`/parties/${erased.customer.id}/anonymise`).expect(201);
      await P(erased.key).get('/platform/orders').expect(401);
      const client = await ctx.prisma.apiClient.findUniqueOrThrow({ where: { id: erased.client.id } });
      expect(client.active).toBe(false);
    });

    it('does not let a staff login call platform routes, or a key call staff routes', async () => {
      const { key } = await platform();
      const owner = await world.ownerDriver();
      await ctx.api(await ctx.tokenForParty(owner.id)).get('/platform/orders').expect(401);
      await ctx.api(admin.token).get('/platform/orders').expect(401);
      await P(key).get('/orders').expect(401);
      await P(key).get('/settings').expect(401);
    });

    it('records when a key was last used', async () => {
      const { key, keyId } = await platform();
      await P(key).get('/platform/orders').expect(200);
      await new Promise((r) => setTimeout(r, 100));
      const row = await ctx.prisma.apiKey.findUniqueOrThrow({ where: { id: keyId } });
      expect(row.lastUsedAt).not.toBeNull();
    });
  });

  describe('order intake', () => {
    it('refuses orders while the API channel is closed', async () => {
      const { key } = await platform();
      await setChannels({ apiEnabled: false });
      const res = await P(key).post('/platform/orders', orderBody('MKT-closed')).expect(403);
      expect(res.body.code).toBe('CHANNEL_CLOSED');
      expect(await ctx.prisma.order.count({ where: { externalRef: 'MKT-closed' } })).toBe(0);
      await setChannels({ apiEnabled: true });
    });

    it('creates an order for the client’s customer, priced from its rate card, marked as an API order', async () => {
      const { key, client, customer } = await platform();
      const res = await P(key).post('/platform/orders', orderBody('MKT-1001')).expect(201);
      expect(res.body.externalRef).toBe('MKT-1001');
      expect(res.body.pricePaise).toBe(2_500_00);
      expect(res.body.status).toBe('OPEN');
      expect(res.body.serviceType).toBe('INTERCITY_FTL');
      expect(res.body.pickup.city).toBe('Bengaluru');
      expect(res.body.trip).toBeNull();
      const row = await ctx.prisma.order.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(row).toMatchObject({ channel: 'API', apiClientId: client.id, customerId: customer.id, createdById: client.id });
      // Internal fields never reach the platform.
      for (const f of ['customerId', 'createdById', 'externalRequestHash', 'notes', 'apiClientId']) expect(res.body).not.toHaveProperty(f);
    });

    it('ignores a customer or price the platform tries to set', async () => {
      const { key } = await platform();
      const other = await world.customer();
      await P(key).post('/platform/orders', orderBody('MKT-sneaky', { customerId: other.id })).expect(400);
      await P(key).post('/platform/orders', orderBody('MKT-sneaky', { pricePaise: 1 })).expect(400);
    });

    it('returns the same order when a request is repeated', async () => {
      const { key } = await platform();
      const body = orderBody('MKT-2001');
      const first = await P(key).post('/platform/orders', body).expect(201);
      const again = await P(key).post('/platform/orders', body).expect(200);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body.id).toBe(first.body.id);
      expect(await ctx.prisma.order.count({ where: { externalRef: 'MKT-2001' } })).toBe(1);
    });

    it('refuses a different order that reuses a reference', async () => {
      const { key } = await platform();
      await P(key).post('/platform/orders', orderBody('MKT-3001')).expect(201);
      const res = await P(key).post('/platform/orders', orderBody('MKT-3001', { weightKg: 950 })).expect(409);
      expect(res.body.code).toBe('IDEMPOTENCY_CONFLICT');
    });

    it('creates exactly one order when the same request arrives twice at once', async () => {
      const { key } = await platform();
      const body = orderBody('MKT-4001');
      const results = await Promise.all([P(key).post('/platform/orders', body), P(key).post('/platform/orders', body), P(key).post('/platform/orders', body)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
      expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
      expect(await ctx.prisma.order.count({ where: { externalRef: 'MKT-4001' } })).toBe(1);
    });

    it('lets two platforms use the same reference independently', async () => {
      const a = await platform('Platform A');
      const b = await platform('Platform B');
      const ra = await P(a.key).post('/platform/orders', orderBody('SHARED-1')).expect(201);
      const rb = await P(b.key).post('/platform/orders', orderBody('SHARED-1', { weightKg: 500 })).expect(201);
      expect(ra.body.id).not.toBe(rb.body.id);
    });

    it('refuses a service type the install does not sell', async () => {
      const { key } = await platform();
      const city = { serviceType: 'CITY_ON_DEMAND', pickupPincode: '560058', dropPincode: '560066' };
      const res = await P(key).post('/platform/orders', orderBody('MKT-city', city)).expect(422);
      expect(res.body.code).toBe('SERVICE_TYPE_DISABLED');
      await ctx.api(admin.token).put('/settings/serviceTypes', { value: { cityOnDemand: true } }).expect(200);
      const ok = await P(key).post('/platform/orders', orderBody('MKT-city', city)).expect(201);
      expect(ok.body.serviceType).toBe('CITY_ON_DEMAND');
      await ctx.api(admin.token).put('/settings/serviceTypes', { value: { cityOnDemand: false } }).expect(200);
    });

    it('rejects references that cannot be used in a URL', async () => {
      const { key } = await platform();
      await P(key).post('/platform/orders', orderBody('MKT/1')).expect(400);
      await P(key).post('/platform/orders', orderBody('')).expect(400);
      await P(key).post('/platform/orders', orderBody('x'.repeat(101))).expect(400);
    });
  });

  describe('reading and cancelling', () => {
    it('shows a platform only its own orders', async () => {
      const a = await platform('Platform A');
      const b = await platform('Platform B');
      await P(a.key).post('/platform/orders', orderBody('A-ONLY')).expect(201);
      await P(b.key).get('/platform/orders/A-ONLY').expect(404);
      await P(b.key).post('/platform/orders/A-ONLY/cancel').expect(404);
      const list = (await P(b.key).get('/platform/orders').expect(200)).body;
      expect(list.items.map((o: { externalRef: string }) => o.externalRef)).not.toContain('A-ONLY');
      const mine = (await P(a.key).get('/platform/orders').expect(200)).body;
      expect(mine.items.map((o: { externalRef: string }) => o.externalRef)).toEqual(['A-ONLY']);
      expect(mine.total).toBe(1);
    });

    it('cancels an open order and refuses once a vehicle is assigned', async () => {
      const { key } = await platform();
      await P(key).post('/platform/orders', orderBody('MKT-cancel')).expect(201);
      const res = await P(key).post('/platform/orders/MKT-cancel/cancel').expect(201);
      expect(res.body.status).toBe('CANCELLED');

      const placed = await P(key).post('/platform/orders', orderBody('MKT-assigned')).expect(201);
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      await ctx.api(admin.token).post(`/orders/${placed.body.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 2_000_00 }).expect(201);
      const refused = await P(key).post('/platform/orders/MKT-assigned/cancel').expect(409);
      expect(refused.body.code).toBe('NOT_CANCELLABLE');

      // Once a trip exists the platform sees its status and tracking link, but never the hire price or the driver.
      const view = (await P(key).get('/platform/orders/MKT-assigned').expect(200)).body;
      expect(view.status).toBe('ASSIGNED');
      expect(view.trip.status).toBe('ASSIGNED');
      expect(JSON.stringify(view)).not.toMatch(/"(hirePricePaise|driverId|driver|supplierId|supplier|vehicleId)"|200000/);
    });
  });

  describe('adapter support: serviceability, quotes, events, proof of delivery', () => {
    const setZone = (active: boolean) => ctx.api(admin.token).patch(`/zones/${zoneId}`, { active }).expect(200);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

    beforeAll(async () => {
      await setChannels({ apiEnabled: true });
      await ctx.api(admin.token).put('/settings/serviceTypes', { value: { cityScheduled: true } }).expect(200);
    });

    /** A platform order with a trip driven to delivery and a POD photo verified by staff. */
    async function deliveredThroughPlatform(key: string, ref: string) {
      const placed = (await P(key).post('/platform/orders', orderBody(ref)).expect(201)).body;
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      const trip = (await ctx.api(admin.token).post(`/orders/${placed.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 2_000_00 }).expect(201)).body.trip;
      const D = ctx.api(await ctx.tokenForParty(owner.id));
      for (const to of ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED']) await D.post(`/trips/${trip.id}/transition`, { to }).expect(201);
      const up = await D.upload(`/files?tripId=${trip.id}`, png, 'pod.png');
      expect(up.status).toBe(201);
      await D.post(`/trips/${trip.id}/pod`, { receiverName: 'Suresh', fileIds: [up.body.id] }).expect(201);
      await ctx.api(admin.token).post(`/trips/${trip.id}/pod/verify`, { approve: true }).expect(201);
      return { trip, fileId: up.body.id as string };
    }

    it('answers serviceability by PIN code, and only while the API channel is open', async () => {
      const { key } = await platform();
      const ok = (await P(key).get('/platform/serviceability?pickupPincode=560058&dropPincode=560066&serviceType=CITY_SCHEDULED').expect(200)).body;
      expect(ok).toEqual({ serviceable: true, city: 'Bengaluru', cityCode: 'bengaluru', transitDays: 1 });
      const out = (await P(key).get('/platform/serviceability?pickupPincode=560058&dropPincode=400001&serviceType=CITY_SCHEDULED').expect(200)).body;
      expect(out).toEqual({ serviceable: false, city: null, cityCode: null, transitDays: null, reason: 'The drop is outside the service zones' });
      await P(key).get('/platform/serviceability?pickupPincode=56005&dropPincode=560066&serviceType=CITY_SCHEDULED').expect(400);
      expect((await P(key).get('/platform/serviceability?pickupPincode=560058&dropPincode=560066&serviceType=CITY_ON_DEMAND').expect(422)).body.code).toBe('SERVICE_TYPE_DISABLED');

      await setChannels({ apiEnabled: false });
      expect((await P(key).get('/platform/serviceability?pickupPincode=560058&dropPincode=560066&serviceType=CITY_SCHEDULED').expect(403)).body.code).toBe('CHANNEL_CLOSED');
      await setChannels({ apiEnabled: true });
    });

    it('quotes the smallest vehicle that can carry the weight and has a rate on the card', async () => {
      const { customer, key } = await platform();
      await ctx.api(admin.token).post('/lane-rates', { customerId: customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'THREE_WHEELER', basis: 'PER_TRIP', ratePaise: 450_00, validFrom: inDays(-10) }).expect(201);
      const body = { pickupPincode: '560058', dropPincode: '560066', serviceType: 'CITY_SCHEDULED' };

      const small = (await P(key).post('/platform/quotes', { ...body, weightKg: 300 }).expect(200)).body;
      expect(small).toMatchObject({ vehicleType: 'THREE_WHEELER', pricePaise: 450_00, currency: 'INR', city: 'Bengaluru', cityCode: 'bengaluru', transitDays: 1, serviceType: 'CITY_SCHEDULED' });
      // Too heavy for a three-wheeler: no rate for the next sizes up until the 22 ft truck.
      const big = (await P(key).post('/platform/quotes', { ...body, weightKg: 900 }).expect(200)).body;
      expect(big).toMatchObject({ vehicleType: 'TRUCK_22FT', pricePaise: 2_500_00 });

      expect((await P(key).post('/platform/quotes', { ...body, weightKg: 300, vehicleType: 'TATA_ACE' }).expect(422)).body.code).toBe('NO_RATE');
      expect((await P(key).post('/platform/quotes', { ...body, weightKg: 900, vehicleType: 'THREE_WHEELER' }).expect(422)).body.code).toBe('OVER_CAPACITY');
      expect((await P(key).post('/platform/quotes', { ...body, weightKg: 300, vehicleType: 'HOVERCRAFT' }).expect(422)).body.code).toBe('BAD_VEHICLE_TYPE');
      expect((await P(key).post('/platform/quotes', { ...body, dropPincode: '400001', weightKg: 300 }).expect(422)).body.code).toBe('NOT_SERVICEABLE');
    });

    it('refuses quotes when no zone serves the city', async () => {
      const { key } = await platform();
      await setZone(false);
      expect((await P(key).post('/platform/quotes', { pickupPincode: '560058', dropPincode: '560066', serviceType: 'CITY_SCHEDULED', weightKg: 300 }).expect(422)).body.code).toBe('NOT_SERVICEABLE');
      await setZone(true);
    });

    it('does not quote a vehicle the catalogue does not offer for the service type', async () => {
      const { customer, key } = await platform();
      await ctx.api(admin.token).post('/lane-rates', { customerId: customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'TRUCK_10W', basis: 'PER_TRIP', ratePaise: 9_000_00, validFrom: inDays(-10) }).expect(201);
      const body = { pickupPincode: '560058', dropPincode: '560066', serviceType: 'CITY_SCHEDULED', weightKg: 300 };
      expect((await P(key).post('/platform/quotes', { ...body, vehicleType: 'TRUCK_10W' }).expect(422)).body.code).toBe('VEHICLE_NOT_OFFERED');
    });

    it('stores and returns PIN codes on platform orders', async () => {
      const { key } = await platform();
      const res = await P(key).post('/platform/orders', orderBody('PIN-1', { pickupPincode: '560058', dropPincode: '560066' })).expect(201);
      expect(res.body.pickup.pincode).toBe('560058');
      expect(res.body.drop.pincode).toBe('560066');
      await P(key).post('/platform/orders', orderBody('PIN-2', { pickupPincode: '056005' })).expect(400);
    });

    it('prices a same-city order on its city, as its quote, whatever the address calls it', async () => {
      const { key } = await platform();
      const quoted = (await P(key).post('/platform/quotes', { pickupPincode: '560058', dropPincode: '560066', serviceType: 'CITY_SCHEDULED', weightKg: 900 }).expect(200)).body;
      const body = orderBody('CITY-1', { serviceType: 'CITY_SCHEDULED', pickupCity: 'Bangalore', dropCity: 'Whitefield', pickupPincode: '560058', dropPincode: '560066' });
      const res = await P(key).post('/platform/orders', body).expect(201);
      expect(res.body.pricePaise).toBe(quoted.pricePaise);
      expect(res.body.pickup).toMatchObject({ city: 'Bengaluru', address: 'Peenya 2nd Stage, Bangalore' });
      expect(res.body.drop).toMatchObject({ city: 'Bengaluru', address: 'Whitefield, Whitefield' });
      // The same request again is still a replay: the reference's fingerprint is of what was sent.
      await P(key).post('/platform/orders', body).expect(200);
    });

    it('shows the pickup code until loading, and names a return without calling it delivered (L21)', async () => {
      const { key } = await platform();
      await ctx.api(admin.token).put('/settings/safeguards', { value: { pickupCodeCity: true } }).expect(200);
      const placed = (await P(key).post('/platform/orders', orderBody('RET-1', { serviceType: 'CITY_SCHEDULED', pickupPincode: '560058', dropPincode: '560066' })).expect(201)).body;
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      const trip = (await ctx.api(admin.token).post(`/orders/${placed.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 2_000_00 }).expect(201)).body.trip;
      const code = (await ctx.prisma.pickupCode.findUniqueOrThrow({ where: { tripId: trip.id } })).code;
      expect((await P(key).get('/platform/orders/RET-1').expect(200)).body.trip.pickupCode).toBe(code);
      const D = ctx.api(await ctx.tokenForParty(owner.id));
      await D.post(`/trips/${trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
      await D.post(`/trips/${trip.id}/transition`, { to: 'LOADED', code }).expect(201);
      expect((await P(key).get('/platform/orders/RET-1').expect(200)).body.trip.pickupCode).toBeNull();
      for (const to of ['IN_TRANSIT', 'AT_DROP']) await D.post(`/trips/${trip.id}/transition`, { to }).expect(201);
      await ctx.api(admin.token).post(`/trips/${trip.id}/delivery-failed`, { action: 'RETURN', note: 'Site closed' }).expect(201);
      await D.post(`/trips/${trip.id}/transition`, { to: 'RETURNED' }).expect(201);
      const up = await D.upload(`/files?tripId=${trip.id}`, png, 'pod.png');
      await D.post(`/trips/${trip.id}/pod`, { receiverName: 'Supplier yard', fileIds: [up.body.id] }).expect(201);
      await ctx.api(admin.token).post(`/trips/${trip.id}/pod/verify`, { approve: true }).expect(201);
      const milestones = (await P(key).get('/platform/orders/RET-1/events').expect(200)).body.items.map((e: { milestone: string }) => e.milestone);
      expect(milestones).toEqual(expect.arrayContaining(['at_drop', 'returning', 'returned']));
      expect(milestones).not.toContain('delivered');
      await ctx.api(admin.token).put('/settings/safeguards', { value: { pickupCodeCity: false } }).expect(200);
    });

    it('lists status events and serves the proof of delivery with its photo', async () => {
      const a = await platform('Platform A');
      const b = await platform('Platform B');
      await P(a.key).post('/platform/orders', orderBody('EV-early')).expect(201);
      expect((await P(a.key).get('/platform/orders/EV-early/pod').expect(404)).body.code).toBe('POD_NOT_AVAILABLE');

      const { fileId } = await deliveredThroughPlatform(a.key, 'EV-1');
      const events = (await P(a.key).get('/platform/orders/EV-1/events').expect(200)).body.items;
      const milestones = events.map((e: { milestone: string }) => e.milestone);
      expect(milestones[0]).toBe('created');
      for (const m of ['picked_up', 'in_transit', 'at_drop', 'delivered']) expect(milestones).toContain(m);
      expect(milestones.indexOf('picked_up')).toBeLessThan(milestones.indexOf('delivered'));
      expect(JSON.stringify(events)).not.toMatch(/"(actorId|driverId|lat|lng|note)"/);

      const pod = (await P(a.key).get('/platform/orders/EV-1/pod').expect(200)).body;
      expect(pod).toMatchObject({ status: 'VERIFIED', receiverName: 'Suresh', otpVerified: false });
      expect(pod.files).toEqual([{ id: fileId, mime: 'image/png', size: png.length, path: `/platform/orders/EV-1/pod/files/${fileId}` }]);
      expect(pod).not.toHaveProperty('remarks');

      const file = await P(a.key).get(`/platform/orders/EV-1/pod/files/${fileId}`).expect(200);
      expect(file.headers['content-type']).toBe('image/png');
      expect(file.headers['x-content-type-options']).toBe('nosniff');

      // Another platform cannot read it; a file outside the POD is not served even to the owner.
      await P(b.key).get('/platform/orders/EV-1/events').expect(404);
      await P(b.key).get('/platform/orders/EV-1/pod').expect(404);
      await P(b.key).get(`/platform/orders/EV-1/pod/files/${fileId}`).expect(404);
      await P(a.key).get('/platform/orders/EV-1/pod/files/00000000-0000-4000-8000-000000000000').expect(404);
      await P(a.key).get('/platform/orders/EV-1/pod/files/not-a-uuid').expect(400);
    });

    it('needs the service type on serviceability, quotes and orders', async () => {
      const { key } = await platform();
      await P(key).get('/platform/serviceability?pickupPincode=560058&dropPincode=560066').expect(400);
      await P(key).post('/platform/quotes', { pickupPincode: '560058', dropPincode: '560066', weightKg: 300 }).expect(400);
      await P(key).post('/platform/orders', orderBody('NO-TYPE', { serviceType: undefined })).expect(400);
    });

    it('refuses a same-city platform order across cities or without a place', async () => {
      const { key } = await platform();
      const mysuru = (await ctx.api(admin.token).post('/cities', { code: 'mysuru', name: 'Mysuru', stateCode: '29' }).expect(201)).body;
      await ctx.api(admin.token).post(`/cities/${mysuru.id}/zones`, { name: 'Mysuru city', pincodes: ['570'] }).expect(201);
      const city = { serviceType: 'CITY_SCHEDULED', pickupPincode: '560058' };
      expect((await P(key).post('/platform/orders', orderBody('XC-1', { ...city, dropPincode: '570001' })).expect(422)).body.code).toBe('CROSS_CITY');
      expect((await P(key).post('/platform/orders', orderBody('XC-2', city)).expect(422)).body.code).toBe('PLACE_REQUIRED');
      const quote = await P(key).post('/platform/quotes', { pickupPincode: '560058', dropPincode: '570001', serviceType: 'CITY_SCHEDULED', weightKg: 300 }).expect(422);
      expect(quote.body).toMatchObject({ code: 'NOT_SERVICEABLE' });
      expect(quote.body.message).toMatch(/Bengaluru.*Mysuru/);
    });

    it('cancels twice without failing and records the cancellation as an event', async () => {
      const { key } = await platform();
      await P(key).post('/platform/orders', orderBody('CX-1')).expect(201);
      await P(key).post('/platform/orders/CX-1/cancel').expect(201);
      const again = await P(key).post('/platform/orders/CX-1/cancel').expect(201);
      expect(again.body.status).toBe('CANCELLED');
      const events = (await P(key).get('/platform/orders/CX-1/events').expect(200)).body.items;
      expect(events.map((e: { kind: string }) => e.kind)).toEqual(['ORDER_CREATED', 'ORDER_CANCELLED']);
    });
  });

  describe('console channel', () => {
    it('marks staff orders as console orders and can be switched off', async () => {
      const customer = await world.customer();
      const order = await world.order(customer.id);
      const row = await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row).toMatchObject({ channel: 'CONSOLE', serviceType: 'INTERCITY_FTL', apiClientId: null, externalRef: null, createdById: admin.id });

      await setChannels({ consoleEnabled: false });
      const res = await ctx.api(admin.token).post('/orders', { ...orderBody('unused'), externalRef: undefined, customerId: customer.id, pricePaise: 1_000_00 }).expect(403);
      expect(res.body.code).toBe('CHANNEL_CLOSED');
      await setChannels({ consoleEnabled: true });
    });

    it('lets staff filter orders by channel', async () => {
      const list = (await ctx.api(admin.token).get('/orders?channel=API&pageSize=200').expect(200)).body;
      expect(list.items.length).toBeGreaterThan(0);
      expect(list.items.every((o: { channel: string }) => o.channel === 'API')).toBe(true);
    });
  });
});
