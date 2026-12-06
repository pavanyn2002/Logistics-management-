import { localDate } from '../src/domain/slots';
import { Ctx, World, inDays, phone, start, uniq } from './helpers';

/**
 * Cash on delivery (PRD BKG-13, BKG-14, FLT-4; task L35): the driver takes the goods' value and, when the receiver pays
 * it, the fare at the drop; the route's cash is counted in at the hub; what is held for a merchant is paid on to them.
 */
describe('cash on delivery', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let finance: { id: string; token: string };
  let world: World;
  let south: { id: string };

  const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
    type: 'Polygon',
    coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
  });
  const day = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const A = () => ctx.api(admin.token);
  const F = () => ctx.api(finance.token);

  /** A merchant with a hub, and an API client with a secret key for the storefront calls. */
  async function merchant() {
    const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZM' });
    const hub = (await A().post('/hubs', {
      ownerId: customer.id, code: `H${uniq()}`, name: 'Jayanagar store', addressLine: '9th Main, Jayanagar', pincode: '560011', lat: 12.93, lng: 77.58,
      openingHours: {}, contactPhone: phone(), zoneIds: [south.id],
    }).expect(201)).body as { id: string; code: string };
    const client = (await A().post('/api-clients', { name: `Store ${uniq()}`, customerId: customer.id }).expect(201)).body as { id: string };
    const setup = await ctx.staff('ADMIN');
    const key = (await ctx.api(setup.token).post(`/api-clients/${client.id}/keys`, { label: 'server' }).expect(201)).body.key as string;
    return { customer, hub, key };
  }

  function hubOrder(m: { customer: { id: string }; hub: { code: string } }, over: object = {}) {
    return A().post('/orders', {
      customerId: m.customer.id, hubCode: m.hub.code, serviceType: 'CITY_SCHEDULED',
      dropName: 'Asha', dropAddress: '2nd Stage, BTM', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076', dropLat: 12.91, dropLng: 77.61,
      consigneePhone: phone(), material: 'Retail goods', weightKg: 40, packages: 1, vehicleType: 'TRUCK_22FT', reportingAt: inDays(1), pricePaise: 900_00, ...over,
    });
  }

  /** A route at the merchant's hub with these orders, assigned to a new owner-driver, driven to the drops. */
  async function routeAtDrops(m: { hub: { id: string } }, orderIds: string[]) {
    const r = (await A().post('/routes', { hubId: m.hub.id, date: day(2), from: '08:00', to: '20:00' }).expect(201)).body as { id: string };
    await A().post(`/routes/${r.id}/orders`, { orderIds }).expect(200);
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id);
    const assigned = (await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1001_00 }).expect(200)).body as {
      stops: { kind: string; order: { id: string }; trip: { id: string } | null }[];
    };
    const trips = orderIds.map((id) => assigned.stops.find((s) => s.order.id === id && s.kind === 'DROP')!.trip!.id);
    const D = ctx.api(await ctx.tokenForParty(owner.id));
    for (const t of trips) {
      for (const to of ['AT_PICKUP', 'LOADED', 'IN_TRANSIT']) await D.post(`/trips/${t}/transition`, { to }).expect(201);
    }
    return { routeId: r.id, trips, owner, D };
  }

  /** Submits the proof of delivery with the receiver's code, expecting `status`; answers the body. */
  async function pod(D: ReturnType<Ctx['api']>, tripId: string, status: number) {
    const otp = (await D.post(`/trips/${tripId}/pod/otp`).expect(201)).body;
    return (await D.post(`/trips/${tripId}/pod`, { receiverName: 'Asha', otp: otp.devCode }).expect(status)).body;
  }

  const codPayable = async (customerId: string) => {
    const s = await ctx.prisma.ledgerEntry.aggregate({ where: { account: 'COD_PAYABLE', partyId: customerId }, _sum: { debitPaise: true, creditPaise: true } });
    return (s._sum.creditPaise ?? 0) - (s._sum.debitPaise ?? 0);
  };

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    finance = await ctx.staff('FINANCE');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityScheduled: true } }).expect(200);
    await A().put('/settings/channels', { value: { apiEnabled: true } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    south = (await A().post(`/cities/${blr.id}/zones`, { name: 'South', geometry: box(77.5, 12.85, 77.7, 12.99), pincodes: ['560011', '560076'] }).expect(201)).body;
  });
  afterAll(() => ctx.close());

  it('takes the amount at booking within the limit, and makes an order whose receiver pays the fare a cash order', async () => {
    const m = await merchant();
    const order = (await hubOrder(m, { codPaise: 1499_50, fareAtDrop: true }).expect(201)).body;
    expect(order).toMatchObject({ codPaise: 1499_50, fareAtDrop: true, paymentMode: 'CASH' });
    expect((await hubOrder(m, { codPaise: 50_000_01 }).expect(422)).body.code).toBe('COD_TOO_LARGE');
    expect((await hubOrder(m, { fareAtDrop: true, paymentMode: 'CREDIT' }).expect(400)).body.code).toBe('FARE_AT_DROP_IS_CASH');
    await A().put('/settings/cash', { value: { codMaxPaise: 2_00_000_00 } }).expect(422);
    // The storefront sends it too, and sees it on the order.
    await A().post('/lane-rates', {
      customerId: m.customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'TRUCK_22FT', basis: 'PER_TRIP', ratePaise: 900_00,
      validFrom: new Date(Date.now() - 10 * 86_400_000).toISOString(),
    }).expect(201);
    const platform = await ctx.api().post('/platform/orders').set('X-Api-Key', m.key).send({
      externalRef: `SHOP-${uniq()}`, serviceType: 'CITY_SCHEDULED', hubCode: m.hub.code, dropName: 'Ravi', dropAddress: 'BTM', dropCity: 'Bengaluru', dropState: '29',
      dropPincode: '560076', dropLat: 12.91, dropLng: 77.61, consigneePhone: phone(), material: 'Retail goods', weightKg: 2, vehicleType: 'TRUCK_22FT', reportingAt: inDays(1),
      codPaise: 799_00,
    }).expect(201);
    expect(platform.body).toMatchObject({ codPaise: 799_00, fareAtDrop: false, cod: null });
  });

  it('takes the goods\' value and the fare at the drop only, exactly, before the proof of delivery; counts the route\'s cash in; pays the merchant', async () => {
    const m = await merchant();
    const o1 = (await hubOrder(m, { codPaise: 1499_50, fareAtDrop: true }).expect(201)).body;
    const o2 = (await hubOrder(m, { codPaise: 500_00 }).expect(201)).body;
    const { routeId, trips: [t1, t2], D } = await routeAtDrops(m, [o1.id, o2.id]);

    // On the road: nothing is taken yet.
    expect((await D.post(`/trips/${t1}/cod`, { amountPaise: 1499_50, mode: 'CASH' }).expect(409)).body.code).toBe('NOT_AT_DROP');
    const fare = (await D.get(`/trips/${t1}/cash`).expect(200)).body;
    expect(fare).toMatchObject({ paymentMode: 'CASH', atDrop: true, collection: null });
    expect((await D.post(`/trips/${t1}/cash`, { amountPaise: fare.toCollectPaise }).expect(409)).body.code).toBe('NOT_AT_DROP');

    for (const to of ['AT_DROP', 'UNLOADED']) await D.post(`/trips/${t1}/transition`, { to }).expect(201);
    expect((await D.get(`/trips/${t1}/cod`).expect(200)).body).toEqual({ codPaise: 1499_50, collection: null });
    expect((await pod(D, t1, 409)).code).toBe('COD_NOT_COLLECTED');
    expect((await D.post(`/trips/${t1}/cod`, { amountPaise: 1000_00, mode: 'CASH' }).expect(422)).body.code).toBe('COD_AMOUNT_MISMATCH');
    // Another driver is told the trip does not exist.
    const stranger = await world.ownerDriver();
    await ctx.api(await ctx.tokenForParty(stranger.id)).post(`/trips/${t1}/cod`, { amountPaise: 1499_50, mode: 'CASH' }).expect(404);
    // Two taps at once record it once.
    const both = await Promise.all([D.post(`/trips/${t1}/cod`, { amountPaise: 1499_50, mode: 'CASH' }), D.post(`/trips/${t1}/cod`, { amountPaise: 1499_50, mode: 'CASH' })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await pod(D, t1, 409)).code).toBe('FARE_NOT_COLLECTED');
    // The receiver pays the whole fare: a part would leave the rest on the sender.
    expect((await D.post(`/trips/${t1}/cash`, { amountPaise: fare.toCollectPaise - 1, mode: 'CASH' }).expect(422)).body.code).toBe('FARE_AMOUNT_MISMATCH');
    await D.post(`/trips/${t1}/cash`, { amountPaise: fare.toCollectPaise, mode: 'CASH' }).expect(201);
    await pod(D, t1, 201);
    // The route's cash is counted in when the driver is back, not part way.
    expect((await A().post(`/routes/${routeId}/cash-up`, { countedPaise: 100_00 }).expect(409)).body.code).toBe('ROUTE_NOT_FINISHED');

    // The second receiver pays by UPI, which goes to the operator's account.
    for (const to of ['AT_DROP', 'UNLOADED']) await D.post(`/trips/${t2}/transition`, { to }).expect(201);
    expect((await D.post(`/trips/${t2}/cod`, { amountPaise: 500_00, mode: 'UPI' }).expect(400)).body.code).toBe('REFERENCE_REQUIRED');
    await D.post(`/trips/${t2}/cod`, { amountPaise: 500_00, mode: 'UPI', reference: '412345678901' }).expect(201);
    await pod(D, t2, 201);

    // The driver holds the cash ones: the goods' value and the fare.
    const held = 1499_50 + fare.toCollectPaise;
    expect((await D.get('/cash/me').expect(200)).body).toMatchObject({ heldPaise: held, goodsCollections: [expect.objectContaining({ amountPaise: 1499_50 })] });

    // At the hub: more than the route took is refused; a shortage stays with the driver; counted once.
    const view = (await A().get(`/routes/${routeId}/cash`).expect(200)).body;
    expect(view).toMatchObject({ expectedPaise: held, cashUp: null });
    expect(view.lines.map((l: { kind: string }) => l.kind)).toEqual(['COD', 'FARE']);
    expect((await A().post(`/routes/${routeId}/cash-up`, { countedPaise: held + 1 }).expect(422)).body.code).toBe('COUNT_OVER_EXPECTED');
    await D.post(`/routes/${routeId}/cash-up`, { countedPaise: held }).expect(403);
    expect((await A().post(`/routes/${routeId}/cash-up`, { countedPaise: held - 100_00, note: 'Rs 100 short' }).expect(201)).body).toMatchObject({ expectedPaise: held, shortPaise: 100_00 });
    expect((await A().post(`/routes/${routeId}/cash-up`, { countedPaise: 100_00 }).expect(409)).body.code).toBe('ALREADY_CASHED_UP');
    expect((await D.get('/cash/me').expect(200)).body.heldPaise).toBe(100_00);

    // Ready for the merchant: the goods' cash (counted in first); the UPI one once finance finds it on the bank statement.
    const dueFor = async () => (await F().get('/cod/due').expect(200)).body.find((d: { customer: { id: string } }) => d.customer.id === m.customer.id);
    expect(await dueFor()).toMatchObject({ readyPaise: 1499_50, readyCount: 1, withDriversPaise: 0, upiToConfirmPaise: 500_00 });
    const upi = (await F().get('/cod/upi').expect(200)).body.find((u: { reference: string }) => u.reference === '412345678901');
    expect(upi).toMatchObject({ amountPaise: 500_00, order: { orderNo: o2.orderNo } });
    await A().get('/cod/upi').expect(200);
    await ctx.api((await ctx.staff('OPS')).token).post(`/cod/upi/${upi.id}/confirm`).expect(403);
    await F().post(`/cod/upi/${upi.id}/confirm`).expect(201);
    expect((await F().post(`/cod/upi/${upi.id}/confirm`).expect(409)).body.code).toBe('NOT_UPI_TO_CONFIRM');
    expect(await dueFor()).toMatchObject({ readyPaise: 1999_50, readyCount: 2, withDriversPaise: 0, upiToConfirmPaise: 0 });
    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).post('/cod/remittances', { customerId: m.customer.id }).expect(403);
    const drafts = await Promise.all([F().post('/cod/remittances', { customerId: m.customer.id }), F().post('/cod/remittances', { customerId: m.customer.id })]);
    expect(drafts.map((r) => r.status).sort()).toEqual([201, 409]);
    const r = drafts.find((x) => x.status === 201)!.body;
    // Netting is off by default: the whole COD is paid on (L44).
    expect(r).toMatchObject({ status: 'DRAFT', totalPaise: 1999_50, codPaise: 1999_50, nettedPaise: 0, remittanceNo: expect.stringMatching(/^COD\//) });

    const csv = await F().get(`/cod/remittances/${r.id}/csv`).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain(o1.orderNo);
    expect(csv.text).toContain('Total,,,,1999.50');

    // The store sees its own statement through the storefront API; another store does not.
    expect((await ctx.api().get('/platform/cod/remittances').set('X-Api-Key', m.key).expect(200)).body.items.map((x: { id: string }) => x.id)).toEqual([r.id]);
    const other = await merchant();
    await ctx.api().get(`/platform/cod/remittances/${r.id}`).set('X-Api-Key', other.key).expect(404);
    expect((await ctx.api().get('/platform/cod/remittances').set('X-Api-Key', other.key).expect(200)).body.items).toEqual([]);

    expect(await codPayable(m.customer.id)).toBe(1999_50);
    expect((await F().post(`/cod/remittances/${r.id}/pay`, { reference: 'UTR 1' }).expect(400)).body.message).toEqual(expect.anything());
    expect((await F().post(`/cod/remittances/${r.id}/pay`, { reference: 'HDFCR52026120612345' }).expect(201)).body).toMatchObject({ status: 'PAID', reference: 'HDFCR52026120612345' });
    expect((await F().post(`/cod/remittances/${r.id}/pay`, { reference: 'HDFCR52026120612345' }).expect(409)).body.code).toBe('REMITTANCE_NOT_DRAFT');
    expect((await F().post(`/cod/remittances/${r.id}/cancel`).expect(409)).body.code).toBe('REMITTANCE_NOT_DRAFT');
    expect(await codPayable(m.customer.id)).toBe(0);
    expect((await F().get('/ledger/trial-balance').expect(200)).body.balanced).toBe(true);
  });

  /** Delivers COD orders on one route, verifies their PODs, counts the cash in and raises their invoices. */
  async function deliveredAndInvoiced(m: Awaited<ReturnType<typeof merchant>>, cods: number[]) {
    const orders = [];
    for (const codPaise of cods) orders.push((await hubOrder(m, { codPaise }).expect(201)).body as { id: string });
    const { routeId, trips, D } = await routeAtDrops(m, orders.map((o) => o.id));
    for (const [i, t] of trips.entries()) {
      for (const to of ['AT_DROP', 'UNLOADED']) await D.post(`/trips/${t}/transition`, { to }).expect(201);
      await D.post(`/trips/${t}/cod`, { amountPaise: cods[i], mode: 'CASH' }).expect(201);
      await pod(D, t, 201);
      await A().post(`/trips/${t}/pod/verify`, { approve: true }).expect(201);
    }
    await A().post(`/routes/${routeId}/cash-up`, { countedPaise: cods.reduce((s, c) => s + c, 0) }).expect(201);
    const invoices = [];
    for (const t of trips) invoices.push((await F().post(`/trips/${t}/invoice`).expect(201)).body as { id: string; invoiceNo: string; totalPaise: number });
    return invoices;
  }

  it("takes a merchant's unpaid delivery invoices off its COD statement when netting is on for it (L44)", async () => {
    const m = await merchant();
    // Only finance and admins choose, and only for a merchant.
    await ctx.api((await ctx.staff('OPS')).token).put(`/parties/${m.customer.id}/cod-netting`, { netting: 'ON' }).expect(403);
    await F().put(`/parties/${m.customer.id}/cod-netting`, { netting: 'SOMETIMES' }).expect(400);
    const driver = await world.ownerDriver();
    expect((await F().put(`/parties/${driver.id}/cod-netting`, { netting: 'ON' }).expect(409)).body.code).toBe('NOT_A_CUSTOMER');
    expect((await F().put(`/parties/${m.customer.id}/cod-netting`, { netting: 'ON' }).expect(200)).body).toMatchObject({ codNetting: 'ON' });

    const [inv1, inv2] = await deliveredAndInvoiced(m, [2500_00, 300_00]);
    const netted = inv1.totalPaise + inv2.totalPaise;
    expect(netted).toBeLessThanOrEqual(2800_00);

    // Both invoices fit in the COD held: they are taken off, and the rest is paid.
    const draft = (await F().post('/cod/remittances', { customerId: m.customer.id }).expect(201)).body;
    expect(draft).toMatchObject({ codPaise: 2800_00, nettedPaise: netted, totalPaise: 2800_00 - netted });
    // An invoice held on the statement is not received a second time.
    expect((await F().post(`/invoices/${inv1.id}/pay`, { reference: 'NEFT-123456' }).expect(409)).body.code).toBe('ON_REMITTANCE');
    // Withdrawn, the invoices are open again; drafted again, they are held again.
    await F().post(`/cod/remittances/${draft.id}/cancel`).expect(201);
    expect(await ctx.prisma.invoice.count({ where: { id: { in: [inv1.id, inv2.id] }, remittanceId: null, status: 'ISSUED' } })).toBe(2);
    const r = (await F().post('/cod/remittances', { customerId: m.customer.id }).expect(201)).body;
    expect(r).toMatchObject({ nettedPaise: netted, totalPaise: 2800_00 - netted });
    const seen = (await F().get(`/cod/remittances/${r.id}`).expect(200)).body;
    expect(seen.invoices.map((i: { invoiceNo: string; nettedPaise: number }) => [i.invoiceNo, i.nettedPaise])).toEqual([[inv1.invoiceNo, inv1.totalPaise], [inv2.invoiceNo, inv2.totalPaise]]);
    // The store sees what was taken off its statement.
    expect((await ctx.api().get(`/platform/cod/remittances/${r.id}`).set('X-Api-Key', m.key).expect(200)).body)
      .toMatchObject({ nettedPaise: netted, invoices: [expect.objectContaining({ invoiceNo: inv1.invoiceNo }), expect.objectContaining({ invoiceNo: inv2.invoiceNo })] });
    const csv = (await F().get(`/cod/remittances/${r.id}/csv`).expect(200)).text;
    expect(csv).toContain(`Less invoice ${inv1.invoiceNo}`);
    expect(csv).toContain(`Paid,,,,${((2800_00 - netted) / 100).toFixed(2)}`);

    // Money is still sent to the merchant, so the bank reference is needed.
    expect((await F().post(`/cod/remittances/${r.id}/pay`, {}).expect(400)).body.code).toBe('REFERENCE_REQUIRED');
    // What an invoice owes is checked again at payment: a change since the draft (a refund of an online payment) stops it.
    await ctx.prisma.invoice.update({ where: { id: inv2.id }, data: { nettedPaise: inv2.totalPaise - 1 } });
    expect((await F().post(`/cod/remittances/${r.id}/pay`, { reference: 'HDFCR52026120699999' }).expect(409)).body.code).toBe('REMITTANCE_CHANGED');
    await ctx.prisma.invoice.update({ where: { id: inv2.id }, data: { nettedPaise: inv2.totalPaise } });
    await F().post(`/cod/remittances/${r.id}/pay`, { reference: 'HDFCR52026120699999' }).expect(201);
    expect(await ctx.prisma.invoice.count({ where: { id: { in: [inv1.id, inv2.id] }, status: 'PAID', remittanceId: r.id } })).toBe(2);
    const receivable = await ctx.prisma.ledgerEntry.aggregate({ where: { account: 'CUSTOMER_RECEIVABLE', partyId: m.customer.id }, _sum: { debitPaise: true, creditPaise: true } });
    expect((receivable._sum.debitPaise ?? 0) - (receivable._sum.creditPaise ?? 0)).toBe(0);
    expect(await codPayable(m.customer.id)).toBe(0);
    const bank = await ctx.prisma.ledgerEntry.aggregate({ where: { account: 'BANK', memo: { contains: r.remittanceNo } }, _sum: { creditPaise: true } });
    expect(bank._sum.creditPaise).toBe(2800_00 - netted);
    expect((await F().get('/ledger/trial-balance').expect(200)).body.balanced).toBe(true);
  });

  it('settles a statement its invoices take whole without a bank transfer (L44)', async () => {
    const m = await merchant();
    // A first delivery's COD is paid on in full (netting off); its invoice stays open.
    const [first] = await deliveredAndInvoiced(m, [5000_00]);
    const paidOn = (await F().post('/cod/remittances', { customerId: m.customer.id }).expect(201)).body;
    expect(paidOn.nettedPaise).toBe(0);
    await F().post(`/cod/remittances/${paidOn.id}/pay`, { reference: 'HDFCR52026120611111' }).expect(201);
    // The next delivery holds exactly what the open invoice owes; with netting on, the invoice takes all of it.
    const [second] = await deliveredAndInvoiced(m, [first.totalPaise]);
    await F().put(`/parties/${m.customer.id}/cod-netting`, { netting: 'ON' }).expect(200);
    const r = (await F().post('/cod/remittances', { customerId: m.customer.id }).expect(201)).body;
    expect(r).toMatchObject({ codPaise: first.totalPaise, nettedPaise: first.totalPaise, totalPaise: 0 });
    // Nothing is transferred, so no bank reference is asked for or kept.
    expect((await F().post(`/cod/remittances/${r.id}/pay`, {}).expect(201)).body).toMatchObject({ status: 'PAID', reference: null });
    expect((await ctx.prisma.invoice.findUniqueOrThrow({ where: { id: first.id } })).status).toBe('PAID');
    expect((await ctx.prisma.invoice.findUniqueOrThrow({ where: { id: second.id } })).status).toBe('ISSUED');
    expect(await ctx.prisma.ledgerEntry.count({ where: { account: 'BANK', memo: { contains: r.remittanceNo } } })).toBe(0);
    expect(await codPayable(m.customer.id)).toBe(0);
    expect((await F().get('/ledger/trial-balance').expect(200)).body.balanced).toBe(true);
  });

  it('follows the setting for a merchant left on the default, and never nets one set to never (L44)', async () => {
    const m = await merchant();
    const [inv] = await deliveredAndInvoiced(m, [2000_00]);
    const draft = async () => (await F().post('/cod/remittances', { customerId: m.customer.id }).expect(201)).body as { id: string; nettedPaise: number };
    try {
      // The setting is off: nothing is taken off.
      let r = await draft();
      expect(r.nettedPaise).toBe(0);
      await F().post(`/cod/remittances/${r.id}/cancel`).expect(201);
      // Turned on, the default merchant is netted.
      await A().put('/settings/cash', { value: { codNetFreight: true } }).expect(200);
      r = await draft();
      expect(r.nettedPaise).toBe(inv.totalPaise);
      await F().post(`/cod/remittances/${r.id}/cancel`).expect(201);
      // Set to never, it is not, whatever the setting says.
      await F().put(`/parties/${m.customer.id}/cod-netting`, { netting: 'OFF' }).expect(200);
      r = await draft();
      expect(r.nettedPaise).toBe(0);
      // And its invoice can be received the usual way.
      await F().post(`/invoices/${inv.id}/pay`, { reference: 'NEFT-654321' }).expect(201);
    } finally {
      await A().put('/settings/cash', { value: { codNetFreight: false } }).expect(200);
    }
  });

  it('lets a draft statement be withdrawn, its collections waiting for the next one, and a deposit clear the goods\' cash too', async () => {
    const m = await merchant();
    const o = (await hubOrder(m, { codPaise: 300_00 }).expect(201)).body;
    const { trips: [t], owner, D } = await routeAtDrops(m, [o.id]);
    for (const to of ['AT_DROP', 'UNLOADED']) await D.post(`/trips/${t}/transition`, { to }).expect(201);
    await D.post(`/trips/${t}/cod`, { amountPaise: 300_00, mode: 'CASH' }).expect(201);
    // Cash still with the driver is not ready to pay on.
    expect((await F().post('/cod/remittances', { customerId: m.customer.id }).expect(409)).body.code).toBe('NOTHING_TO_REMIT');
    // A deposit away from any route clears the goods' cash as well as fares.
    await F().post('/cash/deposits', { driverId: owner.id, amountPaise: 300_00, mode: 'CASH' }).expect(201);
    expect((await F().get(`/cash/drivers/${owner.id}`).expect(200)).body.heldPaise).toBe(0);
    const first = (await F().post('/cod/remittances', { customerId: m.customer.id }).expect(201)).body;
    await F().post(`/cod/remittances/${first.id}/cancel`).expect(201);
    expect((await F().get(`/cod/remittances/${first.id}`).expect(200)).body).toMatchObject({ status: 'CANCELLED', collections: [] });
    const second = (await F().post('/cod/remittances', { customerId: m.customer.id }).expect(201)).body;
    expect(second).toMatchObject({ totalPaise: 300_00, status: 'DRAFT' });
    expect((await F().get('/ledger/trial-balance').expect(200)).body.balanced).toBe(true);
  });

  it('gives a door payment back before a failed delivery, keeps each UPI reference to one payment, and makes a UPI payment the bank never got cash the driver owes', async () => {
    const m = await merchant();
    const o1 = (await hubOrder(m, { codPaise: 700_00, fareAtDrop: true }).expect(201)).body;
    const o2 = (await hubOrder(m, { codPaise: 400_00 }).expect(201)).body;
    const { trips: [t1, t2], owner, D } = await routeAtDrops(m, [o1.id, o2.id]);
    for (const t of [t1, t2]) await D.post(`/trips/${t}/transition`, { to: 'AT_DROP' }).expect(201);

    // The receiver pays, opens the box and refuses it: the money goes back before the goods do.
    await D.post(`/trips/${t1}/cod`, { amountPaise: 700_00, mode: 'CASH' }).expect(201);
    const fare = (await D.get(`/trips/${t1}/cash`).expect(200)).body;
    await D.post(`/trips/${t1}/cash`, { amountPaise: fare.toCollectPaise, mode: 'CASH' }).expect(201);
    expect((await D.post(`/trips/${t1}/delivery-failed`, { action: 'RETURN', reason: 'REFUSED', note: 'The receiver refused the box' }).expect(409)).body.code).toBe('DOOR_PAYMENT_TAKEN');
    // Another driver cannot touch it; staff must say why.
    const stranger = await world.ownerDriver();
    await ctx.api(await ctx.tokenForParty(stranger.id)).post(`/trips/${t1}/cod/refund`, {}).expect(404);
    expect((await A().post(`/trips/${t1}/cod/refund`, {}).expect(400)).body.code).toBe('REASON_REQUIRED');
    expect((await D.post(`/trips/${t1}/cod/refund`, { reason: 'Refused after opening' }).expect(201)).body).toMatchObject({ refunded: true, amountPaise: 700_00, mode: 'CASH' });
    expect((await D.post(`/trips/${t1}/cod/refund`, {}).expect(409)).body.code).toBe('NOT_COLLECTED');
    expect((await D.post(`/trips/${t1}/delivery-failed`, { action: 'RETURN', reason: 'REFUSED', note: 'The receiver refused the box' }).expect(409)).body.code).toBe('DOOR_PAYMENT_TAKEN');
    await D.post(`/trips/${t1}/cash/refund`, {}).expect(201);
    expect((await D.get('/cash/me').expect(200)).body.heldPaise).toBe(0);
    await D.post(`/trips/${t1}/delivery-failed`, { action: 'RETURN', reason: 'REFUSED', note: 'The receiver refused the box' }).expect(201);
    expect(await codPayable(m.customer.id)).toBe(0);

    // A UPI reference stands for one payment, goods or fare.
    await D.post(`/trips/${t2}/cod`, { amountPaise: 400_00, mode: 'UPI', reference: '998877665544' }).expect(201);
    const used = await ctx.prisma.codCollection.findUniqueOrThrow({ where: { tripId: t2 } });
    // The driver cannot hand back a UPI payment: the office refunds it.
    expect((await D.post(`/trips/${t2}/cod/refund`, {}).expect(403)).body.code).toBe('UPI_REFUND_BY_OFFICE');
    const o3 = (await hubOrder(m, { fareAtDrop: true }).expect(201)).body;
    const third = await routeAtDrops(m, [o3.id]);
    await third.D.post(`/trips/${third.trips[0]}/transition`, { to: 'AT_DROP' }).expect(201);
    const fare3 = (await third.D.get(`/trips/${third.trips[0]}/cash`).expect(200)).body;
    expect((await third.D.post(`/trips/${third.trips[0]}/cash`, { amountPaise: fare3.toCollectPaise, mode: 'UPI', reference: '998877665544' }).expect(409)).body.code).toBe('UPI_REFERENCE_USED');

    // Finance finds no such payment on the bank statement: the driver owes it as cash, and it waits for a deposit.
    await D.post(`/trips/${t2}/transition`, { to: 'UNLOADED' }).expect(201);
    await pod(D, t2, 201);
    expect((await F().post(`/cod/upi/${used.id}/reject`, { reason: 'x' }).expect(400)).body).toBeTruthy();
    expect((await F().post(`/cod/upi/${used.id}/reject`, { reason: 'Not on the bank statement of 6 Dec' }).expect(201)).body).toMatchObject({ owedByDriverPaise: 400_00 });
    expect((await F().post(`/cod/upi/${used.id}/confirm`).expect(409)).body.code).toBe('NOT_UPI_TO_CONFIRM');
    expect((await F().get(`/cash/drivers/${owner.id}`).expect(200)).body.heldPaise).toBe(400_00);
    expect((await F().post('/cod/remittances', { customerId: m.customer.id }).expect(409)).body.code).toBe('NOTHING_TO_REMIT');
    await F().post('/cash/deposits', { driverId: owner.id, amountPaise: 400_00, mode: 'CASH' }).expect(201);
    expect((await F().post('/cod/remittances', { customerId: m.customer.id }).expect(201)).body).toMatchObject({ totalPaise: 400_00 });
    expect(await codPayable(m.customer.id)).toBe(400_00);
    expect((await F().get('/ledger/trial-balance').expect(200)).body.balanced).toBe(true);
  });
});

