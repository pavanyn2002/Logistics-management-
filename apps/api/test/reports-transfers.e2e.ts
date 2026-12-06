import { localDate, weekdayOf } from '../src/domain/slots';
import { ReceiverService } from '../src/modules/receiver';
import { Ctx, World, inDays, phone, start, uniq } from './helpers';

/**
 * Merchant reports, slot fees and hub-to-hub transfers (PRD FLT-5, SLT-5, HUB-5; task L37).
 */
describe('merchant reports, slot fees and transfers between hubs', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let south: { id: string };

  const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
    type: 'Polygon',
    coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
  });
  const day = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);
  const A = () => ctx.api(admin.token);

  async function hub(customerId: string, over: object = {}) {
    return (await A().post('/hubs', {
      ownerId: customerId, code: `H${uniq()}`, name: 'Jayanagar store', addressLine: '9th Main, Jayanagar', pincode: '560011', lat: 12.93, lng: 77.58,
      openingHours: {}, contactPhone: phone(), zoneIds: [south.id], ...over,
    }).expect(201)).body as { id: string; code: string; contactPhone: string; name: string };
  }

  /** A merchant with a hub, an API client key, and a 10:00 to 12:00 slot on the day given. */
  async function merchant(n: number, fee = 0) {
    const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZM' });
    const h = await hub(customer.id);
    const t = (await A().post(`/hubs/${h.id}/slot-templates`, { weekday: weekdayOf(day(n)), from: '10:00', to: '12:00', capacity: 10, cutoffMinutes: 60, feePaise: fee }).expect(201)).body;
    const client = (await A().post('/api-clients', { name: `Store ${uniq()}`, customerId: customer.id }).expect(201)).body as { id: string };
    const setup = await ctx.staff('ADMIN');
    const key = (await ctx.api(setup.token).post(`/api-clients/${client.id}/keys`, { label: 'server' }).expect(201)).body.key as string;
    return { customer, hub: h, template: t as { id: string }, slotId: `${t.id}@${day(n)}`, key };
  }
  type Merchant = Awaited<ReturnType<typeof merchant>>;

  const DROP = { dropName: 'Asha', dropAddress: '2nd Stage, BTM', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076', dropLat: 12.91, dropLng: 77.61 };
  const GOODS = { serviceType: 'CITY_SCHEDULED', material: 'Retail goods', weightKg: 40, packages: 1, vehicleType: 'TRUCK_22FT', reportingAt: inDays(1), pricePaise: 900_00 };

  function hubOrder(m: Merchant, over: object = {}) {
    return A().post('/orders', { customerId: m.customer.id, hubCode: m.hub.code, slotId: m.slotId, ...DROP, consigneePhone: phone(), ...GOODS, ...over });
  }

  /** A route at the hub on the day given with these orders, assigned to a new owner-driver at a fixed hire. */
  async function route(hubId: string, n: number, orderIds: string[]) {
    const r = (await A().post('/routes', { hubId, date: day(n), from: '08:00', to: '20:00' }).expect(201)).body as { id: string };
    await A().post(`/routes/${r.id}/orders`, { orderIds }).expect(200);
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id);
    const assigned = (await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1001_00 }).expect(200)).body as {
      stops: { kind: string; order: { id: string }; trip: { id: string } | null }[];
    };
    const trips = orderIds.map((id) => assigned.stops.find((s) => s.order.id === id && s.kind === 'DROP')!.trip!.id);
    const tokens = await Promise.all(trips.map(async (id) => (await ctx.prisma.trip.findUniqueOrThrow({ where: { id } })).trackingToken));
    return { routeId: r.id, trips, tokens, D: ctx.api(await ctx.tokenForParty(owner.id)) };
  }
  const drive = async (D: ReturnType<Ctx['api']>, tripId: string, to: string[]) => {
    for (const s of to) await D.post(`/trips/${tripId}/transition`, { to: s }).expect(201);
  };
  const deliver = (D: ReturnType<Ctx['api']>, tripId: string) => drive(D, tripId, ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED']);

  beforeAll(async () => {
    process.env.PUBLIC_BASE_URL = 'https://app.test.local';
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityScheduled: true } }).expect(200);
    await A().put('/settings/channels', { value: { apiEnabled: true } }).expect(200);
    await A().put('/settings/safeguards', { value: { failedDeliveryWaitMin: 0 } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    south = (await A().post(`/cities/${blr.id}/zones`, { name: 'South', geometry: box(77.5, 12.85, 77.7, 12.99), pincodes: ['560011', '560076'] }).expect(201)).body;
  });
  afterAll(async () => {
    delete process.env.PUBLIC_BASE_URL;
    await ctx.close();
  });

  it('adds the slot\'s delivery fee to the fare as its own line, shows it with the slot, and keeps it when the fee changes', async () => {
    const m = await merchant(2, 49_00);
    await A().post(`/hubs/${m.hub.id}/slot-templates`, { weekday: 'mon', from: '18:00', to: '20:00', capacity: 5, cutoffMinutes: 60, feePaise: 2_000_01 }).expect(400);
    expect((await A().get(`/hubs/${m.hub.id}/slot-templates`).expect(200)).body.items[0]).toMatchObject({ feePaise: 49_00 });
    expect((await A().get(`/hubs/${m.hub.id}/slots`).expect(200)).body.items.find((s: { slotId: string }) => s.slotId === m.slotId)).toMatchObject({ feePaise: 49_00 });
    const offered = (await ctx.api().get(`/platform/slots?hubCode=${m.hub.code}`).set('X-Api-Key', m.key).expect(200)).body.slots;
    expect(offered.find((s: { slotId: string }) => s.slotId === m.slotId)).toMatchObject({ feePaise: 49_00 });

    const order = (await hubOrder(m).expect(201)).body;
    expect(order.pricePaise).toBe(949_00);
    expect(order.fareLines).toEqual([
      { code: 'FREIGHT', label: 'Freight', amountPaise: 900_00 },
      { code: 'SLOT_FEE', label: 'Delivery slot fee', amountPaise: 49_00 },
    ]);
    // A new fee applies to orders booked from then on; a booked order keeps its price.
    await A().patch(`/slot-templates/${m.template.id}`, { feePaise: 0 }).expect(200);
    expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).pricePaise).toBe(949_00);
    const later = (await hubOrder(m).expect(201)).body;
    expect(later.pricePaise).toBe(900_00);
    expect(later.fareLines).toBeNull();
  });

  it('does not let a receiver move a delivery into a slot with a higher fee than it paid', async () => {
    const m = await merchant(2);
    const evening = (await A().post(`/hubs/${m.hub.id}/slot-templates`, { weekday: weekdayOf(day(2)), from: '14:00', to: '16:00', capacity: 5, cutoffMinutes: 60, feePaise: 30_00 }).expect(201)).body;
    const express = `${evening.id}@${day(2)}`;
    const order = (await hubOrder(m).expect(201)).body;
    const { trips: [tripId], tokens: [token] } = await route(m.hub.id, 2, [order.id]);
    expect((await ctx.api().get(`/public/track/${token}/delivery`).expect(200)).body.canChangeSlot).toBe(true);
    const listed = (await ctx.api().get(`/public/track/${token}/slots`).expect(200)).body.items.map((s: { slotId: string }) => s.slotId);
    expect(listed).not.toContain(express);
    expect((await ctx.api().post(`/public/track/${token}/slot`, { slotId: express }).expect(409)).body.code).toBe('SLOT_COSTS_MORE');
    // Nor may the storefront move an order of its own into it (review of L37).
    await A().post('/lane-rates', { customerId: m.customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'TRUCK_22FT', basis: 'PER_TRIP', ratePaise: 900_00, validFrom: inDays(-1) }).expect(201);
    const placed = (await ctx.api().post('/platform/orders').set('X-Api-Key', m.key).send({
      externalRef: `SHOP-${uniq()}`, hubCode: m.hub.code, slotId: m.slotId, ...DROP, consigneePhone: phone(), ...GOODS, pricePaise: undefined,
    }).expect(201)).body;
    expect((await ctx.api().post(`/platform/orders/${placed.externalRef}/slot`).set('X-Api-Key', m.key).send({ slotId: express }).expect(409)).body.code).toBe('SLOT_COSTS_MORE');
    // Refused whole: the trip and the order's slot are as they were.
    expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: tripId } })).status).toBe('ASSIGNED');
  });

  it('sends goods from one hub to another of the same merchant, on both hubs\' boards, with the code to the receiving hub', async () => {
    const m = await merchant(2);
    const to = await hub(m.customer.id, { name: 'BTM warehouse', addressLine: '16th Main, BTM', pincode: '560076', lat: 12.91, lng: 77.61 });
    const other = await merchant(2);
    const transfer = (over: object = {}) => A().post('/orders', {
      customerId: m.customer.id, hubCode: m.hub.code, transferToHubCode: to.code, ...GOODS, reportingAt: at(day(2), '09:00').toISOString(), ...over,
    });
    const pickup = { pickupName: 'Depot', pickupAddress: '9th Main, Jayanagar', pickupCity: 'Bengaluru', pickupState: '29', pickupPincode: '560011' };
    expect((await transfer({ hubCode: undefined, ...pickup }).expect(400)).body.code).toBe('TRANSFER_NEEDS_HUB');
    expect((await transfer(DROP).expect(400)).body.code).toBe('TRANSFER_OR_DROP');
    expect((await transfer({ transferToHubCode: m.hub.code }).expect(400)).body.code).toBe('SAME_HUB');
    expect((await transfer({ transferToHubCode: other.hub.code }).expect(422)).body.code).toBe('HUB_NOT_FOUND');
    expect((await transfer({ slotId: m.slotId }).expect(400)).body.code).toBe('TRANSFER_NO_SLOT');
    expect((await transfer({ codPaise: 100_00 }).expect(400)).body.code).toBe('TRANSFER_NO_DOOR_PAYMENT');
    expect((await transfer({ toHub: true }).expect(400)).body.code).toBe('TRANSFER_OR_RETURN');

    const o = (await transfer().expect(201)).body;
    // A transfer gets no slot afterwards either (review of L37).
    expect((await A().post(`/orders/${o.id}/slot`, { slotId: m.slotId }).expect(400)).body.code).toBe('TRANSFER_NO_SLOT');
    expect(o).toMatchObject({
      hubId: m.hub.id, transferToHubId: to.id, pickupName: m.hub.name, dropName: 'BTM warehouse', dropAddress: '16th Main, BTM', dropPincode: '560076', consigneePhone: to.contactPhone,
    });
    const board = async (hubId: string) => (await A().get(`/route-planning/board?date=${day(2)}&hubId=${hubId}`).expect(200)).body.transfers as {
      orderNo: string; direction: string; from: { code: string }; to: { code: string }; trip: { stop: string; deliveredAt: string | null; routeNo: string | null } | null;
    }[];
    expect(await board(m.hub.id)).toEqual([expect.objectContaining({ orderNo: o.orderNo, direction: 'OUT', from: expect.objectContaining({ code: m.hub.code }), to: expect.objectContaining({ code: to.code }), trip: null })]);
    expect(await board(to.id)).toEqual([expect.objectContaining({ orderNo: o.orderNo, direction: 'IN' })]);
    expect(await board(other.hub.id)).toEqual([]);

    // It runs as an ordinary stop of the sending hub's route; the receiving hub gets no slot messages and no slot choices.
    const { trips: [tripId], tokens: [token], D } = await route(m.hub.id, 2, [o.id]);
    expect(await ctx.app.get(ReceiverService).tick(at(day(2), '07:05'))).toMatchObject({ window: expect.any(Number) });
    expect(ctx.notifier.sent.filter((s) => s.to === to.contactPhone && /arrives today/.test(s.message))).toEqual([]);
    expect((await ctx.api().get(`/public/track/${token}/delivery`).expect(200)).body).toMatchObject({ window: null, canChangeSlot: false, canRebook: false });
    await deliver(D, tripId);
    const delivered = (await board(to.id))[0];
    expect(delivered.trip).toMatchObject({ stop: 'DONE', routeNo: expect.any(String) });
    expect(delivered.trip!.deliveredAt).not.toBeNull();
  });

  it('reports on-time by slot, drops per route, failure reasons and cost per delivered drop, by hub and day, for staff and the merchant', async () => {
    const m = await merchant(3);
    const other = await merchant(3);
    const orders = [];
    for (let i = 0; i < 3; i++) orders.push((await hubOrder(m).expect(201)).body);
    // Another customer's order (no hub) on the same route: not in the merchant's figures (review of L37).
    const stranger = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZM' });
    const theirs = (await A().post('/orders', {
      customerId: stranger.id, pickupName: 'Depot', pickupAddress: '9th Main, Jayanagar', pickupCity: 'Bengaluru', pickupState: '29', pickupPincode: '560011', pickupLat: 12.93, pickupLng: 77.58,
      ...DROP, consigneePhone: phone(), ...GOODS,
    }).expect(201)).body;
    const { routeId, trips: [t1, t2, t3], D } = await route(m.hub.id, 3, [...orders.map((o) => o.id), theirs.id]);
    await deliver(D, t1);
    await deliver(D, t2);
    await drive(D, t3, ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP']);
    await D.post(`/trips/${t3}/delivery-failed`, { action: 'HOLD', reason: 'RECEIVER_ABSENT' }).expect(201);
    await A().post(`/routes/${routeId}/costs`, { kind: 'FUEL', amountPaise: 200_00 }).expect(201);
    const otherOrder = (await hubOrder(other).expect(201)).body;
    await route(other.hub.id, 3, [otherOrder.id]);

    const q = `from=${day(3)}&to=${day(3)}`;
    const mine = (await A().get(`/reports/deliveries?${q}&ownerId=${m.customer.id}`).expect(200)).body;
    expect(mine.rows).toHaveLength(1);
    // Its share of the route's Rs 1,201 (hire and fuel) over four orders: three quarters, over two delivered.
    expect(mine.rows[0]).toMatchObject({
      date: day(3), hub: { id: m.hub.id, code: m.hub.code }, routes: 1, drops: 3, delivered: 2, failed: 1, open: 0,
      promised: 3, onTime: 2, onTimeBps: 6667, dropsPerRoute: 3, costPaise: 900_75, costPerDropPaise: 450_38, failReasons: { RECEIVER_ABSENT: 1 },
    });
    // The hub's whole route, for staff: the other customer's open drop and the whole cost.
    expect((await A().get(`/reports/deliveries?${q}&hubId=${m.hub.id}`).expect(200)).body.totals).toMatchObject({ drops: 4, open: 1, costPaise: 1201_00 });
    expect(mine.slots).toEqual([{ window: '10:00-12:00', delivered: 2, failed: 1, promised: 3, onTime: 2, onTimeBps: 6667 }]);
    // Without a filter, staff see every hub's routes of the days.
    const all = (await A().get(`/reports/deliveries?${q}`).expect(200)).body;
    expect(all.rows.map((r: { hubId: string }) => r.hubId)).toEqual(expect.arrayContaining([m.hub.id, other.hub.id]));
    expect((await A().get(`/reports/deliveries?${q}&hubId=${other.hub.id}`).expect(200)).body.totals).toMatchObject({ routes: 1, drops: 1, delivered: 0, open: 1 });

    // Refused: a driver, a range over 31 days or backwards, a malformed date.
    await D.get(`/reports/deliveries?${q}`).expect(403);
    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).get(`/reports/deliveries?${q}`).expect(200);
    expect((await A().get(`/reports/deliveries?from=${day(0)}&to=${day(31)}`).expect(400)).body.code).toBe('BAD_RANGE');
    expect((await A().get(`/reports/deliveries?from=${day(3)}&to=${day(2)}`).expect(400)).body.code).toBe('BAD_RANGE');
    await A().get('/reports/deliveries?from=2026-12&to=2026-12-08').expect(400);

    // The merchant's storefront sees its own hubs only.
    const own = (await ctx.api().get(`/platform/reports/deliveries?${q}`).set('X-Api-Key', m.key).expect(200)).body;
    expect(own.rows.map((r: { hubId: string }) => r.hubId)).toEqual([m.hub.id]);
    // Its own drops only; the operator's costs (supplier hire) are not shown to a merchant whose goods it carries.
    expect(own).toMatchObject({ costShown: false, totals: { drops: 3, delivered: 2, failed: 1, costPaise: null, costPerDropPaise: null } });
    expect((await ctx.api().get(`/platform/reports/deliveries?${q}&hubCode=${other.hub.code}`).set('X-Api-Key', m.key).expect(422)).body.code).toBe('HUB_NOT_FOUND');
    await ctx.api().get(`/platform/reports/deliveries?${q}`).expect(401);
  });
});
