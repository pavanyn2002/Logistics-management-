import { localDate } from '../src/domain/slots';
import { DispatchService } from '../src/modules/dispatch';
import { Ctx, World, inDays, phone, start, uniq } from './helpers';

/** Routes and stops: planning a route at a hub, assigning it whole, and stops that move and fail on their own (PRD RTS-1, RTS-2, RTS-6; task L29). */
describe('routes and stops', () => {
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
  const KORAMANGALA = { lat: 12.935, lng: 77.625 };
  /** About 110 m north of a place, and about 2 km north. */
  const near = (p: { lat: number; lng: number }) => ({ lat: p.lat + 0.001, lng: p.lng });
  const far = (p: { lat: number; lng: number }) => ({ lat: p.lat + 0.018, lng: p.lng });
  const fix = (p: { lat: number; lng: number }) => ({ ...p, positionAt: new Date(Date.now() - 5000).toISOString() });

  const day = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const A = () => ctx.api(admin.token);

  async function newHub(ownerId: string) {
    return (await A().post('/hubs', {
      ownerId, code: `H${uniq()}`, name: 'Jayanagar store', addressLine: '9th Main, Jayanagar', pincode: '560011', ...JAYANAGAR,
      openingHours: {}, contactPhone: phone(), zoneIds: [south.id],
    }).expect(201)).body as { id: string; code: string };
  }

  /** An order from the hub to a place in the south of the city, for the day after tomorrow's route. */
  async function hubOrder(to = BTM, over: object = {}) {
    return (await A().post('/orders', {
      customerId: merchant.id, hubCode: hub.code, serviceType: 'CITY_SCHEDULED',
      dropName: 'Customer', dropAddress: '2nd Stage, BTM', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076', dropLat: to.lat, dropLng: to.lng,
      consigneePhone: phone(), material: 'Groceries', weightKg: 40, packages: 2, vehicleType: 'TRUCK_22FT', reportingAt: inDays(1), pricePaise: 900_00, ...over,
    }).expect(201)).body as { id: string; orderNo: string };
  }

  async function route(over: object = {}) {
    return (await A().post('/routes', { hubId: hub.id, date: day(2), from: '08:00', to: '20:00', ...over }).expect(201)).body as RouteView;
  }

  const add = (routeId: string, orderIds: string[]) => A().post(`/routes/${routeId}/orders`, { orderIds });

  /** A route with these orders on it, assigned to a new owner-driver. */
  async function assignedRoute(orders: { id: string }[]) {
    const r = await route();
    await add(r.id, orders.map((o) => o.id)).expect(200);
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id);
    const res = (await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1001_00 }).expect(200)).body as RouteView;
    return { route: res, owner, vehicle, driver: ctx.api(await ctx.tokenForParty(owner.id)) };
  }

  const tripOf = (r: RouteView, orderId: string) => r.stops.find((s) => s.order.id === orderId && s.kind === 'DROP')!.trip!.id;
  const statuses = (r: RouteView) => r.stops.map((s) => `${s.kind}:${s.order.orderNo}:${s.status}`);

  interface RouteView {
    id: string;
    routeNo: string;
    status: string;
    date: string;
    from: string;
    to: string;
    startsAt: string;
    endsAt: string;
    orders: number;
    stops: { id: string; seq: number; kind: string; status: string; order: { id: string; orderNo: string; parcels: number | null; consigneePhone?: string }; trip: { id: string; tripNo: string; status: string; failReason?: string | null } | null; place: { lat: number }; parcels?: { of: number; loaded: number; dropped: number } | null }[];
  }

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

  describe('planning a route', () => {
    it('lets admins and operations plan routes, staff read them, and refuses everyone else', async () => {
      const ops = await ctx.staff('OPS');
      const finance = await ctx.staff('FINANCE');
      const body = { hubId: hub.id, date: day(1), from: '09:00', to: '18:00', note: 'Morning run' };
      const r = (await ctx.api(ops.token).post('/routes', body).expect(201)).body;
      expect(r).toMatchObject({ routeNo: expect.stringMatching(/^RUT\//), date: day(1), from: '09:00', to: '18:00', status: 'PLANNED', orders: 0, stops: [], hub: { code: hub.code }, driver: null });
      await ctx.api(finance.token).post('/routes', body).expect(403);
      expect((await ctx.api(finance.token).get(`/routes/${r.id}`).expect(200)).body.id).toBe(r.id);
      expect((await A().get(`/routes?hubId=${hub.id}&date=${day(1)}`).expect(200)).body.items.map((x: { id: string }) => x.id)).toContain(r.id);
      // A driver or supplier with no route sees none, and cannot plan one.
      const stranger = await world.ownerDriver();
      const S = ctx.api(await ctx.tokenForParty(stranger.id));
      expect((await S.get('/routes').expect(200)).body.items).toEqual([]);
      await S.get(`/routes/${r.id}`).expect(404);
      await S.post('/routes', body).expect(403);
      await S.post(`/routes/${r.id}/orders`, { orderIds: [r.id] }).expect(403);
    });

    it('refuses a past day, a backwards shift, a closed hub and unknown fields', async () => {
      expect((await A().post('/routes', { hubId: hub.id, date: day(-1), from: '09:00', to: '18:00' }).expect(400)).body.message).toMatch(/today or a later day/);
      await A().post('/routes', { hubId: hub.id, date: day(1), from: '18:00', to: '09:00' }).expect(400);
      await A().post('/routes', { hubId: hub.id, date: '2026-02-30', from: '09:00', to: '18:00' }).expect(400);
      await A().post('/routes', { hubId: hub.id, date: day(90), from: '09:00', to: '18:00' }).expect(400);
      await A().post('/routes', { hubId: hub.id, date: day(1), from: '09:00', to: '18:00', vehicleId: hub.id }).expect(400);
      const closed = await newHub(merchant.id);
      await A().patch(`/hubs/${closed.id}`, { active: false }).expect(200);
      expect((await A().post('/routes', { hubId: closed.id, date: day(1), from: '09:00', to: '18:00' }).expect(409)).body.code).toBe('HUB_CLOSED');
    });

    it('adds open orders as a pickup and a drop each, and refuses orders that cannot be added', async () => {
      const r = await route();
      const [o1, o2] = [await hubOrder(), await hubOrder(KORAMANGALA)];
      const res = (await add(r.id, [o1.id, o2.id]).expect(200)).body as RouteView;
      expect(res.orders).toBe(2);
      // Both ship from the hub: the van loads them at the start, then drops them in turn.
      expect(res.stops.map((s) => [s.seq, s.kind, s.order.id, s.status])).toEqual([[1, 'PICKUP', o1.id, 'PLANNED'], [2, 'PICKUP', o2.id, 'PLANNED'], [3, 'DROP', o1.id, 'PLANNED'], [4, 'DROP', o2.id, 'PLANNED']]);
      expect(res.stops[0].place).toMatchObject({ lat: JAYANAGAR.lat });
      expect(res.stops[2]).toMatchObject({ place: { lat: BTM.lat }, order: { parcels: 2 } });

      expect((await add(r.id, [o1.id]).expect(409)).body.code).toBe('ALREADY_ON_ROUTE');
      const other = await route();
      expect((await add(other.id, [o1.id]).expect(409)).body).toMatchObject({ code: 'ORDER_ON_ROUTE', message: expect.stringContaining(o1.orderNo) });
      // An order from another hub, an order already assigned, an empty or repeated list.
      const elsewhere = await newHub(merchant.id);
      const fromElsewhere = (await A().post('/orders', { ...(await orderBody()), hubCode: elsewhere.code }).expect(201)).body;
      expect((await add(r.id, [fromElsewhere.id]).expect(409)).body.code).toBe('WRONG_HUB');
      const single = await world.assigned();
      expect((await add(r.id, [single.order.id]).expect(409)).body.code).toBe('ORDER_NOT_OPEN');
      await add(r.id, []).expect(400);
      await add(r.id, [o1.id, o1.id]).expect(400);
      // A failed add changes nothing: the order before it in the list is not left on the route.
      const o3 = await hubOrder();
      await add(r.id, [o3.id, single.order.id]).expect(409);
      expect((await A().get(`/routes/${r.id}`).expect(200)).body.orders).toBe(2);
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: o3.id } })).routeId).toBeNull();
    });

    async function orderBody() {
      return {
        customerId: merchant.id, serviceType: 'CITY_SCHEDULED', dropName: 'Customer', dropAddress: '2nd Stage, BTM', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076',
        dropLat: BTM.lat, dropLng: BTM.lng, material: 'Groceries', weightKg: 40, vehicleType: 'TRUCK_22FT', reportingAt: inDays(1), pricePaise: 900_00,
      };
    }

    it('keeps an order on a route from being assigned, offered, searched for or handed to a carrier elsewhere', async () => {
      const r = await route();
      const o = await hubOrder();
      await add(r.id, [o.id]).expect(200);
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      expect((await A().post(`/orders/${o.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 500_00 }).expect(409)).body.code).toBe('ORDER_ON_ROUTE');
      const agency = await world.agency();
      expect((await A().post(`/orders/${o.id}/offers`, { supplierId: agency.id, pricePaise: 500_00 }).expect(409)).body.code).toBe('ORDER_ON_ROUTE');
      expect((await A().post(`/orders/${o.id}/dispatch/start`).expect(409)).body.code).toBe('ORDER_ON_ROUTE');
      // And an order being offered to a supplier is not put on a route until the offer is withdrawn.
      const offered = await hubOrder();
      await A().post(`/orders/${offered.id}/offers`, { supplierId: agency.id, pricePaise: 500_00 }).expect(201);
      expect((await add(r.id, [offered.id]).expect(409)).body.code).toBe('ORDER_OFFERED');
    });

    it('puts an order on one route only, when two planners add it at once', async () => {
      const [r1, r2] = [await route(), await route()];
      const o = await hubOrder();
      const results = await Promise.all([add(r1.id, [o.id]), add(r2.id, [o.id])]);
      expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
      expect(await ctx.prisma.routeStop.count({ where: { orderId: o.id } })).toBe(2);
    });

    it('lists the orders a route could take: open, on no route, offered to nobody, from its hub or from none', async () => {
      const r = await route();
      const [free, onRoute, offered] = [await hubOrder(), await hubOrder(), await hubOrder()];
      const noHub = (await A().post('/orders', {
        ...(await orderBody()), pickupName: 'Seller', pickupAddress: '80 Feet Road, Koramangala', pickupCity: 'Bengaluru', pickupState: '29', pickupPincode: '560034', pickupLat: KORAMANGALA.lat, pickupLng: KORAMANGALA.lng,
      }).expect(201)).body;
      const fromElsewhere = (await A().post('/orders', { ...(await orderBody()), hubCode: (await newHub(merchant.id)).code }).expect(201)).body;
      await add((await route()).id, [onRoute.id]).expect(200);
      await A().post(`/orders/${offered.id}/offers`, { supplierId: (await world.agency()).id, pricePaise: 500_00 }).expect(201);
      const items = (await A().get(`/routes/${r.id}/candidates`).expect(200)).body.items as { id: string; fromHub: boolean }[];
      const ids = items.map((o) => o.id);
      expect(ids).toEqual(expect.arrayContaining([free.id, noHub.id]));
      for (const o of [onRoute, offered, fromElsewhere]) expect(ids).not.toContain(o.id);
      expect(items.find((o) => o.id === free.id)!.fromHub).toBe(true);
      expect(items.find((o) => o.id === noHub.id)!.fromHub).toBe(false);
      await ctx.api((await ctx.staff('FINANCE')).token).get(`/routes/${r.id}/candidates`).expect(403);
      // The order page names the route an order is on.
      expect((await A().get(`/orders/${onRoute.id}`).expect(200)).body.route).toMatchObject({ routeNo: expect.stringMatching(/^RUT\//) });
    });

    it('never leaves an order both on a route and assigned on its own, when a planner and a dispatcher act at once', async () => {
      for (let i = 0; i < 3; i++) {
        const r = await route();
        const o = await hubOrder();
        const owner = await world.ownerDriver();
        const vehicle = await world.vehicle(owner.id);
        const results = await Promise.all([add(r.id, [o.id]), A().post(`/orders/${o.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 500_00 })]);
        expect(results.filter((x) => x.status < 300)).toHaveLength(1);
        const after = await ctx.prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { trips: true } });
        if (after.routeId) expect(after).toMatchObject({ status: 'OPEN', trips: [] });
        else expect(after).toMatchObject({ status: 'ASSIGNED', trips: [expect.objectContaining({ routeId: null })] });
      }
    });

    it('answers two planners adding the same orders in opposite order with one success and one refusal, not an error', async () => {
      const [r1, r2] = [await route(), await route()];
      const [a, b] = [await hubOrder(), await hubOrder()];
      const results = await Promise.all([add(r1.id, [a.id, b.id]), add(r2.id, [b.id, a.id])]);
      expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
    });


    it('stops a driver search that was running when its order was put on a route', async () => {
      const r = await route();
      const o = await hubOrder();
      await add(r.id, [o.id]).expect(200);
      // As if the dispatch tick had picked the order up just before the planner did.
      await ctx.prisma.dispatch.create({ data: { orderId: o.id, status: 'SEARCHING', startedAt: new Date(), nextRunAt: new Date() } });
      await ctx.app.get(DispatchService).advance(o.id);
      expect(await ctx.prisma.dispatch.findUniqueOrThrow({ where: { orderId: o.id } })).toMatchObject({ status: 'STOPPED', outcome: 'ON_ROUTE' });
      expect(await ctx.prisma.driverOffer.count({ where: { orderId: o.id } })).toBe(0);
    });

    it('reorders stops, keeping each pickup before its drop, and takes orders off a planned route', async () => {
      const r = await route();
      const [o1, o2] = [await hubOrder(), await hubOrder(KORAMANGALA)];
      const planned = (await add(r.id, [o1.id, o2.id]).expect(200)).body as RouteView;
      const [p1, p2, d1, d2] = planned.stops.map((s) => s.id);
      const moved = (await A().put(`/routes/${r.id}/stops`, { stopIds: [p1, p2, d2, d1] }).expect(200)).body as RouteView;
      expect(moved.stops.map((s) => s.id)).toEqual([p1, p2, d2, d1]);
      expect(moved.stops.map((s) => s.seq)).toEqual([1, 2, 3, 4]);
      expect((await A().put(`/routes/${r.id}/stops`, { stopIds: [d1, p1, p2, d2] }).expect(422)).body.code).toBe('BAD_STOP_ORDER');
      await A().put(`/routes/${r.id}/stops`, { stopIds: [p1, p2, d2] }).expect(422);

      const left = (await A().post(`/routes/${r.id}/remove-order`, { orderId: o1.id }).expect(200)).body as RouteView;
      expect(left.stops.map((s) => s.order.id)).toEqual([o2.id, o2.id]);
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: o1.id } })).routeId).toBeNull();
      await A().post(`/routes/${r.id}/remove-order`, { orderId: o1.id }).expect(404);
      // An order cancelled while planned leaves the route.
      await A().post(`/orders/${o2.id}/cancel`, { reason: 'Customer cancelled' }).expect(201);
      expect((await A().get(`/routes/${r.id}`).expect(200)).body.stops).toEqual([]);
    });
  });

  describe('assigning a route', () => {
    it('gives every order its own trip with the route vehicle and driver, or refuses them all', async () => {
      const r = await route();
      const [o1, o2] = [await hubOrder(), await hubOrder(KORAMANGALA)];
      // This order is due after the route ends, so the route cannot take it.
      const late = await hubOrder(BTM, { reportingAt: inDays(5) });
      await add(r.id, [o1.id, o2.id, late.id]).expect(200);
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      const refused = (await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1500_00 }).expect(400)).body;
      expect(refused).toMatchObject({ code: 'BAD_DATES', message: expect.stringContaining(late.orderNo) });
      expect(await ctx.prisma.trip.count({ where: { orderId: { in: [o1.id, o2.id, late.id] } } })).toBe(0);
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: o1.id } })).status).toBe('OPEN');
      expect((await A().get(`/routes/${r.id}`).expect(200)).body.status).toBe('PLANNED');

      await A().post(`/routes/${r.id}/remove-order`, { orderId: late.id }).expect(200);
      await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1 }).expect(400);
      const sms = ctx.notifier.sent.length;
      const res = (await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1001_01 }).expect(200)).body as RouteView;
      expect(res).toMatchObject({ status: 'ASSIGNED', vehicle: { id: vehicle.id }, driver: { id: owner.id } });
      expect(statuses(res)).toEqual([`PICKUP:${o1.orderNo}:PENDING`, `PICKUP:${o2.orderNo}:PENDING`, `DROP:${o1.orderNo}:PENDING`, `DROP:${o2.orderNo}:PENDING`]);
      const trips = await ctx.prisma.trip.findMany({ where: { routeId: r.id }, orderBy: { tripNo: 'asc' } });
      expect(trips.map((t) => [t.orderId, t.vehicleId, t.driverId, t.supplierId, t.status])).toEqual([[o1.id, vehicle.id, owner.id, owner.id, 'ASSIGNED'], [o2.id, vehicle.id, owner.id, owner.id, 'ASSIGNED']]);
      // The hire is split in whole paise; each trip plans for the route's shift.
      expect(trips.map((t) => t.hirePricePaise)).toEqual([500_51, 500_50]);
      expect(trips.every((t) => t.plannedStartAt.getTime() === new Date(r.startsAt).getTime() && t.plannedEndAt.getTime() === new Date(r.endsAt).getTime())).toBe(true);
      // One message to the driver for the route, not one per order.
      const toDriver = ctx.notifier.sent.slice(sms).filter((m) => m.to === owner.phone);
      expect(toDriver.map((m) => m.kind)).toEqual(['ROUTE_ASSIGNED']);
      expect(toDriver[0].message).toContain(`Route ${r.routeNo}: 2 deliveries from Jayanagar store`);

      await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id }).expect(409);
      // Added to the assigned route, the late order is still refused for the same reason, by its number.
      expect((await add(r.id, [late.id]).expect(400)).body).toMatchObject({ code: 'BAD_DATES', message: expect.stringContaining(late.orderNo) });
      // The route's trips make its driver and vehicle busy for anything else.
      const single = await world.order(merchant.id);
      expect((await A().post(`/orders/${single.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 500_00 }).expect(409)).body.code).toBe('VEHICLE_BUSY');
    });

    it('lets one of two planners assigning a route at once win', async () => {
      const r = await route();
      await add(r.id, [(await hubOrder()).id, (await hubOrder()).id]).expect(200);
      const [a, b] = [await world.ownerDriver(), await world.ownerDriver()];
      const [va, vb] = [await world.vehicle(a.id), await world.vehicle(b.id)];
      const results = await Promise.all([
        A().post(`/routes/${r.id}/assign`, { vehicleId: va.id, driverId: a.id, hirePricePaise: 1000_00 }),
        A().post(`/routes/${r.id}/assign`, { vehicleId: vb.id, driverId: b.id, hirePricePaise: 1000_00 }),
      ]);
      expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
      const trips = await ctx.prisma.trip.findMany({ where: { routeId: r.id } });
      expect(trips).toHaveLength(2);
      expect(new Set(trips.map((t) => t.driverId)).size).toBe(1);
    });

    it('refuses drivers, suppliers and finance, an empty route and a route already cancelled', async () => {
      const empty = await route();
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      expect((await A().post(`/routes/${empty.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id }).expect(409)).body.code).toBe('ROUTE_EMPTY');
      const finance = await ctx.staff('FINANCE');
      await ctx.api(finance.token).post(`/routes/${empty.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id }).expect(403);
      await ctx.api(await ctx.tokenForParty(owner.id)).post(`/routes/${empty.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id }).expect(403);
      await A().post(`/routes/${empty.id}/cancel`, { note: 'Not needed' }).expect(200);
      expect((await A().post(`/routes/${empty.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id }).expect(409)).body.code).toBe('ROUTE_NOT_PLANNED');
    });
  });

  describe('stops on the road', () => {
    it('moves each stop on its own, checks arrival per stop, and fails one drop without stopping the others', async () => {
      await A().put('/settings/safeguards', { value: { arrivalCheck: true, pickupCodeCity: true, arrivalRadiusM: 200, positionMaxAgeSec: 90 } }).expect(200);
      try {
        const [o1, o2] = [await hubOrder(BTM), await hubOrder(KORAMANGALA)];
        const { route: r, driver: D } = await assignedRoute([o1, o2]);
        const [t1, t2] = [tripOf(r, o1.id), tripOf(r, o2.id)];
        // Loaded at the hub by its own staff: no sender's code on a route's hub orders.
        expect(await ctx.prisma.pickupCode.count({ where: { tripId: { in: [t1, t2] } } })).toBe(0);
        for (const t of [t1, t2]) {
          await D.post(`/trips/${t}/transition`, { to: 'AT_PICKUP', ...fix(near(JAYANAGAR)) }).expect(201);
          await D.post(`/trips/${t}/transition`, { to: 'LOADED' }).expect(201);
          await D.post(`/trips/${t}/transition`, { to: 'IN_TRANSIT' }).expect(201);
        }
        expect((await A().get(`/routes/${r.id}`).expect(200)).body.status).toBe('IN_PROGRESS');

        // Each drop checks the driver is at its own address.
        expect((await D.post(`/trips/${t1}/transition`, { to: 'AT_DROP', ...fix(near(KORAMANGALA)) }).expect(422)).body.code).toBe('TOO_FAR_FROM_SITE');
        await D.post(`/trips/${t1}/transition`, { to: 'AT_DROP', ...fix(near(BTM)) }).expect(201);
        await D.post(`/trips/${t1}/transition`, { to: 'UNLOADED' }).expect(201);
        const otp = (await D.post(`/trips/${t1}/pod/otp`).expect(201)).body;
        await D.post(`/trips/${t1}/pod`, { receiverName: 'Ravi', otp: otp.devCode }).expect(201);
        await A().post(`/trips/${t1}/pod/verify`, { approve: true }).expect(201);

        await D.post(`/trips/${t2}/transition`, { to: 'AT_DROP', ...fix(near(KORAMANGALA)) }).expect(201);
        let now = (await A().get(`/routes/${r.id}`).expect(200)).body as RouteView;
        expect(statuses(now)).toEqual([`PICKUP:${o1.orderNo}:DONE`, `PICKUP:${o2.orderNo}:DONE`, `DROP:${o1.orderNo}:DONE`, `DROP:${o2.orderNo}:ARRIVED`]);
        // The receiver is not there: the goods go back to the hub, and the delivered stop is untouched.
        await A().post(`/trips/${t2}/delivery-failed`, { action: 'RETURN', note: 'Receiver absent' }).expect(201);
        now = (await A().get(`/routes/${r.id}`).expect(200)).body;
        expect(now.stops.map((s) => s.status)).toEqual(['DONE', 'DONE', 'DONE', 'FAILED']);
        expect(now.status).toBe('COMPLETED');
        expect((await D.post(`/trips/${t2}/transition`, { to: 'RETURNED', ...fix(far(JAYANAGAR)) }).expect(422)).body.code).toBe('TOO_FAR_FROM_SITE');
        await D.post(`/trips/${t2}/transition`, { to: 'RETURNED', ...fix(near(JAYANAGAR)) }).expect(201);
        expect((await A().get(`/routes/${r.id}`).expect(200)).body.stops[3].status).toBe('FAILED');
        expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: o1.id } })).status).toBe('DELIVERED');
      } finally {
        await A().put('/settings/safeguards', { value: { arrivalCheck: false, pickupCodeCity: false } }).expect(200);
      }
    });

    it('shows a driver their own routes without prices or receivers numbers, and nobody else', async () => {
      const o = await hubOrder();
      const { route: r, owner, driver: D } = await assignedRoute([o]);
      const mine = (await D.get('/routes').expect(200)).body.items as RouteView[];
      expect(mine.map((x) => x.id)).toEqual([r.id]);
      expect(mine[0].stops[1].order.consigneePhone).toBeUndefined();
      expect(JSON.stringify(mine)).not.toMatch(/Paise/);
      expect((await A().get(`/routes/${r.id}`).expect(200)).body.stops[1].order.consigneePhone).toMatch(/^9\d{9}$/);
      const other = await world.ownerDriver();
      await ctx.api(await ctx.tokenForParty(other.id)).get(`/routes/${r.id}`).expect(404);
      expect(owner.id).toBeDefined();
    });
  });

  describe("the driver's route: parcels, proof and failed stops (L31)", () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 3)]);
    interface Scan { code: string; already: boolean; missing: string[]; progress: { of: number; loaded: number; dropped: number } }

    it('labels each parcel once, and the driver scans them on at the hub and off at the drop, flagging what is missing', async () => {
      const [o1, o2] = [await hubOrder(BTM), await hubOrder(KORAMANGALA, { packages: 1 })];
      const { route: r, driver: D } = await assignedRoute([o1, o2]);
      const [t1, t2] = [tripOf(r, o1.id), tripOf(r, o2.id)];
      // Staff make the labels; drivers neither make nor list them.
      await D.post(`/orders/${o1.id}/labels`).expect(403);
      await D.get(`/orders/${o1.id}/labels`).expect(403);
      const labels = (await A().post(`/orders/${o1.id}/labels`).expect(201)).body as { order: { orderNo: string; consigneePhone?: string }; items: { seq: number; code: string }[] };
      const code = (o: { orderNo: string }, seq: number) => `${o.orderNo.toUpperCase().replace(/[^A-Z0-9-]/g, '-')}-${seq}`;
      expect(labels.items.map((p) => p.code)).toEqual([code(o1, 1), code(o1, 2)]);
      expect(labels.order.consigneePhone).toBeUndefined();
      // Asked twice at once, still one label per package.
      await Promise.all([A().post(`/orders/${o1.id}/labels`).expect(201), A().post(`/orders/${o1.id}/labels`).expect(201)]);
      expect(await ctx.prisma.parcel.count({ where: { orderId: o1.id } })).toBe(2);
      await A().post(`/orders/${o2.id}/labels`).expect(201);

      // Scanned on only at the pickup.
      expect((await D.post(`/trips/${t1}/scans`, { code: code(o1, 1), stage: 'LOAD' }).expect(409)).body.code).toBe('NOT_HERE');
      for (const t of [t1, t2]) await D.post(`/trips/${t}/transition`, { to: 'AT_PICKUP', ...fix(near(JAYANAGAR)) }).expect(201);
      // Another stop's parcel is named; a code no label has, refused; another driver cannot scan.
      expect((await D.post(`/trips/${t1}/scans`, { code: code(o2, 1), stage: 'LOAD' }).expect(422)).body).toMatchObject({ code: 'WRONG_PARCEL', details: { orderNo: o2.orderNo } });
      expect((await D.post(`/trips/${t1}/scans`, { code: 'NOPE-1', stage: 'LOAD' }).expect(422)).body.code).toBe('WRONG_PARCEL');
      const other = await world.ownerDriver();
      await ctx.api(await ctx.tokenForParty(other.id)).post(`/trips/${t1}/scans`, { code: code(o1, 1), stage: 'LOAD' }).expect(404);
      const first = (await D.post(`/trips/${t1}/scans`, { code: ` ${code(o1, 1).toLowerCase()}\n`, stage: 'LOAD' }).expect(201)).body as Scan;
      expect(first).toMatchObject({ code: code(o1, 1), already: false, missing: [code(o1, 2)], progress: { of: 2, loaded: 1, dropped: 0 } });
      // The same parcel scanned twice at once is recorded once.
      const twice = (await Promise.all([1, 2].map(() => D.post(`/trips/${t1}/scans`, { code: code(o1, 2), stage: 'LOAD' }).expect(201)))).map((x) => (x.body as Scan).already);
      expect(twice.sort()).toEqual([false, true]);
      expect((await D.get(`/trips/${t1}/parcels`).expect(200)).body.progress).toEqual({ of: 2, loaded: 2, dropped: 0 });
      await D.post(`/trips/${t1}/transition`, { to: 'LOADED' }).expect(201);
      // Loading with a parcel not scanned needs a note, which raises an alert for staff.
      expect((await D.post(`/trips/${t2}/transition`, { to: 'LOADED' }).expect(422)).body).toMatchObject({ code: 'PARCELS_MISSING', details: { missing: [code(o2, 1)] } });
      await D.post(`/trips/${t2}/transition`, { to: 'LOADED', note: 'Parcel not at the dock' }).expect(201);
      expect(await ctx.prisma.alert.count({ where: { type: 'PARCELS_MISSING', subjectId: t2 } })).toBe(1);
      expect(await ctx.prisma.tripEvent.count({ where: { tripId: t2, type: 'PARCELS_MISSING' } })).toBe(1);

      // At the drop: proof waits for every parcel, or the shortage said.
      await D.post(`/trips/${t1}/transition`, { to: 'IN_TRANSIT' }).expect(201);
      await D.post(`/trips/${t1}/transition`, { to: 'AT_DROP', ...fix(near(BTM)) }).expect(201);
      await D.post(`/trips/${t1}/scans`, { code: code(o1, 1), stage: 'DROP' }).expect(201);
      await D.post(`/trips/${t1}/transition`, { to: 'UNLOADED' }).expect(201);
      const otp = (await D.post(`/trips/${t1}/pod/otp`).expect(201)).body;
      expect((await D.post(`/trips/${t1}/pod`, { receiverName: 'Ravi', otp: otp.devCode }).expect(422)).body).toMatchObject({ code: 'PARCELS_MISSING', details: { missing: [code(o1, 2)] } });
      await D.post(`/trips/${t1}/scans`, { code: code(o1, 2), stage: 'DROP' }).expect(201);
      await D.post(`/trips/${t1}/pod`, { receiverName: 'Ravi', otp: otp.devCode }).expect(201);
      const now = (await A().get(`/routes/${r.id}`).expect(200)).body as RouteView;
      expect(now.stops.map((s) => s.parcels)).toEqual([{ of: 2, loaded: 2, dropped: 2 }, { of: 1, loaded: 0, dropped: 0 }, { of: 2, loaded: 2, dropped: 2 }, { of: 1, loaded: 0, dropped: 0 }]);
    });

    it('scans the parcels of a failed attempt off again, and of a cancelled trip from the start, keeping why it failed', async () => {
      const [o1, o2] = [await hubOrder(BTM, { packages: 1 }), await hubOrder(KORAMANGALA, { packages: 1 })];
      const { route: r, driver: D } = await assignedRoute([o1, o2]);
      const [t1, t2] = [tripOf(r, o1.id), tripOf(r, o2.id)];
      for (const o of [o1, o2]) await A().post(`/orders/${o.id}/labels`).expect(201);
      const codeOf = async (orderId: string) => (await ctx.prisma.parcel.findFirstOrThrow({ where: { orderId } })).code;
      for (const t of [t1, t2]) await D.post(`/trips/${t}/transition`, { to: 'AT_PICKUP', ...fix(near(JAYANAGAR)) }).expect(201);
      await D.post(`/trips/${t2}/scans`, { code: await codeOf(o2.id), stage: 'LOAD' }).expect(201);
      // Cancelled at the pickup: the order's next trip loads its parcels again (review of L31).
      await A().post(`/trips/${t2}/transition`, { to: 'CANCELLED', note: 'Customer called to cancel' }).expect(201);
      expect(await ctx.prisma.parcel.findFirstOrThrow({ where: { orderId: o2.id } })).toMatchObject({ loadedAt: null, droppedAt: null });

      await D.post(`/trips/${t1}/scans`, { code: await codeOf(o1.id), stage: 'LOAD' }).expect(201);
      await D.post(`/trips/${t1}/transition`, { to: 'LOADED' }).expect(201);
      await D.post(`/trips/${t1}/transition`, { to: 'IN_TRANSIT' }).expect(201);
      await D.post(`/trips/${t1}/transition`, { to: 'AT_DROP', ...fix(near(BTM)) }).expect(201);
      await D.post(`/trips/${t1}/scans`, { code: await codeOf(o1.id), stage: 'DROP' }).expect(201);
      // Scanned off, then refused: the parcel is back on the vehicle and the stop shows nothing dropped.
      await D.post(`/trips/${t1}/delivery-failed`, { action: 'HOLD', reason: 'REFUSED', note: 'Receiver refused the parcel' }).expect(201);
      expect((await ctx.prisma.parcel.findFirstOrThrow({ where: { orderId: o1.id } })).droppedAt).toBeNull();
      expect(((await A().get(`/routes/${r.id}`).expect(200)).body as RouteView).stops.find((s) => s.kind === 'DROP' && s.order.id === o1.id)?.parcels).toEqual({ of: 1, loaded: 1, dropped: 0 });
      // Staff send the held goods back without a reason: the driver's reason stays.
      await A().post(`/trips/${t1}/delivery-failed`, { action: 'RETURN', note: 'Customer asked for the goods back' }).expect(201);
      expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t1 } })).failReason).toBe('REFUSED');
    });

    it('takes why a stop failed, at once when it cannot be helped, and a signature as proof', async () => {
      const [o1, o2] = [await hubOrder(BTM), await hubOrder(KORAMANGALA)];
      const { route: r, driver: D } = await assignedRoute([o1, o2]);
      const [t1, t2] = [tripOf(r, o1.id), tripOf(r, o2.id)];
      for (const [t, at] of [[t1, BTM], [t2, KORAMANGALA]] as const) {
        await D.post(`/trips/${t}/transition`, { to: 'AT_PICKUP', ...fix(near(JAYANAGAR)) }).expect(201);
        await D.post(`/trips/${t}/transition`, { to: 'LOADED' }).expect(201);
        await D.post(`/trips/${t}/transition`, { to: 'IN_TRANSIT' }).expect(201);
        await D.post(`/trips/${t}/transition`, { to: 'AT_DROP', ...fix(near(at)) }).expect(201);
      }
      // Nobody there: the driver waits first. "Other" says what happened.
      expect((await D.post(`/trips/${t2}/delivery-failed`, { action: 'RETURN', reason: 'RECEIVER_ABSENT' }).expect(409)).body.code).toBe('WAIT_NOT_OVER');
      expect((await D.post(`/trips/${t2}/delivery-failed`, { action: 'RETURN', reason: 'OTHER' }).expect(400)).body.code).toBe('REASON_REQUIRED');
      await D.post(`/trips/${t2}/delivery-failed`, { action: 'RETURN', reason: 'LOST' }).expect(400);
      // Refused at the door: reported at once with what happened, and shown on the route's stop.
      expect((await D.post(`/trips/${t2}/delivery-failed`, { action: 'RETURN', reason: 'REFUSED' }).expect(400)).body.code).toBe('REASON_REQUIRED');
      await D.post(`/trips/${t2}/delivery-failed`, { action: 'RETURN', reason: 'REFUSED', note: 'Receiver said the order was cancelled' }).expect(201);
      expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t2 } })).failReason).toBe('REFUSED');
      const failed = (await A().get(`/routes/${r.id}`).expect(200)).body as RouteView;
      expect(failed.stops[3]).toMatchObject({ status: 'FAILED', trip: { failReason: 'REFUSED' } });
      expect((await ctx.prisma.tripEvent.findFirstOrThrow({ where: { tripId: t2, type: 'DELIVERY_FAILED' } })).data).toMatchObject({ reason: 'REFUSED', action: 'RETURN' });

      // The receiver signs on the driver's phone: the signature is proof, with their name.
      await D.post(`/trips/${t1}/transition`, { to: 'UNLOADED' }).expect(201);
      const sign = (await D.upload(`/files?tripId=${t1}`, png, 'signature.png').expect(201)).body as { id: string };
      const someoneElses = (await A().upload('/files', png, 'other.png').expect(201)).body as { id: string };
      expect((await D.post(`/trips/${t1}/pod`, { receiverName: 'Ravi', signatureFileId: someoneElses.id }).expect(422)).body.code).toBe('BAD_FILES');
      // The driver's own signature from another trip is not proof here (review of L31).
      const otherTrip = (await D.upload(`/files?tripId=${t2}`, png, 'signature.png').expect(201)).body as { id: string };
      expect((await D.post(`/trips/${t1}/pod`, { receiverName: 'Ravi', signatureFileId: otherTrip.id }).expect(422)).body.code).toBe('BAD_FILES');
      expect((await D.post(`/trips/${t1}/pod`, { receiverName: 'Ravi' }).expect(422)).body.code).toBe('POD_PROOF_REQUIRED');
      await D.post(`/trips/${t1}/pod`, { receiverName: 'Ravi', signatureFileId: sign.id }).expect(201);
      expect(await ctx.prisma.pod.findUniqueOrThrow({ where: { tripId: t1 } })).toMatchObject({ receiverName: 'Ravi', signatureFileId: sign.id, otpVerified: false });
    });
  });

  describe('running routes as fleets do', () => {
    it('keeps a driver busy only in their route shift, or once their route is under way', async () => {
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      const later = await route({ date: day(10), from: '08:00', to: '12:00' });
      await add(later.id, [(await hubOrder(BTM, { reportingAt: inDays(9) })).id]).expect(200);
      const assigned = (await A().post(`/routes/${later.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 500_00 }).expect(200)).body as RouteView;
      // Free before then: a single trip this week, and the eligible list says so.
      const single = await world.order(merchant.id);
      const eligible = (await A().get(`/orders/${single.id}/eligible-vehicles`).expect(200)).body as { vehicle: { id: string }; drivers: { id: string }[] }[];
      expect(eligible.find((e) => e.vehicle.id === vehicle.id)?.drivers.map((d) => d.id)).toEqual([owner.id]);
      await A().post(`/orders/${single.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 500_00 }).expect(201);
      // That trip is under way only once it starts; a second route the same afternoon is fine, an overlapping one is not.
      await A().post(`/trips/${(await ctx.prisma.trip.findFirstOrThrow({ where: { orderId: single.id } })).id}/transition`, { to: 'CANCELLED', note: 'Customer moved the date' }).expect(201);
      const afternoon = await route({ date: day(10), from: '13:00', to: '18:00' });
      await add(afternoon.id, [(await hubOrder(BTM, { reportingAt: inDays(9) })).id]).expect(200);
      await A().post(`/routes/${afternoon.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 500_00 }).expect(200);
      const clash = await route({ date: day(10), from: '11:00', to: '14:00' });
      await add(clash.id, [(await hubOrder(BTM, { reportingAt: inDays(9) })).id]).expect(200);
      expect((await A().post(`/routes/${clash.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 500_00 }).expect(409)).body.code).toMatch(/^(VEHICLE|DRIVER)_BUSY$/);
      // Once the driver starts a route it holds them whatever the clock says.
      const D = ctx.api(await ctx.tokenForParty(owner.id));
      await D.post(`/trips/${assigned.stops[1].trip!.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
      const another = await world.order(merchant.id);
      expect((await A().post(`/orders/${another.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 500_00 }).expect(409)).body.code).toBe('VEHICLE_BUSY');
    });

    it('takes orders booked for different vehicles on one route, and fits the load to the vehicle', async () => {
      const r = await route();
      const [big, small] = [await hubOrder(BTM, { weightKg: 300 }), await hubOrder(KORAMANGALA, { vehicleType: 'TATA_ACE', weightKg: 200 })];
      const planned = (await add(r.id, [big.id, small.id]).expect(200)).body;
      expect(planned.load).toEqual({ totalKg: 500, peakKg: 500, peakVolumeL: 0 });
      const owner = await world.ownerDriver();
      const tiny = await world.vehicle(owner.id, { over: { payloadKg: 400 } });
      const fits = await world.vehicle(owner.id, { over: { payloadKg: 600 } });
      const offered = (await A().get(`/routes/${r.id}/vehicles`).expect(200)).body as { peakKg: number; items: { vehicle: { id: string }; drivers: { id: string }[] }[] };
      expect(offered.peakKg).toBe(500);
      expect(offered.items.map((i) => i.vehicle.id)).toContain(fits.id);
      expect(offered.items.map((i) => i.vehicle.id)).not.toContain(tiny.id);
      expect(offered.items.find((i) => i.vehicle.id === fits.id)!.drivers.map((d) => d.id)).toEqual([owner.id]);
      expect((await A().post(`/routes/${r.id}/assign`, { vehicleId: tiny.id, driverId: owner.id, hirePricePaise: 900_00 }).expect(422)).body).toMatchObject({ code: 'OVER_CAPACITY', details: { peakKg: 500, payloadKg: 400 } });
      // Picking up on the way: drop the first before loading the second, and the heaviest moment is less.
      const [p1, p2, d1, d2] = planned.stops.map((s: { id: string }) => s.id);
      expect((await A().put(`/routes/${r.id}/stops`, { stopIds: [p1, d1, p2, d2] }).expect(200)).body.load).toEqual({ totalKg: 500, peakKg: 300, peakVolumeL: 0 });
      await A().post(`/routes/${r.id}/assign`, { vehicleId: tiny.id, driverId: owner.id, hirePricePaise: 900_00 }).expect(200);
      // Once assigned, a new order of stops must still fit the vehicle.
      expect((await A().put(`/routes/${r.id}/stops`, { stopIds: [p1, p2, d1, d2] }).expect(422)).body.code).toBe('OVER_CAPACITY');
      expect((await A().get(`/routes/${r.id}`).expect(200)).body.load.peakKg).toBe(300);
    });

    it('lets a route and a single trip at another time share a driver, and holds them through a route under way', async () => {
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      const crew = { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 300_00 };
      const r = await route({ date: day(10), from: '08:00', to: '12:00' });
      const [o1, o2] = [await hubOrder(BTM, { reportingAt: inDays(9) }), await hubOrder(KORAMANGALA, { reportingAt: inDays(9) })];
      await add(r.id, [o1.id, o2.id]).expect(200);
      await A().post(`/routes/${r.id}/assign`, crew).expect(200);
      // A single trip before the route's day for the same crew, and the route still takes orders afterwards.
      const single = await world.order(merchant.id);
      await A().post(`/orders/${single.id}/assign`, crew).expect(201);
      await A().post(`/routes/${r.id}/orders`, { orderIds: [(await hubOrder(BTM, { reportingAt: inDays(9) })).id], hirePricePaise: 100_00 }).expect(200);
      await A().post(`/trips/${(await ctx.prisma.trip.findFirstOrThrow({ where: { orderId: single.id } })).id}/transition`, { to: 'CANCELLED', note: 'Customer moved the date' }).expect(201);
      // The first drop is done and handed over; the route is under way, so its later stops hold the crew at any hour.
      await ctx.prisma.trip.updateMany({ where: { orderId: o1.id, routeId: r.id }, data: { status: 'POD_SUBMITTED' } });
      const another = await world.order(merchant.id);
      expect((await A().post(`/orders/${another.id}/assign`, crew).expect(409)).body.code).toBe('VEHICLE_BUSY');
      const nextDay = await route({ date: day(11), from: '08:00', to: '12:00' });
      await add(nextDay.id, [(await hubOrder(BTM, { reportingAt: inDays(10) })).id]).expect(200);
      expect((await A().post(`/routes/${nextDay.id}/assign`, crew).expect(409)).body.code).toMatch(/^(VEHICLE|DRIVER)_BUSY$/);
    });

    it('adds an order to a route on the road, giving it to the driver at once, within the payload and the shift', async () => {
      const [o1, o2] = [await hubOrder(), await hubOrder(KORAMANGALA)];
      const { route: r, owner, vehicle, driver: D } = await assignedRoute([o1, o2]);
      await D.post(`/trips/${tripOf(r, o1.id)}/transition`, { to: 'AT_PICKUP' }).expect(201);
      const extra = await hubOrder(BTM);
      const sms = ctx.notifier.sent.length;
      const res = (await A().post(`/routes/${r.id}/orders`, { orderIds: [extra.id], hirePricePaise: 150_00 }).expect(200)).body as RouteView;
      expect(res.status).toBe('IN_PROGRESS');
      expect(statuses(res).slice(-2)).toEqual([`PICKUP:${extra.orderNo}:PENDING`, `DROP:${extra.orderNo}:PENDING`]);
      const trip = await ctx.prisma.trip.findFirstOrThrow({ where: { orderId: extra.id } });
      expect(trip).toMatchObject({ routeId: r.id, driverId: owner.id, status: 'ASSIGNED' });
      expect(ctx.notifier.sent.slice(sms).filter((m) => m.to === owner.phone).map((m) => m.kind)).toEqual(['ROUTE_ASSIGNED']);
      // Too heavy for this van (a 22 ft truck could take it), or after the shift: refused, and nothing changes.
      await ctx.prisma.vehicle.update({ where: { id: vehicle.id }, data: { payloadKg: 5_000 } });
      const heavy = await hubOrder(BTM, { weightKg: 6_000 });
      expect((await A().post(`/routes/${r.id}/orders`, { orderIds: [heavy.id], hirePricePaise: 150_00 }).expect(422)).body.code).toBe('OVER_CAPACITY');
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: heavy.id } })).routeId).toBeNull();
      await ctx.prisma.route.update({ where: { id: r.id }, data: { endsAt: new Date(Date.now() - 60_000) } });
      expect((await add(r.id, [(await hubOrder()).id]).expect(409)).body.code).toBe('SHIFT_OVER');
    });

    it('keeps a fixed route hire whole when an order leaves, and adds an added order hire to it', async () => {
      const [o1, o2, o3] = [await hubOrder(), await hubOrder(), await hubOrder()];
      const r = await route();
      await add(r.id, [o1.id, o2.id, o3.id]).expect(200);
      // An agency's driver, who must never see what the agency is paid.
      const agency = await world.agency();
      const driver = await world.agencyDriver(agency.id);
      const vehicle = await world.vehicle(agency.id);
      await A().post(`/routes/${r.id}/assign`, { vehicleId: vehicle.id, driverId: driver.id, hirePricePaise: 1000_00 }).expect(200);
      const hires = async () => (await ctx.prisma.trip.findMany({ where: { routeId: r.id, status: { not: 'CANCELLED' } }, orderBy: { tripNo: 'asc' } })).map((t) => t.hirePricePaise);
      expect(await hires()).toEqual([333_34, 333_33, 333_33]);
      expect((await A().get(`/routes/${r.id}`).expect(200)).body.hirePricePaise).toBe(1000_00);
      await A().post(`/routes/${r.id}/remove-order`, { orderId: o2.id, note: 'Going by carrier' }).expect(200);
      // The leaving trip's hire is shared out over the two left, each keeping its own; no amount reaches the driver.
      expect(await hires()).toEqual([500_01, 499_99]);
      const note = await ctx.prisma.tripEvent.findFirst({ where: { trip: { routeId: r.id }, type: 'NOTE' } });
      expect(note).toMatchObject({ note: `Route ${r.routeNo}'s hire shared again (${o2.orderNo} left the route)`, data: null });
      const D = ctx.api(await ctx.tokenForParty(driver.id));
      const seen = (await D.get(`/trips/${note!.tripId}`).expect(200)).body;
      expect(JSON.stringify(seen)).not.toMatch(/50001|49999|33334|33333/);
      // An order added later is paid its own hire, and the route's total grows by it.
      const extra = await hubOrder();
      await A().post(`/routes/${r.id}/orders`, { orderIds: [extra.id], hirePricePaise: 200_00 }).expect(200);
      expect((await ctx.prisma.trip.findFirstOrThrow({ where: { orderId: extra.id, status: 'ASSIGNED' } })).hirePricePaise).toBe(200_00);
      expect((await ctx.prisma.route.findUniqueOrThrow({ where: { id: r.id } })).hirePricePaise).toBe(1200_00);
      // A hire on a route not yet assigned is refused: it is set when the route is assigned.
      await A().post(`/routes/${(await route()).id}/orders`, { orderIds: [(await hubOrder()).id], hirePricePaise: 100_00 }).expect(400);
      // Drivers do not see the route's hire.
      expect((await D.get(`/routes/${r.id}`).expect(200)).body).not.toHaveProperty('hirePricePaise');
    });
  });

  describe('taking orders off and cancelling', () => {
    it('cancels the trip of an order taken off before it starts, so it can go to a carrier or another driver', async () => {
      const [o1, o2] = [await hubOrder(), await hubOrder(KORAMANGALA)];
      const { route: r, driver: D } = await assignedRoute([o1, o2]);
      expect((await A().post(`/routes/${r.id}/remove-order`, { orderId: o1.id }).expect(400)).body.code).toBe('NOTE_REQUIRED');
      const left = (await A().post(`/routes/${r.id}/remove-order`, { orderId: o1.id, note: 'Going by carrier' }).expect(200)).body as RouteView;
      expect(left.stops.map((s) => s.order.id)).toEqual([o2.id, o2.id]);
      const freed = await ctx.prisma.order.findUniqueOrThrow({ where: { id: o1.id }, include: { trips: true } });
      expect(freed).toMatchObject({ status: 'OPEN', routeId: null });
      expect(freed.trips.map((t) => t.status)).toEqual(['CANCELLED']);
      const other = await world.ownerDriver();
      const otherVehicle = await world.vehicle(other.id);
      await A().post(`/orders/${o1.id}/assign`, { vehicleId: otherVehicle.id, driverId: other.id, hirePricePaise: 500_00 }).expect(201);

      // A stop the driver has started is not taken off, and the route can no longer be cancelled.
      const t2 = tripOf(left, o2.id);
      await D.post(`/trips/${t2}/transition`, { to: 'AT_PICKUP' }).expect(201);
      expect((await A().post(`/routes/${r.id}/remove-order`, { orderId: o2.id, note: 'Going by carrier' }).expect(409)).body.code).toBe('STOP_STARTED');
      expect((await A().post(`/routes/${r.id}/cancel`, { note: 'Van broke down' }).expect(409)).body.code).toBe('ROUTE_STARTED');
      // Staff cancelling the trip itself takes its order off the route too.
      await A().post(`/trips/${t2}/transition`, { to: 'CANCELLED', note: 'Van broke down at the hub' }).expect(201);
      expect(await ctx.prisma.order.findUniqueOrThrow({ where: { id: o2.id } })).toMatchObject({ status: 'OPEN', routeId: null });
      // Its last order gone, the route is cancelled rather than left assigned with nothing on it.
      expect((await A().get(`/routes/${r.id}`).expect(200)).body).toMatchObject({ stops: [], status: 'CANCELLED', cancelNote: 'Every order was taken off the route' });
    });

    it('cancels a route that has not started, opening its orders again', async () => {
      const [o1, o2] = [await hubOrder(), await hubOrder()];
      const { route: r, vehicle, owner } = await assignedRoute([o1, o2]);
      await A().post(`/routes/${r.id}/cancel`, {}).expect(400);
      const done = (await A().post(`/routes/${r.id}/cancel`, { note: 'Merchant closed for the day' }).expect(200)).body;
      expect(done).toMatchObject({ status: 'CANCELLED', cancelNote: 'Merchant closed for the day' });
      const orders = await ctx.prisma.order.findMany({ where: { id: { in: [o1.id, o2.id] } }, include: { trips: true } });
      expect(orders.map((o) => [o.status, o.routeId, o.trips.map((t) => t.status)])).toEqual([['OPEN', null, ['CANCELLED']], ['OPEN', null, ['CANCELLED']]]);
      // The driver and vehicle are free again, and the orders can go on another route.
      const next = await route();
      await add(next.id, [o1.id, o2.id]).expect(200);
      await A().post(`/routes/${next.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1000_00 }).expect(200);
      await A().post(`/routes/${r.id}/cancel`, { note: 'Again' }).expect(409);
      expect(done.stops).toEqual([]);
      // A planned route cancelled lets its orders go and keeps no stops either.
      const planned = await route();
      const o3 = await hubOrder();
      await add(planned.id, [o3.id]).expect(200);
      expect((await A().post(`/routes/${planned.id}/cancel`, { note: 'Not needed' }).expect(200)).body).toMatchObject({ status: 'CANCELLED', stops: [] });
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: o3.id } })).routeId).toBeNull();
    });
  });
});
