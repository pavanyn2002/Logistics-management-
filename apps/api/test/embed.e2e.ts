import request from 'supertest';
import { localDate, localInstant, weekdayOf } from '../src/domain/slots';
import { Ctx, World, phone, start, uniq } from './helpers';

/** The checkout slot picker a store embeds (PRD STF-3; task L34): its key, its sites, slots and holds from a shopper's page. */
describe('embedded checkout slot picker', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let south: { id: string };

  const SHOP = 'https://shop.example.in';
  const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
    type: 'Polygon',
    coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
  });
  const day = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const at = (date: string, hhmm: string) => localInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))).toISOString();
  const A = () => ctx.api(admin.token);

  /** A merchant with a hub, a slot two days out with `capacity` places, and an API client with a secret key. */
  async function store(capacity = 2) {
    const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZM' });
    await A().post('/lane-rates', { customerId: customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'THREE_WHEELER', basis: 'PER_TRIP', ratePaise: 300_00, validFrom: new Date(Date.now() - 10 * 86_400_000).toISOString() }).expect(201);
    const hub = (await A().post('/hubs', {
      ownerId: customer.id, code: `H${uniq()}`, name: 'Jayanagar store', addressLine: '9th Main, Jayanagar', pincode: '560011', lat: 12.93, lng: 77.58,
      openingHours: {}, contactPhone: phone(), zoneIds: [south.id],
    }).expect(201)).body as { id: string; code: string };
    await A().post(`/hubs/${hub.id}/slot-templates`, { weekday: weekdayOf(day(2)), from: '10:00', to: '12:00', capacity, cutoffMinutes: 60, validFrom: at(day(-1), '00:00') }).expect(201);
    const client = (await A().post('/api-clients', { name: `Store ${uniq()}`, customerId: customer.id }).expect(201)).body as { id: string };
    const setup = await ctx.staff('ADMIN');
    const secret = (await ctx.api(setup.token).post(`/api-clients/${client.id}/keys`, { label: 'server' }).expect(201)).body.key as string;
    return { customer, hub, client, secret };
  }

  /** Issues the picker key and lists the shop's site. */
  async function picker(clientId: string, origins = [SHOP]) {
    await A().patch(`/api-clients/${clientId}/embed`, { origins }).expect(200);
    return (await A().post(`/api-clients/${clientId}/embed/key`).expect(200)).body.embedKey as string;
  }

  /** Calls as the shopper's browser on a site makes them. */
  const page = (origin: string | null) => {
    const withOrigin = <T extends { set(k: string, v: string): T }>(r: T) => (origin ? r.set('Origin', origin) : r);
    return {
      get: (p: string, q: object) => withOrigin(ctx.api().get(p).query(q)),
      post: (p: string, b: object) => withOrigin(ctx.api().post(p).send(b)),
      del: (p: string, q: object) => withOrigin(ctx.api().del(p).query(q)),
    };
  };

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityScheduled: true } }).expect(200);
    await A().put('/settings/channels', { value: { apiEnabled: true } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    south = (await A().post(`/cities/${blr.id}/zones`, { name: 'South', geometry: box(77.5, 12.85, 77.7, 12.99), pincodes: ['560011', '560076'] }).expect(201)).body;
  });
  afterAll(() => ctx.close());

  it('lets admins issue and replace the picker key and list the sites allowed to use it, and nobody else', async () => {
    const { client } = await store();
    expect((await A().get(`/api-clients/${client.id}/embed`).expect(200)).body).toEqual({ id: client.id, embedKey: null, embedOrigins: [] });
    const saved = (await A().patch(`/api-clients/${client.id}/embed`, { origins: [' https://Shop.Example.in/ ', SHOP, 'http://localhost:5173'] }).expect(200)).body;
    expect(saved.embedOrigins).toEqual([SHOP, 'http://localhost:5173']);
    expect((await A().patch(`/api-clients/${client.id}/embed`, { origins: ['https://shop.example.in/checkout'] }).expect(400)).body.code).toBe('BAD_ORIGIN');
    expect((await A().patch(`/api-clients/${client.id}/embed`, { origins: ['http://shop.example.in'] }).expect(400)).body.code).toBe('BAD_ORIGIN');
    await A().patch(`/api-clients/${client.id}/embed`, { origins: Array.from({ length: 11 }, (_, i) => `https://s${i}.example.in`) }).expect(400);

    const first = (await A().post(`/api-clients/${client.id}/embed/key`).expect(200)).body.embedKey;
    expect(first).toMatch(/^pk_[A-Za-z0-9_-]{24}$/);
    const second = (await A().post(`/api-clients/${client.id}/embed/key`).expect(200)).body.embedKey;
    expect(second).not.toBe(first);
    // The old key stops working at once.
    expect((await page(SHOP).get('/embed/slots', { key: first, pincode: '560076' }).expect(404)).body.code).toBe('NOT_FOUND');

    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).get(`/api-clients/${client.id}/embed`).expect(403);
    await ctx.api(ops.token).post(`/api-clients/${client.id}/embed/key`).expect(403);
    await A().get('/api-clients/00000000-0000-4000-8000-000000000000/embed').expect(404);
  });

  it('shows a shopper on the store site the slots for their PIN code, holds the one chosen, and the store orders on the hold', async () => {
    const { hub, client, secret } = await store();
    const key = await picker(client.id);
    const shop = page(SHOP);
    const listed = (await shop.get('/embed/slots', { key, pincode: '560076' }).expect(200));
    expect(listed.headers['access-control-allow-origin']).toBe(SHOP);
    // The shopper sees the hub's code and name, never its address or how full the slot is.
    expect(listed.body.hub).toEqual({ code: hub.code, name: 'Jayanagar store' });
    const slot = listed.body.slots.find((s: { date: string }) => s.date === day(2));
    expect(slot).toMatchObject({ from: '10:00', to: '12:00' });
    expect(Object.keys(slot).sort()).toEqual(['cutoffAt', 'date', 'endsAt', 'feePaise', 'from', 'slotId', 'startsAt', 'to']);

    const first = (await shop.post('/embed/holds', { key, slotId: slot.slotId }).expect(201)).body;
    expect(first).toMatchObject({ slotId: slot.slotId, holdId: expect.any(String) });
    // Changing their mind: the next slot held, the first let go (twice is the same).
    await shop.del(`/embed/holds/${first.holdId}`, { key }).expect(200);
    await shop.del(`/embed/holds/${first.holdId}`, { key }).expect(200);
    const held = (await shop.post('/embed/holds', { key, slotId: slot.slotId }).expect(201)).body;

    // The store's server places the order with its secret key, naming the hold the page took.
    const order = await ctx.api().post('/platform/orders').set('X-Api-Key', secret).send({
      externalRef: `web-${uniq()}`, hubCode: hub.code, slotId: slot.slotId, slotHoldId: held.holdId, serviceType: 'CITY_SCHEDULED',
      dropName: 'Asha', dropAddress: '2nd Stage, BTM', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076', dropLat: 12.91, dropLng: 77.61,
      material: 'Groceries', weightKg: 20, vehicleType: 'THREE_WHEELER', reportingAt: at(day(2), '08:00'),
    }).expect(201);
    expect(order.body.slot).toMatchObject({ slotId: slot.slotId });
    expect(await ctx.prisma.slotBooking.findUniqueOrThrow({ where: { id: held.holdId } })).toMatchObject({ status: 'CONFIRMED', apiClientId: client.id });
    // Once the order has it, the page cannot let it go.
    await shop.del(`/embed/holds/${held.holdId}`, { key }).expect(404);
  });

  it('takes the order body the store connectors send (apps/connectors `units.test` pins the same body)', async () => {
    const { hub, client, secret } = await store();
    const key = await picker(client.id);
    const slot = (await page(SHOP).get('/embed/slots', { key, pincode: '560076' }).expect(200)).body.slots.find((s: { date: string }) => s.date === day(2));
    const held = (await page(SHOP).post('/embed/holds', { key, slotId: slot.slotId }).expect(201)).body;
    const body = {
      externalRef: `shopify-${uniq()}1001`, hubCode: hub.code, serviceType: 'CITY_SCHEDULED', dropName: 'Asha Rao', dropAddress: '12, 4th Cross, BTM 2nd Stage',
      dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076', consigneePhone: '9845012345', dropLat: 12.91, dropLng: 77.61,
      material: 'Retail goods', weightKg: 2, packages: 3, vehicleType: 'THREE_WHEELER', reportingAt: at(day(2), '08:00'),
      notes: 'Store order #1001', declaredValueRupees: 1499, slotId: slot.slotId, slotHoldId: held.holdId,
    };
    const first = await ctx.api().post('/platform/orders').set('X-Api-Key', secret).send(body).expect(201);
    // A webhook sent again by the store gives the same request: the same order comes back.
    const again = await ctx.api().post('/platform/orders').set('X-Api-Key', secret).send(body);
    expect(again.status).toBeLessThan(300);
    expect(again.body.orderNo).toBe(first.body.orderNo);
  });

  it('refuses another site, a request without a site, an unknown key, a switched-off store and a closed channel', async () => {
    const { client } = await store();
    const key = await picker(client.id);
    const q = { key, pincode: '560076' };
    expect((await page('https://evil.example').get('/embed/slots', q).expect(403)).body.code).toBe('ORIGIN_NOT_ALLOWED');
    expect((await page(null).get('/embed/slots', q).expect(403)).body.code).toBe('ORIGIN_NOT_ALLOWED');
    await page(SHOP).get('/embed/slots', { ...q, key: 'pk_AAAAAAAAAAAAAAAAAAAAAAAA' }).expect(404);
    await page(SHOP).get('/embed/slots', { ...q, key: 'sk_live_secret' }).expect(400);
    await page('https://evil.example').post('/embed/holds', { key, slotId: `00000000-0000-4000-8000-000000000000@${day(2)}` }).expect(403);

    await A().patch(`/api-clients/${client.id}`, { active: false }).expect(200);
    await page(SHOP).get('/embed/slots', q).expect(404);
    await A().patch(`/api-clients/${client.id}`, { active: true }).expect(200);

    await A().put('/settings/channels', { value: { apiEnabled: false } }).expect(200);
    try {
      expect((await page(SHOP).get('/embed/slots', q).expect(403)).body.code).toBe('CHANNEL_CLOSED');
    } finally {
      await A().put('/settings/channels', { value: { apiEnabled: true } }).expect(200);
    }
  });

  it('keeps holds within the slot, and one store cannot let go another store\'s hold', async () => {
    const one = await store(1);
    const other = await store(1);
    const key = await picker(one.client.id);
    const otherKey = await picker(other.client.id);
    const slot = (await page(SHOP).get('/embed/slots', { key, pincode: '560076' }).expect(200)).body.slots.find((s: { date: string }) => s.date === day(2));
    const [a, b] = await Promise.all([
      page(SHOP).post('/embed/holds', { key, slotId: slot.slotId }),
      page(SHOP).post('/embed/holds', { key, slotId: slot.slotId }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const won = a.status === 201 ? a.body : b.body;
    expect((a.status === 409 ? a.body : b.body).code).toBe('SLOT_FULL');
    await page(SHOP).del(`/embed/holds/${won.holdId}`, { key: otherKey }).expect(404);
    // Another store's slot is not this key's to hold.
    expect((await page(SHOP).post('/embed/holds', { key: otherKey, slotId: slot.slotId }).expect(422)).body.code).toBe('SLOT_NOT_FOUND');
  });

  it('lets the public picker hold at most half of a slot, so the store\'s own server can still book the rest', async () => {
    const shop = await store(3);
    const key = await picker(shop.client.id);
    const slot = (await page(SHOP).get('/embed/slots', { key, pincode: '560076' }).expect(200)).body.slots.find((s: { date: string }) => s.date === day(2));
    await page(SHOP).post('/embed/holds', { key, slotId: slot.slotId }).expect(201);
    await page(SHOP).post('/embed/holds', { key, slotId: slot.slotId }).expect(201);
    const third = await page(SHOP).post('/embed/holds', { key, slotId: slot.slotId }).expect(409);
    expect(third.body).toMatchObject({ code: 'SLOT_FULL', message: expect.stringMatching(/held at checkout/) });
    // The store's server, with its secret key, still holds the last place.
    await ctx.api().post('/platform/slots/holds').set('X-Api-Key', shop.secret).send({ slotId: slot.slotId }).expect(201);
  });

  it('answers the browser\'s preflight for the picker only, and serves the script to any site', async () => {
    const pre = await request(ctx.app.getHttpServer()).options('/api/v1/embed/holds').set('Origin', SHOP).set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'content-type');
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe(SHOP);
    const staff = await request(ctx.app.getHttpServer()).options('/api/v1/orders').set('Origin', SHOP).set('Access-Control-Request-Method', 'POST');
    expect(staff.headers['access-control-allow-origin']).toBeUndefined();

    const js = await ctx.api().get('/embed/slot-picker.js').expect(200);
    expect(js.headers['content-type']).toMatch(/^text\/javascript/);
    expect(js.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(js.text).toContain('window.LmsSlotPicker');
  });
});
