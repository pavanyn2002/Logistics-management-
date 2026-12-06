import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { decryptField } from '../src/common/crypto';
import { MAX_ATTEMPTS, verifyWebhook } from '../src/domain/webhooks';
import { WebhooksService, postJson } from '../src/modules/webhooks';
import { Ctx, World, inDays, phone, start } from './helpers';

interface Received { headers: http.IncomingHttpHeaders; body: string; json: { type: string; timestamp: string; data: Record<string, any> } }

/** Signed status webhooks to platforms (PRD CHN-4, STF-2; task L33): endpoints, the outbox, delivery, retries, the log. */
describe('status webhooks', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let server: http.Server;
  let base: string;
  const received: Received[] = [];
  /** Statuses the receiver answers with, in turn; 200 once they run out. */
  const answers: number[] = [];

  const A = () => ctx.api(admin.token);
  const W = () => ctx.app.get(WebhooksService);
  const later = (sec: number) => new Date(Date.now() + sec * 1000);

  const orderBody = (externalRef: string, over: object = {}) => ({
    externalRef,
    pickupName: 'Supplier yard', pickupAddress: 'Peenya 2nd Stage', pickupCity: 'Bengaluru', pickupState: '29',
    dropName: 'Site office', dropAddress: 'Whitefield', dropCity: 'Bengaluru', dropState: '29', consigneePhone: phone(),
    material: 'Cement bags', weightKg: 900, vehicleType: 'TRUCK_22FT', reportingAt: inDays(1), distanceKm: 30, serviceType: 'INTERCITY_FTL',
    ...over,
  });

  async function platform() {
    const customer = await world.customer();
    await A().post('/lane-rates', { customerId: customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'TRUCK_22FT', basis: 'PER_TRIP', ratePaise: 2_500_00, validFrom: inDays(-10) }).expect(201);
    const client = (await A().post('/api-clients', { name: 'Storefront', customerId: customer.id }).expect(201)).body as { id: string };
    const setup = await ctx.staff('ADMIN');
    const key = (await ctx.api(setup.token).post(`/api-clients/${client.id}/keys`, { label: 'live' }).expect(201)).body.key as string;
    const call = {
      post: (p: string, b: object = {}) => ctx.api().post(p, b).set('X-Api-Key', key),
      patch: (p: string, b: object = {}) => ctx.api().patch(p, b).set('X-Api-Key', key),
      get: (p: string) => ctx.api().get(p).set('X-Api-Key', key),
    };
    return { customer, client, call };
  }

  const endpoint = async (clientId: string, body: object = {}) =>
    (await A().post(`/api-clients/${clientId}/webhooks`, { url: `${base}/hooks`, ...body }).expect(201)).body as { id: string; secret: string; events: string[] };

  const take = () => received.splice(0, received.length);

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/channels', { value: { apiEnabled: true } }).expect(200);
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push({ headers: req.headers, body, json: JSON.parse(body) });
        res.statusCode = answers.shift() ?? 200;
        res.end(res.statusCode === 200 ? 'ok' : 'broken');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await ctx.close();
  });
  beforeEach(async () => {
    // Every test starts with nothing waiting, so one test's deliveries are not sent in another's.
    await ctx.prisma.webhookDelivery.updateMany({ where: { status: { in: ['PENDING', 'SENDING'] } }, data: { status: 'FAILED' } });
    take();
    answers.length = 0;
  });

  it('lets admins add an endpoint, showing its secret once and keeping it encrypted', async () => {
    const { client } = await platform();
    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).post(`/api-clients/${client.id}/webhooks`, { url: `${base}/hooks` }).expect(403);
    await ctx.api(ops.token).get(`/api-clients/${client.id}/webhooks`).expect(403);
    expect((await A().post(`/api-clients/${client.id}/webhooks`, { url: 'http://shop.example.in/hooks' }).expect(400)).body.code).toBe('BAD_URL');
    await A().post(`/api-clients/${client.id}/webhooks`, { url: `${base}/hooks`, events: ['order.shipped'] }).expect(400);
    await A().post('/api-clients/00000000-0000-4000-8000-000000000000/webhooks', { url: `${base}/hooks` }).expect(404);

    const e = await endpoint(client.id, { events: ['order.created', 'order.created'] });
    expect(e.secret).toMatch(/^whsec_/);
    expect(e.events).toEqual(['order.created']);
    const row = await ctx.prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: e.id } });
    expect(row.secretEnc).not.toContain(e.secret.slice(6));
    expect(decryptField(row.secretEnc, ctx.config.dataKey)).toBe(e.secret);
    const list = (await A().get(`/api-clients/${client.id}/webhooks`).expect(200)).body.items;
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain('whsec_');
    expect(JSON.stringify(list)).not.toContain('secretEnc');

    for (let i = 0; i < 4; i++) await endpoint(client.id);
    expect((await A().post(`/api-clients/${client.id}/webhooks`, { url: `${base}/hooks` }).expect(409)).body.code).toBe('TOO_MANY_ENDPOINTS');
  });

  it('sends an order\'s events, signed, to the endpoints of the platform that booked it and that take them', async () => {
    const { client, call } = await platform();
    const all = await endpoint(client.id);
    const onlyCancel = await endpoint(client.id, { events: ['order.cancelled'] });
    const other = await platform();
    await endpoint(other.client.id);

    const created = (await call.post('/platform/orders', orderBody('SHOP-1001')).expect(201)).body;
    // Written with the order (the outbox), not yet sent.
    const events = await ctx.prisma.webhookEvent.findMany({ where: { orderId: created.id }, include: { deliveries: true } });
    expect(events).toEqual([expect.objectContaining({ type: 'order.created', clientId: client.id })]);
    expect(events[0].deliveries).toEqual([expect.objectContaining({ endpointId: all.id, status: 'PENDING' })]);
    // The same order again (a retried request) makes no second event.
    await call.post('/platform/orders', orderBody('SHOP-1001', { consigneePhone: created.drop ? undefined : undefined })).expect((r) => expect([200, 409]).toContain(r.status));
    expect(await ctx.prisma.webhookEvent.count({ where: { orderId: created.id } })).toBe(1);

    expect(await W().runDue()).toMatchObject({ tried: 1, sent: 1 });
    const [msg] = take();
    expect(msg.json).toMatchObject({ type: 'order.created', data: { eventId: events[0].id, order: { orderNo: created.orderNo, externalRef: 'SHOP-1001', status: 'OPEN', hubCode: null } } });
    expect(msg.headers['webhook-id']).toBe(`msg_${events[0].id}`);
    expect(verifyWebhook(all.secret, { id: msg.headers['webhook-id'] as string, timestamp: msg.headers['webhook-timestamp'] as string, signature: msg.headers['webhook-signature'] as string }, msg.body)).toBe(true);
    expect(verifyWebhook(onlyCancel.secret, { id: msg.headers['webhook-id'] as string, timestamp: msg.headers['webhook-timestamp'] as string, signature: msg.headers['webhook-signature'] as string }, msg.body)).toBe(false);
    expect(await ctx.prisma.webhookDelivery.findFirstOrThrow({ where: { eventId: events[0].id } })).toMatchObject({ status: 'SUCCEEDED', attempts: 1, lastStatus: 200 });
    expect(await W().runDue()).toMatchObject({ tried: 0 });

    await call.post('/platform/orders/SHOP-1001/cancel').expect(201);
    await W().runDue();
    const cancelled = take();
    expect(cancelled.map((m) => m.json.type)).toEqual(['order.cancelled', 'order.cancelled']);
    expect(cancelled[0].json.data.order).toMatchObject({ externalRef: 'SHOP-1001', status: 'CANCELLED' });
    // A repeated cancel tells nobody again.
    await call.post('/platform/orders/SHOP-1001/cancel').expect(201);
    expect(await W().runDue()).toMatchObject({ tried: 0 });

    // An order taken in the console, for a customer with no platform, makes no event.
    await world.order((await world.customer()).id);
    expect(await W().runDue()).toMatchObject({ tried: 0 });
  });

  it("follows the order's trip, never naming the driver or the hire, through to delivery", async () => {
    const { client, call } = await platform();
    const e = await endpoint(client.id, { events: ['trip.assigned', 'trip.status_changed', 'order.delivered'] });
    const order = (await call.post('/platform/orders', orderBody('SHOP-2001')).expect(201)).body;
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id);
    const { trip } = (await A().post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 1_234_56 }).expect(201)).body;
    const driver = ctx.api(await ctx.tokenForParty(owner.id));
    await driver.post(`/trips/${trip.id}/transition`, { to: 'AT_PICKUP' }).expect(201);
    await W().runDue();
    const msgs = take();
    expect(msgs.map((m) => m.json.type)).toEqual(['trip.assigned', 'trip.status_changed']);
    expect(msgs[0].json.data).toMatchObject({ order: { externalRef: 'SHOP-2001' }, trip: { tripNo: trip.tripNo, status: 'ASSIGNED', milestone: 'assigned' }, route: null });
    expect(msgs[1].json.data.trip).toMatchObject({ status: 'AT_PICKUP', previousStatus: 'ASSIGNED', milestone: 'at_pickup' });
    // Each step carries when it happened: the same time the events list gives it, so a client that polls too matches them (L47).
    const polled = (await call.get('/platform/orders/SHOP-2001/events').expect(200)).body.items as { kind: string; tripStatus: string | null; at: string }[];
    for (const m of msgs) {
      const step = polled.find((i) => i.kind === 'TRIP_STATUS' && i.tripStatus === m.json.data.trip.status);
      expect(m.json.data.trip.changedAt).toBe(step?.at);
    }
    for (const m of msgs) {
      expect(m.body).not.toContain('123456');
      expect(m.body).not.toContain(owner.name);
      expect(m.body).not.toContain(vehicle.regNo);
    }

    for (const to of ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED']) await driver.post(`/trips/${trip.id}/transition`, { to }).expect(201);
    const otp = (await driver.post(`/trips/${trip.id}/pod/otp`).expect(201)).body;
    await driver.post(`/trips/${trip.id}/pod`, { receiverName: 'Site engineer', otp: otp.devCode }).expect(201);
    await A().post(`/trips/${trip.id}/pod/verify`, { approve: true }).expect(201);
    await W().runDue();
    const rest = take();
    expect(rest.map((m) => m.json.data.trip?.status ?? m.json.type)).toEqual(['LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'POD_SUBMITTED', 'POD_VERIFIED', 'order.delivered']);
    expect(rest[6].json.data).toMatchObject({ order: { status: 'DELIVERED' }, trip: { tripNo: trip.tripNo }, pod: { receiverName: 'Site engineer', otpVerified: true } });
    // Each event carries a sequence that rises with every change, as stored, so a receiver can skip one that is older.
    const seqs = [...msgs, ...rest].map((m) => m.json as unknown as { sequence: number }).map((j) => j.sequence);
    expect(seqs.every((n) => Number.isSafeInteger(n) && n > 0)).toBe(true);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    const stored = await ctx.prisma.webhookEvent.findMany({ where: { orderId: order.id }, orderBy: { sequence: 'asc' }, select: { sequence: true, payload: true } });
    expect(stored.map((e) => Number(e.sequence))).toEqual(seqs);
    expect(stored.map((e) => (e.payload as { sequence: number }).sequence)).toEqual(seqs);
    expect(await ctx.prisma.webhookDelivery.count({ where: { endpointId: e.id, status: 'SUCCEEDED' } })).toBe(9);
  });

  it('tries a failed delivery again on the schedule, gives up after the last try, and lets staff send it again', async () => {
    const { client, call } = await platform();
    const e = await endpoint(client.id, { events: ['order.created'] });
    await call.post('/platform/orders', orderBody('SHOP-3001')).expect(201);
    answers.push(500);
    expect(await W().runDue()).toMatchObject({ tried: 1, sent: 0 });
    let d = await ctx.prisma.webhookDelivery.findFirstOrThrow({ where: { endpointId: e.id } });
    expect(d).toMatchObject({ status: 'PENDING', attempts: 1, lastStatus: 500 });
    expect(d.lastError).toMatch(/Answered 500: broken/);
    expect(d.nextAttemptAt.getTime() - d.lastAttemptAt!.getTime()).toBeGreaterThan(4_000);
    // Not before it is due.
    expect(await W().runDue()).toMatchObject({ tried: 0 });
    answers.push(503);
    expect(await W().runDue(later(6))).toMatchObject({ tried: 1, sent: 0 });
    d = await ctx.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } });
    expect(d).toMatchObject({ status: 'PENDING', attempts: 2 });
    expect(d.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
    // The message keeps its id across tries, so the receiver can drop a repeat.
    const ids = take().map((m) => m.headers['webhook-id']);
    expect(new Set(ids).size).toBe(1);

    // On the last try it is given up.
    await ctx.prisma.webhookDelivery.update({ where: { id: d.id }, data: { attempts: MAX_ATTEMPTS - 1, nextAttemptAt: new Date() } });
    answers.push(500);
    await W().runDue();
    d = await ctx.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } });
    expect(d).toMatchObject({ status: 'FAILED', attempts: MAX_ATTEMPTS });

    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).post(`/webhook-deliveries/${d.id}/redeliver`).expect(403);
    expect((await A().post(`/webhook-deliveries/${d.id}/redeliver`).expect(200)).body).toMatchObject({ status: 'PENDING', attempts: 0 });
    expect((await A().post(`/webhook-deliveries/${d.id}/redeliver`).expect(409)).body.code).toBe('ALREADY_QUEUED');
    expect(await W().runDue()).toMatchObject({ sent: 1 });
    take();

    const log = (await A().get(`/api-clients/${client.id}/webhooks/${e.id}/deliveries?status=SUCCEEDED`).expect(200)).body;
    expect(log).toMatchObject({ total: 1, items: [expect.objectContaining({ id: d.id, attempts: 1, lastStatus: 200, event: expect.objectContaining({ type: 'order.created' }) })] });
    expect((await A().get(`/api-clients/${client.id}/webhooks/${e.id}/deliveries?status=FAILED`).expect(200)).body.total).toBe(0);
    // Another client's endpoint is not read through this client.
    const other = await platform();
    await A().get(`/api-clients/${other.client.id}/webhooks/${e.id}/deliveries`).expect(404);
  });

  it('records why an endpoint could not be reached, fails deliveries to a switched-off endpoint, and refuses private addresses in production', async () => {
    const { client, call } = await platform();
    const closed = http.createServer();
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((r) => closed.close(r));
    const e = await endpoint(client.id, { url: `http://127.0.0.1:${port}/gone`, events: ['order.created'] });
    await call.post('/platform/orders', orderBody('SHOP-4001')).expect(201);
    await W().runDue();
    const d = await ctx.prisma.webhookDelivery.findFirstOrThrow({ where: { endpointId: e.id } });
    expect(d).toMatchObject({ status: 'PENDING', attempts: 1, lastStatus: null });
    expect(d.lastError).toMatch(/ECONNREFUSED/);

    await A().patch(`/api-clients/${client.id}/webhooks/${e.id}`, { active: false }).expect(200);
    await W().runDue(later(10));
    expect(await ctx.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({ status: 'FAILED', lastError: 'The endpoint is switched off' });
    // Switched off, it gets no new events.
    await call.post('/platform/orders', orderBody('SHOP-4002')).expect(201);
    expect(await ctx.prisma.webhookDelivery.count({ where: { endpointId: e.id } })).toBe(1);

    // In production a name that points at this machine's own network is refused before connecting.
    const refused = await postJson(`${base}/hooks`, {}, '{}', false);
    expect(refused).toMatchObject({ status: null });
    expect(refused.error).toMatch(/private network/);
    // Also written as an IPv4-mapped IPv6 literal, which the URL parser turns into hex (review of L33).
    const port2 = new URL(base).port;
    const mapped = await postJson(`http://[::ffff:127.0.0.1]:${port2}/hooks`, {}, '{}', false);
    expect(mapped.error).toMatch(/private network/);
    // Outside production only this machine is allowed: another private network is refused, as platforms choose their
    // own addresses (review of L38).
    for (const host of ['10.0.0.5', '192.168.1.20', '169.254.169.254', '[fd00::1]']) {
      expect((await postJson(`http://${host}:${port2}/hooks`, {}, '{}', true)).error).toMatch(/private network/);
    }
    expect(take()).toHaveLength(0);
    expect((await postJson(`http://[::ffff:127.0.0.1]:${port2}/hooks`, {}, '{}', true)).status).toBe(200);
    expect(take()).toHaveLength(1);
  });

  it('gives up on a receiver that trickles its answer, at the overall deadline (review of L33)', async () => {
    const slow = http.createServer((_req, res) => {
      res.writeHead(200);
      const drip = setInterval(() => res.write('.'), 50);
      res.on('close', () => clearInterval(drip));
    });
    await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r));
    const port = (slow.address() as AddressInfo).port;
    try {
      const started = Date.now();
      const answer = await postJson(`http://127.0.0.1:${port}/slow`, {}, '{}', true, 400);
      expect(answer.error).toMatch(/Not finished in 0.4 s/);
      expect(Date.now() - started).toBeLessThan(3000);
    } finally {
      slow.closeAllConnections();
      await new Promise((r) => slow.close(r));
    }
  });

  it('sends each delivery once when two workers run at once', async () => {
    const { client, call } = await platform();
    await endpoint(client.id, { events: ['order.created'] });
    for (const ref of ['SHOP-5001', 'SHOP-5002', 'SHOP-5003', 'SHOP-5004']) await call.post('/platform/orders', orderBody(ref)).expect(201);
    const [a, b] = await Promise.all([W().runDue(), W().runDue()]);
    expect(a.tried + b.tried).toBe(4);
    expect(take().map((m) => m.json.data.order.externalRef).sort()).toEqual(['SHOP-5001', 'SHOP-5002', 'SHOP-5003', 'SHOP-5004']);
  });

  it('sends a test event to one endpoint, and signs with a rotated secret only', async () => {
    const { client } = await platform();
    const e = await endpoint(client.id, { events: ['order.cancelled'] });
    const other = await endpoint(client.id);
    const { eventId } = (await A().post(`/api-clients/${client.id}/webhooks/${e.id}/test`).expect(200)).body;
    // Rotated with no overlap, as for a leaked secret.
    const rotated = (await A().post(`/api-clients/${client.id}/webhooks/${e.id}/rotate-secret`, { keepOldSecretHours: 0 }).expect(200)).body;
    expect(rotated.secret).not.toBe(e.secret);
    expect(rotated.previousSecretUntil).toBeNull();
    await W().runDue();
    const [msg, ...none] = take();
    expect(none).toHaveLength(0);
    expect(msg.json).toMatchObject({ type: 'webhook.test', data: { eventId } });
    const h = { id: msg.headers['webhook-id'] as string, timestamp: msg.headers['webhook-timestamp'] as string, signature: msg.headers['webhook-signature'] as string };
    expect(verifyWebhook(rotated.secret, h, msg.body)).toBe(true);
    expect(verifyWebhook(e.secret, h, msg.body)).toBe(false);
    expect(await ctx.prisma.webhookDelivery.count({ where: { endpointId: other.id } })).toBe(0);

    await A().patch(`/api-clients/${client.id}/webhooks/${e.id}`, { active: false }).expect(200);
    expect((await A().post(`/api-clients/${client.id}/webhooks/${e.id}/test`).expect(409)).body.code).toBe('ENDPOINT_OFF');
    await A().patch(`/api-clients/${client.id}/webhooks/${e.id}`, { url: 'http://shop.example.in/x' }).expect(400);
  });

  it('keeps the old secret signing beside the new one for the overlap after a rotation, then stops it', async () => {
    const { client, call } = await platform();
    const e = await endpoint(client.id, { events: ['order.created'] });
    await A().post(`/api-clients/${client.id}/webhooks/${e.id}/rotate-secret`, { keepOldSecretHours: 73 }).expect(400);
    await A().post(`/api-clients/${client.id}/webhooks/${e.id}/rotate-secret`, { keepOldSecretHours: -1 }).expect(400);
    for (const bad of [1.5, '24', null]) await A().post(`/api-clients/${client.id}/webhooks/${e.id}/rotate-secret`, { keepOldSecretHours: bad }).expect(400);
    expect((await ctx.prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: e.id } })).previousSecretEnc).toBeNull();
    const rotated = (await A().post(`/api-clients/${client.id}/webhooks/${e.id}/rotate-secret`).expect(200)).body;
    const until = new Date(rotated.previousSecretUntil).getTime();
    expect(Math.abs(until - (Date.now() + 24 * 3600_000))).toBeLessThan(60_000);
    const row = await ctx.prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: e.id } });
    expect(decryptField(row.previousSecretEnc!, ctx.config.dataKey)).toBe(e.secret);

    const headersOf = (m: Received) => ({ id: m.headers['webhook-id'] as string, timestamp: m.headers['webhook-timestamp'] as string, signature: m.headers['webhook-signature'] as string });
    await call.post('/platform/orders', orderBody('SHOP-6001')).expect(201);
    await W().runDue();
    const [during] = take();
    expect((during.headers['webhook-signature'] as string).split(' ')).toHaveLength(2);
    expect(verifyWebhook(rotated.secret, headersOf(during), during.body)).toBe(true);
    expect(verifyWebhook(e.secret, headersOf(during), during.body)).toBe(true);

    // Once the overlap has passed, only the new secret signs.
    await ctx.prisma.webhookEndpoint.update({ where: { id: e.id }, data: { previousSecretUntil: new Date(Date.now() - 1000) } });
    await call.post('/platform/orders', orderBody('SHOP-6002')).expect(201);
    await W().runDue();
    const [after] = take();
    expect((after.headers['webhook-signature'] as string).split(' ')).toHaveLength(1);
    expect(verifyWebhook(rotated.secret, headersOf(after), after.body)).toBe(true);
    expect(verifyWebhook(e.secret, headersOf(after), after.body)).toBe(false);

    // A second rotation keeps the secret that signed last as the old one, not the one before it.
    const again = (await A().post(`/api-clients/${client.id}/webhooks/${e.id}/rotate-secret`, { keepOldSecretHours: 1 }).expect(200)).body;
    const row2 = await ctx.prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: e.id } });
    expect(decryptField(row2.previousSecretEnc!, ctx.config.dataKey)).toBe(rotated.secret);
    expect(decryptField(row2.secretEnc, ctx.config.dataKey)).toBe(again.secret);
  });

  it('lets a platform manage its own endpoints and read and resend its own deliveries, and nobody else\'s', async () => {
    const { client, call } = await platform();
    const other = await platform();
    await ctx.api().get('/platform/webhooks').expect(401);
    expect((await call.post('/platform/webhooks', { url: 'http://shop.example.in/hooks' }).expect(400)).body.code).toBe('BAD_URL');
    await call.post('/platform/webhooks', { url: `${base}/hooks`, events: ['order.shipped'] }).expect(400);

    const mine = (await call.post('/platform/webhooks', { url: `${base}/hooks`, events: ['order.created'] }).expect(201)).body;
    expect(mine).toMatchObject({ clientId: client.id, events: ['order.created'], active: true });
    expect(mine.secret).toMatch(/^whsec_/);
    expect((await ctx.prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: mine.id } })).createdById).toBeNull();
    const theirs = (await other.call.post('/platform/webhooks', { url: `${base}/other`, events: ['order.created'] }).expect(201)).body;
    // Staff see the endpoint a platform added; a platform sees only its own.
    expect((await A().get(`/api-clients/${client.id}/webhooks`).expect(200)).body.items.map((x: { id: string }) => x.id)).toEqual([mine.id]);
    const list = (await call.get('/platform/webhooks').expect(200)).body.items;
    expect(list.map((x: { id: string }) => x.id)).toEqual([mine.id]);
    expect(JSON.stringify(list)).not.toContain('whsec_');

    // Another platform's endpoint is not found through this key, for any action.
    await call.patch(`/platform/webhooks/${theirs.id}`, { active: false }).expect(404);
    await call.post(`/platform/webhooks/${theirs.id}/rotate-secret`).expect(404);
    await call.post(`/platform/webhooks/${theirs.id}/test`).expect(404);
    await call.get(`/platform/webhooks/${theirs.id}/deliveries`).expect(404);
    expect((await ctx.prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: theirs.id } })).active).toBe(true);

    expect((await call.patch(`/platform/webhooks/${mine.id}`, { url: 'http://shop.example.in/hooks' }).expect(400)).body.code).toBe('BAD_URL');
    expect((await call.patch(`/platform/webhooks/${mine.id}`, { events: ['order.created', 'order.cancelled'] }).expect(200)).body.events).toEqual(['order.created', 'order.cancelled']);

    // The platform switches its own endpoint off and on; one the operator switched off stays off for it (review of L38).
    expect((await call.patch(`/platform/webhooks/${mine.id}`, { active: false }).expect(200)).body).toMatchObject({ active: false, offByOperator: false });
    await call.patch(`/platform/webhooks/${mine.id}`, { active: true }).expect(200);
    expect((await A().patch(`/api-clients/${client.id}/webhooks/${mine.id}`, { active: false }).expect(200)).body).toMatchObject({ active: false, offByOperator: true });
    expect((await call.patch(`/platform/webhooks/${mine.id}`, { active: true }).expect(409)).body.code).toBe('ENDPOINT_OFF_BY_OPERATOR');
    await call.patch(`/platform/webhooks/${mine.id}`, { events: [] }).expect(200);
    expect((await A().patch(`/api-clients/${client.id}/webhooks/${mine.id}`, { active: true }).expect(200)).body).toMatchObject({ active: true, offByOperator: false });
    await call.patch(`/platform/webhooks/${mine.id}`, { events: ['order.created', 'order.cancelled'] }).expect(200);
    const { eventId } = (await call.post(`/platform/webhooks/${mine.id}/test`).expect(200)).body;
    answers.push(500);
    await W().runDue();
    expect(take().map((m) => m.json.data.eventId)).toEqual([eventId]);
    const log = (await call.get(`/platform/webhooks/${mine.id}/deliveries`).expect(200)).body;
    expect(log).toMatchObject({ total: 1, items: [expect.objectContaining({ status: 'PENDING', attempts: 1, lastStatus: 500, event: expect.objectContaining({ id: eventId, type: 'webhook.test' }) })] });
    const deliveryId = log.items[0].id as string;
    await ctx.prisma.webhookDelivery.update({ where: { id: deliveryId }, data: { status: 'FAILED' } });

    // Resent by its own platform only.
    await other.call.post(`/platform/webhooks/deliveries/${deliveryId}/redeliver`).expect(404);
    expect((await call.post(`/platform/webhooks/deliveries/${deliveryId}/redeliver`).expect(200)).body).toMatchObject({ status: 'PENDING', attempts: 0 });
    expect((await call.post(`/platform/webhooks/deliveries/${deliveryId}/redeliver`).expect(409)).body.code).toBe('ALREADY_QUEUED');
    await W().runDue();
    expect(take().map((m) => m.json.data.eventId)).toEqual([eventId]);

    const rotated = (await call.post(`/platform/webhooks/${mine.id}/rotate-secret`, { keepOldSecretHours: 0 }).expect(200)).body;
    expect(rotated.secret).not.toBe(mine.secret);
    await call.patch(`/platform/webhooks/${mine.id}`, { active: false }).expect(200);
    expect((await call.post(`/platform/webhooks/${mine.id}/test`).expect(409)).body.code).toBe('ENDPOINT_OFF');
    for (let i = 0; i < 4; i++) await call.post('/platform/webhooks', { url: `${base}/hooks` }).expect(201);
    expect((await call.post('/platform/webhooks', { url: `${base}/hooks` }).expect(409)).body.code).toBe('TOO_MANY_ENDPOINTS');
  });
});
