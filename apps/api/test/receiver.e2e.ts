import { AuthUser } from '../src/common/auth';
import { deliveryWindow, windowText } from '../src/domain/receiver';
import { localDate, weekdayOf } from '../src/domain/slots';
import { ReceiverService } from '../src/modules/receiver';
import { RoutePlanningService } from '../src/modules/route-planning';
import { Ctx, World, inDays, phone, start, uniq } from './helpers';

/**
 * The receiver's day (PRD RTS-8, RTS-9, SLT-4; task L36): the window on the day and "you are next", instructions for
 * the driver, a slot change by the tracking link before the route leaves, another slot after a missed delivery (by the
 * link or by staff) up to the attempts allowed, and reverse pickups brought to the hub.
 */
describe('the receiver\'s day', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let south: { id: string };

  const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
    type: 'Polygon',
    coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
  });
  const day = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  /** An instant on a day, India time. */
  const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);
  const A = () => ctx.api(admin.token);
  const receiver = () => ctx.app.get(ReceiverService);
  const adminUser = (): AuthUser => ({ id: admin.id, role: 'ADMIN', partyId: null, name: 'Admin' });
  const sentTo = (to: string) => ctx.notifier.sent.filter((m) => m.to === to).map((m) => m.message);

  /** A merchant with a hub and a 10:00 to 12:00 slot on each of the days given (days ahead of today). */
  async function merchant(days: number[]) {
    const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZM' });
    const hub = (await A().post('/hubs', {
      ownerId: customer.id, code: `H${uniq()}`, name: 'Jayanagar store', addressLine: '9th Main, Jayanagar', pincode: '560011', lat: 12.93, lng: 77.58,
      openingHours: {}, contactPhone: phone(), zoneIds: [south.id],
    }).expect(201)).body as { id: string; code: string };
    const slots: Record<number, { id: string; slotId: string }> = {};
    for (const n of days) {
      const t = (await A().post(`/hubs/${hub.id}/slot-templates`, { weekday: weekdayOf(day(n)), from: '10:00', to: '12:00', capacity: 5, cutoffMinutes: 60 }).expect(201)).body;
      slots[n] = { id: t.id, slotId: `${t.id}@${day(n)}` };
    }
    return { customer, hub, slots };
  }

  type Merchant = Awaited<ReturnType<typeof merchant>>;

  function hubOrder(m: Merchant, slotDay: number, over: object = {}) {
    return A().post('/orders', {
      customerId: m.customer.id, hubCode: m.hub.code, slotId: m.slots[slotDay].slotId, serviceType: 'CITY_SCHEDULED',
      dropName: 'Asha', dropAddress: '2nd Stage, BTM', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076', dropLat: 12.91, dropLng: 77.61,
      consigneePhone: phone(), material: 'Retail goods', weightKg: 40, packages: 1, vehicleType: 'TRUCK_22FT', reportingAt: inDays(1), pricePaise: 900_00, ...over,
    });
  }

  /** A route on the day given with these orders, assigned to a new owner-driver at a fixed hire. */
  async function route(m: Merchant, n: number, orderIds: string[]) {
    const r = (await A().post('/routes', { hubId: m.hub.id, date: day(n), from: '08:00', to: '20:00' }).expect(201)).body as { id: string };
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
  const missDrop = async (D: ReturnType<Ctx['api']>, tripId: string) => {
    await drive(D, tripId, ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP']);
    await D.post(`/trips/${tripId}/delivery-failed`, { action: 'HOLD', reason: 'RECEIVER_ABSENT' }).expect(201);
    // The same report sent again after a lost answer is taken as made, not refused as "not at the drop".
    expect((await D.post(`/trips/${tripId}/delivery-failed`, { action: 'HOLD', reason: 'RECEIVER_ABSENT' }).expect(201)).body).toMatchObject({ trip: { status: 'HELD' }, returnCharge: null });
    expect(await ctx.prisma.tripEvent.count({ where: { tripId, type: 'DELIVERY_FAILED' } })).toBe(1);
  };
  const link = (token: string) => ({
    get: () => ctx.api().get(`/public/track/${token}/delivery`),
    slots: () => ctx.api().get(`/public/track/${token}/slots`),
    choose: (slotId: string) => ctx.api().post(`/public/track/${token}/slot`, { slotId }),
    note: (text: string) => ctx.api().post(`/public/track/${token}/instructions`, { text }),
  });

  beforeAll(async () => {
    process.env.PUBLIC_BASE_URL = 'https://app.test.local';
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityScheduled: true } }).expect(200);
    await A().put('/settings/safeguards', { value: { failedDeliveryWaitMin: 0 } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    south = (await A().post(`/cities/${blr.id}/zones`, { name: 'South', geometry: box(77.5, 12.85, 77.7, 12.99), pincodes: ['560011', '560076'] }).expect(201)).body;
  });
  afterAll(async () => {
    delete process.env.PUBLIC_BASE_URL;
    await ctx.close();
  });

  it('tells the receiver the window on the day and that they are next, once each; keeps their note for the driver', async () => {
    const m = await merchant([2]);
    const o1 = (await hubOrder(m, 2).expect(201)).body;
    const o2 = (await hubOrder(m, 2).expect(201)).body;
    const { routeId, trips: [t1, t2], tokens: [k1, k2], D } = await route(m, 2, [o1.id, o2.id]);

    // Before seven in the morning, and on another day, nothing goes.
    expect(await receiver().tick(at(day(2), '06:59'))).toEqual({ window: 0, changed: 0, next: 0 });
    expect(await receiver().tick(at(day(1), '09:00'))).toEqual({ window: 0, changed: 0, next: 0 });
    // Two ticks at once (two API processes) still message each receiver once.
    const first = await Promise.all([receiver().tick(at(day(2), '07:05')), receiver().tick(at(day(2), '07:05'))]);
    expect(first.reduce((n, r) => n + r.window, 0)).toBeGreaterThanOrEqual(2);
    expect(sentTo(o1.consigneePhone)).toEqual([expect.stringContaining(`arrives today, 10:00 am to 12:00 pm. Leave instructions for the driver or change the slot: https://app.test.local/track/${k1}`)]);
    expect(sentTo(o2.consigneePhone)).toHaveLength(1);
    await receiver().tick(at(day(2), '07:06'));
    expect(sentTo(o2.consigneePhone)).toHaveLength(1);

    // On the road: the receiver of the first drop is next; the second is told when its turn comes.
    for (const t of [t1, t2]) await drive(D, t, ['AT_PICKUP', 'LOADED', 'IN_TRANSIT']);
    expect((await receiver().tick(at(day(2), '10:00'))).next).toBeGreaterThanOrEqual(1);
    expect(sentTo(o1.consigneePhone).at(-1)).toMatch(new RegExp(`^You are next: the driver with order ${o1.orderNo} arrives in about \\d+ minutes\\. Track: https://app\\.test\\.local/track/${k1}$`));
    await receiver().tick(at(day(2), '10:01'));
    const nextTo = (phone: string) => sentTo(phone).filter((t) => t.startsWith('You are next'));
    expect(nextTo(o1.consigneePhone)).toHaveLength(1);
    expect(nextTo(o2.consigneePhone)).toHaveLength(0);
    expect((await link(k2).get().expect(200)).body).toMatchObject({
      orderNo: o2.orderNo, status: 'IN_TRANSIT', attempt: 1, maxAttempts: 3, dropsBefore: 1, window: { text: '10:00 am to 12:00 pm' },
      note: null, canNote: true, canChangeSlot: false, canRebook: false,
    });
    await drive(D, t1, ['AT_DROP', 'UNLOADED']);
    await receiver().tick(at(day(2), '10:30'));
    expect(sentTo(o2.consigneePhone).at(-1)).toMatch(/^You are next/);

    // A note for the driver: plain and short; the driver sees it on the route.
    expect((await link(k2).note('x').expect(400)).body.code).toBe('BAD_NOTE');
    expect((await link(k2).note('Gate \u0007 code').expect(400)).body.code).toBe('BAD_NOTE');
    const noted = (await link(k2).note('  Leave it with\n the guard ').expect(200)).body;
    expect(noted.note).toMatchObject({ text: 'Leave it with the guard' });
    const seen = (await D.get(`/routes/${routeId}`).expect(200)).body.stops.find((s: { kind: string; order: { id: string } }) => s.kind === 'DROP' && s.order.id === o2.id);
    expect(seen.order.receiverNote).toBe('Leave it with the guard');
    expect((await A().get(`/routes/${routeId}`).expect(200)).body.stops.find((s: { order: { id: string } }) => s.order.id === o2.id).order.receiverNote).toBe('Leave it with the guard');
    // Each link may choose a slot a few times in ten minutes, counted apart from other links on the same network.
    for (let i = 0; i < 5; i++) await link(k2).choose('x').expect(400);
    await link(k2).choose('x').expect(429);
    await link(k1).choose('x').expect(400);
    // Once delivered, a note no longer reaches anyone; an unknown link is not found.
    expect((await link(k1).note('Ring the bell').expect(409)).body.code).toBe('NOTE_CLOSED');
    await link('no-such-token').get().expect(404);
  });

  it('tells the receiver a corrected window when a re-plan on the road moves it, once, and not for a small move (L41)', async () => {
    const m = await merchant([2]);
    const loose = (await hubOrder(m, 2, { slotId: undefined }).expect(201)).body;
    const slotted = (await hubOrder(m, 2).expect(201)).body;
    const { routeId, trips: [tl, ts], tokens: [kl, ks] } = await route(m, 2, [loose.id, slotted.id]);
    const plan = (hhmm: string) => ctx.app.get(RoutePlanningService).replan(routeId, adminUser(), at(day(2), hhmm));
    const windowNow = async (orderId: string, slot: { from: Date; to: Date } | null) =>
      deliveryWindow(slot, (await ctx.prisma.routeStop.findFirstOrThrow({ where: { routeId, orderId, kind: 'DROP' } })).plannedAt, 60)!;
    const changedTo = (o: { consigneePhone: string }) => sentTo(o.consigneePhone).filter((t) => t.startsWith('New delivery time'));
    const trip = (id: string) => ctx.prisma.trip.findUniqueOrThrow({ where: { id } });

    // Re-planned before anyone was told: the day's message carries the new times, and the mark is cleared with it.
    await plan('07:00');
    expect((await trip(tl)).windowRecheckAt).not.toBeNull();
    expect((await receiver().tick(at(day(2), '07:05'))).changed).toBe(0);
    expect(sentTo(loose.consigneePhone)).toEqual([expect.stringContaining(`arrives today, ${windowText(await windowNow(loose.id, null))}.`)]);
    expect(await trip(tl)).toMatchObject({ windowRecheckAt: null, windowFrom: (await windowNow(loose.id, null)).from });
    // An order added on the road after that had no time to tell: it hears nothing yet.
    const added = (await hubOrder(m, 2, { slotId: undefined }).expect(201)).body;
    await A().post(`/routes/${routeId}/orders`, { orderIds: [added.id], hirePricePaise: 100_00 }).expect(200);
    expect((await receiver().tick(at(day(2), '07:06'))).changed).toBe(0);
    expect(sentTo(added.consigneePhone)).toHaveLength(0);

    // Re-planned on the road two hours later: the order with no slot gets a new window, once, though two ticks run;
    // the added order is sent its first window as the day's message (review of L41).
    await plan('09:00');
    const both = await Promise.all([receiver().tick(at(day(2), '09:01')), receiver().tick(at(day(2), '09:01'))]);
    expect(both.reduce((n, r) => n + r.changed, 0)).toBe(2);
    expect(changedTo(loose)).toEqual([
      `New delivery time for your order ${loose.orderNo} from ${m.customer.name}: today, ${windowText(await windowNow(loose.id, null))}. Track it or leave instructions for the driver: https://app.test.local/track/${kl}`,
    ]);
    expect(sentTo(added.consigneePhone)).toEqual([expect.stringContaining(`arrives today, ${windowText(await windowNow(added.id, null))}.`)]);
    // The slotted order is still planned inside its slot: its window stands.
    expect(changedTo(slotted)).toHaveLength(0);

    // A move under 15 minutes is checked and not told.
    const told = await trip(tl);
    await plan('09:10');
    const small = Math.abs((await windowNow(loose.id, null)).from.getTime() - told.windowFrom!.getTime()) / 60_000;
    expect(small).toBeGreaterThan(0);
    expect(small).toBeLessThan(15);
    expect((await trip(tl)).windowRecheckAt).not.toBeNull();
    expect((await receiver().tick(at(day(2), '09:11'))).changed).toBe(0);
    expect(await trip(tl)).toMatchObject({ windowRecheckAt: null, windowFrom: told.windowFrom });
    expect(changedTo(loose)).toHaveLength(1);

    // Re-planned so late the slot will be missed: its receiver is told the window it will really get, not the slot.
    await plan('11:55');
    await receiver().tick(at(day(2), '11:56'));
    const slot = { from: at(day(2), '10:00'), to: at(day(2), '12:00') };
    const late = await windowNow(slotted.id, slot);
    expect(late.from.getTime()).toBeGreaterThan(slot.from.getTime());
    expect(changedTo(slotted)).toEqual([expect.stringContaining(`today, ${windowText(late)}. Track it or leave instructions for the driver: https://app.test.local/track/${ks}`)]);
    expect((await link(ks).get().expect(200)).body.window).toMatchObject({ text: windowText(late) });
    expect((await trip(ts)).windowRecheckAt).toBeNull();
  });

  it('checks a window again when a re-plan lands while the tick is checking it (review of L41)', async () => {
    const m = await merchant([2]);
    const loose = (await hubOrder(m, 2, { slotId: undefined }).expect(201)).body;
    const { routeId, trips: [tl] } = await route(m, 2, [loose.id]);
    const plan = (hhmm: string) => ctx.app.get(RoutePlanningService).replan(routeId, adminUser(), at(day(2), hhmm));
    await plan('07:00');
    await receiver().tick(at(day(2), '07:05'));
    // The tick read the trip after one re-plan; a second re-plan marks it again before the tick claims it.
    await plan('07:10');
    const read = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: tl } });
    await plan('09:00');
    const stale = await ctx.prisma.trip.updateMany({ where: { id: tl, windowRecheckAt: read.windowRecheckAt, windowFrom: read.windowFrom }, data: { windowRecheckAt: null } });
    expect(stale.count).toBe(0);
    // So the next tick still sees the move.
    expect((await receiver().tick(at(day(2), '09:01'))).changed).toBe(1);
  });

  it('moves the delivery to another slot before the route leaves and before the cut-off, and not after', async () => {
    const m = await merchant([2, 3]);
    const o1 = (await hubOrder(m, 2).expect(201)).body;
    const o2 = (await hubOrder(m, 2).expect(201)).body;
    const { routeId, trips: [t1, t2], tokens: [k1, k2], D } = await route(m, 2, [o1.id, o2.id]);

    expect((await link(k1).get().expect(200)).body).toMatchObject({ canChangeSlot: true, canRebook: false, slot: { slotId: m.slots[2].slotId } });
    const choices = (await link(k1).slots().expect(200)).body.items.map((s: { slotId: string }) => s.slotId);
    expect(choices).toContain(m.slots[3].slotId);
    expect(choices).not.toContain(m.slots[2].slotId);
    await link(k1).choose('not-a-slot').expect(400);

    const moved = (await link(k1).choose(m.slots[3].slotId).expect(200)).body;
    expect(moved).toMatchObject({ status: 'CANCELLED', slot: { slotId: m.slots[3].slotId }, canChangeSlot: false });
    // The order is open for a route on the new day; the old place is free; the route keeps only the other order.
    expect(await ctx.prisma.order.findUniqueOrThrow({ where: { id: o1.id } })).toMatchObject({ status: 'OPEN', routeId: null, attempts: 1 });
    const bookings = await ctx.prisma.slotBooking.findMany({ where: { orderId: o1.id }, orderBy: { createdAt: 'asc' } });
    expect(bookings.map((b) => [b.date, b.status])).toEqual([[day(2), 'RELEASED'], [day(3), 'CONFIRMED']]);
    const left = (await A().get(`/routes/${routeId}`).expect(200)).body;
    expect(left.stops.map((s: { order: { id: string } }) => s.order.id)).not.toContain(o1.id);
    expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t2 } })).hirePricePaise).toBe(1001_00);
    expect((await link(k1).choose(m.slots[2].slotId).expect(409)).body.code).toBe('SLOT_LOCKED');

    // Past the slot's cut-off the receiver cannot move it; once on the way, neither.
    await A().patch(`/slot-templates/${m.slots[2].id}`, { cutoffMinutes: 7 * 1440 }).expect(200);
    expect((await link(k2).get().expect(200)).body.canChangeSlot).toBe(false);
    expect((await link(k2).slots().expect(200)).body.items).toEqual([]);
    expect((await link(k2).choose(m.slots[3].slotId).expect(409)).body.code).toBe('SLOT_LOCKED');
    await A().patch(`/slot-templates/${m.slots[2].id}`, { cutoffMinutes: 60 }).expect(200);
    // An advance paid on the trip keeps it: only staff can unwind that.
    expect((await link(k2).get().expect(200)).body.canChangeSlot).toBe(true);
    await A().post(`/trips/${t2}/advances`, { amountPaise: 100_00, mode: 'CASH' }).expect(201);
    expect((await link(k2).get().expect(200)).body.canChangeSlot).toBe(false);
    expect((await link(k2).choose(m.slots[3].slotId).expect(409)).body.code).toBe('SLOT_LOCKED');
    await drive(D, t2, ['AT_PICKUP']);
    expect((await link(k2).choose(m.slots[3].slotId).expect(409)).body.code).toBe('SLOT_LOCKED');
    void t1;
  });

  it('lets the receiver move an order with no slot only until its route starts', async () => {
    const m = await merchant([2, 3]);
    const o = (await hubOrder(m, 2, { slotId: undefined }).expect(201)).body;
    const { routeId, tokens: [k] } = await route(m, 2, [o.id]);
    expect((await link(k).get().expect(200)).body).toMatchObject({ slot: null, canChangeSlot: true });
    // The route's start has passed (as on the day): the order stays on it.
    await ctx.prisma.route.update({ where: { id: routeId }, data: { startsAt: new Date(Date.now() - 60_000) } });
    expect((await link(k).get().expect(200)).body.canChangeSlot).toBe(false);
    expect((await link(k).choose(m.slots[3].slotId).expect(409)).body.code).toBe('SLOT_LOCKED');
  });

  it('does not book a missed delivery again when its fare was paid in cash on the trip', async () => {
    const m = await merchant([2, 3]);
    const o = (await hubOrder(m, 2, { paymentMode: 'CASH' }).expect(201)).body;
    const { trips: [t], D } = await route(m, 2, [o.id]);
    await drive(D, t, ['AT_PICKUP', 'LOADED']);
    const fare = (await D.get(`/trips/${t}/cash`).expect(200)).body;
    await D.post(`/trips/${t}/cash`, { amountPaise: fare.toCollectPaise, mode: 'CASH' }).expect(201);
    await drive(D, t, ['IN_TRANSIT', 'AT_DROP']);
    await D.post(`/trips/${t}/delivery-failed`, { action: 'HOLD', reason: 'RECEIVER_ABSENT' }).expect(201);
    expect((await A().post(`/trips/${t}/rebook`, { slotId: m.slots[3].slotId }).expect(409)).body.code).toBe('FARE_TAKEN_ON_TRIP');
    expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t } })).status).toBe('HELD');
  });

  it('pays the supplier for a failed attempt booked again, without reopening the trip; an attempt whose hire moved is not paid twice (L42)', async () => {
    const finance = await ctx.staff('FINANCE');
    const F = () => ctx.api(finance.token);
    const m = await merchant([2, 3]);
    // Alone on its route: the attempt keeps the route's whole hire.
    const alone = (await hubOrder(m, 2).expect(201)).body;
    const one = await route(m, 2, [alone.id]);
    const [t] = one.trips;
    // Not before the attempt has ended: a held delivery may still be delivered.
    await missDrop(one.D, t);
    expect((await F().post(`/trips/${t}/settlement`).expect(409)).body.code).toBe('POD_NOT_VERIFIED');
    await A().post(`/trips/${t}/rebook`, { slotId: m.slots[3].slotId }).expect(200);
    expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t } })).hirePricePaise).toBe(1001_00);

    const draft = (await F().post(`/trips/${t}/settlement`).expect(201)).body;
    expect(draft).toMatchObject({ status: 'DRAFT', hirePaise: 1001_00, grossPaise: 1001_00 });
    // Maker-checker as for any settlement.
    expect((await F().post(`/settlements/${draft.id}/approve`).expect(403)).body.code).toBe('MAKER_CHECKER');
    await A().post(`/settlements/${draft.id}/approve`).expect(201);
    expect((await A().post(`/settlements/${draft.id}/pay`, { reference: 'UTR-ATTEMPT-1' }).expect(201)).body).toMatchObject({ status: 'PAID' });
    // The trip stays an ended attempt: the order's next attempt is its live trip.
    expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t } })).status).toBe('REBOOKED');
    expect(await ctx.prisma.order.findUniqueOrThrow({ where: { id: alone.id } })).toMatchObject({ status: 'OPEN', attempts: 2 });
    const posted = await ctx.prisma.ledgerEntry.aggregate({ where: { tripId: t, account: 'HIRE_COST' }, _sum: { debitPaise: true } });
    expect(posted._sum.debitPaise).toBe(1001_00);
    expect((await F().get('/ledger/trial-balance').expect(200)).body.balanced).toBe(true);
    // Paid once.
    expect((await F().post(`/trips/${t}/settlement`).expect(409)).body.code).toBe('SETTLEMENT_LOCKED');

    // On a route with another trip, the fixed hire moved to it: the attempt has nothing of its own to pay.
    const o1 = (await hubOrder(m, 2).expect(201)).body;
    const o2 = (await hubOrder(m, 2).expect(201)).body;
    const two = await route(m, 2, [o1.id, o2.id]);
    await missDrop(two.D, two.trips[0]);
    await A().post(`/trips/${two.trips[0]}/rebook`, { slotId: m.slots[3].slotId }).expect(200);
    expect((await F().post(`/trips/${two.trips[0]}/settlement`).expect(409)).body.code).toBe('NO_HIRE_ON_ATTEMPT');
  });

  it('books a missed delivery in another slot by the link or by staff, keeps the route whole, and stops at the attempts allowed', async () => {
    const m = await merchant([2, 3, 4]);
    const o1 = (await hubOrder(m, 2).expect(201)).body;
    const o2 = (await hubOrder(m, 2).expect(201)).body;
    const first = await route(m, 2, [o1.id, o2.id]);
    const [t1, t2] = first.trips;
    const before = await ctx.prisma.trip.findMany({ where: { id: { in: [t1, t2] } } });
    const hireTotal = before.reduce((n, t) => n + t.hirePricePaise, 0);

    // Not held yet: nothing to book again.
    expect((await A().post(`/trips/${t1}/rebook`, { slotId: m.slots[3].slotId }).expect(409)).body.code).toBe('NOT_HELD');
    await missDrop(first.D, t1);
    expect(sentTo(o1.consigneePhone).at(-1)).toBe(`We could not deliver order ${o1.orderNo} today. We are holding it: choose another delivery slot here: https://app.test.local/track/${first.tokens[0]}`);
    expect((await link(first.tokens[0]).get().expect(200)).body).toMatchObject({ status: 'HELD', canRebook: true, canChangeSlot: false, attempt: 1 });
    expect((await link(first.tokens[0]).slots().expect(200)).body.items.map((s: { slotId: string }) => s.slotId)).toContain(m.slots[3].slotId);

    // Two choices at once: one wins.
    const both = await Promise.all([link(first.tokens[0]).choose(m.slots[3].slotId), link(first.tokens[0]).choose(m.slots[3].slotId)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await link(first.tokens[0]).get().expect(200)).body).toMatchObject({ status: 'REBOOKED', slot: { slotId: m.slots[3].slotId }, canRebook: false, attempt: 2 });
    expect(await ctx.prisma.order.findUniqueOrThrow({ where: { id: o1.id } })).toMatchObject({ status: 'OPEN', routeId: null, attempts: 2 });
    // The route shows the stop as failed; its fixed hire now sits with the other trip.
    const r1 = (await A().get(`/routes/${first.routeId}`).expect(200)).body;
    expect(r1.stops.find((s: { kind: string; order: { id: string } }) => s.kind === 'DROP' && s.order.id === o1.id).status).toBe('FAILED');
    const after = await ctx.prisma.trip.findMany({ where: { id: { in: [t1, t2] } }, orderBy: { tripNo: 'asc' } });
    expect(after.find((t) => t.id === t1)!.hirePricePaise).toBe(0);
    expect(after.reduce((n, t) => n + t.hirePricePaise, 0)).toBe(hireTotal);
    // The order goes on another route, not back on the one it was missed on.
    expect((await A().post(`/routes/${first.routeId}/orders`, { orderIds: [o1.id] }).expect(409)).body.code).toBe('ORDER_FAILED_ON_ROUTE');

    // Missed again on the next day's route: staff book it this time; a driver may not.
    const second = await route(m, 3, [o1.id]);
    await missDrop(second.D, second.trips[0]);
    expect((await A().get(`/trips/${second.trips[0]}/rebook-slots`).expect(200)).body.items.map((s: { slotId: string }) => s.slotId)).toContain(m.slots[4].slotId);
    await second.D.post(`/trips/${second.trips[0]}/rebook`, { slotId: m.slots[4].slotId }).expect(403);
    const ops = await ctx.staff('OPS');
    expect((await ctx.api(ops.token).post(`/trips/${second.trips[0]}/rebook`, { slotId: m.slots[4].slotId }).expect(200)).body).toMatchObject({ status: 'REBOOKED' });
    expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: o1.id } })).attempts).toBe(3);

    // The third miss is the last allowed: the receiver is not offered a slot, and the goods go back.
    const third = await route(m, 4, [o1.id]);
    const sentBefore = sentTo(o1.consigneePhone).length;
    await missDrop(third.D, third.trips[0]);
    expect(sentTo(o1.consigneePhone).slice(sentBefore).some((t) => t.startsWith('We could not deliver'))).toBe(false);
    expect((await link(third.tokens[0]).get().expect(200)).body).toMatchObject({ canRebook: false, attempt: 3 });
    expect((await link(third.tokens[0]).choose(m.slots[2].slotId).expect(409)).body.code).toBe('ATTEMPTS_USED');
    expect((await A().post(`/trips/${third.trips[0]}/rebook`, { slotId: m.slots[2].slotId }).expect(409)).body.code).toBe('ATTEMPTS_USED');
    await A().post(`/trips/${third.trips[0]}/delivery-failed`, { action: 'RETURN', note: 'Three attempts made' }).expect(201);
  });

  it('tells the person handing a reverse pickup over its window and that they are next; the receivers of deliveries as before (L43)', async () => {
    const m = await merchant([2]);
    const out = (await hubOrder(m, 2).expect(201)).body;
    const back = (await hubOrder(m, 2, { toHub: true }).expect(201)).body;
    const { routeId, trips: [to, tb], tokens: [, kb], D } = await route(m, 2, [out.id, back.id]);
    const sentToBack = () => sentTo(back.consigneePhone);

    // The day's message: the slot is when it is collected.
    await receiver().tick(at(day(2), '07:05'));
    expect(sentToBack()).toEqual([
      `We collect order ${back.orderNo} for ${m.customer.name} from you today, 10:00 am to 12:00 pm. Keep it ready; leave instructions for the driver: https://app.test.local/track/${kb}`,
    ]);
    expect(sentTo(out.consigneePhone)).toEqual([expect.stringContaining('arrives today, 10:00 am to 12:00 pm.')]);
    expect((await link(kb).get().expect(200)).body).toMatchObject({ reversePickup: true, window: { text: '10:00 am to 12:00 pm' }, dropsBefore: null });

    // On the road, the delivery ahead of it is next first; once made, the reverse pickup is, and only its person is told.
    await drive(D, to, ['AT_PICKUP', 'LOADED', 'IN_TRANSIT']);
    await receiver().tick(at(day(2), '10:00'));
    expect(sentTo(out.consigneePhone).at(-1)).toMatch(/^You are next: the driver with order/);
    expect(sentToBack()).toHaveLength(1);
    expect((await link(kb).get().expect(200)).body).toMatchObject({ dropsBefore: 1 });
    await drive(D, to, ['AT_DROP', 'UNLOADED']);
    await receiver().tick(at(day(2), '10:30'));
    expect(sentToBack().at(-1)).toMatch(new RegExp(`^You are next: the driver collecting order ${back.orderNo} arrives in about \\d+ minutes\\. Track: https://app\\.test\\.local/track/${kb}$`));
    expect((await link(kb).get().expect(200)).body).toMatchObject({ dropsBefore: 0 });
    await receiver().tick(at(day(2), '10:31'));
    expect(sentToBack()).toHaveLength(2);

    // Collected: nothing more goes to the person who handed it over, even with every notice armed again.
    await drive(D, tb, ['AT_PICKUP', 'LOADED']);
    await ctx.app.get(RoutePlanningService).replan(routeId, adminUser(), at(day(2), '12:30'));
    await ctx.prisma.trip.update({ where: { id: tb }, data: { windowNoticeAt: null, nextNoticeAt: null, windowRecheckAt: new Date(), windowFrom: null, windowTo: null } });
    await receiver().tick(at(day(2), '12:31'));
    expect(sentToBack()).toHaveLength(2);
  });

  it('does not tell a reverse pickup it is next before its route is on its way (review of L43)', async () => {
    const m = await merchant([2]);
    const back = (await hubOrder(m, 2, { toHub: true }).expect(201)).body;
    const { trips: [tb], tokens: [kb] } = await route(m, 2, [back.id]);
    const nextTo = () => sentTo(back.consigneePhone).filter((t) => t.startsWith('You are next'));
    // The route's start has passed, but the driver has not reached a stop or sent a position.
    await receiver().tick(at(day(2), '08:05'));
    expect(nextTo()).toHaveLength(0);
    expect((await link(kb).get().expect(200)).body.dropsBefore).toBeNull();
    // A fresh position from the driver: on its way.
    await ctx.prisma.trip.update({ where: { id: tb }, data: { lastLocationAt: at(day(2), '08:09'), lastLat: 12.93, lastLng: 77.58 } });
    await receiver().tick(at(day(2), '08:10'));
    expect(nextTo()).toEqual([expect.stringContaining(`the driver collecting order ${back.orderNo} arrives in about`)]);
  });

  it('collects a reverse pickup at the address sent and brings it to the hub, with nothing taken at the door', async () => {
    const m = await merchant([2]);
    expect((await hubOrder(m, 2, { toHub: true, codPaise: 100_00 }).expect(400)).body.code).toBe('REVERSE_PICKUP_NO_DOOR_PAYMENT');
    expect((await hubOrder(m, 2, { toHub: true, hubCode: undefined, slotId: undefined, pickupName: 'Asha', pickupAddress: 'BTM', pickupCity: 'Bengaluru', pickupState: '29' }).expect(400)).body.code)
      .toBe('REVERSE_PICKUP_NEEDS_HUB');
    const back = (await hubOrder(m, 2, { toHub: true }).expect(201)).body;
    expect(back).toMatchObject({ toHub: true, pickupName: 'Asha', pickupPincode: '560076', pickupLat: 12.91, dropName: 'Jayanagar store', dropPincode: '560011', dropLat: 12.93 });
    const out = (await hubOrder(m, 2).expect(201)).body;
    // On a route the outbound order is loaded at the hub at the start; the return is collected on the way and dropped at the hub.
    const r = (await A().post('/routes', { hubId: m.hub.id, date: day(2), from: '08:00', to: '20:00' }).expect(201)).body;
    await A().post(`/routes/${r.id}/orders`, { orderIds: [out.id, back.id] }).expect(200);
    const stops = (await A().get(`/routes/${r.id}`).expect(200)).body.stops as { kind: string; order: { id: string; toHub: boolean }; window: { from: string | null; to: string | null } }[];
    expect(stops.map((s) => [s.order.id, s.kind])).toEqual([[out.id, 'PICKUP'], [out.id, 'DROP'], [back.id, 'PICKUP'], [back.id, 'DROP']]);
    // The return's slot is when it is collected.
    expect(stops[2].window).toEqual({ from: at(day(2), '10:00').toISOString(), to: at(day(2), '12:00').toISOString() });
    expect(stops[3].window).toEqual({ from: null, to: null });
    // Handed over at the hub: the delivery code goes to the hub's contact, not to whoever gave the goods.
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id);
    const assigned = (await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1001_00 }).expect(200)).body;
    const tripId = assigned.stops.find((s: { kind: string; order: { id: string } }) => s.order.id === back.id && s.kind === 'DROP').trip.id;
    const D = ctx.api(await ctx.tokenForParty(owner.id));
    await drive(D, tripId, ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED']);
    const hub = await ctx.prisma.hub.findUniqueOrThrow({ where: { id: m.hub.id } });
    expect((await D.post(`/trips/${tripId}/pod/otp`).expect(201)).body.to).toBe(`******${hub.contactPhone!.slice(-4)}`);
  });
});
