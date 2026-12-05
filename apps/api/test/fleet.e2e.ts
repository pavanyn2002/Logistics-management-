import { localDate } from '../src/domain/slots';
import { Ctx, World, inDays, phone, start, uniq } from './helpers';

/** The own fleet: employment, shifts at hubs, routes inside shifts, own goods without a transport invoice, route costs (PRD FLT-1 to FLT-3; task L32). */
describe('the own fleet', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let south: { id: string };
  let merchant: { id: string };
  let hub: { id: string; code: string };

  const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
    type: 'Polygon',
    coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
  });
  const JAYANAGAR = { lat: 12.93, lng: 77.58 };
  const BTM = { lat: 12.91, lng: 77.61 };
  const near = (p: { lat: number; lng: number }) => ({ lat: p.lat + 0.001, lng: p.lng });
  const fix = (p: { lat: number; lng: number }) => ({ ...p, positionAt: new Date(Date.now() - 5000).toISOString() });
  const day = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const A = () => ctx.api(admin.token);

  async function newHub(ownerId: string) {
    return (await A().post('/hubs', {
      ownerId, code: `H${uniq()}`, name: 'Jayanagar store', addressLine: '9th Main, Jayanagar', pincode: '560011', ...JAYANAGAR,
      openingHours: {}, contactPhone: phone(), zoneIds: [south.id],
    }).expect(201)).body as { id: string; code: string };
  }

  async function hubOrder(over: object = {}, at = hub) {
    return (await A().post('/orders', {
      customerId: merchant.id, hubCode: at.code, serviceType: 'CITY_SCHEDULED',
      dropName: 'Customer', dropAddress: '2nd Stage, BTM', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076', dropLat: BTM.lat, dropLng: BTM.lng,
      consigneePhone: phone(), material: 'Groceries', weightKg: 40, packages: 2, vehicleType: 'TRUCK_22FT', reportingAt: inDays(1), pricePaise: 900_00, ...over,
    }).expect(201)).body as { id: string; orderNo: string };
  }

  async function routeWith(orders: { id: string }[], date = day(2), from = '09:00', to = '17:00') {
    const r = (await A().post('/routes', { hubId: hub.id, date, from, to }).expect(201)).body as { id: string };
    await A().post(`/routes/${r.id}/orders`, { orderIds: orders.map((o) => o.id) }).expect(200);
    return r;
  }

  /** An owner-driver made an employed driver (of the client, or of a merchant), with their own vehicle. */
  async function employed(employerId?: string) {
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id);
    await A().put(`/parties/${owner.id}/employment`, { employment: 'EMPLOYED', ...(employerId ? { employerId } : {}) }).expect(200);
    return { owner, vehicle, api: ctx.api(await ctx.tokenForParty(owner.id)) };
  }
  const addShift = (driverId: string, date: string, start = '08:00', end = '18:00') => A().post('/shifts', { driverId, hubId: hub.id, from: date, to: date, start, end });

  /** An intercity order of this customer, assigned to a gig owner-driver and delivered to POD verified. */
  async function deliveredFor(customerId: string) {
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id);
    const order = await world.order(customerId);
    const { trip } = (await A().post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1_000_00 }).expect(201)).body as { trip: { id: string } };
    const driver = ctx.api(await ctx.tokenForParty(owner.id));
    for (const to of ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED']) await driver.post(`/trips/${trip.id}/transition`, { to }).expect(201);
    const otp = (await driver.post(`/trips/${trip.id}/pod/otp`).expect(201)).body;
    await driver.post(`/trips/${trip.id}/pod`, { receiverName: 'Ramesh', otp: otp.devCode }).expect(201);
    await A().post(`/trips/${trip.id}/pod/verify`, { approve: true }).expect(201);
    return trip;
  }

  interface Trip { id: string; tripNo: string; hirePricePaise: number; ownFleet: boolean; status: string }
  const tripsOf = async (routeId: string) => (await ctx.prisma.trip.findMany({ where: { routeId }, orderBy: { createdAt: 'asc' } })) as Trip[];

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityScheduled: true } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    south = (await A().post(`/cities/${blr.id}/zones`, { name: 'South', geometry: box(77.5, 12.85, 77.7, 12.99), pincodes: ['560011', '560076', '560034'] }).expect(201)).body;
    merchant = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZM' });
    hub = await newHub(merchant.id);
  });
  afterAll(() => ctx.close());

  it("sets a driver's employment: by staff who manage drivers, on drivers only, a merchant's driver at its own hubs", async () => {
    const d = await world.ownerDriver();
    const finance = await ctx.staff('FINANCE');
    const ops = await ctx.staff('OPS');
    await ctx.api(finance.token).put(`/parties/${d.id}/employment`, { employment: 'EMPLOYED' }).expect(403);
    await ctx.api(await ctx.tokenForParty(d.id)).put(`/parties/${d.id}/employment`, { employment: 'EMPLOYED' }).expect(403);
    expect((await A().put(`/parties/${merchant.id}/employment`, { employment: 'EMPLOYED' }).expect(422)).body.code).toBe('NOT_A_DRIVER');
    await A().put(`/parties/${d.id}/employment`, { employment: 'GIG', employerId: merchant.id }).expect(400);
    await A().put(`/parties/${d.id}/employment`, { employment: 'SALARIED' }).expect(400);
    const agency = await world.agency();
    expect((await A().put(`/parties/${d.id}/employment`, { employment: 'EMPLOYED', employerId: agency.id }).expect(422)).body.code).toBe('BAD_EMPLOYER');
    const other = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZN' });
    const otherHub = await newHub(other.id);
    expect((await A().put(`/parties/${d.id}/employment`, { employment: 'EMPLOYED', employerId: merchant.id, homeHubId: otherHub.id }).expect(422)).body.code).toBe('NOT_THEIR_HUB');
    const set = (await ctx.api(ops.token).put(`/parties/${d.id}/employment`, { employment: 'EMPLOYED', employerId: merchant.id, homeHubId: hub.id }).expect(200)).body;
    expect(set).toMatchObject({ employment: 'EMPLOYED', employerId: merchant.id, homeHubId: hub.id });

    // Made a gig driver again, the shifts still to come are cancelled.
    await addShift(d.id, day(3)).expect(201);
    await A().put(`/parties/${d.id}/employment`, { employment: 'GIG' }).expect(200);
    expect(await ctx.prisma.driverShift.count({ where: { driverId: d.id, cancelledAt: null } })).toBe(0);
    // An employed driver's status is set directly, without the gig-worker deactivation notice.
    const e = await employed();
    await A().post(`/parties/${e.owner.id}/status`, { status: 'SUSPENDED' }).expect(201);
    expect((await A().post(`/parties/${d.id}/status`, { status: 'SUSPENDED' }).expect(422)).body.code).toBe('DEACTIVATION_NEEDED');
    // Suspended, their employment stays as it is until reinstated: the gig-worker notice cannot be skipped by a flip.
    expect((await A().put(`/parties/${e.owner.id}/employment`, { employment: 'GIG' }).expect(409)).body.code).toBe('DRIVER_SUSPENDED');
    // An agency's driver is the agency's to pay.
    const agencyDriver = await world.agencyDriver(agency.id);
    expect((await A().put(`/parties/${agencyDriver.id}/employment`, { employment: 'EMPLOYED' }).expect(422)).body.code).toBe('AGENCY_DRIVER');
    // A merchant's driver moved to another merchant loses their shifts at the first merchant's hubs.
    const m = await employed(merchant.id);
    await addShift(m.owner.id, day(9)).expect(201);
    await A().post('/shifts', { driverId: m.owner.id, hubId: otherHub.id, from: day(9), to: day(9), start: '08:00', end: '18:00' }).expect(422);
    await A().put(`/parties/${m.owner.id}/employment`, { employment: 'EMPLOYED', employerId: other.id }).expect(200);
    expect(await ctx.prisma.driverShift.count({ where: { driverId: m.owner.id, cancelledAt: null } })).toBe(0);
  });

  it('adds shifts for employed drivers only, never overlapping and no longer than the longest shift, and cancels them unless in use', async () => {
    const gig = await world.ownerDriver();
    expect((await addShift(gig.id, day(2)).expect(422)).body.code).toBe('NOT_EMPLOYED');
    const e = await employed();
    expect((await addShift(e.owner.id, day(2), '07:00', '19:00').expect(400)).body.message).toMatch(/at most 10 hours/);
    expect((await addShift(e.owner.id, day(-1)).expect(400)).body.message).toMatch(/today or later/);
    await A().post('/shifts', { driverId: e.owner.id, hubId: hub.id, from: day(2), to: day(200), start: '08:00', end: '16:00' }).expect(400);
    expect((await A().post('/shifts', { driverId: e.owner.id, hubId: hub.id, from: day(2), to: day(4), start: '08:00', end: '16:00' }).expect(201)).body).toEqual({ added: 3 });
    expect((await addShift(e.owner.id, day(3), '15:00', '20:00').expect(409)).body).toMatchObject({ code: 'SHIFT_OVERLAP', details: { date: day(3) } });
    await addShift(e.owner.id, day(3), '16:00', '20:00').expect(201);
    // Asked twice at once, the shift is added once.
    const twice = await Promise.all([addShift(e.owner.id, day(5)), addShift(e.owner.id, day(5))]);
    expect(twice.map((r) => r.status).sort()).toEqual([201, 409]);

    const list = (await A().get(`/shifts?driverId=${e.owner.id}&from=${day(2)}&to=${day(5)}`).expect(200)).body.items as { id: string; startsAt: string; hub: { id: string } }[];
    expect(list).toHaveLength(5);
    expect(list.every((s) => s.hub.id === hub.id)).toBe(true);
    expect((await e.api.get('/me/shifts').expect(200)).body.items).toHaveLength(5);
    await e.api.get(`/shifts?from=${day(2)}&to=${day(5)}`).expect(403);
    await A().get(`/shifts?from=${day(2)}&to=${day(200)}`).expect(400);

    await A().post(`/shifts/${list[0].id}/cancel`).expect(201);
    expect((await A().post(`/shifts/${list[0].id}/cancel`).expect(409)).body.code).toBe('SHIFT_CANCELLED');
    await e.api.post(`/shifts/${list[1].id}/cancel`).expect(403);
  });

  it('gives a route to an employed driver only inside a shift at its hub, with no hire, and lists them first', async () => {
    const o = await hubOrder();
    const r = await routeWith([o]);
    const e = await employed();
    const assign = (body: object) => A().post(`/routes/${r.id}/assign`, { vehicleId: e.vehicle.id, driverId: e.owner.id, ...body });
    expect((await assign({}).expect(422)).body.code).toBe('NOT_ON_SHIFT');
    // A shift at another hub, or one ending before the route does, is not enough.
    const elsewhere = await newHub(merchant.id);
    await A().post('/shifts', { driverId: e.owner.id, hubId: elsewhere.id, from: day(2), to: day(2), start: '08:00', end: '18:00' }).expect(201);
    expect((await assign({}).expect(422)).body.code).toBe('NOT_ON_SHIFT');
    await A().post('/shifts', { driverId: e.owner.id, hubId: hub.id, from: day(3), to: day(3), start: '08:00', end: '18:00' }).expect(201);
    expect((await assign({}).expect(422)).body.code).toBe('NOT_ON_SHIFT');
    await A().post(`/shifts/${(await ctx.prisma.driverShift.findFirstOrThrow({ where: { driverId: e.owner.id, hubId: elsewhere.id } })).id}/cancel`).expect(201);
    await addShift(e.owner.id, day(2), '08:00', '16:30').expect(201);
    expect((await assign({}).expect(422)).body.code).toBe('NOT_ON_SHIFT');
    await addShift(e.owner.id, day(2), '16:30', '18:00').expect(201);
    // Two shifts back to back do not make one: the route must sit inside one shift.
    expect((await assign({}).expect(422)).body.code).toBe('NOT_ON_SHIFT');
    const shift = await ctx.prisma.driverShift.findFirstOrThrow({ where: { driverId: e.owner.id, hubId: hub.id, startsAt: new Date(`${day(2)}T08:00:00+05:30`) } });
    await A().post(`/shifts/${shift.id}/cancel`).expect(201);
    await addShift(e.owner.id, day(2), '08:00', '16:31').expect(409);
    const later = await ctx.prisma.driverShift.findFirstOrThrow({ where: { driverId: e.owner.id, hubId: hub.id, startsAt: new Date(`${day(2)}T16:30:00+05:30`) } });
    await A().post(`/shifts/${later.id}/cancel`).expect(201);
    await addShift(e.owner.id, day(2), '08:00', '18:00').expect(201);

    // Listed on shift, ahead of a gig driver; a merchant's own driver of another merchant is not listed at all.
    const vehicles = (await A().get(`/routes/${r.id}/vehicles`).expect(200)).body.items as { vehicle: { id: string }; drivers: { id: string; employment: string; onShift: boolean | null }[] }[];
    expect(vehicles.find((v) => v.vehicle.id === e.vehicle.id)?.drivers).toEqual([expect.objectContaining({ id: e.owner.id, employment: 'EMPLOYED', onShift: true })]);
    const other = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZP' });
    const theirs = await employed(other.id);
    const again = (await A().get(`/routes/${r.id}/vehicles`).expect(200)).body.items as typeof vehicles;
    expect(again.find((v) => v.vehicle.id === theirs.vehicle.id)?.drivers).toEqual([]);

    expect((await assign({ hirePricePaise: 500_00 }).expect(422)).body.code).toBe('OWN_FLEET_NO_HIRE');
    await assign({}).expect(200);
    expect(await tripsOf(r.id)).toEqual([expect.objectContaining({ ownFleet: true, hirePricePaise: 0 })]);
    // The shift holds the route now.
    const held = await ctx.prisma.driverShift.findFirstOrThrow({ where: { driverId: e.owner.id, hubId: hub.id, cancelledAt: null, startsAt: new Date(`${day(2)}T08:00:00+05:30`) } });
    expect((await A().post(`/shifts/${held.id}/cancel`).expect(409)).body.code).toBe('SHIFT_IN_USE');
    // With a trip as an employed driver, their employment is not changed under it.
    expect((await A().put(`/parties/${e.owner.id}/employment`, { employment: 'GIG' }).expect(409)).body.code).toBe('HAS_LIVE_TRIPS');
    await A().put(`/parties/${e.owner.id}/employment`, { employment: 'EMPLOYED' }).expect(200);
  });

  it("lets a merchant's own driver carry only that merchant's orders", async () => {
    const other = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZQ' });
    const theirs = await employed(other.id);
    const otherHub = await newHub(other.id);
    await A().post('/shifts', { driverId: theirs.owner.id, hubId: otherHub.id, from: day(2), to: day(2), start: '08:00', end: '18:00' }).expect(201);
    // At our merchant's hub they have no shift and could have none.
    expect((await A().post('/shifts', { driverId: theirs.owner.id, hubId: hub.id, from: day(4), to: day(4), start: '08:00', end: '18:00' }).expect(422)).body.code).toBe('NOT_THEIR_HUB');
    const o = await hubOrder();
    const single = await A().post(`/orders/${o.id}/assign`, { vehicleId: theirs.vehicle.id, driverId: theirs.owner.id });
    expect(single.status).toBe(422);
    expect(single.body.code).toBe('NOT_EMPLOYER_ORDER');
  });

  it('runs an own-fleet trip without a gig transaction, and bills the merchant unless its goods are the store\'s own', async () => {
    const o = await hubOrder();
    const r = await routeWith([o]);
    const e = await employed();
    await addShift(e.owner.id, day(2)).expect(201);
    await A().post(`/routes/${r.id}/assign`, { vehicleId: e.vehicle.id, driverId: e.owner.id }).expect(200);
    const [trip] = await tripsOf(r.id);
    for (const [to, at] of [['AT_PICKUP', near(JAYANAGAR)], ['LOADED'], ['IN_TRANSIT'], ['AT_DROP', near(BTM)], ['UNLOADED']] as const) {
      await e.api.post(`/trips/${trip.id}/transition`, { to, ...(at ? fix(at) : {}) }).expect(201);
    }
    const otp = (await e.api.post(`/trips/${trip.id}/pod/otp`).expect(201)).body;
    await e.api.post(`/trips/${trip.id}/pod`, { receiverName: 'Ravi', otp: otp.devCode }).expect(201);
    await A().post(`/trips/${trip.id}/pod/verify`, { approve: true }).expect(201);
    // The client's own driver delivering for a merchant: billed as before.
    await A().post(`/trips/${trip.id}/invoice`).expect(201);
    const s = (await A().post(`/trips/${trip.id}/settlement`).expect(201)).body;
    expect(s).toMatchObject({ grossPaise: 0 });
    const finance = await ctx.staff('FINANCE');
    await ctx.api(finance.token).post(`/settlements/${s.id}/approve`).expect(201);
    await ctx.api(finance.token).post(`/settlements/${s.id}/pay`, { reference: 'wage-paid-by-payroll' }).expect(201);
    const from = new Date(Date.now() - 3600_000).toISOString();
    const to = new Date(Date.now() + 3600_000).toISOString();
    const report = (await A().get(`/gig/transactions?from=${from}&to=${to}`).expect(200)).body as { items: { tripNo: string }[] };
    expect(report.items.map((i) => i.tripNo)).not.toContain(trip.tripNo);

    // The client's own store: no transport invoice, and the trip closes once settled.
    const store = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZR' });
    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).put(`/parties/${store.id}/own-store`, { ownStore: true }).expect(403);
    expect((await A().put(`/parties/${e.owner.id}/own-store`, { ownStore: true }).expect(422)).body.code).toBe('NOT_A_CUSTOMER');
    const store27 = await world.customer();
    // An order taken before the customer is marked the client's own store is billed as it was taken (review of L32).
    const before = await world.order(store27.id);
    await A().put(`/parties/${store27.id}/own-store`, { ownStore: true }).expect(200);
    expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: before.id } })).ownGoods).toBe(false);
    const trip2 = await deliveredFor(store27.id);
    expect((await ctx.prisma.order.findFirstOrThrow({ where: { trips: { some: { id: trip2.id } } } })).ownGoods).toBe(true);
    expect((await A().post(`/trips/${trip2.id}/invoice`).expect(409)).body.code).toBe('NO_TRANSPORT_INVOICE');
    // Unmarking the store later does not make the order's goods billable after the fact.
    await A().put(`/parties/${store27.id}/own-store`, { ownStore: false }).expect(200);
    expect((await A().post(`/trips/${trip2.id}/invoice`).expect(409)).body.code).toBe('NO_TRANSPORT_INVOICE');
    const s2 = (await A().post(`/trips/${trip2.id}/settlement`).expect(201)).body;
    await ctx.api(finance.token).post(`/settlements/${s2.id}/approve`).expect(201);
    await ctx.api(finance.token).post(`/settlements/${s2.id}/pay`, { reference: 'UTR123' }).expect(201);
    expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: trip2.id } })).status).toBe('CLOSED');
    expect((await ctx.api(finance.token).get('/ledger/trial-balance').expect(200)).body.balanced).toBe(true);
  });

  it('records what a route cost, shares it over its orders, and reports it per merchant', async () => {
    const [o1, o2] = [await hubOrder(), await hubOrder()];
    const r = await routeWith([o1, o2], day(6));
    // Nothing is spent on a route not yet given to a vehicle.
    expect((await A().post(`/routes/${r.id}/costs`, { kind: 'FUEL', amountPaise: 300_00 }).expect(409)).body.code).toBe('ROUTE_NOT_RUN');
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id);
    await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1001_00 }).expect(200);
    const finance = await ctx.staff('FINANCE');
    const F = ctx.api(finance.token);
    await ctx.api(await ctx.tokenForParty(owner.id)).post(`/routes/${r.id}/costs`, { kind: 'FUEL', amountPaise: 300_00 }).expect(403);
    await F.post(`/routes/${r.id}/costs`, { kind: 'FUEL', amountPaise: 300_00 }).expect(201);
    await F.post(`/routes/${r.id}/costs`, { kind: 'PETROL', amountPaise: 300_00 }).expect(400);
    await F.post(`/routes/${r.id}/costs`, { kind: 'FUEL', amountPaise: -100_00 }).expect(400);
    expect((await F.post(`/routes/${r.id}/costs`, { kind: 'TOLL', amountPaise: -100_00, note: 'Entered on the wrong route' }).expect(422)).body.code).toBe('COST_BELOW_ZERO');
    await F.post(`/routes/${r.id}/costs`, { kind: 'FUEL', amountPaise: -100_00, note: 'Receipt was for ₹200' }).expect(201);

    const cost = (await F.get(`/routes/${r.id}/costs`).expect(200)).body;
    expect(cost).toMatchObject({ entriesPaise: 200_00, hirePaise: 1001_00, totalPaise: 1201_00 });
    expect(cost.entries).toHaveLength(2);
    expect(cost.perOrder.map((x: { costPaise: number }) => x.costPaise)).toEqual([600_50, 600_50]);
    await ctx.api(await ctx.tokenForParty(owner.id)).get(`/routes/${r.id}/costs`).expect(403);

    const report = (await F.get(`/reports/delivery-cost?from=${day(6)}&to=${day(6)}&hubId=${hub.id}`).expect(200)).body;
    expect(report.totalPaise).toBe(1201_00);
    expect(report.merchants).toEqual([expect.objectContaining({ customerId: merchant.id, orders: 2, costPaise: 1201_00, perOrderPaise: 600_50 })]);
    expect(report.routes).toEqual([expect.objectContaining({ id: r.id, orders: 2, totalPaise: 1201_00 })]);
    await F.get(`/reports/delivery-cost?from=${day(6)}&to=${day(200)}`).expect(400);

    // A cost on a route whose orders all came off it is reported as not shared out, not lost.
    const o3 = await hubOrder();
    const r2 = await routeWith([o3], day(6), '17:00', '20:00');
    const owner2 = await world.ownerDriver();
    await A().post(`/routes/${r2.id}/assign`, { vehicleId: (await world.vehicle(owner2.id)).id, driverId: owner2.id, hirePricePaise: 200_00 }).expect(200);
    await F.post(`/routes/${r2.id}/costs`, { kind: 'TOLL', amountPaise: 50_00 }).expect(201);
    await A().post(`/routes/${r2.id}/remove-order`, { orderId: o3.id, note: 'Customer called off the order' }).expect(200);
    const after = (await F.get(`/reports/delivery-cost?from=${day(6)}&to=${day(6)}&hubId=${hub.id}`).expect(200)).body;
    expect(after.unallocatedPaise).toBe(50_00);
    expect(after.totalPaise).toBe(1201_00 + 50_00);
  });

  it('tells the planner when a plan needs more routes than drivers on shift', async () => {
    const [o1, o2] = [await hubOrder(), await hubOrder()];
    const e = await employed();
    await addShift(e.owner.id, day(7), '07:00', '17:00').expect(201);
    const plan = (await A().post('/route-planning/plan', { hubId: hub.id, date: day(7), from: '08:00', to: '16:00', orderIds: [o1.id, o2.id], fleet: [{ payloadKg: 50, count: 2 }] }).expect(200)).body;
    expect(plan.routes).toHaveLength(2);
    expect(plan.onShift).toBe(1);
    expect(plan.shiftNote).toMatch(/2 routes, and 1 employed driver has a shift/);
    const enough = (await A().post('/route-planning/plan', { hubId: hub.id, date: day(7), from: '08:00', to: '16:00', orderIds: [o1.id], fleet: [{ payloadKg: 50, count: 2 }] }).expect(200)).body;
    expect(enough).toMatchObject({ onShift: 1, shiftNote: null });
    // A driver already given a route in that time is not counted as free.
    const busy = await routeWith([await hubOrder()], day(7), '09:00', '12:00');
    await A().post(`/routes/${busy.id}/assign`, { vehicleId: e.vehicle.id, driverId: e.owner.id }).expect(200);
    const none = (await A().post('/route-planning/plan', { hubId: hub.id, date: day(7), from: '08:00', to: '16:00', orderIds: [o1.id], fleet: [{ payloadKg: 50, count: 2 }] }).expect(200)).body;
    expect(none.onShift).toBe(0);
  });
});
