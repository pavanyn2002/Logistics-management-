import { Ctx, World, inDays, start } from './helpers';

describe('compliance gate', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
  });
  afterAll(() => ctx.close());

  const setup = async (vehicleOpts: Parameters<World['vehicle']>[1] = {}, orderOver: object = {}) => {
    const customer = await world.customer();
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id, vehicleOpts);
    const order = await world.order(customer.id, orderOver);
    return { owner, vehicle, order, body: { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 40_000_00 } };
  };

  it('blocks dispatch when fitness expires during the trip, and says why', async () => {
    const ops = await ctx.staff('OPS');
    const s = await setup({ docOver: { FITNESS: { expiresOn: inDays(2) } } }); // reporting in 1 day, 840 km trip
    const res = await ctx.api(ops.token).post(`/orders/${s.order.id}/assign`, s.body);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('COMPLIANCE_BLOCKED');
    expect(res.body.details.map((d: { ruleCode: string }) => d.ruleCode)).toEqual(['FITNESS']);
    expect(await ctx.prisma.trip.count({ where: { orderId: s.order.id } })).toBe(0);

    const eligible = await ctx.api(ops.token).get(`/orders/${s.order.id}/eligible-vehicles`);
    expect(eligible.body[0].dispatchable).toBe(false);
    expect(eligible.body[0].issues[0].ruleCode).toBe('FITNESS');
  });

  it('only a compliance officer or admin can override, with a reason, and it is recorded', async () => {
    const ops = await ctx.staff('OPS');
    const compliance = await ctx.staff('COMPLIANCE', 'Asha Compliance');
    const s = await setup({ skipDocs: ['PUC'] });

    const byOps = await ctx.api(ops.token).post(`/orders/${s.order.id}/assign`, { ...s.body, overrideReason: 'Customer is waiting, PUC renewal booked' });
    expect(byOps.status).toBe(403);
    await ctx.api(compliance.token).post(`/orders/${s.order.id}/assign`, { ...s.body, overrideReason: 'short' }).expect(400);

    const ok = await ctx.api(compliance.token).post(`/orders/${s.order.id}/assign`, { ...s.body, overrideReason: 'PUC renewed today, receipt seen, upload pending' });
    expect(ok.status).toBe(201);
    expect(ok.body.compliance).toMatchObject({ passes: false, overridden: true });
    expect(ok.body.trip.complianceOverride).toMatchObject({ byName: 'Asha Compliance', failedRules: ['PUC'] });

    const overrides = await ctx.api(compliance.token).get('/compliance/overrides').expect(200);
    expect(overrides.body.map((o: { id: string }) => o.id)).toContain(ok.body.trip.id);
    const checks = await ctx.api(compliance.token).get(`/compliance/checks?tripId=${ok.body.trip.id}`).expect(200);
    expect(checks.body.find((c: { ruleCode: string }) => c.ruleCode === 'PUC').passed).toBe(false);
  });

  it('blocks an unverified or rejected document until someone verifies it', async () => {
    const s = await setup({ skipDocs: ['INSURANCE'] });
    const A = ctx.api(admin.token);
    const doc = await world.doc({ vehicleId: s.vehicle.id, type: 'INSURANCE', number: 'POL1', expiresOn: inDays(100) }, false);
    expect((await A.post(`/orders/${s.order.id}/assign`, s.body)).body.details[0].message).toContain('not verified');
    await A.post(`/documents/${doc.id}/verify`, { approve: false }).expect(400);
    await A.post(`/documents/${doc.id}/verify`, { approve: false, reason: 'Policy number mismatch' }).expect(201);
    expect((await A.post(`/orders/${s.order.id}/assign`, s.body)).body.details[0].message).toContain('missing');
    await A.post(`/documents/${doc.id}/verify`, { approve: true }).expect(201);
    await A.post(`/orders/${s.order.id}/assign`, s.body).expect(201);
  });

  it('blocks a light-vehicle licence on a heavy truck and an unendorsed driver on hazardous cargo', async () => {
    const A = ctx.api(admin.token);
    const customer = await world.customer();
    const owner = await world.ownerDriver();
    await ctx.prisma.document.deleteMany({ where: { partyId: owner.id } });
    await world.licence(owner.id, { meta: { classes: ['LMV'] } });
    const vehicle = await world.vehicle(owner.id);
    const order = await world.order(customer.id, { isHazmat: true });
    const res = await A.post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 40_000_00 });
    expect(res.body.details.map((d: { ruleCode: string }) => d.ruleCode).sort()).toEqual(['DL_CLASS', 'HAZMAT']);
  });

  it('blocks a state permit that does not cover the destination', async () => {
    const s = await setup({ docOver: { PERMIT: { meta: { states: ['27'] } } } });
    const res = await ctx.api(admin.token).post(`/orders/${s.order.id}/assign`, s.body);
    expect(res.body.details.map((d: { ruleCode: string }) => d.ruleCode)).toEqual(['PERMIT_STATES']);
  });

  it('refuses a suspended vehicle, a wrong vehicle type, and a load heavier than the type carries', async () => {
    const A = ctx.api(admin.token);
    const s = await setup();
    await A.post(`/vehicles/${s.vehicle.id}/status`, { status: 'SUSPENDED' }).expect(201);
    expect((await A.post(`/orders/${s.order.id}/assign`, s.body)).body.details.map((d: { ruleCode: string }) => d.ruleCode)).toEqual(['ACTIVE']);
    const stillListed = (await A.get(`/orders/${s.order.id}/eligible-vehicles`)).body.map((e: { vehicle: { id: string } }) => e.vehicle.id);
    expect(stillListed).not.toContain(s.vehicle.id);

    const other = await setup({ over: { vehicleType: 'LCV_14FT', gvwKg: 7000 } });
    expect((await A.post(`/orders/${other.order.id}/assign`, other.body)).body.code).toBe('WRONG_VEHICLE_TYPE');

    const customer = await world.customer();
    const tooHeavy = await A.post('/orders', {
      customerId: customer.id, pickupName: 'Plant', pickupAddress: 'Addr 1', pickupCity: 'Pune', pickupState: '27', dropName: 'Depot', dropAddress: 'Addr 2', dropCity: 'Nashik', dropState: '27',
      material: 'Steel', weightKg: 10001, vehicleType: 'TRUCK_22FT', reportingAt: inDays(1), pricePaise: 10_000_00,
    });
    expect(tooHeavy.body.code).toBe('OVER_CAPACITY');
  });

  it('a compliance officer can relax a rule to a warning without a code release, but operations cannot', async () => {
    const ops = await ctx.staff('OPS');
    const compliance = await ctx.staff('COMPLIANCE');
    await ctx.api(ops.token).patch('/compliance/rules/FASTAG', { severity: 'WARN' }).expect(403);
    const s = await setup({ over: { fastagActive: false } });
    expect((await ctx.api(ops.token).post(`/orders/${s.order.id}/assign`, s.body)).status).toBe(422);
    await ctx.api(compliance.token).patch('/compliance/rules/FASTAG', { severity: 'WARN' }).expect(200);
    const ok = await ctx.api(ops.token).post(`/orders/${s.order.id}/assign`, s.body);
    expect(ok.status).toBe(201);
    expect(ok.body.compliance.results.find((r: { ruleCode: string }) => r.ruleCode === 'FASTAG')).toMatchObject({ passed: false, severity: 'WARN' });
    await ctx.api(compliance.token).patch('/compliance/rules/FASTAG', { severity: 'BLOCK' }).expect(200);
  });

  it('no e-way bill is demanded at or below the threshold; an expired one blocks loading', async () => {
    const A = ctx.api(admin.token);
    const low = await world.assigned({ order: { declaredValueRupees: 50_000 } });
    await A.post(`/trips/${low.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    await A.post(`/trips/${low.trip.id}/transition`, { to: 'LOADED' }).expect(201);

    const high = await world.assigned({ order: { declaredValueRupees: 50_001 } });
    await A.post(`/trips/${high.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    await A.post(`/trips/${high.trip.id}/eway-bill`, { number: '331001234567' }).expect(201);
    await ctx.prisma.trip.update({ where: { id: high.trip.id }, data: { ewayValidUntil: new Date(Date.now() - 1000) } });
    expect((await A.post(`/trips/${high.trip.id}/transition`, { to: 'LOADED' })).body.code).toBe('EWAY_EXPIRED');
  });

  it('raises expiry and delay alerts once, not on every scan', async () => {
    const A = ctx.api(admin.token);
    await ctx.prisma.alert.deleteMany();
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id, { docOver: { PUC: { expiresOn: inDays(5) } } });
    const first = await A.post('/alerts/scan').expect(201);
    expect(first.body.raised).toBeGreaterThanOrEqual(1);
    const second = await A.post('/alerts/scan').expect(201);
    expect(second.body.raised).toBe(0);

    const alerts = await A.get('/alerts?status=OPEN').expect(200);
    const puc = alerts.body.items.find((a: { subjectId: string; type: string }) => a.subjectId === vehicle.id && a.type === 'DOCUMENT_EXPIRY');
    expect(puc.message).toMatch(/PUC of vehicle .* expires in 5 day/);
    expect(puc.severity).toBe('HIGH');
    await A.post(`/alerts/${puc.id}/ack`).expect(201);
    expect((await A.get('/alerts?status=OPEN')).body.items.find((a: { id: string }) => a.id === puc.id)).toBeUndefined();

    const w = await world.assigned();
    await ctx.prisma.trip.update({ where: { id: w.trip.id }, data: { plannedEndAt: new Date(Date.now() - 1000) } });
    await A.post('/alerts/scan').expect(201);
    const late = (await A.get('/alerts?status=OPEN')).body.items.filter((a: { subjectId: string }) => a.subjectId === w.trip.id);
    expect(late.map((a: { type: string }) => a.type)).toEqual(['DELIVERY_LATE']);

    const dash = await A.get('/reports/dashboard').expect(200);
    expect(dash.body.openAlerts).toBeGreaterThanOrEqual(1);
    expect(dash.body.tripsByStatus.ASSIGNED).toBeGreaterThanOrEqual(1);
  });
});
