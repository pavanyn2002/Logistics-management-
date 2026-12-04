import http from 'node:http';
import { AddressInfo } from 'node:net';
import { DispatchService } from '../src/modules/dispatch';
import { StreamService } from '../src/modules/stream';
import { Ctx, World, inDays, start } from './helpers';

type Msg = { event: string; data: Record<string, unknown> };
interface Stream {
  status: number;
  body: { code?: string } | null;
  msgs: Msg[];
  next: (event: string, pred?: (d: Record<string, unknown>) => boolean, ms?: number) => Promise<Record<string, unknown>>;
  close: () => void;
  /** Resolves when the server ends the stream. */
  ended: Promise<void>;
}

/** Live updates over Server-Sent Events (PRD DSP-5, BKG-4; TRD 16.4; task L8). */
describe('live updates', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let port: number;
  const opened: Stream[] = [];

  const A = () => ctx.api(admin.token);
  const PEENYA = { lat: 13.0285, lng: 77.5197 };
  const NEAR = { lat: 13.0375, lng: 77.5197 };
  const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** Fails unless the server ends the stream within the time. */
  const endsWithin = (s: Stream, ms = 3000) =>
    new Promise<boolean>((done) => {
      const timer = setTimeout(() => done(false), ms);
      void s.ended.then(() => {
        clearTimeout(timer);
        done(true);
      });
    });

  /** Opens an event stream and waits for its `ready` event (or returns the refusal). */
  function openSse(path: string): Promise<Stream> {
    return new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: `/api/v1${path}`, headers: { Accept: 'text/event-stream' } }, (res) => {
        res.setEncoding('utf8');
        if (res.statusCode !== 200) {
          let body = '';
          res.on('data', (c: string) => (body += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: body ? JSON.parse(body) : null, msgs: [], next: async () => ({}), close: () => undefined, ended: Promise.resolve() }));
          return;
        }
        const msgs: Msg[] = [];
        let buf = '';
        const ended = new Promise<void>((done) => res.on('end', () => done()));
        res.on('data', (chunk: string) => {
          buf += chunk;
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const event = /^event: (.*)$/m.exec(block)?.[1];
            const data = /^data: (.*)$/m.exec(block)?.[1];
            if (event && data) msgs.push({ event, data: JSON.parse(data) });
          }
        });
        const stream: Stream = {
          status: 200, body: null, msgs,
          next: async (event, pred = () => true, ms = 5000) => {
            const deadline = Date.now() + ms;
            for (;;) {
              const at = msgs.findIndex((m) => m.event === event && pred(m.data));
              if (at >= 0) return msgs.splice(at, 1)[0].data;
              if (Date.now() > deadline) throw new Error(`No "${event}" event; got ${JSON.stringify(msgs)}`);
              await sleep(50);
            }
          },
          close: () => req.destroy(),
          ended,
        };
        opened.push(stream);
        stream.next('ready').then(() => resolve(stream), reject);
      });
      req.on('error', reject);
    });
  }

  const ticket = async (token: string) => (await ctx.api(token).post('/stream/tickets').expect(200)).body.ticket as string;
  const signedIn = async (token: string, query = '') => openSse(`/stream?ticket=${await ticket(token)}${query}`);

  async function online(at: { lat: number; lng: number }) {
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
    const token = await ctx.tokenForParty(owner.id);
    await ctx.api(token).post('/presence/online', { vehicleId: vehicle.id, ...at }).expect(200);
    return { owner, vehicle, token, api: ctx.api(token) };
  }

  let blr: { id: string };

  beforeAll(async () => {
    StreamService.recheckMs = 200;
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await new Promise<void>((r) => ctx.app.getHttpServer().listen(0, '127.0.0.1', () => r()));
    port = (ctx.app.getHttpServer().address() as AddressInfo).port;
    await A().put('/settings/serviceTypes', { value: { cityOnDemand: true, cityScheduled: true } }).expect(200);
    blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29' }).expect(201)).body;
    const square = { type: 'Polygon', coordinates: [[[77.4, 12.85], [77.75, 12.85], [77.75, 13.15], [77.4, 13.15], [77.4, 12.85]]] };
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', geometry: square }).expect(201);
  });
  afterAll(async () => {
    opened.forEach((s) => s.close());
    await sleep(100);
    await ctx.close();
  });

  it('opens only with a one-time ticket, for roles that have live updates', async () => {
    expect((await openSse('/stream')).status).toBe(400);
    expect((await openSse('/stream?ticket=made-up')).body?.code).toBe('BAD_TICKET');
    const t = await ticket(admin.token);
    expect((await openSse(`/stream?ticket=${t}`)).status).toBe(200);
    expect((await openSse(`/stream?ticket=${t}`)).body?.code).toBe('BAD_TICKET');
    await ctx.api((await ctx.staff('FINANCE')).token).post('/stream/tickets').expect(403);
    await ctx.api().post('/stream/tickets').expect(401);
    // The role on record decides, not the one in a token issued before it changed.
    const demoted = await ctx.staff('OPS');
    await A().patch(`/users/${demoted.id}`, { role: 'FINANCE' }).expect(200);
    await ctx.api(demoted.token).post('/stream/tickets').expect(403);
  });

  it('sends staff driver positions, drivers going online and trip status changes, and filters positions by city', async () => {
    const staff = await signedIn(admin.token, `&cityId=${blr.id}`);
    const elsewhere = await signedIn(admin.token, '&cityId=00000000-0000-4000-8000-000000000000');
    const d = await online(PEENYA);
    expect(await staff.next('driver-online', (x) => x.driverId === d.owner.id)).toEqual({ driverId: d.owner.id, online: true });
    await d.api.post('/presence/ping', MALLESWARAM).expect(200);
    expect(await staff.next('driver-position', (x) => x.driverId === d.owner.id)).toMatchObject({ lat: MALLESWARAM.lat, lng: MALLESWARAM.lng, cityId: blr.id, vehicleType: 'TATA_ACE', tripId: null });
    expect(elsewhere.msgs.filter((m) => m.event === 'driver-position')).toEqual([]);

    // Status changes are read back from the database once committed.
    const w = await world.assigned();
    expect(await staff.next('trip', (x) => x.tripId === w.trip.id)).toEqual({ tripId: w.trip.id, orderId: w.order.id, status: 'ASSIGNED' });
    await ctx.api(await ctx.tokenForParty(w.owner.id)).post(`/trips/${w.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    expect(await staff.next('trip', (x) => x.tripId === w.trip.id)).toMatchObject({ status: 'AT_PICKUP' });
    await d.api.post('/presence/offline').expect(200);
    expect(await staff.next('driver-online', (x) => x.driverId === d.owner.id)).toEqual({ driverId: d.owner.id, online: false });
  });

  it('tells a driver about their own offers and trips, and nobody else', async () => {
    await A().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, validFrom: inDays(-1) }).expect(201);
    await A().put('/settings/dispatch', { value: { autoCityOnDemand: true, radiusStepsM: [2000] } }).expect(200);
    const a = await online(NEAR);
    const b = await online(MALLESWARAM);
    const streamA = await signedIn(a.token);
    const streamB = await signedIn(b.token);
    const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZO' });
    await world.order(customer.id, {
      serviceType: 'CITY_ON_DEMAND', pickupCity: 'Bengaluru', pickupState: '29', pickupLat: PEENYA.lat, pickupLng: PEENYA.lng,
      dropCity: 'Bengaluru', dropState: '29', dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, weightKg: 300, vehicleType: 'TATA_ACE',
      reportingAt: new Date(Date.now() + 10 * 60_000).toISOString(), distanceKm: 8, pricePaise: 1_000_00,
    });
    await ctx.app.get(DispatchService).tick();
    const offer = await streamA.next('offer');
    expect(offer).toEqual({ offerId: expect.any(String), status: 'OFFERED' });
    await a.api.post(`/dispatch/offers/${offer.offerId}/accept`).expect(200);
    expect(await streamA.next('offer')).toEqual({ offerId: offer.offerId, status: 'ACCEPTED' });
    const trip = await streamA.next('trip');
    expect(Object.keys(trip).sort()).toEqual(['status', 'tripId']);
    expect(trip.status).toBe('ASSIGNED');
    await sleep(1500);
    // An owner-driver is the trip's driver and its supplier, and still hears of each change once.
    expect(streamA.msgs.filter((m) => m.event === 'trip')).toEqual([]);
    expect(streamB.msgs.filter((m) => m.event === 'offer' || m.event === 'trip')).toEqual([]);
    await A().put('/settings/dispatch', { value: { autoCityOnDemand: false } }).expect(200);
    for (const d of [a, b]) await d.api.post('/presence/offline').expect(200);
  });

  it("follows a customer's own orders and their vehicle, without internal ids", async () => {
    const w = await world.assigned({ order: { reportingAt: new Date(Date.now() + 20 * 60_000).toISOString() } });
    await A().post(`/parties/${w.customer.id}/booking-users`, { phone: '9876501234', name: 'Site Manager' }).expect(201);
    const customer = await signedIn(await ctx.tokenForParty(w.customer.id));
    const other = await world.customer({ stateCode: '29', gstin: '29AABCU9603R1ZM' });
    await A().post(`/parties/${other.id}/booking-users`, { phone: '9876501235', name: 'Other Manager' }).expect(201);
    const otherStream = await signedIn(await ctx.tokenForParty(other.id));
    const driverToken = await ctx.tokenForParty(w.owner.id);
    await ctx.api(driverToken).post('/presence/online', { vehicleId: w.vehicle.id, ...PEENYA }).expect(200);
    await ctx.api(driverToken).post(`/trips/${w.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    expect(await customer.next('trip', (x) => x.status === 'AT_PICKUP')).toEqual({ orderId: w.order.id, status: 'AT_PICKUP' });
    await ctx.api(driverToken).post('/presence/ping', MALLESWARAM).expect(200);
    expect(await customer.next('position')).toEqual({ orderId: w.order.id, lat: MALLESWARAM.lat, lng: MALLESWARAM.lng, at: expect.any(String) });
    await sleep(1500);
    expect(otherStream.msgs).toEqual([]);
    await ctx.api(driverToken).post('/presence/offline').expect(200);
  });

  it("streams a tracking link's status and position, and nothing more", async () => {
    const w = await world.assigned({ order: { reportingAt: new Date(Date.now() + 20 * 60_000).toISOString() } });
    expect((await openSse('/stream/track/not-a-real-link-at-all')).status).toBe(404);
    expect((await openSse('/stream/track/bad!')).status).toBe(404);
    const link = await openSse(`/stream/track/${w.trip.trackingToken}`);
    const driverToken = await ctx.tokenForParty(w.owner.id);
    await ctx.api(driverToken).post('/presence/online', { vehicleId: w.vehicle.id, ...PEENYA }).expect(200);
    await ctx.api(driverToken).post(`/trips/${w.trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    expect(await link.next('trip', (x) => x.status === 'AT_PICKUP')).toEqual({ status: 'AT_PICKUP' });
    await ctx.api(driverToken).post('/presence/ping', NEAR).expect(200);
    expect(await link.next('position')).toEqual({ lat: NEAR.lat, lng: NEAR.lng, at: expect.any(String) });
    await ctx.api(driverToken).post('/presence/offline').expect(200);
  });

  it('ends a stream when its login, account or link stops being allowed', async () => {
    const ops = await ctx.staff('OPS');
    const staff = await signedIn(ops.token);
    await A().patch(`/users/${ops.id}`, { active: false }).expect(200);
    expect(await endsWithin(staff)).toBe(true);

    const d = await online(PEENYA);
    const driver = await signedIn(d.token);
    await A().post(`/parties/${d.owner.id}/deactivations`, { ground: 'HARM_TO_PEOPLE', reasons: 'Assaulted a loader at the pickup on 3 Dec; seen on the site camera.' }).expect(201);
    expect(await endsWithin(driver)).toBe(true);

    const w = await world.assigned({ order: { reportingAt: new Date(Date.now() + 20 * 60_000).toISOString() } });
    const login = (await A().post(`/parties/${w.customer.id}/booking-users`, { phone: '9876501236', name: 'Gone Soon' }).expect(201)).body;
    const customer = await signedIn(await ctx.tokenForParty(w.customer.id));
    const link = await openSse(`/stream/track/${w.trip.trackingToken}`);
    const untouched = await signedIn(admin.token);
    await A().post(`/parties/${w.customer.id}/booking-users/${login.id}/remove`).expect(200);
    expect(await endsWithin(customer)).toBe(true);
    await A().post(`/trips/${w.trip.id}/transition`, { to: 'CANCELLED', note: 'Customer called off' }).expect(201);
    expect(await endsWithin(link)).toBe(true);
    expect(await endsWithin(untouched, 600)).toBe(false);
  });

  it('limits live connections per login', async () => {
    const ops = await ctx.staff('OPS');
    const streams = [];
    for (let i = 0; i < 5; i++) streams.push(await signedIn(ops.token));
    expect((await signedIn(ops.token)).body?.code).toBe('TOO_MANY_STREAMS');
    streams[0].close();
    await sleep(200);
    expect((await signedIn(ops.token)).status).toBe(200);
  });
});
