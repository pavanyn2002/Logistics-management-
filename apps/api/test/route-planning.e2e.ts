import { AuthUser } from '../src/common/auth';
import { localDate } from '../src/domain/slots';
import { lockRoute } from '../src/modules/route-hire';
import { RoutePlanningService } from '../src/modules/route-planning';
import { Ctx, World, inDays, phone, start, uniq } from './helpers';

/** Route planning, re-planning and the route board (PRD RTS-4, RTS-5, RTS-7; task L30). */
describe('route planning', () => {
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
  interface RouteView { id: string; routeNo: string; status: string; stops: { id: string; kind: string; plannedAt: string | null; locked: boolean; order: { id: string; orderNo: string }; trip: { id: string } | null }[] }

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
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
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
      // 100 kg each: two 40 kg orders per vehicle; the fifth fits nowhere.
      expect(p.routes).toHaveLength(2);
      expect(p.routes.every((r) => r.stops.length === 4 && r.peakKg === 80 && r.stops[0].kind === 'PICKUP' && r.stops[1].kind === 'PICKUP')).toBe(true);
      const reasons = Object.fromEntries(p.unassigned.map((u) => [u.orderId, u.reason]));
      expect(reasons).toMatchObject({ [heavy.id]: 'TOO_HEAVY', [early.id]: 'OUTSIDE_SHIFT', [taken.id]: 'NOT_AVAILABLE' });
      expect(Object.values(reasons).filter((r) => r === 'NO_FIT')).toHaveLength(1);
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

    it('moves an order between planned routes of the hub, and refuses an assigned one', async () => {
      const [a, b, c] = [await hubOrder(NEAR), await hubOrder(MID), await hubOrder(FAR)];
      const pair = (o: { id: string }) => [{ orderId: o.id, kind: 'PICKUP' }, { orderId: o.id, kind: 'DROP' }];
      const [r1, r2] = (await apply([{ stops: [...pair(a), ...pair(b)] }, { stops: pair(c) }]).expect(201)).body.items as RouteView[];
      const moved = (await A().post(`/routes/${r1.id}/move-order`, { orderId: b.id, toRouteId: r2.id }).expect(200)).body as { from: RouteView; to: RouteView };
      expect(seq(moved.from)).toEqual([`P:${a.orderNo}`, `D:${a.orderNo}`]);
      expect(seq(moved.to)).toEqual([`P:${c.orderNo}`, `P:${b.orderNo}`, `D:${c.orderNo}`, `D:${b.orderNo}`]);
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: b.id } })).routeId).toBe(r2.id);
      await A().post(`/routes/${r1.id}/move-order`, { orderId: b.id, toRouteId: r2.id }).expect(404);
      await A().post(`/routes/${r1.id}/move-order`, { orderId: a.id, toRouteId: r1.id }).expect(400);
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      await A().post(`/routes/${r2.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(200);
      expect((await A().post(`/routes/${r1.id}/move-order`, { orderId: a.id, toRouteId: r2.id }).expect(409)).body.code).toBe('ROUTE_NOT_PLANNED');
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: a.id } })).routeId).toBe(r1.id);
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
});
