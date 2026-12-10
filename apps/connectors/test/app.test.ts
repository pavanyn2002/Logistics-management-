import { createHmac } from 'node:crypto';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHandler } from '../src/app.js';
import { Sealer } from '../src/crypto.js';
import { PlatformApi } from '../src/platform.js';
import { DEFAULT_SETTINGS, MemoryStore, type Shop } from '../src/store.js';

/** A fake server that records each request and answers from a queue (200 {} once it runs out). */
class Fake {
  server!: Server;
  url = '';
  calls: Array<{ method: string; path: string; headers: IncomingMessage['headers']; body: any }> = [];
  answers: Array<{ status: number; body: unknown } | ((call: Fake['calls'][number]) => { status: number; body: unknown })> = [];

  async start() {
    this.server = createServer((req, res: ServerResponse) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const call = { method: req.method ?? '', path: req.url ?? '', headers: req.headers, body: raw ? JSON.parse(raw) : null };
        this.calls.push(call);
        const next = this.answers.shift();
        const a = typeof next === 'function' ? next(call) : (next ?? { status: 200, body: {} });
        res.writeHead(a.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(a.body));
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  take() {
    return this.calls.splice(0, this.calls.length);
  }

  stop() {
    return new Promise((r) => this.server.close(r));
  }
}

const APP_SECRET = 'shpss_test_secret';
const EVENT_SECRET = `whsec_${Buffer.from('a-test-key-for-platform-events!!').toString('base64')}`;
const WOO_SECRET = 'woo-webhook-secret';
const SHOP = 'acme.myshopify.com';

describe('store connectors against fake Shopify, WooCommerce and platform servers', () => {
  const platform = new Fake();
  const shopify = new Fake();
  const woo = new Fake();
  const sealer = new Sealer('k'.repeat(40));
  const store = new MemoryStore();
  const logs: Array<{ level: string; message: string }> = [];
  let connector: Server;
  let base = '';

  const post = (path: string, body: string, headers: Record<string, string>) =>
    fetch(`${base}${path}`, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });
  const shopifyHook = (topic: string, body: object, eventId: string, secret = APP_SECRET) => {
    const raw = JSON.stringify(body);
    return post('/shopify/webhooks', raw, {
      'x-shopify-topic': topic, 'x-shopify-shop-domain': SHOP, 'x-shopify-event-id': eventId,
      'x-shopify-hmac-sha256': createHmac('sha256', secret).update(raw).digest('base64'),
    });
  };
  const wooHook = (body: object, deliveryId: string, secret = WOO_SECRET) => {
    const raw = JSON.stringify(body);
    return post('/woocommerce/acme/webhooks', raw, { 'x-wc-webhook-delivery-id': deliveryId, 'x-wc-webhook-signature': createHmac('sha256', secret).update(raw).digest('base64') });
  };
  const event = (shopId: string, type: string, data: object, id: string, secret = EVENT_SECRET, sequence?: number) => {
    const raw = JSON.stringify({ type, timestamp: new Date().toISOString(), ...(sequence != null ? { sequence } : {}), data });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac('sha256', Buffer.from(secret.slice(6), 'base64')).update(`${id}.${ts}.${raw}`).digest('base64');
    return post(`/events/${shopId}`, raw, { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` });
  };
  /** Signs a query as Shopify signs its redirects. */
  const signed = (params: Record<string, string>) => {
    const q = new URLSearchParams(params);
    const message = [...q.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
    q.set('hmac', createHmac('sha256', APP_SECRET).update(message).digest('hex'));
    return q;
  };

  const paidOrder = (id: number, over: object = {}) => ({
    id, name: `#${id}`, created_at: '2026-12-06T04:00:00Z', total_price: '999.00', location_id: 77,
    shipping_address: { name: 'Asha Rao', address1: '12, 4th Cross', city: 'Bengaluru', province_code: 'KA', zip: '560076', phone: '9845012345', country_code: 'IN' },
    line_items: [{ quantity: 2, grams: 600, requires_shipping: true }], ...over,
  });

  beforeAll(async () => {
    await Promise.all([platform.start(), shopify.start(), woo.start()]);
    const handler = createHandler(
      { publicUrl: 'https://connectors.example.in', shopify: { clientId: 'client-1', clientSecret: APP_SECRET }, shopifyBase: () => shopify.url },
      { store, platform: new PlatformApi(platform.url), sealer, log: (level, message) => logs.push({ level, message }) },
    );
    connector = createServer((req, res) => void handler(req, res));
    await new Promise<void>((r) => connector.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(connector.address() as AddressInfo).port}`;
    const woos: Shop = {
      id: 'woo:acme', kind: 'woocommerce', domain: woo.url, platformKey: sealer.seal('woo-platform-key'), platformEventSecret: sealer.seal(EVENT_SECRET),
      shopifyToken: null, wooKey: sealer.seal('ck_1'), wooSecret: sealer.seal('cs_1'), wooWebhookSecret: sealer.seal(WOO_SECRET),
      settings: { ...DEFAULT_SETTINGS, defaultHubCode: 'MAIN' }, fulfilments: {}, installedAt: new Date().toISOString(),
    };
    store.save(woos);
  });
  afterAll(async () => {
    await new Promise((r) => connector.close(r));
    await Promise.all([platform.stop(), shopify.stop(), woo.stop()]);
  });
  beforeEach(() => {
    for (const f of [platform, shopify, woo]) {
      f.take();
      f.answers.length = 0;
    }
  });

  it('installs the Shopify app: a signed link only, the shop bound to its state, the token kept sealed, webhooks subscribed', async () => {
    const install = await fetch(`${base}/shopify/install?${signed({ shop: SHOP, timestamp: '1700000000' })}`, { redirect: 'manual' });
    expect(install.status).toBe(302);
    const to = new URL(install.headers.get('location') ?? '');
    expect(to.pathname).toBe('/admin/oauth/authorize');
    expect(to.searchParams.get('client_id')).toBe('client-1');
    expect(to.searchParams.get('redirect_uri')).toBe('https://connectors.example.in/shopify/callback');
    const state = to.searchParams.get('state') ?? '';
    expect((await fetch(`${base}/shopify/install?shop=${SHOP}&hmac=00`, { redirect: 'manual' })).status).toBe(400);
    expect((await fetch(`${base}/shopify/install?${signed({ shop: 'evil.example.in' })}`, { redirect: 'manual' })).status).toBe(400);

    // A callback for another shop than the one the link was made for is refused.
    expect((await fetch(`${base}/shopify/callback?${signed({ shop: 'other.myshopify.com', code: 'c', state })}`)).status).toBe(400);
    shopify.answers.push({ status: 200, body: { access_token: 'shpat_live_token' } });
    for (let i = 0; i < 4; i++) shopify.answers.push({ status: 200, body: { data: { webhookSubscriptionCreate: { userErrors: [] } } } });
    const done = await fetch(`${base}/shopify/callback?${signed({ shop: SHOP, code: 'auth-code', state })}`);
    expect(done.status).toBe(200);
    const calls = shopify.take();
    expect(calls[0]).toMatchObject({ path: '/admin/oauth/access_token', body: { client_id: 'client-1', client_secret: APP_SECRET, code: 'auth-code' } });
    expect(calls.slice(1).map((c) => c.body.variables.topic)).toEqual(['ORDERS_CREATE', 'ORDERS_PAID', 'ORDERS_CANCELLED', 'APP_UNINSTALLED']);
    expect(calls[1].headers['x-shopify-access-token']).toBe('shpat_live_token');
    const saved = store.shop(`shopify:${SHOP}`);
    expect(saved?.shopifyToken).not.toContain('shpat_live_token');
    expect(sealer.open(saved?.shopifyToken ?? '')).toBe('shpat_live_token');

    // The operator connects it to the merchant's platform account and maps the location to a hub.
    store.save({ ...saved!, platformKey: sealer.seal('shop-platform-key'), platformEventSecret: sealer.seal(EVENT_SECRET), settings: { ...saved!.settings, hubs: { 77: 'JAYA' }, vehicleType: 'THREE_WHEELER' } });
  });

  it('books a paid Shopify order once, however often Shopify sends it, and refuses an unsigned one', async () => {
    platform.answers.push({ status: 201, body: { orderNo: 'ORD/26/0001', externalRef: 'shopify-5001' } });
    const sent = await shopifyHook('orders/paid', paidOrder(5001), 'evt-1');
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({ sent: true, orderNo: 'ORD/26/0001' });
    const [call] = platform.take();
    expect(call).toMatchObject({ method: 'POST', path: '/api/v1/platform/orders' });
    expect(call.headers['x-api-key']).toBe('shop-platform-key');
    expect(call.body).toMatchObject({ externalRef: 'shopify-5001', hubCode: 'JAYA', vehicleType: 'THREE_WHEELER', weightKg: 2, packages: 2, dropState: '29', dropPincode: '560076' });

    expect(await (await shopifyHook('orders/paid', paidOrder(5001), 'evt-1')).json()).toEqual({ ok: true, repeat: true });
    expect(platform.take()).toHaveLength(0);
    expect((await shopifyHook('orders/paid', paidOrder(5002), 'evt-2', 'wrong-secret')).status).toBe(401);
    expect(platform.take()).toHaveLength(0);
    // The signature is checked before the delivery id: an unsigned request carrying a handled delivery's id is refused,
    // not answered as a repeat, and one carrying a new id does not use that id up.
    expect((await shopifyHook('orders/paid', paidOrder(5001), 'evt-1', 'wrong-secret')).status).toBe(401);
    expect((await shopifyHook('orders/paid', paidOrder(5020), 'evt-s1', 'wrong-secret')).status).toBe(401);
    platform.answers.push({ status: 201, body: { orderNo: 'ORD/26/0020', externalRef: 'shopify-5020' } });
    expect(await (await shopifyHook('orders/paid', paidOrder(5020), 'evt-s1')).json()).toMatchObject({ sent: true, orderNo: 'ORD/26/0020' });
    expect(platform.take()).toHaveLength(1);
  });

  it('asks Shopify to send again when the platform is down, and flags an order the platform refuses', async () => {
    platform.answers.push({ status: 503, body: {} });
    expect((await shopifyHook('orders/paid', paidOrder(5003), 'evt-3')).status).toBe(503);
    platform.answers.push({ status: 201, body: { orderNo: 'ORD/26/0002' } });
    expect(await (await shopifyHook('orders/paid', paidOrder(5003), 'evt-3')).json()).toMatchObject({ sent: true });
    expect(platform.take()).toHaveLength(2);

    platform.answers.push({ status: 422, body: { code: 'HUB_NOT_FOUND', message: 'No hub JAYA' } });
    expect(await (await shopifyHook('orders/paid', paidOrder(5004), 'evt-4')).json()).toMatchObject({ sent: false, reason: 'HUB_NOT_FOUND: No hub JAYA' });
    const [flag] = shopify.take();
    expect(flag.body.variables).toEqual({ id: 'gid://shopify/Order/5004', tags: ['delivery-not-booked'] });
    expect(platform.take()).toHaveLength(1);

    // An order the merchant must fix (no state) is flagged without calling the platform.
    expect(await (await shopifyHook('orders/paid', paidOrder(5005, { shipping_address: { ...paidOrder(1).shipping_address, province_code: 'ZZ' } }), 'evt-5')).json()).toMatchObject({ sent: false });
    expect(platform.take()).toHaveLength(0);
    expect(shopify.take()).toHaveLength(1);
  });

  it('books a cash on delivery order when it is placed, and a prepaid one only once it is paid', async () => {
    platform.answers.push({ status: 201, body: { orderNo: 'ORD/26/0010' } });
    const cod = paidOrder(5010, { payment_gateway_names: ['Cash on Delivery (COD)'] });
    expect(await (await shopifyHook('orders/create', cod, 'evt-c1')).json()).toMatchObject({ sent: true, orderNo: 'ORD/26/0010' });
    const [booked] = platform.take();
    // The driver takes the order's total at the door.
    expect(booked.body).toMatchObject({ externalRef: 'shopify-5010', codPaise: 999_00 });
    // Marked paid at the door later: already booked, so the platform is not asked again.
    expect(await (await shopifyHook('orders/paid', cod, 'evt-c2')).json()).toMatchObject({ sent: true, repeat: true });
    expect(platform.take()).toHaveLength(0);
    expect(await (await shopifyHook('orders/create', paidOrder(5011, { payment_gateway_names: ['razorpay'] }), 'evt-c3')).json()).toEqual({ ok: true, ignored: 'orders/create' });
    expect(platform.take()).toHaveLength(0);
  });

  it('books the slot without the hold when the hold lapsed before the order arrived', async () => {
    const slotId = '0b3c6f0e-6f1d-4b6a-9c43-1a2b3c4d5e6f@2026-12-08';
    platform.answers.push({ status: 409, body: { code: 'HOLD_EXPIRED', message: 'That hold has lapsed' } });
    platform.answers.push({ status: 201, body: { orderNo: 'ORD/26/0011' } });
    const order = paidOrder(5012, { note_attributes: [{ name: 'delivery_slot', value: slotId }, { name: 'delivery_hold', value: '5f0f4c1e-2d3b-4a59-8e6f-7a8b9c0d1e2f' }] });
    expect(await (await shopifyHook('orders/paid', order, 'evt-h1')).json()).toMatchObject({ sent: true, orderNo: 'ORD/26/0011' });
    const [first, second] = platform.take();
    expect(first.body).toMatchObject({ slotId, slotHoldId: '5f0f4c1e-2d3b-4a59-8e6f-7a8b9c0d1e2f' });
    expect(second.body.slotId).toBe(slotId);
    expect(second.body).not.toHaveProperty('slotHoldId');
    expect(shopify.take()).toHaveLength(0);
  });

  it('cancels on the platform when the merchant cancels in Shopify', async () => {
    platform.answers.push({ status: 200, body: { status: 'CANCELLED' } });
    expect(await (await shopifyHook('orders/cancelled', paidOrder(5001), 'evt-6')).json()).toEqual({ cancelled: true });
    expect(platform.take()[0]).toMatchObject({ method: 'POST', path: '/api/v1/platform/orders/shopify-5001/cancel' });
  });

  it('writes the platform\'s status back to Shopify: one fulfilment with tracking, then its events', async () => {
    const shopId = `shopify:${SHOP}`;
    shopify.answers.push({ status: 200, body: { data: { order: { fulfillmentOrders: { nodes: [{ id: 'gid://shopify/FulfillmentOrder/1', status: 'OPEN' }, { id: 'gid://shopify/FulfillmentOrder/2', status: 'CLOSED' }] } } } } });
    shopify.answers.push({ status: 200, body: { data: { fulfillmentCreate: { fulfillment: { id: 'gid://shopify/Fulfillment/9' }, userErrors: [] } } } });
    const assigned = await event(shopId, 'trip.assigned', { order: { externalRef: 'shopify-5001', orderNo: 'ORD/26/0001' }, trip: { tripNo: 'TRP/26/0007', milestone: 'assigned', trackingUrl: 'https://lms.example.in/track/abc' } }, 'msg_1');
    expect(assigned.status).toBe(200);
    const [, create] = shopify.take();
    expect(create.body.variables.f).toEqual({
      lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: 'gid://shopify/FulfillmentOrder/1' }],
      trackingInfo: { company: 'Local delivery', number: 'TRP/26/0007', url: 'https://lms.example.in/track/abc' }, notifyCustomer: true,
    });
    expect(store.shop(shopId)?.fulfilments['5001']).toBe('gid://shopify/Fulfillment/9');

    shopify.answers.push({ status: 200, body: { data: { fulfillmentEventCreate: { userErrors: [] } } } });
    await event(shopId, 'trip.status_changed', { order: { externalRef: 'shopify-5001' }, trip: { milestone: 'at_drop' } }, 'msg_2');
    expect(shopify.take().map((c) => c.body.variables.e)).toEqual([{ fulfillmentId: 'gid://shopify/Fulfillment/9', status: 'OUT_FOR_DELIVERY', message: 'The delivery partner has arrived' }]);
    // The same event again does nothing; a forged one is refused; another store's order is ignored.
    await event(shopId, 'trip.status_changed', { order: { externalRef: 'shopify-5001' }, trip: { milestone: 'at_drop' } }, 'msg_2');
    expect((await event(shopId, 'trip.status_changed', { order: { externalRef: 'shopify-5001' } }, 'msg_3', `whsec_${Buffer.from('another-key-another-key-another!').toString('base64')}`)).status).toBe(401);
    expect(await (await event(shopId, 'trip.assigned', { order: { externalRef: 'woo-acme-1' } }, 'msg_4')).json()).toMatchObject({ ignored: expect.any(String) });
    expect(shopify.take()).toHaveLength(0);

    // Shopify throttling makes the platform send again; a refusal does not.
    shopify.answers.push({ status: 429, body: {} });
    expect((await event(shopId, 'trip.status_changed', { order: { externalRef: 'shopify-5001' }, trip: { milestone: 'in_transit' } }, 'msg_5')).status).toBe(503);
    shopify.answers.push({ status: 200, body: { data: { fulfillmentEventCreate: { userErrors: [{ message: 'Fulfillment is closed' }] } } } });
    expect((await event(shopId, 'trip.status_changed', { order: { externalRef: 'shopify-5001' }, trip: { milestone: 'in_transit' } }, 'msg_5')).status).toBe(200);
    expect(logs.some((l) => l.level === 'error' && l.message === 'The store refused the update')).toBe(true);

    // A status retried late, after a newer one was written, is skipped (L38); a newer one still goes through.
    shopify.take();
    shopify.answers.push({ status: 200, body: { data: { fulfillmentEventCreate: { userErrors: [] } } } });
    await event(shopId, 'trip.status_changed', { order: { externalRef: 'shopify-5001' }, trip: { milestone: 'at_drop' } }, 'msg_7', EVENT_SECRET, 120);
    expect(shopify.take()).toHaveLength(1);
    expect(store.shop(shopId)?.sequences?.['5001']).toBe(120);
    expect(await (await event(shopId, 'trip.status_changed', { order: { externalRef: 'shopify-5001' }, trip: { milestone: 'in_transit' } }, 'msg_6', EVENT_SECRET, 110)).json()).toMatchObject({ ignored: 'Older than a status already written' });
    expect(shopify.take()).toHaveLength(0);
    expect(store.shop(shopId)?.sequences?.['5001']).toBe(120);
    shopify.answers.push({ status: 200, body: { data: { fulfillmentEventCreate: { userErrors: [] } } } });
    await event(shopId, 'trip.status_changed', { order: { externalRef: 'shopify-5001' }, trip: { milestone: 'at_drop' } }, 'msg_8', EVENT_SECRET, 130);
    expect(shopify.take()).toHaveLength(1);
    expect(store.shop(shopId)?.sequences?.['5001']).toBe(130);
    // An order event numbered higher does not hide a trip status that was numbered lower (review of L38).
    await event(shopId, 'order.slot_changed', { order: { externalRef: 'shopify-5001' }, slot: { date: '2026-12-09' } }, 'msg_9', EVENT_SECRET, 150);
    expect(store.shop(shopId)?.sequences?.['5001']).toBe(130);
    shopify.answers.push({ status: 200, body: { data: { fulfillmentEventCreate: { userErrors: [] } } } });
    await event(shopId, 'trip.status_changed', { order: { externalRef: 'shopify-5001' }, trip: { milestone: 'in_transit' } }, 'msg_10', EVENT_SECRET, 140);
    expect(shopify.take()).toHaveLength(1);
    expect(store.shop(shopId)?.sequences?.['5001']).toBe(140);
  });

  it('finds the order\'s fulfilment on Shopify when it was made already, instead of losing the status events', async () => {
    const shopId = `shopify:${SHOP}`;
    shopify.answers.push({ status: 200, body: { data: { order: { fulfillmentOrders: { nodes: [{ id: 'gid://shopify/FulfillmentOrder/3', status: 'CLOSED' }] }, fulfillments: [{ id: 'gid://shopify/Fulfillment/12', status: 'SUCCESS' }] } } } });
    shopify.answers.push({ status: 200, body: { data: { fulfillmentEventCreate: { userErrors: [] } } } });
    await event(shopId, 'trip.status_changed', { order: { externalRef: 'shopify-5003' }, trip: { milestone: 'at_drop' } }, 'msg_f1');
    const calls = shopify.take();
    expect(calls).toHaveLength(2);
    expect(calls[1].body.variables.e).toMatchObject({ fulfillmentId: 'gid://shopify/Fulfillment/12', status: 'OUT_FOR_DELIVERY' });
    expect(store.shop(shopId)?.fulfilments['5003']).toBe('gid://shopify/Fulfillment/12');
    // The fulfilment made earlier is still known: saving the new one kept it.
    expect(store.shop(shopId)?.fulfilments['5001']).toBe('gid://shopify/Fulfillment/9');
  });

  it('forgets the token when the app is uninstalled, and the shop when Shopify asks to erase it', async () => {
    expect((await shopifyHook('app/uninstalled', { id: 1 }, 'evt-7')).status).toBe(200);
    expect(store.shop(`shopify:${SHOP}`)?.shopifyToken).toBeNull();
    expect((await shopifyHook('customers/redact', { shop_domain: SHOP }, 'evt-8')).status).toBe(200);
    expect((await shopifyHook('shop/redact', { shop_domain: SHOP }, 'evt-9')).status).toBe(200);
    expect(store.shop(`shopify:${SHOP}`)).toBeUndefined();
  });

  it('books a WooCommerce order once it is processing, with the slot the plugin saved, and cancels it when cancelled', async () => {
    expect((await post('/woocommerce/acme/webhooks', 'webhook_id=12', {})).status).toBe(200);
    const order = {
      id: 88, number: '88', status: 'pending', date_created_gmt: '2026-12-06T04:00:00', total: '450.00',
      shipping: { first_name: 'Ravi', address_1: 'MG Road', city: 'Bengaluru', state: 'KA', postcode: '560001', country: 'IN' },
      billing: { phone: '+91 98450 12345' }, line_items: [{ quantity: 3 }],
      meta_data: [{ key: '_lms_slot_id', value: '0b3c6f0e-6f1d-4b6a-9c43-1a2b3c4d5e6f@2026-12-08' }, { key: '_lms_hold_id', value: '5f0f4c1e-2d3b-4a59-8e6f-7a8b9c0d1e2f' }],
    };
    expect(await (await wooHook(order, 'd-1')).json()).toMatchObject({ sent: false, reason: 'Waiting: the order is pending' });
    platform.answers.push({ status: 201, body: { orderNo: 'ORD/26/0003' } });
    expect(await (await wooHook({ ...order, status: 'processing' }, 'd-2')).json()).toMatchObject({ sent: true });
    const [call] = platform.take();
    expect(call.headers['x-api-key']).toBe('woo-platform-key');
    expect(call.body).toMatchObject({ externalRef: 'woo-acme-88', hubCode: 'MAIN', packages: 3, weightKg: 2, consigneePhone: '9845012345', slotId: '0b3c6f0e-6f1d-4b6a-9c43-1a2b3c4d5e6f@2026-12-08', slotHoldId: '5f0f4c1e-2d3b-4a59-8e6f-7a8b9c0d1e2f' });
    expect((await wooHook({ ...order, status: 'processing' }, 'd-3', 'wrong')).status).toBe(401);

    // WooCommerce sends the order again on every change (a note, a status): it is booked once.
    expect(await (await wooHook({ ...order, status: 'processing', customer_note: 'Ring twice' }, 'd-5')).json()).toMatchObject({ sent: true, repeat: true });
    expect(platform.take()).toHaveLength(0);

    platform.answers.push({ status: 200, body: {} });
    await wooHook({ ...order, status: 'cancelled' }, 'd-4');
    expect(platform.take()[0].path).toBe('/api/v1/platform/orders/woo-acme-88/cancel');
    expect((await post('/woocommerce/nobody/webhooks', '{}', {})).status).toBe(404);
  });

  it('treats a reference already booked with other details as booked, and flags orders of a store not yet connected', async () => {
    const order = {
      id: 90, number: '90', status: 'processing', date_created_gmt: '2026-12-06T04:00:00', total: '450.00',
      shipping: { first_name: 'Ravi', address_1: 'MG Road', city: 'Bengaluru', state: 'KA', postcode: '560001', country: 'IN' },
      billing: { phone: '9845012345' }, line_items: [{ quantity: 1 }],
    };
    platform.answers.push({ status: 409, body: { code: 'IDEMPOTENCY_CONFLICT', message: 'already exists with different details' } });
    expect(await (await wooHook(order, 'd-6')).json()).toMatchObject({ sent: true, repeat: true });
    expect(platform.take()).toHaveLength(1);
    expect(woo.take()).toHaveLength(0);
    expect(store.shop('woo:acme')?.booked?.['woo-acme-90']).toBe('');

    const shop = store.shop('woo:acme')!;
    store.save({ ...shop, platformKey: null });
    try {
      const res = await wooHook({ ...order, id: 91, number: '91' }, 'd-7');
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ sent: false, reason: 'NO_PLATFORM_KEY' });
      expect(platform.take()).toHaveLength(0);
      expect(woo.take().map((c) => [c.path, c.body.note])).toEqual([['/wp-json/wc/v3/orders/91/notes', 'Delivery not booked: The store is not connected to the delivery platform yet']]);
    } finally {
      store.update('woo:acme', (s) => ({ ...s, platformKey: shop.platformKey }));
    }
  });

  it('writes the platform\'s status back to WooCommerce: tracking link, notes for the shopper, completed when delivered', async () => {
    await event('woo:acme', 'trip.assigned', { order: { externalRef: 'woo-acme-88' }, trip: { milestone: 'assigned', trackingUrl: 'https://lms.example.in/track/xyz' } }, 'msg_w1');
    const calls = woo.take();
    expect(calls.map((c) => [c.method, c.path])).toEqual([['PUT', '/wp-json/wc/v3/orders/88'], ['POST', '/wp-json/wc/v3/orders/88/notes']]);
    expect(calls[0].headers.authorization).toBe(`Basic ${Buffer.from('ck_1:cs_1').toString('base64')}`);
    expect(calls[0].body).toEqual({ meta_data: [{ key: '_lms_tracking_url', value: 'https://lms.example.in/track/xyz' }] });
    expect(calls[1].body).toEqual({ note: 'A delivery partner is assigned. Track it: https://lms.example.in/track/xyz', customer_note: true });

    await event('woo:acme', 'order.delivered', { order: { externalRef: 'woo-acme-88' }, trip: { tripNo: 'TRP/1' } }, 'msg_w2');
    expect(woo.take().map((c) => c.body)).toEqual([{ status: 'completed' }]);
  });
});
