import { Ctx, World, inDays, start } from './helpers';

describe('order to cash', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let finance: { id: string; token: string };
  let world: World;

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    finance = await ctx.staff('FINANCE');
    world = new World(ctx, admin.token);
  });
  afterAll(() => ctx.close());

  it('runs a trip from order to closed books', async () => {
    const A = ctx.api(admin.token);
    const customer = await world.customer();
    const owner = await world.ownerDriver({ tdsCategory: 'INDIVIDUAL_HUF' });
    const vehicle = await world.vehicle(owner.id);

    // Price comes from the lane rate card when none is typed in.
    await A.post('/lane-rates', { customerId: customer.id, originCity: 'Pune', destCity: 'Bengaluru', vehicleType: 'TRUCK_22FT', basis: 'PER_TRIP', ratePaise: 60_000_00, validFrom: inDays(-10) }).expect(201);
    const order = await world.order(customer.id, { pricePaise: undefined, declaredValueRupees: 800_000 });
    expect(order.pricePaise).toBe(60_000_00);
    expect(order.orderNo).toMatch(/^ORD\/\d{4}-\d{2}\/000001$/);

    const eligible = await A.get(`/orders/${order.id}/eligible-vehicles`).expect(200);
    expect(eligible.body).toHaveLength(1);
    expect(eligible.body[0].dispatchable).toBe(true);
    expect(eligible.body[0].drivers.map((d: { id: string }) => d.id)).toEqual([owner.id]);

    const assign = await A.post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 48_000_00 }).expect(201);
    const tripId = assign.body.trip.id;
    expect(assign.body.compliance.passes).toBe(true);
    expect(assign.body.trip.ewayRequired).toBe(true);

    // The vehicle is now busy and the order is taken.
    expect((await A.get(`/orders/${order.id}/eligible-vehicles`)).body).toHaveLength(0);
    await A.post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1 }).expect(409);

    const D = ctx.api(await ctx.tokenForParty(owner.id));
    const mine = await D.get('/trips').expect(200);
    expect(mine.body.items).toHaveLength(1);
    expect(mine.body.items[0].customerPricePaise).toBeUndefined();

    await D.post(`/trips/${tripId}/transition`, { to: 'AT_PICKUP', lat: 18.76, lng: 73.86 }).expect(201);
    await A.post(`/trips/${tripId}/advances`, { amountPaise: 20_000_00, mode: 'BANK', reference: 'UTR123' }).expect(201);

    // Goods above the threshold cannot leave without an e-way bill.
    const blocked = await D.post(`/trips/${tripId}/transition`, { to: 'LOADED' });
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe('EWAY_REQUIRED');
    await D.post(`/trips/${tripId}/eway-bill`, { number: '12345' }).expect(400);
    const eway = await D.post(`/trips/${tripId}/eway-bill`, { number: '331001234567' }).expect(201);
    // 840 km at 200 km a day is five days.
    expect(new Date(eway.body.ewayValidUntil).getTime() - Date.now()).toBeGreaterThan(4 * 86_400_000);

    const loaded = await D.post(`/trips/${tripId}/transition`, { to: 'LOADED' }).expect(201);
    expect(loaded.body.lrNumber).toMatch(/^LR\/\d{4}-\d{2}\/000001$/);
    const lr = await D.get(`/trips/${tripId}/lr`).expect(200);
    expect(lr.body.consignee.city).toBe('Bengaluru');
    expect(lr.body.gstNote).toContain('reverse charge');
    expect(lr.body.goods.declaredValueRupees).toBeUndefined();

    await D.post(`/trips/${tripId}/transition`, { to: 'AT_DROP' }).expect(409); // cannot skip in-transit
    await D.post(`/trips/${tripId}/transition`, { to: 'IN_TRANSIT' }).expect(201);

    const t1 = new Date(Date.now() - 50).toISOString();
    const t2 = new Date().toISOString();
    const loc = await D.post(`/trips/${tripId}/locations`, { points: [{ recordedAt: t1, lat: 17.5, lng: 74.5, speedKmph: 52 }, { recordedAt: t2, lat: 17.4, lng: 74.6 }] }).expect(201);
    expect(loc.body.accepted).toBe(2);
    // Re-sending after a dropped connection must not duplicate points.
    expect((await D.post(`/trips/${tripId}/locations`, { points: [{ recordedAt: t2, lat: 17.4, lng: 74.6 }] })).body.accepted).toBe(0);
    await D.post(`/trips/${tripId}/locations`, { points: [{ recordedAt: t2, lat: 91, lng: 74.6 }] }).expect(400);

    const track = await ctx.api().get(`/public/track/${assign.body.trip.trackingToken}`).expect(200);
    expect(track.body.status).toBe('IN_TRANSIT');
    expect(track.body.lastLocation.lat).toBe(17.4);
    expect(JSON.stringify(track.body)).not.toMatch(/Paise|phone|driver/i);

    await D.post(`/trips/${tripId}/transition`, { to: 'AT_DROP' }).expect(201);
    await D.post(`/trips/${tripId}/transition`, { to: 'UNLOADED' }).expect(201);

    // Proof of delivery needs the consignee's code or a photo.
    expect((await D.post(`/trips/${tripId}/pod`, { receiverName: 'Ramesh' })).body.code).toBe('POD_PROOF_REQUIRED');
    const otp = await D.post(`/trips/${tripId}/pod/otp`).expect(201);
    expect(ctx.notifier.sent.at(-1)?.to).toBe(order.consigneePhone);
    const wrong = otp.body.devCode === '000000' ? '111111' : '000000';
    await D.post(`/trips/${tripId}/pod`, { receiverName: 'Ramesh', otp: wrong }).expect(400);
    const pod = await D.post(`/trips/${tripId}/pod`, { receiverName: 'Ramesh', otp: otp.body.devCode, shortageNote: '1 carton short' }).expect(201);
    expect(pod.body.status).toBe('POD_SUBMITTED');
    expect(pod.body.pod.otpVerified).toBe(true);
    // The same proof sent again (its answer was lost on the way) is taken as sent, not refused; another name is not.
    const resent = await D.post(`/trips/${tripId}/pod`, { receiverName: 'Ramesh', otp: otp.body.devCode, shortageNote: '1 carton short' }).expect(201);
    expect(resent.body.status).toBe('POD_SUBMITTED');
    expect(resent.body.pod.otpVerified).toBe(true);
    expect((await D.post(`/trips/${tripId}/pod`, { receiverName: 'Someone else', otp: otp.body.devCode })).body.code).toBe('NOT_UNLOADED');

    // Money cannot move before the POD is checked.
    await A.post(`/trips/${tripId}/settlement`).expect(409);
    await A.post(`/trips/${tripId}/invoice`).expect(409);
    await D.post(`/trips/${tripId}/pod/verify`, { approve: true }).expect(403);
    await A.post(`/trips/${tripId}/pod/verify`, { approve: true }).expect(201);
    expect((await A.get(`/orders/${order.id}`)).body.status).toBe('DELIVERED');

    await A.post(`/trips/${tripId}/charges`, { side: 'SUPPLIER', effect: 'DEDUCT', kind: 'SHORTAGE', amountPaise: 1_000_00, note: '1 carton short' }).expect(201);
    await A.post(`/trips/${tripId}/charges`, { side: 'SUPPLIER', effect: 'ADD', kind: 'DETENTION', amountPaise: 2_000_00 }).expect(201);
    await A.post(`/trips/${tripId}/charges`, { side: 'CUSTOMER', effect: 'ADD', kind: 'DETENTION', amountPaise: 2_500_00 }).expect(201);

    const settlement = await A.post(`/trips/${tripId}/settlement`).expect(201);
    // 48,000 + 2,000 - 1,000 = 49,000 gross; 1% TDS = 490; less 20,000 advance.
    expect(settlement.body).toMatchObject({ hirePaise: 48_000_00, additionsPaise: 2_000_00, deductionsPaise: 1_000_00, advancesPaise: 20_000_00, tdsRateBps: 100, tdsPaise: 490_00, netPayablePaise: 28_510_00, status: 'DRAFT' });

    // The person who prepared it cannot approve it.
    expect((await A.post(`/settlements/${settlement.body.id}/approve`)).body.code).toBe('MAKER_CHECKER');
    await ctx.api(finance.token).post(`/settlements/${settlement.body.id}/pay`, { reference: 'UTR999' }).expect(409);
    await ctx.api(finance.token).post(`/settlements/${settlement.body.id}/approve`).expect(201);
    await A.post(`/trips/${tripId}/charges`, { side: 'SUPPLIER', effect: 'DEDUCT', kind: 'DAMAGE', amountPaise: 100 }).expect(409);
    await A.post(`/trips/${tripId}/advances`, { amountPaise: 100, mode: 'BANK' }).expect(409);

    const invoice = await ctx.api(finance.token).post(`/trips/${tripId}/invoice`).expect(201);
    expect(invoice.body).toMatchObject({ freightPaise: 60_000_00, chargesPaise: 2_500_00, taxablePaise: 62_500_00, gstMode: 'RCM', cgstPaise: 0, igstPaise: 0, totalPaise: 62_500_00 });
    expect(invoice.body.invoiceNo).toMatch(/^INV\/\d{4}-\d{2}\/000001$/);
    await ctx.api(finance.token).post(`/trips/${tripId}/invoice`).expect(409);

    await ctx.api(finance.token).post(`/settlements/${settlement.body.id}/pay`, { reference: 'UTR999' }).expect(201);
    await ctx.api(finance.token).post(`/settlements/${settlement.body.id}/pay`, { reference: 'UTR999' }).expect(409);

    const closed = await A.get(`/trips/${tripId}`).expect(200);
    expect(closed.body.status).toBe('CLOSED');
    expect(closed.body.events.filter((e: { type: string }) => e.type === 'STATE_CHANGE').map((e: { toStatus: string }) => e.toStatus)).toEqual([
      'ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED',
    ]);

    // The tracking link dies when the trip closes.
    await ctx.api().get(`/public/track/${assign.body.trip.trackingToken}`).expect(404);

    await ctx.api(finance.token).post(`/invoices/${invoice.body.id}/pay`, { reference: 'NEFT-1' }).expect(201);

    const pnl = await A.get(`/trips/${tripId}/pnl`).expect(200);
    expect(pnl.body).toMatchObject({ revenuePaise: 62_500_00, costPaise: 49_000_00, marginPaise: 13_500_00, marginPct: 21.6 });

    const tb = await ctx.api(finance.token).get('/ledger/trial-balance').expect(200);
    expect(tb.body.balanced).toBe(true);
    const bal = Object.fromEntries(tb.body.accounts.map((a: { account: string; balancePaise: number }) => [a.account, a.balancePaise]));
    expect(bal).toMatchObject({
      ADVANCE_TO_SUPPLIER: 0, SUPPLIER_PAYABLE: 0, CUSTOMER_RECEIVABLE: 0,
      HIRE_COST: 49_000_00, FREIGHT_REVENUE: -62_500_00, TDS_PAYABLE: -490_00,
      // Cash in 62,500; out 20,000 advance and 28,510 balance.
      BANK: 62_500_00 - 20_000_00 - 28_510_00,
    });

    // The supplier sees their statement but not what the customer paid.
    const supplierView = await D.get(`/trips/${tripId}`).expect(200);
    expect(supplierView.body.settlement.netPayablePaise).toBe(28_510_00);
    expect(supplierView.body.customerPricePaise).toBeUndefined();
    expect(supplierView.body.order.pricePaise).toBeUndefined();
    expect(supplierView.body.invoice).toBeNull();
    expect(supplierView.body.charges.every((c: { side: string }) => c.side === 'SUPPLIER')).toBe(true);
    expect((await D.get('/settlements')).body.items).toHaveLength(1);

    // The vehicle is free again.
    const next = await world.order(customer.id);
    expect((await A.get(`/orders/${next.id}/eligible-vehicles`)).body).toHaveLength(1);
  });

  it('a rejected POD goes back to the driver and can be resubmitted with a photo', async () => {
    const w = await world.assigned();
    const D = ctx.api(await ctx.tokenForParty(w.owner.id));
    for (const to of ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED']) await D.post(`/trips/${w.trip.id}/transition`, { to }).expect(201);

    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
    const up = await D.upload(`/files?tripId=${w.trip.id}`, png, 'pod.png');
    expect(up.status).toBe(201);
    await D.post(`/trips/${w.trip.id}/pod`, { receiverName: 'Suresh', fileIds: [up.body.id] }).expect(201);

    await ctx.api(admin.token).post(`/trips/${w.trip.id}/pod/verify`, { approve: false }).expect(400);
    const rejected = await ctx.api(admin.token).post(`/trips/${w.trip.id}/pod/verify`, { approve: false, note: 'Stamp not visible' }).expect(201);
    expect(rejected.body.status).toBe('UNLOADED');
    const again = await D.post(`/trips/${w.trip.id}/pod`, { receiverName: 'Suresh', fileIds: [up.body.id] }).expect(201);
    expect(again.body.pod.rejectedNote).toBeNull();
    await ctx.api(admin.token).post(`/trips/${w.trip.id}/pod/verify`, { approve: true }).expect(201);
  });

  it('cancelling before loading frees the order and vehicle; cancelling after loading is refused', async () => {
    const w = await world.assigned();
    const A = ctx.api(admin.token);
    await A.post(`/trips/${w.trip.id}/transition`, { to: 'CANCELLED' }).expect(400); // needs a reason
    await A.post(`/trips/${w.trip.id}/transition`, { to: 'CANCELLED', note: 'Customer postponed' }).expect(201);
    expect((await A.get(`/orders/${w.order.id}`)).body.status).toBe('OPEN');
    await ctx.api().get(`/public/track/${w.trip.trackingToken}`).expect(404);
    const re = await A.post(`/orders/${w.order.id}/assign`, { vehicleId: w.vehicle.id, driverId: w.owner.id, hirePricePaise: 47_000_00 }).expect(201);

    const D = ctx.api(await ctx.tokenForParty(w.owner.id));
    await D.post(`/trips/${re.body.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    await D.post(`/trips/${re.body.trip.id}/transition`, { to: 'LOADED' }).expect(201);
    await A.post(`/trips/${re.body.trip.id}/transition`, { to: 'CANCELLED', note: 'too late' }).expect(409);
    await A.post(`/orders/${w.order.id}/cancel`).expect(409);
  });

  it('two people assigning the same vehicle at once: exactly one wins', async () => {
    const customer = await world.customer();
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id);
    const [o1, o2] = await Promise.all([world.order(customer.id), world.order(customer.id)]);
    const A = ctx.api(admin.token);
    const body = { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 40_000_00 };
    const results = await Promise.all([A.post(`/orders/${o1.id}/assign`, body), A.post(`/orders/${o2.id}/assign`, body)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await ctx.prisma.trip.count({ where: { vehicleId: vehicle.id, status: 'ASSIGNED' } })).toBe(1);
  });

  it('two drivers tapping the same status at once: one succeeds, numbering stays gap-free', async () => {
    const w = await world.assigned();
    const D = ctx.api(await ctx.tokenForParty(w.owner.id));
    await D.post(`/trips/${w.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    const before = await ctx.prisma.counter.findFirst({ where: { key: { startsWith: 'LR/' } } });
    const results = await Promise.all([D.post(`/trips/${w.trip.id}/transition`, { to: 'LOADED' }), D.post(`/trips/${w.trip.id}/transition`, { to: 'LOADED' })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const after = await ctx.prisma.counter.findFirst({ where: { key: { startsWith: 'LR/' } } });
    expect(after!.value).toBe((before?.value ?? 0) + 1);
  });

  it('one driver cannot see or touch another driver\'s trip', async () => {
    const mineW = await world.assigned();
    const other = await world.ownerDriver();
    const O = ctx.api(await ctx.tokenForParty(other.id));
    expect((await O.get('/trips')).body.items).toHaveLength(0);
    await O.get(`/trips/${mineW.trip.id}`).expect(404);
    await O.post(`/trips/${mineW.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(404);
    await O.post(`/trips/${mineW.trip.id}/locations`, { points: [{ recordedAt: new Date().toISOString(), lat: 1, lng: 1 }] }).expect(404);
    await O.get(`/trips/${mineW.trip.id}/lr`).expect(404);
    await O.get(`/parties/${mineW.owner.id}`).expect(403);
    await O.get(`/vehicles/${mineW.vehicle.id}`).expect(403);
  });
});
