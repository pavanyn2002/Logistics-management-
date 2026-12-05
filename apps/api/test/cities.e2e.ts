import { Ctx, World, inDays, start } from './helpers';

/** Cities, serviceable zones and the vehicle catalogue (PRD SVC-2, SVC-3; TRD 16.5). */
describe('cities, zones and the vehicle catalogue', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let blr: { id: string };
  let core: { id: string };

  // Central Bengaluru, GeoJSON order [longitude, latitude].
  const square = {
    type: 'Polygon',
    coordinates: [[[77.45, 12.85], [77.75, 12.85], [77.75, 13.15], [77.45, 13.15], [77.45, 12.85]]],
  };
  const MG_ROAD = { lat: 12.975, lng: 77.606 };
  const MYSURU = { lat: 12.296, lng: 76.639 };
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

  const A = () => ctx.api(admin.token);

  /** A same-city order from the console, priced from the customer's Bengaluru rate. */
  const cityOrder = (customerId: string, over: object = {}) => ({
    customerId, serviceType: 'CITY_SCHEDULED',
    pickupName: 'Supplier yard', pickupAddress: 'Peenya 2nd Stage', pickupCity: 'Bangalore', pickupState: '29', pickupPincode: '560058',
    dropName: 'Site', dropAddress: 'ITPL Road', dropCity: 'Whitefield', dropState: '29', dropPincode: '560066',
    material: 'Cement bags', weightKg: 400, vehicleType: 'THREE_WHEELER', reportingAt: inDays(1),
    ...over,
  });

  async function customerWithRate() {
    const customer = await world.customer();
    await A().post('/lane-rates', { customerId: customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'THREE_WHEELER', basis: 'PER_TRIP', ratePaise: 450_00, validFrom: inDays(-10) }).expect(201);
    return customer;
  }

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityScheduled: true } }).expect(200);
    blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    core = (await A().post(`/cities/${blr.id}/zones`, { name: 'Core', geometry: square, pincodes: ['560'] }).expect(201)).body;
    await A().post(`/cities/${blr.id}/zones`, { name: 'Airport', kind: 'EXCLUDED', pincodes: ['560300'] }).expect(201);
    const mys = (await A().post('/cities', { code: 'mysuru', name: 'Mysuru', stateCode: '29', centreLat: 12.3, centreLng: 76.64, scheduledTransitDays: 2 }).expect(201)).body;
    await A().post(`/cities/${mys.id}/zones`, { name: 'Mysuru city', pincodes: ['570'] }).expect(201);
  });
  afterAll(() => ctx.close());

  describe('cities and zones', () => {
    it('refuses a create that leaves out a required field with 400, not a database error', async () => {
      const owner = await world.ownerDriver();
      const missing = async (path: string, body: object) => {
        const res = await A().post(path, body);
        expect([path, res.status]).toEqual([path, 400]);
      };
      await missing('/cities', { code: 'pune', stateCode: '27' });
      await missing('/cities', { code: 'pune', name: 'Pune' });
      await missing(`/cities/${blr.id}/zones`, { pincodes: ['561'] });
      await missing('/vehicle-types', { code: 'EV_VAN', name: 'EV van', serviceTypes: ['CITY_ON_DEMAND'] });
      await missing('/vehicle-types', { code: 'EV_VAN', name: 'EV van', payloadKg: 600 });
      await missing('/vehicle-types', { code: 'EV_VAN', payloadKg: 600, serviceTypes: ['CITY_ON_DEMAND'] });
      await missing('/parties', { kind: 'ORG', roles: ['CUSTOMER'] });
      await missing('/vehicles', { regNo: 'KA01AB1234', ownerId: owner.id, gvwKg: 1500 });
      await missing('/vehicles', { regNo: 'KA01AB1234', ownerId: owner.id, vehicleType: 'TATA_ACE' });
    });

    it('lets staff read them and only an admin change them', async () => {
      const ops = await ctx.staff('OPS');
      const O = ctx.api(ops.token);
      const cities = (await O.get('/cities').expect(200)).body;
      expect(cities.map((c: { code: string }) => c.code)).toEqual(['bengaluru', 'mysuru']);
      expect(cities[0]._count.zones).toBe(2);
      expect((await O.get(`/cities/${blr.id}/zones`).expect(200)).body).toHaveLength(2);
      await O.post('/cities', { code: 'pune', name: 'Pune', stateCode: '27' }).expect(403);
      await O.post(`/cities/${blr.id}/zones`, { name: 'More', pincodes: ['561'] }).expect(403);
      await O.patch(`/zones/${core.id}`, { active: false }).expect(403);
    });

    it('validates a city', async () => {
      await A().post('/cities', { code: 'Pune', name: 'Pune', stateCode: '27' }).expect(400);
      await A().post('/cities', { code: 'pune', name: 'Pune', stateCode: '7' }).expect(400);
      expect((await A().post('/cities', { code: 'pune', name: 'Pune', stateCode: '27', centreLat: 18.5 }).expect(400)).body.code).toBe('BAD_CENTRE');
      expect((await A().post('/cities', { code: 'pune', name: 'Pune', stateCode: '27', timezone: 'Mars/Olympus' }).expect(400)).body.code).toBe('BAD_TIMEZONE');
      expect((await A().post('/cities', { code: 'bengaluru', name: 'Bangalore', stateCode: '29' }).expect(409)).body.code).toBe('DUPLICATE');
      expect((await A().post('/cities', { code: 'blr', name: 'Bengaluru', stateCode: '29' }).expect(409)).body.code).toBe('DUPLICATE');
    });

    it('validates zone shapes and PIN codes', async () => {
      const open = { type: 'Polygon', coordinates: [square.coordinates[0].slice(0, 4)] };
      expect((await A().post(`/cities/${blr.id}/zones`, { name: 'Open', geometry: open }).expect(422)).body.code).toBe('BAD_ZONE_SHAPE');
      // Latitude and longitude swapped lands the shape in the Arctic, far from the city's centre.
      const swapped = { type: 'Polygon', coordinates: [square.coordinates[0].map(([lng, lat]) => [lat, lng])] };
      const far = await A().post(`/cities/${blr.id}/zones`, { name: 'Swapped', geometry: swapped }).expect(422);
      expect(far.body.code).toBe('ZONE_FAR_FROM_CITY');
      expect(far.body.message).toMatch(/\[longitude, latitude\]/);
      expect((await A().post(`/cities/${blr.id}/zones`, { name: 'Bad pins', pincodes: ['56'] }).expect(422)).body.code).toBe('BAD_PINCODES');
      expect((await A().post(`/cities/${blr.id}/zones`, { name: 'Empty' }).expect(422)).body.code).toBe('ZONE_EMPTY');
      // An exclusion drawn only as a shape would let requests with PIN codes alone through.
      expect((await A().post(`/cities/${blr.id}/zones`, { name: 'Cantonment', kind: 'EXCLUDED', geometry: square }).expect(422)).body.code).toBe('EXCLUDED_ZONE_NEEDS_PINCODES');
      expect((await A().post(`/cities/${blr.id}/zones`, { name: 'Core', pincodes: ['561'] }).expect(409)).body.code).toBe('DUPLICATE');

      // Removing the only thing a zone has would leave it empty.
      const shapeOnly = (await A().post(`/cities/${blr.id}/zones`, { name: 'Shape only', geometry: square, active: false }).expect(201)).body;
      expect((await A().patch(`/zones/${shapeOnly.id}`, { geometry: null }).expect(422)).body.code).toBe('ZONE_EMPTY');
      const pins = (await A().patch(`/zones/${shapeOnly.id}`, { geometry: null, pincodes: [' 562', '562'] }).expect(200)).body;
      expect(pins).toMatchObject({ geometry: null, pincodes: ['562'], active: false });
    });

    it('refuses to rename a city its lane rates are priced on', async () => {
      const pune = (await A().post('/cities', { code: 'pune', name: 'Pune', stateCode: '27' }).expect(201)).body;
      expect((await A().patch(`/cities/${pune.id}`, { name: 'Poona' }).expect(200)).body.name).toBe('Poona');
      const customer = await world.customer();
      await A().post('/lane-rates', { customerId: customer.id, originCity: 'poona', destCity: 'Mumbai', vehicleType: 'TRUCK_22FT', basis: 'PER_TRIP', ratePaise: 30_000_00, validFrom: inDays(-1) }).expect(201);
      const refused = await A().patch(`/cities/${pune.id}`, { name: 'Pune' }).expect(409);
      expect(refused.body.code).toBe('CITY_IN_USE');
      // Other changes, and the same name in another case, are fine.
      await A().patch(`/cities/${pune.id}`, { name: 'POONA', scheduledTransitDays: 2 }).expect(200);
    });

    it('looks up which cities and zones a place is in', async () => {
      const airport = (await A().get('/zones/lookup?pincode=560300').expect(200)).body.items;
      expect(airport).toHaveLength(1);
      expect(airport[0]).toMatchObject({ city: { code: 'bengaluru' }, served: false });
      expect(airport[0].zones.map((z: { kind: string }) => z.kind).sort()).toEqual(['EXCLUDED', 'SERVICEABLE']);
      const point = (await A().get(`/zones/lookup?lat=${MG_ROAD.lat}&lng=${MG_ROAD.lng}`).expect(200)).body.items;
      expect(point).toEqual([{ city: { id: blr.id, code: 'bengaluru', name: 'Bengaluru' }, served: true, zones: [{ id: core.id, kind: 'SERVICEABLE' }] }]);
      expect((await A().get('/zones/lookup?pincode=400001').expect(200)).body.items).toEqual([]);
      await A().get('/zones/lookup').expect(400);
      await A().get('/zones/lookup?pincode=4000').expect(400);
    });
  });

  describe('same-city orders', () => {
    it('takes an order with both ends in a city, on the city lane, priced like its quote', async () => {
      const customer = await customerWithRate();
      const order = (await A().post('/orders', cityOrder(customer.id)).expect(201)).body;
      expect(order).toMatchObject({
        cityId: blr.id, pickupCity: 'Bengaluru', dropCity: 'Bengaluru', pricePaise: 450_00,
        pickupAddress: 'Peenya 2nd Stage, Bangalore', dropAddress: 'ITPL Road, Whitefield',
      });
    });

    it('matches coordinates against the zone shape before the PIN code', async () => {
      const customer = await customerWithRate();
      const byPoint = cityOrder(customer.id, { pickupPincode: undefined, pickupLat: MG_ROAD.lat, pickupLng: MG_ROAD.lng });
      expect((await A().post('/orders', byPoint).expect(201)).body.cityId).toBe(blr.id);
      // A Bengaluru PIN code on a point in Mysuru: the point decides.
      const wrongPoint = cityOrder(customer.id, { pickupLat: MYSURU.lat, pickupLng: MYSURU.lng });
      const res = await A().post('/orders', wrongPoint).expect(422);
      expect(res.body).toMatchObject({ code: 'NOT_SERVICEABLE', message: 'The pickup is outside the service zones' });
    });

    it('refuses an order outside the zones, naming the end', async () => {
      const customer = await customerWithRate();
      const out = await A().post('/orders', cityOrder(customer.id, { dropPincode: '400001' })).expect(422);
      expect(out.body).toMatchObject({ code: 'NOT_SERVICEABLE', message: 'The drop is outside the service zones' });
      const excluded = await A().post('/orders', cityOrder(customer.id, { dropPincode: '560300' })).expect(422);
      expect(excluded.body.code).toBe('NOT_SERVICEABLE');
      const cross = await A().post('/orders', cityOrder(customer.id, { dropPincode: '570001' })).expect(422);
      expect(cross.body).toMatchObject({ code: 'CROSS_CITY' });
      expect(cross.body.message).toMatch(/Bengaluru.*Mysuru/);
      const nowhere = await A().post('/orders', cityOrder(customer.id, { pickupPincode: undefined })).expect(422);
      expect(nowhere.body.code).toBe('PLACE_REQUIRED');
    });

    it('applies a zone change at once', async () => {
      const customer = await customerWithRate();
      await A().patch(`/zones/${core.id}`, { active: false }).expect(200);
      expect((await A().post('/orders', cityOrder(customer.id)).expect(422)).body.code).toBe('NOT_SERVICEABLE');
      await A().patch(`/zones/${core.id}`, { active: true }).expect(200);
      await A().post('/orders', cityOrder(customer.id)).expect(201);
    });

    it('leaves intercity orders as they were', async () => {
      const customer = await world.customer();
      const order = await world.order(customer.id);
      expect(order).toMatchObject({ cityId: null, pickupCity: 'Pune', dropCity: 'Bengaluru' });
    });
  });

  describe('vehicle catalogue', () => {
    it('lets an admin add a type with its body size and service types', async () => {
      const ops = await ctx.staff('OPS');
      const ev = { code: 'EV_THREE_WHEELER', name: 'Electric three-wheeler', payloadKg: 550, bodyLengthMm: 1800, bodyWidthMm: 1300, bodyHeightMm: 1500, serviceTypes: ['CITY_ON_DEMAND', 'CITY_SCHEDULED'] };
      await ctx.api(ops.token).post('/vehicle-types', ev).expect(403);
      const made = (await A().post('/vehicle-types', ev).expect(201)).body;
      expect(made).toMatchObject({ ...ev, active: true, photoFileId: null, sortOrder: 1000 });
      expect((await A().post('/vehicle-types', ev).expect(409)).body.code).toBe('DUPLICATE');
      await A().post('/vehicle-types', { ...ev, code: 'ev-3w' }).expect(400);
      await A().post('/vehicle-types', { ...ev, code: 'EV_X', serviceTypes: [] }).expect(400);
      await A().post('/vehicle-types', { ...ev, code: 'EV_X', serviceTypes: ['HOVER'] }).expect(400);
      // A size can be cleared on a change (null); a size that is not a number is still refused.
      const cleared = (await A().patch('/vehicle-types/EV_THREE_WHEELER', { bodyHeightMm: null }).expect(200)).body;
      expect(cleared).toMatchObject({ bodyLengthMm: 1800, bodyWidthMm: 1300, bodyHeightMm: null });
      await A().patch('/vehicle-types/EV_THREE_WHEELER', { bodyHeightMm: 'tall' }).expect(400);
      await A().patch('/vehicle-types/EV_THREE_WHEELER', { bodyHeightMm: 50 }).expect(400);
    });

    it('filters the catalogue by service type and lists it in its order', async () => {
      const city = (await A().get('/vehicle-types?serviceType=CITY_SCHEDULED').expect(200)).body.map((t: { code: string }) => t.code);
      expect(city.slice(0, 2)).toEqual(['TWO_WHEELER', 'THREE_WHEELER']);
      expect(city).not.toContain('TRAILER_40FT');
      const ftl = (await A().get('/vehicle-types?serviceType=INTERCITY_FTL').expect(200)).body.map((t: { code: string }) => t.code);
      expect(ftl).not.toContain('TWO_WHEELER');
      expect(ftl).toContain('TRAILER_40FT');
    });

    it('refuses an order on a type not offered for its service type, or withdrawn', async () => {
      const customer = await world.customer();
      const refused = await A().post('/orders', { ...cityOrder(customer.id), serviceType: 'INTERCITY_FTL', pricePaise: 1_000_00 }).expect(422);
      expect(refused.body.code).toBe('VEHICLE_NOT_OFFERED');

      const rated = await customerWithRate();
      await A().patch('/vehicle-types/THREE_WHEELER', { active: false }).expect(200);
      expect((await A().post('/orders', cityOrder(rated.id)).expect(422)).body.code).toBe('VEHICLE_NOT_OFFERED');
      const active = (await A().get('/vehicle-types?active=true').expect(200)).body.map((t: { code: string }) => t.code);
      expect(active).not.toContain('THREE_WHEELER');
      await A().patch('/vehicle-types/THREE_WHEELER', { active: true }).expect(200);
      await A().post('/orders', cityOrder(rated.id)).expect(201);
      await A().patch('/vehicle-types/NOPE', { active: true }).expect(404);
    });

    it('serves a type photo publicly once an admin sets an uploaded image', async () => {
      const up = await A().upload('/files', png, 'ace.png');
      expect(up.status).toBe(201);
      await A().patch('/vehicle-types/TATA_ACE', { photoFileId: up.body.id }).expect(200);
      const photo = await ctx.api().get('/vehicle-types/TATA_ACE/photo').expect(200);
      expect(photo.headers['content-type']).toBe('image/png');
      expect(photo.headers['cache-control']).toBe('public, max-age=3600');

      const pdf = await A().upload('/files', Buffer.from('%PDF-1.4\n%test\n'), 'rc.pdf');
      expect(pdf.status).toBe(201);
      expect((await A().patch('/vehicle-types/TATA_ACE', { photoFileId: pdf.body.id }).expect(415)).body.code).toBe('BAD_FILE_TYPE');
      expect((await A().patch('/vehicle-types/TATA_ACE', { photoFileId: '00000000-0000-4000-8000-000000000000' }).expect(422)).body.code).toBe('BAD_FILE');

      // A file that belongs to a document or a trip (a licence scan, a POD photo) is never published as a catalogue photo.
      const scan = await A().upload('/files', png, 'licence.png');
      const owner = await world.ownerDriver();
      await A().post('/documents', { partyId: owner.id, type: 'DRIVING_LICENCE', number: 'KA0120260001234', expiresOn: inDays(400), fileId: scan.body.id }).expect(201);
      expect((await A().patch('/vehicle-types/TATA_ACE', { photoFileId: scan.body.id }).expect(409)).body.code).toBe('FILE_IN_USE');

      // Only an admin's own upload: a driver's upload is not published.
      const owner2 = await world.ownerDriver();
      const driverUpload = await ctx.api(await ctx.tokenForParty(owner2.id)).upload('/files', png, 'mine.png');
      expect(driverUpload.status).toBe(201);
      expect((await A().patch('/vehicle-types/TATA_ACE', { photoFileId: driverUpload.body.id }).expect(409)).body.code).toBe('FILE_IN_USE');

      // Nor a file attached to a help ticket (an admin's scan of a customer's invoice).
      const customer = await world.customer();
      const ticket = (await A().post('/tickets', { customerId: customer.id, channel: 'EMAIL', category: 'OTHER', description: 'Sent the invoice by email' }).expect(201)).body;
      const attached = await A().upload('/files', png, 'invoice.png');
      await A().post(`/tickets/${ticket.id}/messages`, { body: 'Scan attached', fileIds: [attached.body.id], internal: true }).expect(201);
      expect((await A().patch('/vehicle-types/TATA_ACE', { photoFileId: attached.body.id }).expect(409)).body.code).toBe('FILE_IN_USE');

      // And a catalogue photo cannot become a document's scan later.
      const photo2 = await A().upload('/files', png, 'pickup.png');
      await A().patch('/vehicle-types/PICKUP_8FT', { photoFileId: photo2.body.id }).expect(200);
      const reused = await A().post('/documents', { partyId: owner.id, type: 'PAN', number: 'ABCPG1234E', fileId: photo2.body.id }).expect(409);
      expect(reused.body.code).toBe('FILE_IN_USE');

      await A().patch('/vehicle-types/TATA_ACE', { photoFileId: null }).expect(200);
      await ctx.api().get('/vehicle-types/TATA_ACE/photo').expect(404);
      await ctx.api().get('/vehicle-types/../photo').expect(404);
    });
  });
});
