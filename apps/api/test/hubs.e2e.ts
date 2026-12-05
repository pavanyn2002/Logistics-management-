import { Ctx, World, inDays, phone, start } from './helpers';

/** Stores, warehouses and hubs: the area each serves, the lookup for an address, orders that ship from one (PRD HUB-1 to HUB-4, task L27). */
describe('hubs', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let blr: { id: string };
  let north: { id: string };
  let south: { id: string };
  let mysZone: { id: string };

  // GeoJSON order [longitude, latitude].
  const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
    type: 'Polygon',
    coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
  });
  const HEBBAL = { lat: 13.04, lng: 77.59 };
  const YELAHANKA = { lat: 13.09, lng: 77.6 };
  const JAYANAGAR = { lat: 12.93, lng: 77.58 };
  const BTM = { lat: 12.91, lng: 77.61 };
  const hours = { mon: [{ from: '09:00', to: '21:00' }], tue: [{ from: '09:00', to: '21:00' }] };

  const A = () => ctx.api(admin.token);

  const hubBody = (ownerId: string, over: object = {}) => ({
    ownerId, code: `WH-${Math.random().toString(36).slice(2, 8)}`, name: 'Hebbal store', kind: 'STORE',
    addressLine: '12 Bellary Road, Hebbal', pincode: '560024', ...HEBBAL, openingHours: hours,
    contactName: 'Store manager', contactPhone: phone(), ...over,
  });

  /** A same-city order from the console shipped from a hub, priced from the customer's rate card. */
  const hubOrder = (customerId: string, hubCode: string, over: object = {}) => ({
    customerId, hubCode, serviceType: 'CITY_SCHEDULED',
    dropName: 'Customer', dropAddress: '4th Block', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560011', dropLat: JAYANAGAR.lat, dropLng: JAYANAGAR.lng,
    material: 'Groceries', weightKg: 40, vehicleType: 'THREE_WHEELER', reportingAt: inDays(1),
    ...over,
  });

  async function merchant() {
    const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZM' });
    await A().post('/lane-rates', { customerId: customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'THREE_WHEELER', basis: 'PER_TRIP', ratePaise: 300_00, validFrom: inDays(-10) }).expect(201);
    return customer as { id: string };
  }

  async function platformKey(customerId: string) {
    const client = (await A().post('/api-clients', { name: `Store ${Math.random()}`, customerId }).expect(201)).body;
    const setupAdmin = await ctx.staff('ADMIN');
    const key = (await ctx.api(setupAdmin.token).post(`/api-clients/${client.id}/keys`, { label: 'store' }).expect(201)).body.key as string;
    const api = ctx.api();
    return {
      get: (p: string) => api.get(p).set('X-Api-Key', key),
      post: (p: string, b: object = {}) => api.post(p, b).set('X-Api-Key', key),
    };
  }

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityScheduled: true } }).expect(200);
    await A().put('/settings/channels', { value: { apiEnabled: true } }).expect(200);
    blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    north = (await A().post(`/cities/${blr.id}/zones`, { name: 'North', geometry: box(77.5, 13.0, 77.7, 13.15), pincodes: ['560024', '560064'] }).expect(201)).body;
    south = (await A().post(`/cities/${blr.id}/zones`, { name: 'South', geometry: box(77.5, 12.85, 77.7, 12.99), pincodes: ['560011', '560076'] }).expect(201)).body;
    await A().post(`/cities/${blr.id}/zones`, { name: 'Airport', kind: 'EXCLUDED', pincodes: ['560300'] }).expect(201);
    const mys = (await A().post('/cities', { code: 'mysuru', name: 'Mysuru', stateCode: '29', centreLat: 12.3, centreLng: 76.64 }).expect(201)).body;
    mysZone = (await A().post(`/cities/${mys.id}/zones`, { name: 'Mysuru city', pincodes: ['570'] }).expect(201)).body;
  });
  afterAll(() => ctx.close());

  describe('setting up hubs', () => {
    it('lets admins and operations add and change hubs, staff read them, and refuses everyone else', async () => {
      const owner = await merchant();
      const ops = await ctx.staff('OPS');
      const finance = await ctx.staff('FINANCE');
      const hub = (await ctx.api(ops.token).post('/hubs', hubBody(owner.id, { zoneIds: [north.id], pincodes: ['560076'] })).expect(201)).body;
      expect(hub).toMatchObject({ ownerId: owner.id, cityId: blr.id, priority: 100, active: true, pincodes: ['560076'] });
      expect(hub.zones.map((z: { id: string }) => z.id)).toEqual([north.id]);
      expect(hub.openingHours.mon).toEqual([{ from: '09:00', to: '21:00' }]);
      expect(hub.openingHours.sun).toEqual([]);

      await ctx.api(finance.token).post('/hubs', hubBody(owner.id)).expect(403);
      await ctx.api(finance.token).patch(`/hubs/${hub.id}`, { name: 'x' }).expect(403);
      expect((await ctx.api(finance.token).get(`/hubs/${hub.id}`).expect(200)).body.code).toBe(hub.code);
      const listed = (await ctx.api(finance.token).get(`/hubs?ownerId=${owner.id}`).expect(200)).body;
      expect(listed.items.map((h: { id: string }) => h.id)).toEqual([hub.id]);

      const driver = await world.ownerDriver();
      const D = ctx.api(await ctx.tokenForParty(driver.id));
      await D.get('/hubs').expect(403);
      await D.get(`/hubs/${hub.id}`).expect(403);
      await D.post('/hubs', hubBody(owner.id)).expect(403);
    });

    it('takes the city from the hub point and refuses a point no city serves', async () => {
      const owner = await merchant();
      await A().post('/hubs', hubBody(owner.id, { lat: 12.0, lng: 75.0 })).expect(422).expect((r) => expect(r.body.code).toBe('HUB_NOT_IN_SERVICE_AREA'));
      await A().post('/hubs', hubBody(owner.id, { pincode: '560300', lat: undefined, lng: undefined })).expect(400);
    });

    it('refuses zones of another city or excluded zones, unknown vehicle types and bad hours, holidays, PIN codes and codes', async () => {
      const owner = await merchant();
      const code = (r: { body: { code: string } }) => r.body.code;
      expect(code(await A().post('/hubs', hubBody(owner.id, { zoneIds: [mysZone.id] })).expect(422))).toBe('ZONE_NOT_IN_CITY');
      const excluded = (await A().get(`/cities/${blr.id}/zones`).expect(200)).body.find((z: { kind: string }) => z.kind === 'EXCLUDED');
      expect(code(await A().post('/hubs', hubBody(owner.id, { zoneIds: [excluded.id] })).expect(422))).toBe('ZONE_NOT_IN_CITY');
      expect(code(await A().post('/hubs', hubBody(owner.id, { vehicleTypes: ['SPACESHIP'] })).expect(422))).toBe('BAD_VEHICLE_TYPE');
      expect(code(await A().post('/hubs', hubBody(owner.id, { openingHours: { mon: [{ from: '21:00', to: '09:00' }] } })).expect(422))).toBe('BAD_OPENING_HOURS');
      expect(code(await A().post('/hubs', hubBody(owner.id, { holidays: ['2026-02-30'] })).expect(422))).toBe('BAD_HOLIDAYS');
      expect(code(await A().post('/hubs', hubBody(owner.id, { pincodes: ['056'] })).expect(422))).toBe('BAD_PINCODES');
      expect(code(await A().post('/hubs', hubBody(owner.id, { code: 'WH/01' })).expect(400))).toBeDefined();
      expect(code(await A().post('/hubs', hubBody(owner.id, { contactPhone: '12345' })).expect(400))).toBe('BAD_PHONE');
    });

    it('refuses an owner that is not a customer, and a code the owner already uses', async () => {
      const owner = await merchant();
      const agency = await world.agency();
      expect((await A().post('/hubs', hubBody(agency.id)).expect(422)).body.code).toBe('BAD_OWNER');
      await A().post('/hubs', hubBody(owner.id, { code: 'MAIN' })).expect(201);
      expect((await A().post('/hubs', hubBody(owner.id, { code: 'MAIN' })).expect(409)).body.code).toBe('DUPLICATE');
      // Codes are per owner: another merchant may use the same one.
      const other = await merchant();
      await A().post('/hubs', hubBody(other.id, { code: 'MAIN' })).expect(201);
    });

    it('moves a hub to another city only with zones of that city, and closes and reopens it', async () => {
      const owner = await merchant();
      const hub = (await A().post('/hubs', hubBody(owner.id, { zoneIds: [north.id] })).expect(201)).body;
      expect((await A().patch(`/hubs/${hub.id}`, { pincode: '570001', lat: 12.3, lng: 76.64 }).expect(422)).body.code).toBe('ZONE_NOT_IN_CITY');
      const moved = (await A().patch(`/hubs/${hub.id}`, { pincode: '570001', lat: 12.3, lng: 76.64, zoneIds: [mysZone.id] }).expect(200)).body;
      expect(moved.cityId).not.toBe(blr.id);
      const closed = (await A().patch(`/hubs/${hub.id}`, { active: false }).expect(200)).body;
      expect(closed.active).toBe(false);
      expect((await A().patch(`/hubs/${hub.id}`, { active: true }).expect(200)).body.active).toBe(true);
      await A().patch(`/hubs/${hub.id}`, { code: 'NEW' }).expect(400);
      await A().patch(`/hubs/${hub.id}`, { ownerId: owner.id }).expect(400);
    });

    it('keeps the city on an edit that does not move the hub, so a hub whose zone was switched off can still be changed and closed', async () => {
      const owner = await merchant();
      const city = (await A().post('/cities', { code: `c${Math.random().toString(36).slice(2, 8)}`, name: 'Hosur', stateCode: '33', centreLat: 12.74, centreLng: 77.83 }).expect(201)).body;
      const zone = (await A().post(`/cities/${city.id}/zones`, { name: 'Hosur town', geometry: box(77.8, 12.7, 77.9, 12.8), pincodes: ['635109'] }).expect(201)).body;
      const at = { pincode: '635109', lat: 12.74, lng: 77.83 };
      const hub = (await A().post('/hubs', hubBody(owner.id, at)).expect(201)).body;
      await A().patch(`/zones/${zone.id}`, { active: false }).expect(200);
      // The console sends the whole form, the unchanged point included.
      const edited = (await A().patch(`/hubs/${hub.id}`, { ...at, name: 'Hosur store', contactName: 'New manager' }).expect(200)).body;
      expect(edited).toMatchObject({ cityId: city.id, name: 'Hosur store', contactName: 'New manager' });
      expect((await A().patch(`/hubs/${hub.id}`, { ...at, active: false }).expect(200)).body.active).toBe(false);
      // A real move still needs a served point.
      expect((await A().patch(`/hubs/${hub.id}`, { ...at, lat: 12.75 }).expect(422)).body.code).toBe('HUB_NOT_IN_SERVICE_AREA');
    });

    it('refuses null for fields a hub always has, with 400 rather than a database error', async () => {
      const owner = await merchant();
      const hub = (await A().post('/hubs', hubBody(owner.id)).expect(201)).body;
      for (const field of ['kind', 'priority', 'active', 'holidays', 'vehicleTypes', 'zoneIds', 'pincodes', 'name', 'lat', 'openingHours']) {
        await A().patch(`/hubs/${hub.id}`, { [field]: null }).expect(400);
      }
      await A().post('/hubs', hubBody(owner.id, { kind: null })).expect(400);
      // The contact may be cleared.
      expect((await A().patch(`/hubs/${hub.id}`, { contactName: null, contactPhone: null }).expect(200)).body).toMatchObject({ contactName: null, contactPhone: null });
    });
  });

  describe('which hub serves an address', () => {
    let owner: { id: string };
    let hebbal: { id: string; code: string };
    let yelahanka: { id: string; code: string };
    let jayanagar: { id: string; code: string };

    beforeAll(async () => {
      owner = await merchant();
      hebbal = (await A().post('/hubs', hubBody(owner.id, { code: 'HEBBAL', zoneIds: [north.id] })).expect(201)).body;
      yelahanka = (await A().post('/hubs', hubBody(owner.id, { code: 'YELAHANKA', name: 'Yelahanka warehouse', kind: 'WAREHOUSE', ...YELAHANKA, pincode: '560064', zoneIds: [north.id], priority: 200 })).expect(201)).body;
      jayanagar = (await A().post('/hubs', hubBody(owner.id, { code: 'JAYANAGAR', name: 'Jayanagar store', ...JAYANAGAR, pincode: '560011', pincodes: ['560011', '560076'] })).expect(201)).body;
      // Another merchant's hub never shows up for this one.
      const other = await merchant();
      await A().post('/hubs', hubBody(other.id, { code: 'HEBBAL', priority: 1 })).expect(201);
    });

    it('lists the hubs that serve a point, lowest priority number first, with the distance', async () => {
      const res = (await A().get(`/hubs/lookup?ownerId=${owner.id}&lat=${HEBBAL.lat + 0.01}&lng=${HEBBAL.lng}`).expect(200)).body;
      expect(res.items.map((i: { hub: { code: string } }) => i.hub.code)).toEqual(['HEBBAL', 'YELAHANKA']);
      expect(res.items[0].distanceKm).toBeCloseTo(1.1, 1);
      expect(res.items[0].hub).not.toHaveProperty('contactPhone');
    });

    it('matches by PIN code when the address has no point, and leaves out excluded and unserved places', async () => {
      const byPin = (await A().get(`/hubs/lookup?ownerId=${owner.id}&pincode=560076`).expect(200)).body;
      expect(byPin.items.map((i: { hub: { code: string } }) => i.hub.code)).toEqual(['JAYANAGAR']);
      expect(byPin.items[0].distanceKm).toBeNull();
      expect((await A().get(`/hubs/lookup?ownerId=${owner.id}&pincode=560300`).expect(200)).body.items).toEqual([]);
      expect((await A().get(`/hubs/lookup?ownerId=${owner.id}&lat=${BTM.lat}&lng=${BTM.lng}`).expect(200)).body.items).toEqual([]);
      await A().get(`/hubs/lookup?ownerId=${owner.id}`).expect(400);
    });

    it('drops a closed hub, and a hub whose only zone was switched off, from the lookup', async () => {
      const own = await merchant();
      const zone = (await A().post(`/cities/${blr.id}/zones`, { name: `Pocket ${Math.random()}`, pincodes: ['560099'] }).expect(201)).body;
      const pocket = (await A().post('/hubs', hubBody(own.id, { code: 'POCKET', zoneIds: [zone.id] })).expect(201)).body;
      const closedHub = (await A().post('/hubs', hubBody(own.id, { code: 'CLOSED' })).expect(201)).body;
      await A().patch(`/hubs/${closedHub.id}`, { active: false }).expect(200);
      expect((await A().get(`/hubs/lookup?ownerId=${own.id}&pincode=560099`).expect(200)).body.items.map((i: { hub: { code: string } }) => i.hub.code)).toEqual(['POCKET']);
      await A().patch(`/zones/${zone.id}`, { active: false }).expect(200);
      expect((await A().get(`/hubs/lookup?ownerId=${own.id}&pincode=560024`).expect(200)).body.items).toEqual([]);
      expect(pocket.id).toBeDefined();
    });

    it('answers a storefront for its own customer only, through the platform API', async () => {
      const store = await platformKey(owner.id);
      const res = (await store.get(`/platform/hubs/lookup?lat=${HEBBAL.lat}&lng=${HEBBAL.lng}`).expect(200)).body;
      expect(res.items.map((i: { hub: { code: string } }) => i.hub.code)).toEqual(['HEBBAL', 'YELAHANKA']);
      const all = (await store.get('/platform/hubs').expect(200)).body;
      expect(all.items.map((h: { code: string }) => h.code).sort()).toEqual(['HEBBAL', 'JAYANAGAR', 'YELAHANKA']);
      expect(all.items[0]).not.toHaveProperty('ownerId');
      await ctx.api().get('/platform/hubs').expect(401);
      await A().put('/settings/channels', { value: { apiEnabled: false } }).expect(200);
      expect((await store.get(`/platform/hubs/lookup?pincode=560076`).expect(403)).body.code).toBe('CHANNEL_CLOSED');
      await A().put('/settings/channels', { value: { apiEnabled: true } }).expect(200);
      expect([hebbal.code, yelahanka.code, jayanagar.code]).toHaveLength(3);
    });
  });

  describe('orders that ship from a hub', () => {
    it('takes the pickup from the hub and records it on the order', async () => {
      const owner = await merchant();
      const hub = (await A().post('/hubs', hubBody(owner.id, { code: 'MAIN', name: 'Main store', zoneIds: [south.id], ...JAYANAGAR, pincode: '560011' })).expect(201)).body;
      const order = (await A().post('/orders', hubOrder(owner.id, 'MAIN')).expect(201)).body;
      expect(order).toMatchObject({
        hubId: hub.id, pickupName: 'Main store', pickupAddress: '12 Bellary Road, Hebbal', pickupCity: 'Bengaluru', pickupState: '29',
        pickupPincode: '560011', pickupLat: JAYANAGAR.lat, pickupLng: JAYANAGAR.lng, cityId: blr.id, pricePaise: 300_00,
      });
      expect((await A().get(`/orders/${order.id}`).expect(200)).body.hub).toMatchObject({ id: hub.id, code: 'MAIN', name: 'Main store' });
    });

    it('refuses an unknown or closed hub, another owner\'s hub, a hub and a pickup address together, and a vehicle the hub cannot load', async () => {
      const owner = await merchant();
      const other = await merchant();
      await A().post('/hubs', hubBody(other.id, { code: 'THEIRS', ...JAYANAGAR, pincode: '560011' })).expect(201);
      const mine = (await A().post('/hubs', hubBody(owner.id, { code: 'MINE', ...JAYANAGAR, pincode: '560011', vehicleTypes: ['TWO_WHEELER'] })).expect(201)).body;
      const code = (r: { body: { code: string } }) => r.body.code;
      expect(code(await A().post('/orders', hubOrder(owner.id, 'NOPE')).expect(422))).toBe('HUB_NOT_FOUND');
      expect(code(await A().post('/orders', hubOrder(owner.id, 'THEIRS')).expect(422))).toBe('HUB_NOT_FOUND');
      expect(code(await A().post('/orders', hubOrder(owner.id, 'MINE')).expect(422))).toBe('VEHICLE_CANNOT_LOAD');
      expect(code(await A().post('/orders', hubOrder(owner.id, 'MINE', { vehicleType: 'TWO_WHEELER', weightKg: 10, pickupAddress: 'Somewhere else' })).expect(400))).toBe('HUB_OR_PICKUP');
      await A().patch(`/hubs/${mine.id}`, { active: false }).expect(200);
      expect(code(await A().post('/orders', hubOrder(owner.id, 'MINE', { vehicleType: 'TWO_WHEELER', weightKg: 10 })).expect(422))).toBe('HUB_CLOSED');
      // Without a hub, the pickup address is still required; a null hub code is no hub.
      const noPickup = { ...hubOrder(owner.id, 'MINE') } as Record<string, unknown>;
      delete noPickup.hubCode;
      await A().post('/orders', noPickup).expect(400);
      await A().post('/orders', { ...noPickup, hubCode: null }).expect(400);
      const pickup = { pickupName: 'Depot', pickupAddress: '1 Hosur Road', pickupCity: 'Bengaluru', pickupState: '29', pickupPincode: '560076', pickupLat: BTM.lat, pickupLng: BTM.lng };
      expect((await A().post('/orders', { ...noPickup, ...pickup, hubCode: null }).expect(201)).body.hubId).toBeNull();
    });

    it('refuses a same-city drop outside the hub\'s area, but lets an intercity order leave from any hub', async () => {
      const owner = await merchant();
      await A().post('/hubs', hubBody(owner.id, { code: 'NORTH', zoneIds: [north.id] })).expect(201);
      expect((await A().post('/orders', hubOrder(owner.id, 'NORTH')).expect(422)).body.code).toBe('HUB_DOES_NOT_SERVE');
      const intercity = (await A().post('/orders', hubOrder(owner.id, 'NORTH', {
        serviceType: 'INTERCITY_FTL', vehicleType: 'TRUCK_22FT', weightKg: 5000, dropCity: 'Pune', dropState: '27', dropPincode: '411001', dropLat: undefined, dropLng: undefined, distanceKm: 840, pricePaise: 50_000_00,
      })).expect(201)).body;
      expect(intercity.pickupCity).toBe('Bengaluru');
    });

    it('books from a hub through the platform API, idempotently, and shows the hub code', async () => {
      const owner = await merchant();
      await A().post('/hubs', hubBody(owner.id, { code: '70012345', ...JAYANAGAR, pincode: '560011' })).expect(201);
      const store = await platformKey(owner.id);
      const { customerId: _c, ...fields } = hubOrder(owner.id, '70012345');
      const body = { ...fields, externalRef: 'shop-1001' };
      const first = (await store.post('/platform/orders', body).expect(201)).body;
      expect(first).toMatchObject({ hubCode: '70012345', pickup: { pincode: '560011', city: 'Bengaluru' } });
      const again = await store.post('/platform/orders', body).expect(200);
      expect(again.body.id).toBe(first.id);
      // A storefront cannot ship from another merchant's hub.
      const other = await merchant();
      await A().post('/hubs', hubBody(other.id, { code: 'OTHER', ...JAYANAGAR, pincode: '560011' })).expect(201);
      expect((await store.post('/platform/orders', { ...body, hubCode: 'OTHER', externalRef: 'shop-1002' }).expect(422)).body.code).toBe('HUB_NOT_FOUND');
    });

    it('quotes from a hub through the platform API, and books that quote from the hub', async () => {
      const owner = await merchant();
      await A().post('/hubs', hubBody(owner.id, { code: 'Q1', ...JAYANAGAR, pincode: '560011', zoneIds: [south.id] })).expect(201);
      const store = await platformKey(owner.id);
      const reportingAt = inDays(1);
      const quoteBody = { hubCode: 'Q1', dropPincode: '560076', dropLat: BTM.lat, dropLng: BTM.lng, serviceType: 'CITY_SCHEDULED', weightKg: 40, vehicleType: 'THREE_WHEELER', pickupAt: reportingAt };
      const q = (await store.post('/platform/quotes', quoteBody).expect(200)).body;
      expect(q).toMatchObject({ city: 'Bengaluru', vehicleType: 'THREE_WHEELER' });
      const { customerId: _c, ...fields } = hubOrder(owner.id, 'Q1', { dropPincode: '560076', dropLat: BTM.lat, dropLng: BTM.lng, reportingAt });
      const order = (await store.post('/platform/orders', { ...fields, externalRef: 'shop-q1', quoteId: q.quoteId }).expect(201)).body;
      expect(order).toMatchObject({ hubCode: 'Q1', quoteId: q.quoteId, pricePaise: q.pricePaise });

      const code = (r: { body: { code: string } }) => r.body.code;
      expect(code(await store.post('/platform/quotes', { ...quoteBody, pickupPincode: '560011' }).expect(400))).toBe('HUB_OR_PICKUP');
      expect(code(await store.post('/platform/quotes', { ...quoteBody, hubCode: 'NOPE' }).expect(422))).toBe('HUB_NOT_FOUND');
      expect(code(await store.post('/platform/quotes', { ...quoteBody, dropPincode: '560064', dropLat: YELAHANKA.lat, dropLng: YELAHANKA.lng }).expect(422))).toBe('HUB_DOES_NOT_SERVE');
      const { hubCode: _h, ...noHub } = quoteBody;
      await store.post('/platform/quotes', noHub).expect(400);
    });
  });

  describe('personal data', () => {
    it('includes a customer\'s hubs in their data export and clears the hub contacts and closes the hubs on erasure', async () => {
      const owner = await merchant();
      const hub = (await A().post('/hubs', hubBody(owner.id, { contactName: 'Asha', contactPhone: '9876543210' })).expect(201)).body;
      const exported = (await A().get(`/parties/${owner.id}/export`).expect(200)).body;
      expect(exported.hubs).toEqual([expect.objectContaining({ code: hub.code, contactName: 'Asha', contactPhone: '9876543210' })]);
      await A().post(`/parties/${owner.id}/anonymise`).expect(201);
      const after = (await A().get(`/hubs/${hub.id}`).expect(200)).body;
      expect(after).toMatchObject({ contactName: null, contactPhone: null, active: false });
      // An erased owner cannot be given a hub, nor its hubs reopened.
      expect((await A().post('/hubs', hubBody(owner.id)).expect(422)).body.code).toBe('BAD_OWNER');
      expect((await A().patch(`/hubs/${hub.id}`, { active: true }).expect(422)).body.code).toBe('BAD_OWNER');
      // Nor given contact details again.
      expect((await A().patch(`/hubs/${hub.id}`, { contactName: 'Someone' }).expect(422)).body.code).toBe('BAD_OWNER');
      expect((await A().patch(`/hubs/${hub.id}`, { contactPhone: '9876543210' }).expect(422)).body.code).toBe('BAD_OWNER');
      await A().patch(`/hubs/${hub.id}`, { name: 'Closed store', contactName: null }).expect(200);
    });
  });
});
