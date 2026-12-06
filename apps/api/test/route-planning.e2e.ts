import { AuthUser } from '../src/common/auth';
import { localDate } from '../src/domain/slots';
import { lockRoute } from '../src/modules/route-hire';
import { RoutePlanningService } from '../src/modules/route-planning';
import { Ctx, World, inDays, phone, start, uniq } from './helpers';

/** Route planning, re-planning and the route board (PRD RTS-4, RTS-5, RTS-7, CTY-1; tasks L30, L30b). */
describe('route planning', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let south: { id: string };
  let merchant: { id: string };
  let hub: { id: string; code: string };
  let blr: { id: string };

  const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
    type: 'Polygon',
    coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
  });
  const JAYANAGAR = { lat: 12.93, lng: 77.58 };
  /** Places east of the hub, about 1, 3 and 6 km away. */
  const NEAR = { lat: 12.93, lng: 77.59 };
  const MID = { lat: 12.93, lng: 77.608 };
  const FAR = { lat: 12.93, lng: 77.635 };

  const day = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const A = () => ctx.api(admin.token);
  const shift = () => ({ hubId: hub.id, date: day(2), from: '08:00', to: '20:00' });

  async function hubOrder(to = NEAR, over: object = {}) {
    return (await A().post('/orders', {
      customerId: merchant.id, hubCode: hub.code, serviceType: 'CITY_SCHEDULED',
      dropName: 'Customer', dropAddress: 'East End', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560011', dropLat: to.lat, dropLng: to.lng,
      consigneePhone: phone(), material: 'Groceries', weightKg: 40, packages: 2, vehicleType: 'TRUCK_22FT', reportingAt: inDays(1), pricePaise: 900_00, ...over,
    }).expect(201)).body as { id: string; orderNo: string };
  }

  interface PlanStop { orderId: string; orderNo: string; kind: 'PICKUP' | 'DROP'; plannedAt: string }
  interface Plan { solver: string; note: string | null; routes: { payloadKg: number; peakKg: number; distanceKm: number; stops: PlanStop[] }[]; unassigned: { orderId: string; reason: string; message: string }[] }
  interface RouteView {
    id: string; routeNo: string; status: string;
    stops: { id: string; kind: string; plannedAt: string | null; locked: boolean; order: { id: string; orderNo: string }; trip: { id: string } | null; entryBan: { name: string; verify: boolean } | null }[];
  }

  const plan = (orderIds: string[], fleet: object[] = [{ payloadKg: 1000, count: 1 }]) => A().post('/route-planning/plan', { ...shift(), orderIds, fleet });
  const asRoutes = (p: Plan) => p.routes.map((r) => ({ stops: r.stops.map(({ orderId, kind }) => ({ orderId, kind })) }));
  const apply = (routes: object[]) => A().post('/route-planning/apply', { ...shift(), routes });
  const seq = (r: RouteView) => r.stops.map((s) => `${s.kind[0]}:${s.order.orderNo}`);
  const shiftStart = () => new Date(`${day(2)}T08:00:00+05:30`).getTime();
  const service = () => ctx.app.get(RoutePlanningService);
  const adminUser = (): AuthUser => ({ id: admin.id, role: 'ADMIN', partyId: null, name: 'Admin' });

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityScheduled: true } }).expect(200);
    blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    south = (await A().post(`/cities/${blr.id}/zones`, { name: 'South', geometry: box(77.5, 12.85, 77.7, 12.99), pincodes: ['560011', '560076', '560034'] }).expect(201)).body;
    merchant = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZM' });
    hub = (await A().post('/hubs', {
      ownerId: merchant.id, code: `H${uniq()}`, name: 'Jayanagar store', addressLine: '9th Main, Jayanagar', pincode: '560011', ...JAYANAGAR,
      openingHours: {}, contactPhone: phone(), zoneIds: [south.id],
    }).expect(201)).body;
  });
  afterAll(() => ctx.close());

  describe('planning', () => {
    it('groups the orders into routes for the fleet, nearest drops first, and says why it left any out', async () => {
      const [far, near, mid, extra, fifth] = [await hubOrder(FAR), await hubOrder(NEAR), await hubOrder(MID), await hubOrder(MID), await hubOrder(NEAR)];
      const heavy = await hubOrder(NEAR, { weightKg: 500 });
      const early = await hubOrder(NEAR, { expectedDeliveryAt: new Date(new Date(inDays(1)).getTime() + 3_600_000).toISOString() });
      const taken = await hubOrder(NEAR);
      const other = (await A().post('/routes', shift()).expect(201)).body as RouteView;
      await A().post(`/routes/${other.id}/orders`, { orderIds: [taken.id] }).expect(200);
      const routesBefore = await ctx.prisma.route.count();
      const p = (await plan([far.id, near.id, mid.id, extra.id, fifth.id, heavy.id, early.id, taken.id], [{ payloadKg: 100, count: 2 }]).expect(200)).body as Plan;
      expect(p.solver).toBe('BUILTIN');
      expect(p.note).toBeNull();
      // 100 kg each: two 40 kg orders per vehicle; the fifth fits neither first load, so one goes back to the hub for it.
      expect(p.routes).toHaveLength(2);
      expect(p.routes.every((r) => r.peakKg === 80 && r.stops[0].kind === 'PICKUP' && r.stops[1].kind === 'PICKUP')).toBe(true);
      expect(p.routes.flatMap((r) => r.stops).filter((s) => s.kind === 'DROP')).toHaveLength(5);
      expect(p.routes.map((r) => r.stops.length).sort()).toEqual([4, 6]);
      const reloads = p.routes.find((r) => r.stops.length === 6)!.stops.map((s) => s.kind);
      // The second load is fetched once a drop has made room (whichever way is shorter), never past the payload.
      expect(reloads.lastIndexOf('PICKUP')).toBeGreaterThan(reloads.indexOf('DROP'));
      const reasons = Object.fromEntries(p.unassigned.map((u) => [u.orderId, u.reason]));
      expect(reasons).toEqual({ [heavy.id]: 'TOO_HEAVY', [early.id]: 'OUTSIDE_SHIFT', [taken.id]: 'NOT_AVAILABLE' });
      // Planned times run through the shift; nothing is saved.
      const times = p.routes.flatMap((r) => r.stops.map((s) => new Date(s.plannedAt).getTime()));
      const startsAt = new Date(`${day(2)}T08:00:00+05:30`).getTime();
      expect(Math.min(...times)).toBe(startsAt);
      expect(Math.max(...times)).toBeLessThan(startsAt + 12 * 3_600_000);
      expect(await ctx.prisma.route.count()).toBe(routesBefore);
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: near.id } })).routeId).toBeNull();
      // One vehicle that takes everything: one route, drops in order along the road.
      const one = (await plan([far.id, near.id, mid.id]).expect(200)).body as Plan;
      expect(one.routes[0].stops.filter((s) => s.kind === 'DROP').map((s) => s.orderId)).toEqual([near.id, mid.id, far.id]);
    });

    it('lets admins and operations plan, and refuses other roles, bad fleets and unknown orders', async () => {
      const o = await hubOrder();
      const finance = await ctx.staff('FINANCE');
      const ops = await ctx.staff('OPS');
      await ctx.api(ops.token).post('/route-planning/plan', { ...shift(), orderIds: [o.id], fleet: [{ payloadKg: 500, count: 1 }] }).expect(200);
      await ctx.api(finance.token).post('/route-planning/plan', { ...shift(), orderIds: [o.id], fleet: [{ payloadKg: 500, count: 1 }] }).expect(403);
      await ctx.api(finance.token).get(`/route-planning/candidates?hubId=${hub.id}&date=${day(2)}`).expect(403);
      const driver = await world.ownerDriver();
      await ctx.api(await ctx.tokenForParty(driver.id)).get(`/route-planning/board?date=${day(2)}`).expect(403);
      await plan([o.id], [{ payloadKg: 500, count: 31 }]).expect(400);
      await plan([o.id], [{ payloadKg: 500, count: 20 }, { payloadKg: 900, count: 11 }]).expect(400);
      await plan([o.id], []).expect(400);
      await plan([o.id], [{ payloadKg: 500, count: 1, colour: 'red' }]).expect(400);
      await plan(['00000000-0000-4000-8000-000000000000']).expect(404);
      await A().post('/route-planning/plan', { ...shift(), date: day(-1), orderIds: [o.id], fleet: [{ payloadKg: 500, count: 1 }] }).expect(400);
    });

    it('plans a shift under way from now, and refuses one that is over (bug 249)', async () => {
      const [a, b] = [await hubOrder(NEAR), await hubOrder(FAR)];
      const dto = { ...shift(), orderIds: [a.id, b.id], fleet: [{ payloadKg: 1000, count: 1 }] };
      const now = new Date(shiftStart() + 3 * 3_600_000);
      const p = (await service().plan(dto, now)) as unknown as Plan;
      const times = p.routes.flatMap((r) => r.stops.map((s) => new Date(s.plannedAt).getTime()));
      expect(Math.min(...times)).toBe(now.getTime());
      await expect(service().plan(dto, new Date(shiftStart() + 12 * 3_600_000))).rejects.toMatchObject({ code: 'SHIFT_OVER' });
    });

    it('lists slotted orders for the day and recent ones, not orders already due before the day (bug 254)', async () => {
      const soon = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
      const stale = await hubOrder(NEAR, { reportingAt: soon(1), expectedDeliveryAt: soon(2) });
      const fresh = await hubOrder(NEAR, { reportingAt: soon(1) });
      const items = (await A().get(`/route-planning/candidates?hubId=${hub.id}&date=${day(2)}`).expect(200)).body.items as { id: string }[];
      expect(items.map((i) => i.id)).not.toContain(stale.id);
      expect(items.map((i) => i.id)).toContain(fresh.id);
    });

    it('lists the orders a hub could plan for a day, mapped or not', async () => {
      const o = await hubOrder();
      const later = await hubOrder(NEAR, { reportingAt: inDays(5) });
      const items = (await A().get(`/route-planning/candidates?hubId=${hub.id}&date=${day(2)}`).expect(200)).body.items as { id: string; fromHub: boolean; mapped: boolean; weightKg: number }[];
      expect(items.find((i) => i.id === o.id)).toMatchObject({ fromHub: true, mapped: true, weightKg: 40 });
      expect(items.map((i) => i.id)).not.toContain(later.id);
    });
  });

  describe('creating the routes of a plan', () => {
    it('creates planned routes with the stops in order and their planned times, claiming every order', async () => {
      const [a, b, c] = [await hubOrder(FAR), await hubOrder(NEAR), await hubOrder(MID)];
      const p = (await plan([a.id, b.id, c.id], [{ payloadKg: 80, count: 2 }]).expect(200)).body as Plan;
      const created = (await apply(asRoutes(p)).expect(201)).body.items as RouteView[];
      expect(created).toHaveLength(p.routes.length);
      for (const [i, r] of created.entries()) {
        expect(r.status).toBe('PLANNED');
        expect(r.stops.map((s) => [s.order.id, s.kind])).toEqual(p.routes[i].stops.map((s) => [s.orderId, s.kind]));
        expect(r.stops.map((s) => s.plannedAt)).toEqual(p.routes[i].stops.map((s) => s.plannedAt));
      }
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: a.id } })).routeId).toBe(created.find((r) => r.stops.some((s) => s.order.id === a.id))!.id);
      // The same plan again: its orders are taken, and nothing is half-created.
      const before = await ctx.prisma.route.count();
      expect((await apply(asRoutes(p)).expect(409)).body.code).toBe('ORDER_ON_ROUTE');
      expect(await ctx.prisma.route.count()).toBe(before);
    });

    it('refuses a drop before its pickup, an order on two routes, and two planners creating one plan both', async () => {
      const [a, b] = [await hubOrder(), await hubOrder(MID)];
      expect((await apply([{ stops: [{ orderId: a.id, kind: 'DROP' }, { orderId: a.id, kind: 'PICKUP' }] }]).expect(422)).body.code).toBe('BAD_STOP_ORDER');
      const pair = (id: string) => [{ orderId: id, kind: 'PICKUP' }, { orderId: id, kind: 'DROP' }];
      await apply([{ stops: pair(a.id) }, { stops: pair(a.id) }]).expect(400);
      // More orders than a plan takes, spread over routes each within its own limit (bug 247).
      const fake = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      const many = [0, 1, 2].map((r) => ({ stops: Array.from({ length: 67 }, (_v, i) => pair(fake(r * 100 + i))).flat() }));
      expect((await apply(many).expect(400)).body.message).toMatch(/at most 200 orders/);
      const before = await ctx.prisma.route.count();
      const both = await Promise.all([apply([{ stops: [...pair(a.id), ...pair(b.id)] }]), apply([{ stops: [...pair(b.id), ...pair(a.id)] }])]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await ctx.prisma.route.count()).toBe(before + 1);
      const owners = await ctx.prisma.order.findMany({ where: { id: { in: [a.id, b.id] } }, select: { routeId: true } });
      expect(new Set(owners.map((o) => o.routeId)).size).toBe(1);
    });
  });

  describe('re-planning, locking and moving', () => {
    it('orders a route again, nearest first, keeping locked stops in their order', async () => {
      const [near, mid, far] = [await hubOrder(NEAR), await hubOrder(MID), await hubOrder(FAR)];
      const P = (o: { id: string }) => ({ orderId: o.id, kind: 'PICKUP' });
      const D = (o: { id: string }) => ({ orderId: o.id, kind: 'DROP' });
      const [r] = (await apply([{ stops: [P(far), P(near), P(mid), D(far), D(near), D(mid)] }]).expect(201)).body.items as RouteView[];
      const again = (await A().post(`/routes/${r.id}/replan`).expect(200)).body as RouteView;
      expect(seq(again).slice(3)).toEqual([`D:${near.orderNo}`, `D:${mid.orderNo}`, `D:${far.orderNo}`]);
      expect(again.stops.every((s) => s.plannedAt)).toBe(true);
      // Put far's drop first and lock it with near's: re-planning keeps far before near.
      const ids = (o: { id: string }, kind: string) => again.stops.find((s) => s.order.id === o.id && s.kind === kind)!.id;
      await A().put(`/routes/${r.id}/stops`, { stopIds: [ids(far, 'PICKUP'), ids(near, 'PICKUP'), ids(mid, 'PICKUP'), ids(far, 'DROP'), ids(near, 'DROP'), ids(mid, 'DROP')] }).expect(200);
      await A().put(`/routes/${r.id}/stops/${ids(far, 'DROP')}/lock`, { locked: true }).expect(200);
      const locked = (await A().put(`/routes/${r.id}/stops/${ids(near, 'DROP')}/lock`, { locked: true }).expect(200)).body as RouteView;
      expect(locked.stops.filter((s) => s.locked).length).toBe(2);
      const kept = seq((await A().post(`/routes/${r.id}/replan`).expect(200)).body);
      expect(kept.indexOf(`D:${far.orderNo}`)).toBeLessThan(kept.indexOf(`D:${near.orderNo}`));
      await A().put(`/routes/${r.id}/stops/${ids(far, 'DROP')}/lock`, { locked: false }).expect(200);
      const freed = seq((await A().post(`/routes/${r.id}/replan`).expect(200)).body);
      expect(freed.indexOf(`D:${near.orderNo}`)).toBeLessThan(freed.indexOf(`D:${far.orderNo}`));
      // Another route's stop, a driver, a cancelled route: refused.
      const other = (await A().post('/routes', shift()).expect(201)).body as RouteView;
      await A().put(`/routes/${other.id}/stops/${ids(far, 'DROP')}/lock`, { locked: true }).expect(404);
      const driver = await world.ownerDriver();
      await ctx.api(await ctx.tokenForParty(driver.id)).post(`/routes/${r.id}/replan`).expect(403);
      expect((await A().post(`/routes/${other.id}/replan`).expect(409)).body.code).toBe('ROUTE_EMPTY');
      await A().post(`/routes/${other.id}/cancel`, { note: 'Not needed' }).expect(200);
      expect((await A().post(`/routes/${other.id}/replan`).expect(409)).body.code).toBe('ROUTE_CANCELLED');
    });

    it('re-plans an assigned route within its vehicle, keeping the stops the driver has reached', async () => {
      const [near, far] = [await hubOrder(NEAR), await hubOrder(FAR)];
      const P = (o: { id: string }) => ({ orderId: o.id, kind: 'PICKUP' });
      const D = (o: { id: string }) => ({ orderId: o.id, kind: 'DROP' });
      const [r] = (await apply([{ stops: [P(far), P(near), D(far), D(near)] }]).expect(201)).body.items as RouteView[];
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      const assigned = (await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(200)).body as RouteView;
      // The driver went to far's drop first (delivered there): it stays where it is.
      const farTrip = assigned.stops.find((s) => s.order.id === far.id)!.trip!.id;
      await ctx.prisma.trip.update({ where: { id: farTrip }, data: { status: 'UNLOADED' } });
      const again = seq((await A().post(`/routes/${r.id}/replan`).expect(200)).body);
      expect(again).toEqual([`P:${far.orderNo}`, `D:${far.orderNo}`, `P:${near.orderNo}`, `D:${near.orderNo}`]);
      // The reached stops keep their planned times; the rest are timed from far's drop, from now (bug 252).
      const before = await ctx.prisma.routeStop.findMany({ where: { routeId: r.id }, orderBy: { seq: 'asc' } });
      const now = new Date(shiftStart() + 4 * 3_600_000);
      const later = (await service().replan(r.id, adminUser(), now)) as unknown as RouteView;
      expect(later.stops.slice(0, 2).map((s) => new Date(s.plannedAt!).toISOString())).toEqual(before.slice(0, 2).map((s) => s.plannedAt!.toISOString()));
      const nearPickup = new Date(later.stops[2].plannedAt!).getTime();
      expect(nearPickup).toBeGreaterThan(now.getTime());
    });

    it('makes a driver reaching a stop wait while the route is being re-planned (bug 251)', async () => {
      const [near, far] = [await hubOrder(NEAR), await hubOrder(FAR)];
      const P = (o: { id: string }) => ({ orderId: o.id, kind: 'PICKUP' });
      const D = (o: { id: string }) => ({ orderId: o.id, kind: 'DROP' });
      const [r] = (await apply([{ stops: [P(near), P(far), D(near), D(far)] }]).expect(201)).body.items as RouteView[];
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      const assigned = (await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(200)).body as RouteView;
      const farTrip = assigned.stops.find((s) => s.order.id === far.id)!.trip!.id;
      const drv = ctx.api(await ctx.tokenForParty(owner.id));
      const at = { lat: JAYANAGAR.lat + 0.001, lng: JAYANAGAR.lng, positionAt: new Date(Date.now() - 5000).toISOString() };
      // A re-plan holds the route's lock while it reads which stops are reached and writes the new order.
      let release!: () => void;
      let locked!: () => void;
      const holding = new Promise<void>((res) => { locked = res; });
      const held = ctx.prisma.$transaction(async (tx) => {
        await lockRoute(tx, r.id);
        locked();
        await new Promise<void>((res) => { release = res; });
      }, { timeout: 20_000 });
      await holding;
      let stepped = false;
      const step = drv.post(`/trips/${farTrip}/transition`, { to: 'AT_PICKUP', ...at }).then((res) => { stepped = true; return res; });
      await new Promise((res) => setTimeout(res, 700));
      expect(stepped).toBe(false);
      release();
      await held;
      expect((await step).status).toBe(201);
      // Now reached, far's pickup leads the re-planned route.
      expect(seq((await A().post(`/routes/${r.id}/replan`).expect(200)).body)[0]).toBe(`P:${far.orderNo}`);
    });

    it('moves an order while it is cancelled: one wins, and nothing deadlocks (bug 248)', async () => {
      const [a, b] = [await hubOrder(NEAR), await hubOrder(MID)];
      const pair = (o: { id: string }) => [{ orderId: o.id, kind: 'PICKUP' }, { orderId: o.id, kind: 'DROP' }];
      const [r1, r2] = (await apply([{ stops: [...pair(a), ...pair(b)] }, { stops: pair({ id: (await hubOrder(FAR)).id }) }]).expect(201)).body.items as RouteView[];
      const [move, cancel] = await Promise.all([
        A().post(`/routes/${r1.id}/move-order`, { orderId: b.id, toRouteId: r2.id }),
        A().post(`/orders/${b.id}/cancel`, { reason: 'Customer called' }),
      ]);
      expect(cancel.status).toBe(201);
      expect([200, 404, 409]).toContain(move.status);
      // Cancelled and on no route, with no stop left behind.
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: b.id } })).routeId).toBeNull();
      expect(await ctx.prisma.routeStop.count({ where: { orderId: b.id, route: { status: 'PLANNED' } } })).toBe(0);
    });

    it('moves an order between planned routes of the hub, and onto and off an assigned one', async () => {
      const [a, b, c] = [await hubOrder(NEAR), await hubOrder(MID), await hubOrder(FAR)];
      const pair = (o: { id: string }) => [{ orderId: o.id, kind: 'PICKUP' }, { orderId: o.id, kind: 'DROP' }];
      const [r1, r2] = (await apply([{ stops: [...pair(a), ...pair(b)] }, { stops: pair(c) }]).expect(201)).body.items as RouteView[];
      const moved = (await A().post(`/routes/${r1.id}/move-order`, { orderId: b.id, toRouteId: r2.id }).expect(200)).body as { from: RouteView; to: RouteView };
      expect(seq(moved.from)).toEqual([`P:${a.orderNo}`, `D:${a.orderNo}`]);
      expect(seq(moved.to)).toEqual([`P:${c.orderNo}`, `P:${b.orderNo}`, `D:${c.orderNo}`, `D:${b.orderNo}`]);
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: b.id } })).routeId).toBe(r2.id);
      await A().post(`/routes/${r1.id}/move-order`, { orderId: b.id, toRouteId: r2.id }).expect(404);
      await A().post(`/routes/${r1.id}/move-order`, { orderId: a.id, toRouteId: r1.id }).expect(400);
      // A hire belongs to an assigned route only.
      expect((await A().post(`/routes/${r2.id}/move-order`, { orderId: b.id, toRouteId: r1.id, hirePricePaise: 100_00 }).expect(400)).body.code).toBe('BAD_REQUEST');
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: b.id } })).routeId).toBe(r2.id);
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      await A().post(`/routes/${r2.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(200);
      // Onto the assigned route: given to its driver at once, with its own hire.
      const onto = (await A().post(`/routes/${r1.id}/move-order`, { orderId: a.id, toRouteId: r2.id, hirePricePaise: 150_00 }).expect(200)).body as { from: RouteView; to: RouteView };
      expect(onto.from.stops).toHaveLength(0);
      const trip = await ctx.prisma.trip.findFirstOrThrow({ where: { orderId: a.id, status: { not: 'CANCELLED' } } });
      expect(trip).toMatchObject({ routeId: r2.id, status: 'ASSIGNED', driverId: owner.id, hirePricePaise: 150_00 });
      expect((await ctx.prisma.route.findUniqueOrThrow({ where: { id: r2.id } })).hirePricePaise).toBe(550_00);
      // Off it again: only with a reason, which cancels its trip there; never left on neither route.
      expect((await A().post(`/routes/${r2.id}/move-order`, { orderId: a.id, toRouteId: r1.id }).expect(400)).body.code).toBe('NOTE_REQUIRED');
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: a.id } })).routeId).toBe(r2.id);
      const back = (await A().post(`/routes/${r2.id}/move-order`, { orderId: a.id, toRouteId: r1.id, note: 'Driver running late' }).expect(200)).body as { from: RouteView; to: RouteView };
      expect(seq(back.to)).toEqual([`P:${a.orderNo}`, `D:${a.orderNo}`]);
      expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: trip.id } })).status).toBe('CANCELLED');
      expect(await ctx.prisma.order.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ routeId: r1.id, status: 'OPEN' });
      // A fixed route hire is kept whole: what the order brought is shared over the trips left (L29b).
      expect((await ctx.prisma.route.findUniqueOrThrow({ where: { id: r2.id } })).hirePricePaise).toBe(550_00);
      // A started stop does not move.
      const started = await ctx.prisma.trip.findFirstOrThrow({ where: { routeId: r2.id, orderId: c.id, status: { not: 'CANCELLED' } } });
      await ctx.prisma.trip.update({ where: { id: started.id }, data: { status: 'AT_PICKUP' } });
      expect((await A().post(`/routes/${r2.id}/move-order`, { orderId: c.id, toRouteId: r1.id, note: 'x' }).expect(409)).body.code).toBe('STOP_STARTED');
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: c.id } })).routeId).toBe(r2.id);
    });

    it('moves an order off an assigned route or lets its driver start it, never both, when both happen at once (review of L30b)', async () => {
      const pair = (o: { id: string }) => [{ orderId: o.id, kind: 'PICKUP' }, { orderId: o.id, kind: 'DROP' }];
      for (let round = 0; round < 3; round++) {
        const owner = await world.ownerDriver();
        const vehicle = await world.vehicle(owner.id);
        const drv = ctx.api(await ctx.tokenForParty(owner.id));
        const [a, b, c] = [await hubOrder(NEAR), await hubOrder(MID), await hubOrder(FAR)];
        const [from, to] = (await apply([{ stops: [...pair(a), ...pair(b)] }, { stops: pair(c) }]).expect(201)).body.items as RouteView[];
        const assigned = (await A().post(`/routes/${from.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(200)).body as RouteView;
        const tripId = assigned.stops.find((s) => s.order.id === a.id)!.trip!.id;
        const at = { lat: JAYANAGAR.lat + 0.001, lng: JAYANAGAR.lng, positionAt: new Date(Date.now() - 5000).toISOString() };
        const [move, step] = await Promise.all([
          A().post(`/routes/${from.id}/move-order`, { orderId: a.id, toRouteId: to.id, note: 'Moved while starting' }),
          drv.post(`/trips/${tripId}/transition`, { to: 'AT_PICKUP', ...at }),
        ]);
        const trip = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: tripId } });
        const order = await ctx.prisma.order.findUniqueOrThrow({ where: { id: a.id } });
        if (move.status === 200) {
          // Moved first: the trip is cancelled and the driver's step refused.
          expect(step.status).toBeGreaterThanOrEqual(400);
          expect(trip.status).toBe('CANCELLED');
          expect(order.routeId).toBe(to.id);
        } else {
          // Started first: the order stays on its route with the driver.
          expect(step.status).toBe(201);
          expect(move.body.code).toBe('STOP_STARTED');
          expect(trip.status).toBe('AT_PICKUP');
          expect(order.routeId).toBe(from.id);
        }
      }
    });

    it('re-times a route on the road from the driver\'s live position, or the last stop made when the signal is old', async () => {
      const [near, far] = [await hubOrder(NEAR), await hubOrder(FAR)];
      const P = (o: { id: string }) => ({ orderId: o.id, kind: 'PICKUP' });
      const D = (o: { id: string }) => ({ orderId: o.id, kind: 'DROP' });
      const [r] = (await apply([{ stops: [P(near), P(far), D(near), D(far)] }]).expect(201)).body.items as RouteView[];
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(200);
      // Both loaded at the hub; the driver went east past far's drop.
      const trips = await ctx.prisma.trip.findMany({ where: { routeId: r.id } });
      const now = new Date(shiftStart() + 3 * 3_600_000);
      const PAST_FAR = { lat: FAR.lat, lng: FAR.lng + 0.005 };
      await ctx.prisma.trip.updateMany({ where: { routeId: r.id }, data: { status: 'IN_TRANSIT', lastLat: PAST_FAR.lat, lastLng: PAST_FAR.lng, lastLocationAt: new Date(now.getTime() - 30 * 60_000) } });
      // A signal half an hour old is not trusted: timed from the hub, where both were loaded, near first.
      const stale = (await service().replan(r.id, adminUser(), now)) as unknown as RouteView;
      expect(seq(stale).slice(2)).toEqual([`D:${near.orderNo}`, `D:${far.orderNo}`]);
      // A fresh one: far's drop is right there, so it comes first, timed from now.
      await ctx.prisma.trip.update({ where: { id: trips[0].id }, data: { lastLocationAt: new Date(now.getTime() - 60_000) } });
      const live = (await service().replan(r.id, adminUser(), now)) as unknown as RouteView;
      expect(seq(live).slice(2)).toEqual([`D:${far.orderNo}`, `D:${near.orderNo}`]);
      const farAt = new Date(live.stops[2].plannedAt!).getTime();
      expect(farAt).toBeGreaterThan(now.getTime());
      expect(farAt - now.getTime()).toBeLessThan(5 * 60_000);
      // The board expects each stop ahead from the same position.
      await ctx.prisma.routeStop.updateMany({ where: { routeId: r.id, kind: 'DROP' }, data: { plannedAt: now } });
      const board = await service().board({ date: day(2), hubId: hub.id }, now);
      const row = board.items.find((i) => i.id === r.id)!;
      expect(row.etaFrom).toBe('LIVE');
      const [first, second] = row.detail.filter((s) => s.kind === 'DROP');
      expect(first.etaAt!.getTime()).toBeLessThan(second.etaAt!.getTime());
      expect(first.expectedLateMinutes).toBe(0);
      expect(second.expectedLateMinutes).toBeGreaterThan(0);
      expect(row.expectedLate).toBe(1);
      expect(row.behindMinutes).toBe(second.expectedLateMinutes);
      expect(row.next).toMatchObject({ kind: 'DROP', etaAt: first.etaAt });
      // With no fresh signal, from the last stop made (the hub, where both were loaded).
      await ctx.prisma.trip.updateMany({ where: { routeId: r.id }, data: { lastLocationAt: new Date(now.getTime() - 3_600_000) } });
      expect((await service().board({ date: day(2), hubId: hub.id }, now)).items.find((i) => i.id === r.id)!.etaFrom).toBe('LAST_STOP');
    });
    it("tells the platform when re-planning on the road moves an order's arrival by 15 minutes or more (L40)", async () => {
      const [near, far] = [await hubOrder(NEAR), await hubOrder(FAR)];
      const P = (o: { id: string }) => ({ orderId: o.id, kind: 'PICKUP' });
      const D = (o: { id: string }) => ({ orderId: o.id, kind: 'DROP' });
      // The orders came from the merchant's storefront, which takes this event.
      const client = (await A().post('/api-clients', { name: `Store ${uniq()}`, customerId: merchant.id }).expect(201)).body as { id: string };
      await A().post(`/api-clients/${client.id}/webhooks`, { url: 'http://127.0.0.1:9/hooks', events: ['order.eta_changed'] }).expect(201);
      await ctx.prisma.order.updateMany({ where: { id: { in: [near.id, far.id] } }, data: { apiClientId: client.id } });
      const events = () => ctx.prisma.webhookEvent.findMany({ where: { type: 'order.eta_changed', orderId: { in: [near.id, far.id] } }, orderBy: { sequence: 'asc' } });

      const [r] = (await apply([{ stops: [P(near), P(far), D(near), D(far)] }]).expect(201)).body.items as RouteView[];
      // A planned route changes freely: nobody is told.
      await service().replan(r.id, adminUser(), new Date(shiftStart() + 3 * 3_600_000));
      expect(await events()).toHaveLength(0);
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(200);
      await ctx.prisma.trip.updateMany({ where: { routeId: r.id }, data: { status: 'IN_TRANSIT' } });
      const before = await ctx.prisma.routeStop.findMany({ where: { routeId: r.id, kind: 'DROP' } });
      // The time sent with `trip.assigned` is what the platform now knows (review of L40).
      expect(before.map((b) => b.toldPlannedAt?.toISOString())).toEqual(before.map((b) => b.plannedAt!.toISOString()));

      // Re-planned an hour later on the road: both drops move by about an hour.
      const now = new Date(shiftStart() + 4 * 3_600_000);
      await service().replan(r.id, adminUser(), now);
      const after = await ctx.prisma.routeStop.findMany({ where: { routeId: r.id, kind: 'DROP' } });
      const told = await events();
      expect(told.map((e) => e.orderId).sort()).toEqual([near.id, far.id].sort());
      for (const e of told) {
        const data = (e.payload as { data: { route: { routeNo: string; stopSeq: number; plannedArrivalAt: string; previousPlannedArrivalAt: string }; order: { orderNo: string } } }).data;
        const was = before.find((b) => b.orderId === e.orderId)!;
        const is = after.find((a) => a.orderId === e.orderId)!;
        expect(data.route).toEqual({ routeNo: r.routeNo, date: day(2), stopSeq: is.seq, plannedArrivalAt: is.plannedAt!.toISOString(), previousPlannedArrivalAt: was.plannedAt!.toISOString() });
        expect(Math.abs(is.plannedAt!.getTime() - was.plannedAt!.getTime())).toBeGreaterThanOrEqual(15 * 60_000);
        expect(JSON.stringify(e.payload)).not.toContain(owner.name);
      }

      // Re-planned every 10 minutes: no single move reaches 15 minutes, but once they add up the platform is told,
      // against the time it last knew.
      const farTold = after.find((a) => a.orderId === far.id)!.plannedAt!;
      await service().replan(r.id, adminUser(), new Date(now.getTime() + 10 * 60_000));
      expect(await events()).toHaveLength(2);
      await service().replan(r.id, adminUser(), new Date(now.getTime() + 20 * 60_000));
      const third = (await events()).filter((e) => e.orderId === far.id);
      expect(third).toHaveLength(2);
      expect((third[1].payload as { data: { route: { previousPlannedArrivalAt: string } } }).data.route.previousPlannedArrivalAt).toBe(farTold.toISOString());

      // An order added on the road heard no time with its assignment: the next re-plan tells it its first one; an order
      // not from a platform is told nothing (review of L40).
      const late = await hubOrder(MID);
      const office = await hubOrder(MID);
      await ctx.prisma.order.update({ where: { id: late.id }, data: { apiClientId: client.id } });
      await A().post(`/routes/${r.id}/orders`, { orderIds: [late.id, office.id], hirePricePaise: 100_00 }).expect(200);
      expect((await ctx.prisma.routeStop.findFirstOrThrow({ where: { routeId: r.id, orderId: late.id, kind: 'DROP' } })).plannedAt).toBeNull();
      await service().replan(r.id, adminUser(), new Date(now.getTime() + 25 * 60_000));
      const first = await ctx.prisma.webhookEvent.findMany({ where: { type: 'order.eta_changed', orderId: { in: [late.id, office.id] } } });
      expect(first.map((e) => e.orderId)).toEqual([late.id]);
      const lateStop = await ctx.prisma.routeStop.findFirstOrThrow({ where: { routeId: r.id, orderId: late.id, kind: 'DROP' } });
      expect((first[0].payload as { data: { route: object } }).data.route).toMatchObject({ plannedArrivalAt: lateStop.plannedAt!.toISOString(), previousPlannedArrivalAt: null });

      // A stop with no baseline yet (planned before L40) keeps the time it had before a small re-plan, not the new one,
      // so later small moves still add up (review of L40).
      await ctx.prisma.routeStop.updateMany({ where: { routeId: r.id, orderId: far.id, kind: 'DROP' }, data: { toldPlannedAt: null } });
      const farWas = (await ctx.prisma.routeStop.findFirstOrThrow({ where: { routeId: r.id, orderId: far.id, kind: 'DROP' } })).plannedAt!;
      const farEvents = async () => (await events()).filter((e) => e.orderId === far.id).length;
      const told2 = await farEvents();
      await service().replan(r.id, adminUser(), new Date(now.getTime() + 35 * 60_000));
      const farStop = await ctx.prisma.routeStop.findFirstOrThrow({ where: { routeId: r.id, orderId: far.id, kind: 'DROP' } });
      expect(farStop.plannedAt!.getTime()).not.toBe(farWas.getTime());
      expect(await farEvents()).toBe(told2);
      expect(farStop.toldPlannedAt!.toISOString()).toBe(farWas.toISOString());
    });
  });

  describe('the route board', () => {
    it('shows each route against its plan: delivered, late and next stops, and the day totals', async () => {
      const [near, far] = [await hubOrder(NEAR), await hubOrder(FAR)];
      const p = (await plan([near.id, far.id]).expect(200)).body as Plan;
      const [r] = (await apply(asRoutes(p)).expect(201)).body.items as RouteView[];
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      const assigned = (await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(200)).body as RouteView;
      // Near's drop was handed over 30 minutes after its planned time; far's planned time has passed without it.
      const nearDrop = assigned.stops.find((s) => s.order.id === near.id && s.kind === 'DROP')!;
      const farDrop = assigned.stops.find((s) => s.order.id === far.id && s.kind === 'DROP')!;
      const planned = new Date(Date.now() - 2 * 3_600_000);
      await ctx.prisma.routeStop.update({ where: { id: nearDrop.id }, data: { plannedAt: planned } });
      await ctx.prisma.routeStop.update({ where: { id: farDrop.id }, data: { plannedAt: new Date(Date.now() - 60 * 60_000) } });
      await ctx.prisma.trip.update({ where: { id: nearDrop.trip!.id }, data: { status: 'UNLOADED' } });
      await ctx.prisma.tripEvent.createMany({ data: [
        { tripId: nearDrop.trip!.id, type: 'STATE_CHANGE', fromStatus: 'AT_PICKUP', toStatus: 'LOADED', createdAt: new Date(planned.getTime() - 3_600_000) },
        { tripId: nearDrop.trip!.id, type: 'STATE_CHANGE', fromStatus: 'AT_DROP', toStatus: 'UNLOADED', createdAt: new Date(planned.getTime() + 30 * 60_000) },
      ] });
      const board = (await A().get(`/route-planning/board?date=${day(2)}&hubId=${hub.id}`).expect(200)).body;
      const row = board.items.find((i: { id: string }) => i.id === r.id);
      expect(row).toMatchObject({ status: 'IN_PROGRESS', drops: 2, delivered: 1, failed: 0, late: 2, next: { kind: 'PICKUP', orderNo: far.orderNo }, driver: { id: owner.id } });
      expect(row.behindMinutes).toBeGreaterThanOrEqual(60);
      const nearRow = row.detail.find((s: { id: string }) => s.id === nearDrop.id);
      expect(nearRow).toMatchObject({ status: 'DONE', minutesLate: 30 });
      expect(board.totals).toMatchObject({ routes: board.items.length, delivered: expect.any(Number) });
      expect(board.totals.late).toBeGreaterThanOrEqual(2);
      // A planned route is on the board, never late; a finance user may read the board.
      const finance = await ctx.staff('FINANCE');
      const all = (await ctx.api(finance.token).get(`/route-planning/board?date=${day(2)}`).expect(200)).body;
      expect(all.items.filter((i: { status: string; late: number }) => i.status === 'PLANNED').every((i: { late: number }) => i.late === 0)).toBe(true);
      await A().get('/route-planning/board?date=tomorrow').expect(400);
    });
  });

  describe('vehicles, road times and city entry rules (L30b)', () => {
    async function vanType(over: object = {}) {
      return (await A().post('/vehicle-types', {
        code: `VAN${uniq()}`, name: 'Test van', payloadKg: 1000, bodyLengthMm: 2000, bodyWidthMm: 1000, bodyHeightMm: 1000, serviceTypes: ['CITY_SCHEDULED'], ...over,
      }).expect(201)).body as { code: string };
    }
    const at = (hhmm: string) => new Date(`${day(2)}T${hhmm}:00+05:30`).getTime();
    const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

    it('lets staff read a city\'s entry rules and only admins and compliance change them', async () => {
      const ops = await ctx.staff('OPS');
      const compliance = await ctx.staff('COMPLIANCE');
      const rule = { name: 'Heavy goods vehicles, test morning', minGvwKg: 12_001, weekdays: [1, 2], from: '07:00', to: '11:00', validFrom: '2026-01-01' };
      await ctx.api(ops.token).post(`/cities/${blr.id}/entry-rules`, rule).expect(403);
      const made = (await ctx.api(compliance.token).post(`/cities/${blr.id}/entry-rules`, rule).expect(201)).body;
      try {
      expect(made).toMatchObject({ name: rule.name, minGvwKg: 12_001, weekdays: [1, 2], fromMinute: 420, toMinute: 660, verify: true, validTo: null });
      expect((await ctx.api(ops.token).get(`/cities/${blr.id}/entry-rules`).expect(200)).body.items.map((r: { id: string }) => r.id)).toContain(made.id);
      const driver = await world.ownerDriver();
      await ctx.api(await ctx.tokenForParty(driver.id)).get(`/cities/${blr.id}/entry-rules`).expect(403);
      expect((await A().post(`/cities/${blr.id}/entry-rules`, { ...rule, to: '06:00' }).expect(422)).body.code).toBe('BAD_RULE');
      expect((await A().post(`/cities/${blr.id}/entry-rules`, { ...rule, weekdays: [8] }).expect(422)).body.code).toBe('BAD_RULE');
      await A().post(`/cities/${blr.id}/entry-rules`, { ...rule, from: '7am' }).expect(400);
      const other = (await A().post('/cities', { code: `c${uniq()}`, name: 'Elsewhere', stateCode: '29', centreLat: 15, centreLng: 75 }).expect(201)).body;
      const zone = (await A().post(`/cities/${other.id}/zones`, { name: 'Dharwad', geometry: box(74.9, 14.9, 75.1, 15.1), pincodes: ['580001'] }).expect(201)).body;
      expect((await A().post(`/cities/${blr.id}/entry-rules`, { ...rule, zoneId: zone.id }).expect(422)).body.code).toBe('WRONG_ZONE');
      // Never edited, only ended.
      await ctx.api(ops.token).post(`/entry-rules/${made.id}/end`, { validTo: '2026-06-01' }).expect(403);
      expect((await A().post(`/entry-rules/${made.id}/end`, { validTo: '2025-12-01' }).expect(422)).body.code).toBe('BAD_RULE');
      expect((await A().post(`/entry-rules/${made.id}/end`, { validTo: '2026-06-01' }).expect(201)).body.validTo).toBe('2026-06-01');
      expect((await A().post(`/entry-rules/${made.id}/end`, { validTo: '2026-07-01' }).expect(409)).body.code).toBe('ALREADY_ENDED');
      // Bengaluru's published ban, once, even when asked for twice at the same moment (review of L30b).
      const packs = await Promise.all([1, 2].map(() => A().post(`/cities/${blr.id}/entry-rules/bengaluru-pack`).expect(201)));
      expect(packs.map((p) => p.body.added).sort()).toEqual([0, 4]);
      expect(await ctx.prisma.entryRule.count({ where: { cityId: blr.id, source: { startsWith: 'Bengaluru Traffic Police' } } })).toBe(4);
      expect((await A().post(`/cities/${blr.id}/entry-rules/bengaluru-pack`).expect(201)).body.added).toBe(0);
      } finally {
        await ctx.prisma.entryRule.deleteMany({ where: { cityId: blr.id } });
      }
    });

    it('plans a fleet by vehicle type: payload, load space in litres, and too bulky for any', async () => {
      const type = await vanType();
      // A 2 m × 1 m × 1 m body holds 2000 litres.
      const [a, b] = [await hubOrder(NEAR, { volumeL: 1200 }), await hubOrder(MID, { volumeL: 1200 })];
      const bulky = await hubOrder(NEAR, { volumeL: 2500 });
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: a.id } })).volumeL).toBe(1200);
      await A().post('/orders', { volumeL: 0 }).expect(400);
      const p = (await plan([a.id, b.id, bulky.id], [{ vehicleType: type.code, count: 1 }]).expect(200)).body;
      expect(p.routes).toHaveLength(1);
      expect(p.routes[0]).toMatchObject({ vehicleType: type.code, payloadKg: 1000, volumeL: 2000, peakVolumeL: 1200 });
      // One load at a time: the second is loaded only after the first is dropped.
      expect(p.routes[0].stops.map((s: PlanStop) => s.kind)).toEqual(['PICKUP', 'DROP', 'PICKUP', 'DROP']);
      expect(p.unassigned).toEqual([expect.objectContaining({ orderId: bulky.id, reason: 'TOO_BULKY' })]);
      // A given value counts over the type's; an unknown type or a kind with neither is refused.
      expect((await plan([a.id, b.id], [{ vehicleType: type.code, volumeL: 3000, count: 1 }]).expect(200)).body.routes[0].peakVolumeL).toBe(2400);
      expect((await plan([a.id], [{ vehicleType: 'NO_SUCH_TYPE', count: 1 }]).expect(422)).body.code).toBe('UNKNOWN_VEHICLE_TYPE');
      expect((await plan([a.id], [{ count: 1 }]).expect(400)).body.code).toBe('BAD_REQUEST');
      // A van's litres must also fit a route it is assigned to.
      const [r] = (await apply(asRoutes((await plan([a.id, b.id], [{ vehicleType: type.code, volumeL: 3000, count: 1 }]).expect(200)).body)).expect(201)).body.items as RouteView[];
      const owner = await world.ownerDriver();
      const van = await world.vehicle(owner.id, { over: { vehicleType: type.code, gvwKg: 2500, payloadKg: 1000 } });
      expect((await A().post(`/routes/${r.id}/assign`, { vehicleId: van.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(422)).body).toMatchObject({ code: 'OVER_VOLUME', details: { peakVolumeL: 2400, volumeL: 2000 } });
    });

    it('keeps vehicles the city\'s entry rules bind out of their ban, waiting or leaving the order out, and lets lighter ones in', async () => {
      await A().post(`/cities/${blr.id}/entry-rules`, { name: 'Heavy goods vehicles, all day test', minGvwKg: 12_001, weekdays: ALL_DAYS, from: '08:00', to: '14:00', validFrom: '2024-01-01', verify: false }).expect(201);
      try {
        const open = await hubOrder(NEAR);
        const due = await hubOrder(MID, { expectedDeliveryAt: new Date(at('12:00')).toISOString() });
        const heavy = { payloadKg: 1000, gvwKg: 16_000, count: 1 };
        const light = { payloadKg: 1000, gvwKg: 3_000, count: 1 };
        const p = (await plan([open.id, due.id], [heavy]).expect(200)).body;
        expect(p.entryRules).toBe(1);
        // The hub is in the city too: a heavy vehicle loads and drops once the ban ends at 14:00.
        expect(Math.min(...p.routes[0].stops.map((s: PlanStop) => new Date(s.plannedAt).getTime()))).toBe(at('14:00'));
        expect(p.unassigned).toEqual([expect.objectContaining({ orderId: due.id, reason: 'ENTRY_BLOCKED', message: expect.stringMatching(/entry rules/) })]);
        const lighter = (await plan([open.id, due.id], [light]).expect(200)).body;
        expect(lighter.unassigned).toEqual([]);
        expect(Math.min(...lighter.routes[0].stops.map((s: PlanStop) => new Date(s.plannedAt).getTime()))).toBe(at('08:00'));
        // A vehicle type's gross weight counts as the fleet's.
        const truckType = await vanType({ gvwKg: 16_000 });
        expect((await plan([due.id], [{ vehicleType: truckType.code, count: 1 }]).expect(200)).body.unassigned[0].reason).toBe('ENTRY_BLOCKED');
        expect((await A().patch(`/vehicle-types/${truckType.code}`, { gvwKg: 7_500 }).expect(200)).body.gvwKg).toBe(7_500);
        expect((await plan([due.id], [{ vehicleType: truckType.code, count: 1 }]).expect(200)).body.unassigned).toEqual([]);
        // A vehicle of unknown weight is bound by every rule (fail closed), and the plan says how to let it in.
        const unweighed = (await plan([due.id], [{ payloadKg: 1000, count: 1 }]).expect(200)).body;
        expect(unweighed.unassigned[0].reason).toBe('ENTRY_BLOCKED');
        expect(unweighed.entryNote).toMatch(/^One kind of vehicle has no gross weight, so every entry rule keeps it out/);
        expect(lighter.entryNote).toBeNull();
        // A mixed fleet: the light vehicle takes the order due in the ban.
        const mixed = (await plan([open.id, due.id], [heavy, light]).expect(200)).body;
        expect(mixed.unassigned).toEqual([]);
        const dueRoute = mixed.routes.find((r: { stops: PlanStop[] }) => r.stops.some((s) => s.orderId === due.id));
        expect(dueRoute.gvwKg).toBe(3000);
        // Applied for the heavy vehicle, the stops keep the plan's times; assigned to a heavy truck at 10:00, each warns.
        const [r] = (await apply(asRoutes(p).map((x, i) => ({ ...x, payloadKg: 1000, gvwKg: p.routes[i].gvwKg }))).expect(201)).body.items as RouteView[];
        expect(Math.min(...r.stops.map((s) => new Date(s.plannedAt!).getTime()))).toBe(at('14:00'));
        const owner = await world.ownerDriver();
        const truck = await world.vehicle(owner.id);
        await A().post(`/routes/${r.id}/assign`, { vehicleId: truck.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(200);
        await ctx.prisma.routeStop.updateMany({ where: { routeId: r.id }, data: { plannedAt: new Date(at('10:00')) } });
        const warned = (await A().get(`/routes/${r.id}`).expect(200)).body as RouteView;
        expect(warned.stops.every((s) => s.entryBan?.name === 'Heavy goods vehicles, all day test' && s.entryBan.verify === false)).toBe(true);
        // A stop running into the ban warns as the planner would count it: 07:58 with five minutes' service runs past 08:00.
        await ctx.prisma.routeStop.updateMany({ where: { routeId: r.id }, data: { plannedAt: new Date(at('07:58')) } });
        expect(((await A().get(`/routes/${r.id}`).expect(200)).body as RouteView).stops.every((s) => s.entryBan !== null)).toBe(true);
        await ctx.prisma.routeStop.updateMany({ where: { routeId: r.id }, data: { plannedAt: new Date(at('07:50')) } });
        expect(((await A().get(`/routes/${r.id}`).expect(200)).body as RouteView).stops.every((s) => s.entryBan === null)).toBe(true);
        await ctx.prisma.routeStop.updateMany({ where: { routeId: r.id }, data: { plannedAt: new Date(at('10:00')) } });
        // The warnings are for staff: the driver's view has none.
        const driverView = (await ctx.api(await ctx.tokenForParty(owner.id)).get(`/routes/${r.id}`).expect(200)).body as RouteView;
        expect(driverView.stops.every((s) => !('entryBan' in s))).toBe(true);
        // Re-planned, the truck's stops move past the ban, and the warnings go.
        const replanned = (await A().post(`/routes/${r.id}/replan`).expect(200)).body as RouteView;
        expect(replanned.stops.every((s) => s.entryBan === null && new Date(s.plannedAt!).getTime() >= at('14:00'))).toBe(true);
      } finally {
        await ctx.prisma.entryRule.deleteMany({ where: { cityId: blr.id } });
      }
    });

    it('times routes by the maps provider\'s road matrix, and says when it falls back to estimates', async () => {
      const [near, far] = [await hubOrder(NEAR), await hubOrder(FAR)];
      const estimated = (await plan([near.id, far.id]).expect(200)).body;
      expect(estimated).toMatchObject({ travel: 'ESTIMATE', travelNote: null });
      try {
        await A().put('/maps/providers/test', { enabled: true, config: {} }).expect(200);
        const road = (await plan([near.id, far.id]).expect(200)).body;
        expect(road).toMatchObject({ travel: 'ROAD', travelNote: null });
        // Two drops at one place are no leg left unanswered (review of L30b: they made the plan "MIXED").
        const twin = await hubOrder(NEAR);
        expect((await plan([near.id, twin.id, far.id]).expect(200)).body).toMatchObject({ travel: 'ROAD', travelNote: null });
        // The test provider stretches straight lines by 1.4 at 20 km/h; the estimate by 1.3 at 18 km/h.
        expect(road.routes[0].distanceKm).toBeGreaterThan(estimated.routes[0].distanceKm);
        // Applied, its routes are timed by the same roads.
        const [r] = (await apply(asRoutes(road).map((x) => ({ ...x, payloadKg: 1000 }))).expect(201)).body.items as RouteView[];
        expect(r.stops.map((s) => new Date(s.plannedAt!).toISOString())).toEqual(road.routes[0].stops.map((s: PlanStop) => new Date(s.plannedAt).toISOString()));
        const [other, another] = [await hubOrder(NEAR), await hubOrder(MID)];
        await A().put('/maps/providers/test', { enabled: true, config: { noRoute: true } }).expect(200);
        expect((await plan([other.id, another.id]).expect(200)).body).toMatchObject({ travel: 'ESTIMATE', travelNote: null });
        await A().put('/maps/providers/test', { enabled: true, config: { unreachable: true } }).expect(200);
        expect((await plan([other.id, another.id]).expect(200)).body).toMatchObject({ travel: 'ESTIMATE', travelNote: expect.stringMatching(/straight-line estimates: the maps provider gave no road times/) });
      } finally {
        await A().put('/maps/providers/test', { enabled: false, config: {} }).expect(200);
      }
    });
  });
});
