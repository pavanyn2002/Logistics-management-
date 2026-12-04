import request from 'supertest';
import { PorterCarrier } from '../src/carriers/porter';
import { CARRIER_ADAPTERS, CarriersService } from '../src/modules/carriers';
import { Ctx, World, phone, start } from './helpers';

type Call = { url: string; method: string; body: Record<string, unknown> | null };
type Reply = { status: number; body: unknown };

/** Porter through the platform, against a pretend Porter server (PRD CAR-2; task L18). */
describe('Porter', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const A = () => ctx.api(admin.token);
  const SECRET = 'porter-callback-secret';
  const FARE = 72_50;

  // The adapter the app uses, pointed at a server the test answers for. Unprepared calls are answered as Porter would
  // answer a quote, an order and a cancel.
  const porter = CARRIER_ADAPTERS.find((a) => a.code === 'porter') as PorterCarrier;
  const calls: Call[] = [];
  const queued: Reply[] = [];
  let orders = 0;
  const answer = (url: string): Reply => {
    if (url.endsWith('/v1/get_quote')) return { status: 200, body: { vehicles: [{ type: '2 Wheeler', fare: { currency: 'INR', minor_amount: FARE } }] } };
    if (url.endsWith('/v1/orders/create')) return { status: 201, body: { order_id: `CRN${++orders}`, status: 'open', tracking_url: `https://porter.in/track/CRN${orders}` } };
    if (url.endsWith('/cancel')) return { status: 200, body: { code: 200, message: 'order got cancelled successfully!!' } };
    return { status: 404, body: { message: 'Not found' } };
  };
  (porter as unknown as { http: unknown }).http = async (url: string, init: { method: string; body?: string }) => {
    calls.push({ url, method: init.method, body: init.body ? (JSON.parse(init.body) as Record<string, unknown>) : null });
    const r = queued.shift() ?? answer(url);
    return { status: r.status, text: async () => JSON.stringify(r.body) };
  };

  const configure = (config: Record<string, unknown> = {}, enabled = true) =>
    A().put('/carriers/porter', { enabled, pan: 'AABCP1234Q', config: { apiKey: 'porter-test-key-1', ...config }, webhookSecret: SECRET });
  const callback = (body: object, auth: string | null = `Bearer ${SECRET}`) => {
    const r = request(ctx.app.getHttpServer()).post('/api/v1/carriers/porter/webhook').set('Content-Type', 'application/json');
    return (auth ? r.set('Authorization', auth) : r).send(JSON.stringify(body));
  };
  /** A small parcel across Bengaluru, due now, with map points at both ends. */
  async function parcel(over: object = {}) {
    const customer = await world.customer({ phone: phone(), stateCode: '29', gstin: '29AAACC1206D1ZJ' });
    return world.order(customer.id, {
      serviceType: 'CITY_ON_DEMAND',
      pickupAddress: 'Peenya Phase 2', pickupCity: 'Bengaluru', pickupState: '29', pickupPincode: '560058', pickupLat: 13.03, pickupLng: 77.52,
      dropAddress: 'Malleswaram 8th Cross', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560003', dropLat: 13.0, dropLng: 77.57,
      vehicleType: 'TWO_WHEELER', weightKg: 5, material: 'Documents', declaredValueRupees: 5_000, distanceKm: 8, pricePaise: 150_00,
      reportingAt: new Date(Date.now() + 10 * 60_000).toISOString(), ...over,
    });
  }
  const trip = async (id: string) => (await A().get(`/trips/${id}`).expect(200)).body;

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityOnDemand: true } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 13.0, centreLng: 77.55 }).expect(201)).body;
    const square = { type: 'Polygon', coordinates: [[[77.4, 12.85], [77.75, 12.85], [77.75, 13.15], [77.4, 13.15], [77.4, 12.85]]] };
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', geometry: square }).expect(201);
  });
  afterAll(() => ctx.close());
  beforeEach(() => {
    calls.length = 0;
    queued.length = 0;
  });

  it('is set up like any carrier: its key masked, its settings checked, its PAN needed to switch it on', async () => {
    expect((await A().put('/carriers/porter', { enabled: false, config: { apiKey: 'porter-test-key-1', vehicleTypes: { TWO_WHEELER: 2 } } }).expect(400)).body.code).toBe('BAD_CARRIER_CONFIG');
    expect((await A().put('/carriers/porter', { enabled: true, config: { apiKey: 'porter-test-key-1' } }).expect(400)).body.code).toBe('PAN_REQUIRED');
    const acc = (await configure().expect(200)).body;
    expect(acc).toMatchObject({ code: 'porter', name: 'Porter', enabled: true, hasWebhookSecret: true, config: { environment: 'test', vehicleTypes: { TWO_WHEELER: '2 Wheeler' }, maxKg: 20 } });
    expect(acc.config.apiKey).not.toContain('porter-test');
    const list = (await A().get('/carriers').expect(200)).body;
    expect(list.map((c: { code: string }) => c.code)).toContain('porter');
  });

  it('quotes a two-wheeler parcel from Porter, and says why it cannot take a truck load', async () => {
    await configure().expect(200);
    const order = await parcel();
    const quotes = (await A().get(`/orders/${order.id}/carrier-quotes`).expect(200)).body;
    expect(quotes).toEqual([{ carrier: 'porter', name: 'Porter', available: true, costPaise: FARE, marginPaise: 150_00 - FARE }]);
    expect(calls[0].body).toMatchObject({ pickup_details: { lat: 13.03, lng: 77.52 }, drop_details: { lat: 13.0, lng: 77.57 } });

    const truck = await parcel({ vehicleType: 'TATA_ACE', weightKg: 500 });
    const no = (await A().get(`/orders/${truck.id}/carrier-quotes`).expect(200)).body;
    expect(no).toEqual([expect.objectContaining({ carrier: 'porter', available: false, reason: expect.stringContaining('two-wheelers only') })]);
    const later = await parcel({ reportingAt: new Date(Date.now() + 3 * 3_600_000).toISOString() });
    expect((await A().get(`/orders/${later.id}/carrier-quotes`).expect(200)).body[0].reason).toContain('collects now only');
    expect((await A().post(`/orders/${later.id}/carrier-bookings`, { carrier: 'porter' }).expect(422)).body.code).toBe('CARRIER_CANNOT_SERVE');
  });

  it('books with Porter, walks the trip on its callbacks to delivered, and checks the secret', async () => {
    await configure().expect(200);
    const order = await parcel();
    const booking = (await A().post(`/orders/${order.id}/carrier-bookings`, { carrier: 'porter' }).expect(201)).body;
    expect(booking).toMatchObject({ status: 'BOOKED', costPaise: FARE, externalRef: expect.stringMatching(/^CRN\d+$/), trackingUrl: expect.stringContaining('https://porter.in/track/') });
    const created = calls.find((c) => c.url.endsWith('/v1/orders/create'))!;
    expect(created.body).toMatchObject({
      request_id: expect.stringMatching(new RegExp(`^${order.orderNo.replace(/[^A-Za-z0-9]+/g, '-')}-`)),
      pickup_details: { address: { street_address1: 'Peenya Phase 2', city: 'Bengaluru', state: 'Karnataka', pincode: '560058', lat: 13.03, lng: 77.52 } },
      drop_details: { address: { street_address1: 'Malleswaram 8th Cross', city: 'Bengaluru', state: 'Karnataka', pincode: '560003' } },
    });
    const ref = booking.externalRef as string;
    const tripId = booking.trip.id as string;
    expect((await trip(tripId)).hirePricePaise).toBe(FARE);

    await callback({ order_id: ref, event: 'order_accepted', event_ts: 1 }, 'Bearer wrong').expect(401);
    await callback({ order_id: ref, event: 'order_accepted', event_ts: 1 }, null).expect(401);
    expect((await callback({ order_id: ref, event: 'order_accepted', event_ts: 1, partner_info: { name: 'Ravi K', vehicle_number: 'KA01AB1234' } }).expect(200)).body).toEqual({ received: 1, applied: 1 });
    expect((await callback({ order_id: ref, event: 'order_accepted', event_ts: 1 }).expect(200)).body).toEqual({ received: 1, applied: 0 });
    await callback({ order_id: ref, event: 'order_start_trip', event_ts: 2 }).expect(200);
    expect((await trip(tripId)).status).toBe('IN_TRANSIT');
    await callback({ order_id: ref, event: 'order_end_job', event_ts: 3 }).expect(200);
    expect((await trip(tripId)).status).toBe('POD_SUBMITTED');
    expect((await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body[0]).toMatchObject({ status: 'DELIVERED', courierName: 'Ravi K' });
  });

  it('asks staff to check Porter when booking broke in a way nobody foresaw, as it may hold the order', async () => {
    await configure().expect(200);
    const order = await parcel();
    const spy = jest.spyOn(porter, 'book').mockRejectedValueOnce(new TypeError("Cannot read properties of undefined (reading 'order_id')"));
    try {
      await A().post(`/orders/${order.id}/carrier-bookings`, { carrier: 'porter' }).expect(500);
    } finally {
      spy.mockRestore();
    }
    expect((await A().get(`/orders/${order.id}`).expect(200)).body.status).toBe('OPEN');
    const alert = await ctx.prisma.alert.findFirst({ where: { type: 'CARRIER_BOOKING_UNCERTAIN', subjectId: order.id } });
    expect(alert?.message).toContain(order.orderNo);
  });

  it('catches up by asking Porter, cancels with Porter, and leaves the order open when Porter says no', async () => {
    await configure().expect(200);
    const order = await parcel();
    const booking = (await A().post(`/orders/${order.id}/carrier-bookings`, { carrier: 'porter' }).expect(201)).body;
    queued.push({ status: 200, body: { order_id: booking.externalRef, status: 'accepted', partner_info: { name: 'Asha', vehicle_number: 'KA05XY9876' } } });
    await ctx.app.get(CarriersService).sync(new Date(Date.now() + 5 * 60_000));
    expect(calls.some((c) => c.method === 'GET' && c.url.endsWith(`/v1/orders/${booking.externalRef}`))).toBe(true);
    expect((await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body[0]).toMatchObject({ courierName: 'Asha', carrierState: 'COURIER_ASSIGNED', rawStatus: 'accepted' });

    // Asha drops it, Porter looks again, and Bala takes it: the second acceptance is a new update, not a repeat.
    queued.push({ status: 200, body: { order_id: booking.externalRef, status: 'reopened' } });
    await ctx.app.get(CarriersService).sync(new Date(Date.now() + 10 * 60_000));
    expect((await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body[0]).toMatchObject({ carrierState: 'SEARCHING' });
    queued.push({ status: 200, body: { order_id: booking.externalRef, status: 'accepted', partner_info: { name: 'Bala', vehicle_number: 'KA03CD5555' } } });
    await ctx.app.get(CarriersService).sync(new Date(Date.now() + 15 * 60_000));
    expect((await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body[0]).toMatchObject({ courierName: 'Bala', courierVehicle: 'KA03CD5555', carrierState: 'COURIER_ASSIGNED' });

    // Porter answering 200 with its own "no" in the body is a refusal: the booking stands.
    queued.push({ status: 200, body: { code: 400, message: 'Order cannot be cancelled now' } });
    expect((await A().post(`/carrier-bookings/${booking.id}/cancel`, { reason: 'Customer called off' }).expect(409)).body).toMatchObject({ code: 'CARRIER_REFUSED', message: expect.stringContaining('cannot be cancelled') });
    expect((await A().get(`/orders/${order.id}/carrier-bookings`).expect(200)).body[0]).toMatchObject({ status: 'BOOKED' });

    await A().post(`/carrier-bookings/${booking.id}/cancel`, { reason: 'Customer called off' }).expect(200);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith(`/v1/orders/${booking.externalRef}/cancel`))).toBe(true);
    expect((await A().get(`/orders/${order.id}`).expect(200)).body.status).toBe('OPEN');

    queued.push(answer('/v1/get_quote'), { status: 400, body: { message: 'Insufficient wallet balance' } });
    expect((await A().post(`/orders/${order.id}/carrier-bookings`, { carrier: 'porter' }).expect(422)).body.code).toBe('CARRIER_REFUSED');
    expect((await A().get(`/orders/${order.id}`).expect(200)).body.status).toBe('OPEN');
  });
});
