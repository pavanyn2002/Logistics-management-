import request from 'supertest';
import { MockCarrier } from '../src/carriers/mock';
import { DomainError } from '../src/common/errors';
import { CarriersService } from '../src/modules/carriers';
import { DispatchService } from '../src/modules/dispatch';
import { Ctx, World, inDays, start } from './helpers';

/** Third-party carriers: the adapter framework, the test carrier, staff and policy hand-off (PRD CAR-1 to CAR-4; task L9). */
describe('carriers', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const A = () => ctx.api(admin.token);
  const SECRET = 'mock-callback-secret';
  const RATE = 1_500_00;

  const configure = (config: Record<string, unknown> = {}, enabled = true) =>
    A().put('/carriers/mock', { enabled, pan: 'AABCT1234M', config: { ratePaise: RATE, ...config }, webhookSecret: SECRET });
  const alertsOf = async (type: string, subjectId: string) => {
    const body = (await A().get('/alerts?pageSize=200').expect(200)).body;
    return (body.items ?? body).filter((a: { type: string; subjectId: string }) => a.type === type && a.subjectId === subjectId);
  };

  /** Sends a callback signed as the test carrier would sign it. */
  const callback = (body: object, secret = SECRET) => {
    const raw = JSON.stringify(body);
    return request(ctx.app.getHttpServer()).post('/api/v1/carriers/mock/webhook').set('Content-Type', 'application/json').set('X-Mock-Signature', MockCarrier.sign(raw, secret)).send(raw);
  };
  let eventNo = 0;
  const event = (ref: string, status: string, extra: object = {}) => callback({ ref, status, eventId: `e${++eventNo}`, ...extra });

  async function openOrder(over: object = {}) {
    const customer = await world.customer();
    return world.order(customer.id, { declaredValueRupees: 20_000, ...over });
  }

  async function booked(over: object = {}) {
    const order = await openOrder(over);
    const b = (await A().post(`/orders/${order.id}/carrier-bookings`, { carrier: 'mock' }).expect(201)).body;
    return { order, booking: b, ref: b.externalRef as string, tripId: b.trip.id as string };
  }

  const trip = async (id: string) => (await A().get(`/trips/${id}`).expect(200)).body;
  const orderOf = async (id: string) => (await A().get(`/orders/${id}`).expect(200)).body;

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
  });
  afterAll(() => ctx.close());

  describe('accounts', () => {
    it('lets an admin switch a carrier on, keeps its credentials hidden, and checks its settings', async () => {
      const ops = await ctx.staff('OPS');
      await ctx.api(ops.token).put('/carriers/mock', { enabled: true, config: {} }).expect(403);
      await A().put('/carriers/mock', { enabled: true, config: { ratePaise: -5 } }).expect(400);
      await A().put('/carriers/nobody', { enabled: true, config: {} }).expect(404);
      await A().put('/carriers/borzo', { enabled: false, config: { authToken: 'x' } }).expect(400);
      const borzo = (await A().put('/carriers/borzo', { enabled: false, config: { authToken: 'secret-token-1234' } }).expect(200)).body;
      expect(borzo.config.authToken).toBe('…1234');
      // Switching it off, or saving its other settings, keeps the stored token: the console never has it to send back.
      expect((await A().put('/carriers/borzo', { enabled: false, config: {} }).expect(200)).body.config.authToken).toBe('…1234');
      expect((await A().put('/carriers/borzo', { enabled: false, config: { authToken: '…1234' } }).expect(200)).body.config.authToken).toBe('…1234');
      // A masked value with nothing stored behind it is refused rather than saved as the credential.
      expect((await A().put('/carriers/mock', { enabled: false, config: { ratePaise: RATE, apiKey: '…abcd' } }).expect(400)).body.code).toBe('MASKED_VALUE');
      // A carrier is a supplier paid with TDS: without its PAN it cannot be switched on.
      expect((await A().put('/carriers/borzo', { enabled: true, config: { authToken: 'secret-token-1234' } }).expect(400)).body.code).toBe('PAN_REQUIRED');
      await A().put('/carriers/borzo', { enabled: true, pan: 'bad', config: { authToken: 'secret-token-1234' } }).expect(400);
      const acc = (await configure().expect(200)).body;
      expect(acc).toMatchObject({ code: 'mock', enabled: true, hasWebhookSecret: true });
      const party = (await A().get(`/parties/${acc.partyId}`).expect(200)).body;
      expect(party).toMatchObject({ roles: ['CARRIER'], pan: 'AABCT1234M' });
      // Its PAN is kept: switching it on again needs no PAN.
      await A().put('/carriers/mock', { enabled: true, config: { ratePaise: RATE } }).expect(200);
      const list = (await ctx.api(ops.token).get('/carriers').expect(200)).body;
      expect(list.map((c: { code: string }) => c.code).sort()).toEqual(['borzo', 'mock', 'porter']);
      expect(JSON.stringify(list)).not.toContain('secret-token-1234');
      const audit = (await A().get('/audit-logs?pageSize=200').expect(200)).body;
      expect(JSON.stringify(audit)).not.toContain('secret-token-1234');
    });
  });

  describe('booking', () => {
    beforeAll(() => configure().expect(200));

    it('quotes each carrier with the margin left, and refuses cash orders and goods needing an e-way bill', async () => {
      const order = await openOrder();
      const quotes = (await A().get(`/orders/${order.id}/carrier-quotes`).expect(200)).body;
      expect(quotes).toEqual([{ carrier: 'mock', name: 'Test carrier', available: true, costPaise: RATE, marginPaise: order.pricePaise - RATE }]);
      const cash = await openOrder({ paymentMode: 'CASH' });
      expect((await A().get(`/orders/${cash.id}/carrier-quotes`).expect(422)).body.code).toBe('CASH_NOT_FOR_CARRIERS');
      // A carrier cannot take the goods' value for the sender either (PRD BKG-13).
      const cod = await openOrder({ codPaise: 100_00 });
      expect((await A().get(`/orders/${cod.id}/carrier-quotes`).expect(422)).body.code).toBe('CASH_NOT_FOR_CARRIERS');
      const valuable = await openOrder({ declaredValueRupees: 80_000 });
      expect((await A().post(`/orders/${valuable.id}/carrier-bookings`, { carrier: 'mock' }).expect(422)).body.code).toBe('EWAY_NOT_FOR_CARRIERS');
    });

    it('books an open order: a trip with the carrier as supplier and its price as the hire, no vehicle or driver of ours', async () => {
      const { order, booking, tripId } = await booked();
      expect(booking).toMatchObject({ status: 'BOOKED', costPaise: RATE, source: 'MANUAL', carrierAccount: { code: 'mock' }, trackingUrl: expect.stringContaining('MOCK-') });
      const t = await trip(tripId);
      expect(t).toMatchObject({ status: 'ASSIGNED', vehicleId: null, driverId: null, hirePricePaise: RATE, customerPricePaise: order.pricePaise });
      const account = (await A().get('/carriers').expect(200)).body.find((c: { code: string }) => c.code === 'mock');
      expect(t.supplierId).toBe(account.partyId);
      expect((await orderOf(order.id)).status).toBe('ASSIGNED');
      // The order is taken: a second booking, or a driver, cannot have it.
      expect((await A().post(`/orders/${order.id}/carrier-bookings`, { carrier: 'mock' }).expect(409)).body.code).toBe('ORDER_NOT_OPEN');
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      expect((await A().post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1 }).expect(409)).body.code).toBe('ORDER_NOT_OPEN');
      expect((await A().get(`/trips/${tripId}/lr`).expect(409)).body.code).toBe('NO_LR');
      expect((await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body).toHaveLength(1);
    });

    it('books once when two people book the same order at the same moment', async () => {
      const order = await openOrder();
      const results = await Promise.all([0, 1, 2].map(() => A().post(`/orders/${order.id}/carrier-bookings`, { carrier: 'mock' })));
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      expect(await ctx.prisma.trip.count({ where: { orderId: order.id } })).toBe(1);
      expect(await ctx.prisma.carrierBooking.count({ where: { orderId: order.id, status: 'BOOKED' } })).toBe(1);
    });

    it('leaves the order open when the carrier says no, and raises an alert when the carrier does not answer', async () => {
      await configure({ refuseBooking: true }).expect(200);
      const refused = await openOrder();
      expect((await A().post(`/orders/${refused.id}/carrier-bookings`, { carrier: 'mock' }).expect(422)).body.code).toBe('CARRIER_REFUSED');
      expect((await orderOf(refused.id)).status).toBe('OPEN');
      expect((await A().get(`/orders/${refused.id}/carrier-bookings`).expect(200)).body[0]).toMatchObject({ status: 'FAILED', failureReason: expect.stringContaining('no courier') });

      await configure({ unreachable: true }).expect(200);
      const silent = await openOrder();
      expect((await A().post(`/orders/${silent.id}/carrier-bookings`, { carrier: 'mock' }).expect(502)).body.code).toBe('CARRIER_UNAVAILABLE');
      expect((await orderOf(silent.id)).status).toBe('OPEN');
      const alerts = (await A().get('/alerts?pageSize=200').expect(200)).body;
      expect((alerts.items ?? alerts).some((a: { type: string; subjectId: string }) => a.type === 'CARRIER_BOOKING_UNCERTAIN' && a.subjectId === silent.id)).toBe(true);
      await configure().expect(200);

      await configure({}, false).expect(200);
      const off = await openOrder();
      expect((await A().post(`/orders/${off.id}/carrier-bookings`, { carrier: 'mock' }).expect(409)).body.code).toBe('CARRIER_DISABLED');
      await configure().expect(200);
    });
  });

  describe("the carrier's updates", () => {
    beforeAll(() => configure().expect(200));

    it('walks the trip forward on signed callbacks, once each, to a proof of delivery staff verify, then bills and pays as usual', async () => {
      const { order, ref, tripId } = await booked();
      expect((await callback({ ref, status: 'assigned', eventId: 'x' }, 'wrong-secret').expect(401)).body.code).toBe('BAD_SIGNATURE');
      await request(ctx.app.getHttpServer()).post('/api/v1/carriers/mock/webhook').send({ ref, status: 'assigned', eventId: 'y' }).expect(401);
      // An unknown or switched-off carrier answers like a bad signature, so the endpoint does not say which exist.
      for (const code of ['nobody', 'borzo', 'NOT_VALID!']) {
        const res = await request(ctx.app.getHttpServer()).post(`/api/v1/carriers/${encodeURIComponent(code)}/webhook`).send({ ref }).expect(401);
        expect(res.body.code).toBe('BAD_SIGNATURE');
      }

      await event(ref, 'assigned', { courierName: 'Ravi K', courierVehicle: 'KA01AB1234' }).expect(200);
      expect((await trip(tripId)).status).toBe('ASSIGNED');
      const picked = await event(ref, 'picked_up').expect(200);
      expect(picked.body).toEqual({ received: 1, applied: 1 });
      // The same callback again changes nothing.
      const again = await callback({ ref, status: 'picked_up', eventId: `e${eventNo}` }).expect(200);
      expect(again.body).toEqual({ received: 1, applied: 0 });
      let t = await trip(tripId);
      expect(t.status).toBe('IN_TRANSIT');
      expect(t.events.filter((e: { type: string }) => e.type === 'STATE_CHANGE').map((e: { toStatus: string }) => e.toStatus)).toEqual(['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT']);
      expect(t.lrNumber).toMatch(/^LR\//);
      expect((await orderOf(order.id)).status).toBe('IN_PROGRESS');
      const lr = (await A().get(`/trips/${tripId}/lr`).expect(200)).body;
      expect(lr.vehicle).toMatchObject({ regNo: 'KA01AB1234', carrier: 'Test carrier' });
      expect(lr.driver.name).toBe('Ravi K');
      // An old update arriving late never moves the trip back.
      await event(ref, 'at_pickup').expect(200);
      expect((await trip(tripId)).status).toBe('IN_TRANSIT');

      await event(ref, 'delivered', { podUrl: 'https://carrier.test/pod/1.jpg' }).expect(200);
      t = await trip(tripId);
      expect(t.status).toBe('POD_SUBMITTED');
      expect(t.pod).toMatchObject({ receiverName: 'Reported by Test carrier', remarks: expect.stringContaining('https://carrier.test/pod/1.jpg') });
      expect((await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body[0]).toMatchObject({ status: 'DELIVERED', courierName: 'Ravi K', podUrl: 'https://carrier.test/pod/1.jpg' });

      await A().post(`/trips/${tripId}/pod/verify`, { approve: true }).expect(201);
      expect((await orderOf(order.id)).status).toBe('DELIVERED');
      const finance = await ctx.staff('FINANCE');
      const F = ctx.api(finance.token);
      const settlement = (await F.post(`/trips/${tripId}/settlement`).expect(201)).body;
      expect(settlement).toMatchObject({ hirePaise: RATE, supplierId: t.supplierId });
      expect(settlement.tdsReason).not.toBe('NO_PAN');
      expect(settlement.netPayablePaise).toBe(RATE - settlement.tdsPaise);
      await A().post(`/settlements/${settlement.id}/approve`).expect(201);
      await F.post(`/trips/${tripId}/invoice`).expect(201);
      const pnl = (await A().get(`/trips/${tripId}/pnl`).expect(200)).body;
      expect(JSON.stringify(pnl)).toContain(String(order.pricePaise - RATE));
    });

    it('catches up by asking the carrier when a callback is lost', async () => {
      const { ref, tripId } = await booked();
      MockCarrier.move(ref, 'at_pickup');
      await ctx.app.get(CarriersService).sync(new Date(Date.now() + 5 * 60_000));
      expect((await trip(tripId)).status).toBe('AT_PICKUP');
    });

    it('stops asking the carrier once the trip has moved past its part', async () => {
      const { booking, ref, tripId } = await booked();
      // Staff took the proof of delivery themselves; the booking is still live on our side.
      await ctx.prisma.trip.update({ where: { id: tripId }, data: { status: 'POD_SUBMITTED' } });
      const before = await ctx.prisma.carrierBooking.findUniqueOrThrow({ where: { id: booking.id } });
      MockCarrier.move(ref, 'cancelled');
      await ctx.app.get(CarriersService).sync(new Date(Date.now() + 10 * 60_000));
      const row = await ctx.prisma.carrierBooking.findUniqueOrThrow({ where: { id: booking.id } });
      expect(row).toMatchObject({ status: 'BOOKED', lastSyncAt: before.lastSyncAt });
    });

    it('releases a booking interrupted while being placed, and tells staff to check the carrier', async () => {
      const order = await openOrder();
      const account = await ctx.prisma.carrierAccount.findUniqueOrThrow({ where: { code: 'mock' } });
      await ctx.prisma.order.update({ where: { id: order.id }, data: { status: 'ASSIGNED' } });
      await ctx.prisma.carrierBooking.create({ data: { orderId: order.id, liveOrderId: order.id, carrierAccountId: account.id, source: 'MANUAL', createdAt: new Date(Date.now() - 10 * 60_000) } });
      await ctx.app.get(CarriersService).sync();
      expect((await orderOf(order.id)).status).toBe('OPEN');
      expect((await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body[0].status).toBe('FAILED');
      const alerts = (await A().get('/alerts?pageSize=200').expect(200)).body;
      expect((alerts.items ?? alerts).some((a: { type: string; subjectId: string }) => a.type === 'CARRIER_BOOKING_UNCERTAIN' && a.subjectId === order.id)).toBe(true);
    });
  });

  describe('cancelling', () => {
    beforeAll(() => configure().expect(200));

    it('cancels with the carrier first, reopens the order, and refuses once the courier has the goods', async () => {
      const { order, booking, ref, tripId } = await booked();
      expect((await A().post(`/trips/${tripId}/transition`, { to: 'CANCELLED', note: 'x' }).expect(409)).body.code).toBe('USE_CARRIER_CANCEL');
      const done = (await A().post(`/carrier-bookings/${booking.id}/cancel`, { reason: 'Customer called off' }).expect(200)).body;
      expect(done.status).toBe('CANCELLED');
      expect(MockCarrier.orders.get(ref)?.status).toBe('cancelled');
      expect((await trip(tripId)).status).toBe('CANCELLED');
      expect((await orderOf(order.id)).status).toBe('OPEN');
      // The order can go to a carrier again.
      await A().post(`/orders/${order.id}/carrier-bookings`, { carrier: 'mock' }).expect(201);

      const late = await booked();
      await event(late.ref, 'picked_up').expect(200);
      expect((await A().post(`/carrier-bookings/${late.booking.id}/cancel`, { reason: 'Too late' }).expect(409)).body.code).toBe('TOO_LATE');

      await configure({ refuseCancel: true }).expect(200);
      const stubborn = await booked();
      expect((await A().post(`/carrier-bookings/${stubborn.booking.id}/cancel`, { reason: 'Try' }).expect(409)).body.code).toBe('CARRIER_REFUSED');
      expect((await trip(stubborn.tripId)).status).toBe('ASSIGNED');
      await configure().expect(200);
    });

    it('lets an admin cancel here when the carrier will not, and tells staff the carrier still has it', async () => {
      const ops = await ctx.staff('OPS');
      for (const sw of ['refuseCancel', 'unreachable']) {
        await configure().expect(200);
        const b = await booked();
        await configure({ [sw]: true }).expect(200);
        expect((await A().post(`/carrier-bookings/${b.booking.id}/cancel`, { reason: 'Customer called off' }).expect(sw === 'refuseCancel' ? 409 : 502)).body.code)
          .toBe(sw === 'refuseCancel' ? 'CARRIER_REFUSED' : 'CARRIER_UNAVAILABLE');
        expect((await ctx.api(ops.token).post(`/carrier-bookings/${b.booking.id}/cancel`, { reason: 'Customer called off', force: true }).expect(403)).body.code).toBe('FORBIDDEN');
        expect((await trip(b.tripId)).status).toBe('ASSIGNED');
        const done = (await A().post(`/carrier-bookings/${b.booking.id}/cancel`, { reason: 'Customer called off', force: true }).expect(200)).body;
        expect(done.status).toBe('CANCELLED');
        expect((await trip(b.tripId)).status).toBe('CANCELLED');
        expect((await orderOf(b.order.id)).status).toBe('OPEN');
        expect(await alertsOf('CARRIER_NOT_TOLD', b.order.id)).toHaveLength(1);
      }
      // When the carrier agrees, force changes nothing and raises nothing.
      await configure().expect(200);
      const agreed = await booked();
      await A().post(`/carrier-bookings/${agreed.booking.id}/cancel`, { reason: 'Customer called off', force: true }).expect(200);
      expect(await alertsOf('CARRIER_NOT_TOLD', agreed.order.id)).toHaveLength(0);
    });

    it('reopens the order and alerts staff when the carrier cancels', async () => {
      const { order, ref, tripId } = await booked();
      await event(ref, 'cancelled').expect(200);
      expect((await trip(tripId)).status).toBe('CANCELLED');
      expect((await orderOf(order.id)).status).toBe('OPEN');
      const alerts = (await A().get('/alerts?pageSize=200').expect(200)).body;
      expect((alerts.items ?? alerts).some((a: { type: string; subjectId: string }) => a.type === 'CARRIER_CANCELLED' && a.subjectId === order.id)).toBe(true);
    });

    it('ends the booking but keeps the trip for staff when the carrier cancels after pickup', async () => {
      const { order, ref, tripId } = await booked();
      await event(ref, 'picked_up').expect(200);
      await event(ref, 'cancelled').expect(200);
      expect((await trip(tripId)).status).toBe('IN_TRANSIT');
      expect((await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body[0].status).toBe('CANCELLED');
      expect(await alertsOf('CARRIER_CANCELLED', order.id)).toHaveLength(1);
      // No longer polled: the carrier has nothing more to say about it.
      MockCarrier.move(ref, 'delivered');
      await ctx.app.get(CarriersService).sync(new Date(Date.now() + 10 * 60_000));
      expect((await trip(tripId)).status).toBe('IN_TRANSIT');
    });

    it('marks the booking delivered even when the trip is ahead of the carrier', async () => {
      const { order, ref, tripId } = await booked();
      await event(ref, 'delivered').expect(200);
      expect((await trip(tripId)).status).toBe('POD_SUBMITTED');
      await event(ref, 'delivered', { eventId: 'late-dup' }).expect(200);
      expect((await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body[0].status).toBe('DELIVERED');
    });
  });

  describe('dispatch policy', () => {
    const PEENYA = { lat: 13.0285, lng: 77.5197 };
    const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };
    let customerId: string;

    beforeAll(async () => {
      await configure().expect(200);
      await A().put('/settings/serviceTypes', { value: { cityOnDemand: true } }).expect(200);
      const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29' }).expect(201)).body;
      const square = { type: 'Polygon', coordinates: [[[77.4, 12.85], [77.75, 12.85], [77.75, 13.15], [77.4, 13.15], [77.4, 12.85]]] };
      await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', geometry: square }).expect(201);
      await A().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, validFrom: inDays(-1) }).expect(201);
      customerId = (await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZO' })).id;
    });

    const cityOrder = () => world.order(customerId, {
      serviceType: 'CITY_ON_DEMAND', pickupCity: 'Bengaluru', pickupState: '29', pickupLat: PEENYA.lat, pickupLng: PEENYA.lng,
      dropCity: 'Bengaluru', dropState: '29', dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, weightKg: 300, vehicleType: 'TATA_ACE',
      reportingAt: new Date(Date.now() + 10 * 60_000).toISOString(), distanceKm: 8, pricePaise: 2_000_00, declaredValueRupees: 5000,
    });

    it('books a carrier when no driver can be found, if the policy says so', async () => {
      await A().put('/settings/dispatch', { value: { autoCityOnDemand: true, carrierFallback: true, searchMinutes: 1 } }).expect(200);
      const order = await cityOrder();
      const engine = ctx.app.get(DispatchService);
      await engine.tick();
      expect((await A().get(`/orders/${order.id}/dispatch`).expect(200)).body.status).toBe('SEARCHING');
      await engine.tick(new Date(Date.now() + 2 * 60_000));
      await engine.settled();
      const d = (await A().get(`/orders/${order.id}/dispatch`).expect(200)).body;
      expect(d).toMatchObject({ status: 'FAILED', outcome: 'NO_DRIVER' });
      const bookings = (await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body;
      expect(bookings[0]).toMatchObject({ status: 'BOOKED', source: 'AUTO' });
      expect((await orderOf(order.id)).status).toBe('ASSIGNED');
    });

    it('sends orders straight to carriers when drivers are not searched, and refuses a policy that sends them nowhere', async () => {
      expect((await A().put('/settings/dispatch', { value: { driversFirst: false, carrierFallback: false } }).expect(422)).body.message).toContain('driversFirst');
      await A().put('/settings/dispatch', { value: { autoCityOnDemand: true, carrierFallback: true, driversFirst: false, carrierCode: 'mock' } }).expect(200);
      const order = await cityOrder();
      await ctx.app.get(DispatchService).tick();
      await ctx.app.get(DispatchService).settled();
      expect((await A().get(`/orders/${order.id}/dispatch`).expect(200)).body).toMatchObject({ status: 'FAILED', outcome: 'CARRIERS_ONLY' });
      expect((await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body[0]).toMatchObject({ status: 'BOOKED', source: 'AUTO' });

      // No carrier able to take it: staff are told.
      await configure({ refuseBooking: true }).expect(200);
      const stuck = await cityOrder();
      await ctx.app.get(DispatchService).tick();
      await ctx.app.get(DispatchService).settled();
      expect((await orderOf(stuck.id)).status).toBe('OPEN');
      const alerts = (await A().get('/alerts?pageSize=200').expect(200)).body;
      expect((alerts.items ?? alerts).some((a: { type: string; subjectId: string }) => a.type === 'NO_CARRIER' && a.subjectId === stuck.id)).toBe(true);
      await configure().expect(200);
      await A().put('/settings/dispatch', { value: { autoCityOnDemand: false, driversFirst: true, carrierFallback: false, carrierCode: '' } }).expect(200);
    });

    describe('automatic booking', () => {
      const svc = () => ctx.app.get(CarriersService);
      const quote = (carrier: string) => ({ carrier, name: carrier, available: true as const, costPaise: RATE, marginPaise: 1 });
      afterEach(() => jest.restoreAllMocks());

      it('stops at the first carrier that gives no clear answer, so two couriers are never sent', async () => {
        const order = await openOrder();
        jest.spyOn(svc(), 'quotes').mockResolvedValue([quote('mock'), quote('borzo')]);
        const book = jest.spyOn(svc(), 'book').mockRejectedValue(new DomainError('CARRIER_UNAVAILABLE', 'no answer', 502));
        expect(await svc().autoBook(order.id)).toBe(false);
        expect(book).toHaveBeenCalledTimes(1);
        expect(await alertsOf('NO_CARRIER', order.id)).toHaveLength(0);
      });

      it('tries the next carrier when one says no, and tells staff when none will', async () => {
        const order = await openOrder();
        jest.spyOn(svc(), 'quotes').mockResolvedValue([quote('mock'), quote('borzo')]);
        const book = jest.spyOn(svc(), 'book').mockRejectedValue(new DomainError('CARRIER_REFUSED', 'no', 422));
        expect(await svc().autoBook(order.id)).toBe(false);
        expect(book).toHaveBeenCalledTimes(2);
        expect(await alertsOf('NO_CARRIER', order.id)).toHaveLength(1);
      });

      it('books no carrier below the minimum margin', async () => {
        const order = await openOrder();
        await A().put('/settings/dispatch', { value: { carrierMinMarginPaise: order.pricePaise - RATE + 1 } }).expect(200);
        expect(await svc().autoBook(order.id)).toBe(false);
        expect(await ctx.prisma.carrierBooking.count({ where: { orderId: order.id } })).toBe(0);
        expect(await alertsOf('NO_CARRIER', order.id)).toHaveLength(1);
        await A().put('/settings/dispatch', { value: { carrierMinMarginPaise: order.pricePaise - RATE } }).expect(200);
        expect(await svc().autoBook(order.id)).toBe(true);
        await A().put('/settings/dispatch', { value: { carrierMinMarginPaise: 0 } }).expect(200);
      });
    });
  });
});
