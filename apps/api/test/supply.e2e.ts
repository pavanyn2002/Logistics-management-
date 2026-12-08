import { Ctx, World, phone, start } from './helpers';

describe('agencies, onboarding and privacy', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
  });
  afterAll(() => ctx.close());

  it('sources a vehicle through an agency: indent, acceptance, confirmation', async () => {
    const A = ctx.api(admin.token);
    const customer = await world.customer();
    const agency = await world.agency();
    const rival = await world.agency();
    const driver = await world.agencyDriver(agency.id);
    const vehicle = await world.vehicle(agency.id);
    const rivalDriver = await world.agencyDriver(rival.id);
    const rivalVehicle = await world.vehicle(rival.id);
    const order = await world.order(customer.id);

    const offer = await A.post(`/orders/${order.id}/offers`, { supplierId: agency.id, pricePaise: 46_000_00 }).expect(201);
    const rivalOffer = await A.post(`/orders/${order.id}/offers`, { supplierId: rival.id, pricePaise: 47_000_00 }).expect(201);
    await A.post(`/orders/${order.id}/offers`, { supplierId: agency.id, pricePaise: 45_000_00 }).expect(409);

    const S = ctx.api(await ctx.tokenForParty(agency.id));
    const R = ctx.api(await ctx.tokenForParty(rival.id));

    const mine = await S.get('/offers').expect(200);
    expect(mine.body.map((o: { id: string }) => o.id)).toEqual([offer.body.id]);
    const fleet = await S.get('/supplier/fleet').expect(200);
    expect(fleet.body.vehicles.map((v: { id: string }) => v.id)).toEqual([vehicle.id]);
    expect(fleet.body.drivers.map((d: { id: string }) => d.id)).toEqual([driver.id]);

    // An agency cannot answer someone else's indent, or offer what it does not own.
    await R.post(`/offers/${offer.body.id}/respond`, { accept: true, vehicleId: rivalVehicle.id, driverId: rivalDriver.id }).expect(403);
    expect((await S.post(`/offers/${offer.body.id}/respond`, { accept: true, vehicleId: rivalVehicle.id, driverId: driver.id })).body.code).toBe('NOT_YOUR_VEHICLE');
    expect((await S.post(`/offers/${offer.body.id}/respond`, { accept: true, vehicleId: vehicle.id, driverId: rivalDriver.id })).body.code).toBe('NOT_YOUR_DRIVER');
    await S.post(`/offers/${offer.body.id}/respond`, { accept: true }).expect(400);

    await A.post(`/offers/${offer.body.id}/confirm`).expect(409); // not accepted yet
    await S.post(`/offers/${offer.body.id}/respond`, { accept: true, vehicleId: vehicle.id, driverId: driver.id }).expect(201);
    await S.post(`/offers/${offer.body.id}/confirm`).expect(403); // only our staff confirm

    const confirmed = await A.post(`/offers/${offer.body.id}/confirm`).expect(201);
    expect(confirmed.body.trip).toMatchObject({ supplierId: agency.id, driverId: driver.id, vehicleId: vehicle.id, hirePricePaise: 46_000_00 });
    expect((await ctx.prisma.offer.findUniqueOrThrow({ where: { id: rivalOffer.body.id } })).status).toBe('WITHDRAWN');
    await R.post(`/offers/${rivalOffer.body.id}/respond`, { accept: true, vehicleId: rivalVehicle.id, driverId: rivalDriver.id }).expect(409);

    // The agency sees the trip and its hire price; its driver sees the trip but no prices; the rival sees nothing.
    const tripId = confirmed.body.trip.id;
    const agencyView = await S.get(`/trips/${tripId}`).expect(200);
    expect(agencyView.body.hirePricePaise).toBe(46_000_00);
    expect(agencyView.body.customerPricePaise).toBeUndefined();
    const DR = ctx.api(await ctx.tokenForParty(driver.id));
    const driverView = await DR.get(`/trips/${tripId}`).expect(200);
    expect(driverView.body.hirePricePaise).toBeUndefined();
    expect(driverView.body.customerPricePaise).toBeUndefined();
    expect(driverView.body.settlement).toBeNull();
    expect(driverView.body.allowedTransitions).toEqual(['AT_PICKUP']);
    await R.get(`/trips/${tripId}`).expect(404);
    await DR.get('/offers').expect(403);

    // The agency can update status on behalf of a driver without a smartphone.
    await S.post(`/trips/${tripId}/transition`, { to: 'AT_PICKUP' }).expect(201);
    await S.post(`/trips/${tripId}/transition`, { to: 'CANCELLED', note: 'we changed our mind' }).expect(409);
  });

  it('a failed compliance check at confirmation leaves the offer and order untouched', async () => {
    const A = ctx.api(admin.token);
    const customer = await world.customer();
    const agency = await world.agency();
    const driver = await world.agencyDriver(agency.id);
    const vehicle = await world.vehicle(agency.id, { skipDocs: ['INSURANCE'] });
    const order = await world.order(customer.id);
    const offer = await A.post(`/orders/${order.id}/offers`, { supplierId: agency.id, pricePaise: 46_000_00 }).expect(201);
    await ctx.api(await ctx.tokenForParty(agency.id)).post(`/offers/${offer.body.id}/respond`, { accept: true, vehicleId: vehicle.id, driverId: driver.id }).expect(201);

    const res = await A.post(`/offers/${offer.body.id}/confirm`);
    expect(res.body.code).toBe('COMPLIANCE_BLOCKED');
    expect((await ctx.prisma.offer.findUniqueOrThrow({ where: { id: offer.body.id } })).status).toBe('ACCEPTED');
    expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('OPEN');
    expect(await ctx.prisma.trip.count({ where: { orderId: order.id } })).toBe(0);
  });

  it('protects bank and identity details', async () => {
    const A = ctx.api(admin.token);
    const created = await A.post('/parties', { kind: 'PERSON', roles: ['OWNER', 'DRIVER'], name: 'Bank Test', phone: phone(), bankAccount: '123456789012', bankIfsc: 'HDFC0001234', aadhaarLast4: '4321' }).expect(201);
    expect(created.body.bankAccountLast4).toBe('9012');
    expect(JSON.stringify(created.body)).not.toContain('123456789012');
    expect(created.body.bankAccountEnc).toBeUndefined();

    const row = await ctx.prisma.party.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(row.bankAccountEnc).toBeTruthy();
    expect(row.bankAccountEnc).not.toContain('123456789012');

    const list = await A.get('/parties?q=Bank%20Test').expect(200);
    expect(JSON.stringify(list.body)).not.toContain('bankAccountEnc');
    expect(JSON.stringify((await A.get(`/parties/${created.body.id}`)).body)).not.toContain('bankAccountEnc');

    // A full Aadhaar number is refused everywhere.
    await A.post('/parties', { kind: 'PERSON', roles: ['DRIVER'], name: 'A B', phone: phone(), aadhaarLast4: '123412341234' }).expect(400);
    await A.post('/documents', { partyId: created.body.id, type: 'AADHAAR', number: '123412341234' }).expect(400);

    const audit = await A.get('/audit-logs?pageSize=200').expect(200);
    const entry = audit.body.items.find((e: { data: { name?: string } }) => e.data?.name === 'Bank Test');
    expect(entry.data.bankAccount).toBe('[redacted]');
    expect(entry.actorId).toBe(admin.id);
    // The log names who it was, not only their id.
    expect(typeof entry.actorName).toBe('string');
    expect(entry.actorName.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit.body)).not.toContain('123456789012');
  });

  it('refuses duplicate phones and registration numbers', async () => {
    const A = ctx.api(admin.token);
    const p = phone();
    await A.post('/parties', { kind: 'PERSON', roles: ['DRIVER'], name: 'First', phone: p }).expect(201);
    expect((await A.post('/parties', { kind: 'PERSON', roles: ['DRIVER'], name: 'Second', phone: p })).status).toBe(409);
    await A.post('/parties', { kind: 'PERSON', roles: ['DRIVER'], name: 'No Phone' }).expect(400);

    const owner = await world.ownerDriver();
    await A.post('/vehicles', { regNo: 'KA 01 AB 1234', ownerId: owner.id, vehicleType: 'TRUCK_22FT', gvwKg: 16000 }).expect(201);
    expect((await A.post('/vehicles', { regNo: 'ka01ab1234', ownerId: owner.id, vehicleType: 'TRUCK_22FT', gvwKg: 16000 })).status).toBe(409);
    await A.post('/vehicles', { regNo: 'NOT A PLATE', ownerId: owner.id, vehicleType: 'TRUCK_22FT', gvwKg: 16000 }).expect(400);
    await A.post('/vehicles', { regNo: 'KA01AB9999', ownerId: owner.id, vehicleType: 'SPACESHIP', gvwKg: 16000 }).expect(422);
  });

  it('a suspended supplier is logged out and cannot log back in', async () => {
    const A = ctx.api(admin.token);
    const owner = await world.ownerDriver();
    const req = await ctx.api().post('/auth/otp/request', { phone: owner.phone });
    const login = await ctx.api().post('/auth/otp/verify', { phone: owner.phone, code: req.body.devCode }).expect(200);
    await A.post(`/parties/${owner.id}/deactivations`, { ground: 'HARM_TO_PEOPLE', reasons: 'Assaulted a loader at the pickup on 3 Dec; seen on the site camera.' }).expect(201);
    await ctx.api().post('/auth/refresh', { refreshToken: login.body.refreshToken }).expect(401);
    expect((await ctx.api().post('/auth/otp/request', { phone: owner.phone })).body.devCode).toBeUndefined();
  });

  it('accepts only real images and PDFs, and only lets the right people download them', async () => {
    const w = await world.assigned();
    const D = ctx.api(await ctx.tokenForParty(w.owner.id));
    const other = await world.ownerDriver();
    const O = ctx.api(await ctx.tokenForParty(other.id));

    const fake = await D.upload(`/files?tripId=${w.trip.id}`, Buffer.from('<script>alert(1)</script>'), 'photo.png');
    expect(fake.status).toBe(415);
    const pdf = await D.upload(`/files?tripId=${w.trip.id}`, Buffer.from('%PDF-1.7 fake body'), '../../etc/passwd.pdf');
    expect(pdf.status).toBe(201);
    expect(pdf.body.originalName).toBe('passwd.pdf');
    expect(pdf.body.path).toBeUndefined();
    await O.upload(`/files?tripId=${w.trip.id}`, Buffer.from('%PDF-1.7 x'), 'a.pdf').expect(403);
    await ctx.api().upload('/files', Buffer.from('%PDF-1.7 x'), 'a.pdf').expect(401);

    const got = await D.get(`/files/${pdf.body.id}`).expect(200);
    expect(got.headers['content-type']).toContain('application/pdf');
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    await O.get(`/files/${pdf.body.id}`).expect(403);
    await ctx.api(admin.token).get(`/files/${pdf.body.id}`).expect(200);
  });

  it('handles consent, data export and erasure requests', async () => {
    const A = ctx.api(admin.token);
    const busy = await world.assigned();
    expect((await A.post(`/parties/${busy.owner.id}/anonymise`)).body.code).toBe('HAS_OPEN_TRIPS');

    const owner = await world.ownerDriver({ aadhaarLast4: '9876' });
    const consent = await A.post(`/parties/${owner.id}/consents`, { purpose: 'TRIP_TRACKING', textVersion: 'v1', language: 'hi' }).expect(201);
    await A.post(`/parties/${owner.id}/consents`, { purpose: 'SELL_MY_DATA', textVersion: 'v1', language: 'hi' }).expect(400);
    await A.post(`/parties/${owner.id}/consents/${consent.body.id}/withdraw`).expect(201);

    const exported = await A.get(`/parties/${owner.id}/export`).expect(200);
    expect(exported.body.party.consents[0].withdrawnAt).toBeTruthy();
    expect(exported.body.party.documents.length).toBeGreaterThan(0);

    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).post(`/parties/${owner.id}/anonymise`).expect(403);
    const erased = await A.post(`/parties/${owner.id}/anonymise`).expect(201);
    expect(erased.body).toMatchObject({ name: 'Erased', phone: null, aadhaarLast4: null, status: 'SUSPENDED' });
    expect(await ctx.prisma.user.count({ where: { partyId: owner.id, active: true } })).toBe(0);
    expect((await ctx.api().post('/auth/otp/request', { phone: owner.phone })).body.devCode).toBeUndefined();
  });
});
