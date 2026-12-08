import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Sealer } from './crypto.js';
import { MILESTONE_TEXT, SHOPIFY_EVENT, type StoreOrder, platformOrder } from './orders.js';
import type { PlatformApi } from './platform.js';
import { platformEventOk, shopifyQueryOk, shopifyWebhookOk, wooWebhookOk } from './signatures.js';
import { DEFAULT_SETTINGS, type ConnectorStore, type Shop, remember } from './store.js';
import { ShopifyAdmin, ShopifyError, type ShopifyOrder, authorizeUrl, fromShopifyOrder, installState, installStateOk, isCashOnDelivery, shopDomainOk } from './shopify.js';
import { WOO_READY, WooApi, WooError, type WooOrder, fromWooOrder } from './woocommerce.js';

export interface ConnectorConfig {
  /** Where stores and the platform reach this connector (https://connectors.example.in). */
  publicUrl: string;
  shopify: { clientId: string; clientSecret: string } | null;
  /** The address of a shop's Admin API; https://<shop> except in tests. */
  shopifyBase?: (shop: string) => string;
}

export type Log = (level: 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>) => void;

export interface Deps {
  store: ConnectorStore;
  platform: PlatformApi;
  sealer: Sealer;
  log: Log;
  fetchImpl?: typeof fetch;
}

/** The largest request body read; store order webhooks are a few kilobytes. */
const MAX_BODY = 1024 * 1024;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** A failure the sender should retry (the platform or the store's API was down): answered 503, and the delivery forgotten. */
class RetryLater extends Error {}

/** Thrown when a delivery whose signature was good has been handled before. */
class Repeat extends Error {}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

export function createHandler(config: ConnectorConfig, deps: Deps) {
  const { store, platform, sealer, log } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const shopifyBase = config.shopifyBase ?? ((shop: string) => `https://${shop}`);
  const open = (v: string | null) => (v ? sealer.open(v) : null);

  // ---- orders in ----

  async function createOnPlatform(key: string, body: Record<string, unknown>) {
    let answer;
    try {
      answer = await platform.createOrder(key, body);
    } catch (e) {
      throw new RetryLater(`The platform could not be reached: ${(e as Error).message}`);
    }
    if (answer.status >= 500 || answer.status === 429) throw new RetryLater(`The platform answered ${answer.status}`);
    return answer;
  }

  /** Notes that a store order is booked, so the store sending it again (WooCommerce does on every change) books nothing. */
  function markBooked(shop: Shop, ref: string, orderNo: string) {
    store.update(shop.id, (s) => ({ ...s, booked: remember(s.booked, ref, orderNo) }));
  }

  /** Sends a store's order to the platform; a refusal the merchant must fix is flagged on the store's order. */
  async function sendOrder(shop: Shop, order: StoreOrder, flag: (problem: string) => Promise<void>) {
    const ref = order.externalRef;
    const already = shop.booked?.[ref];
    if (already !== undefined) return { sent: true, orderNo: already || null, repeat: true };
    const key = open(shop.platformKey);
    if (!key) {
      // Answering 503 instead would make the store give up on the webhook (WooCommerce turns it off after a few failures).
      // The order is flagged for the merchant; it is booked when the store sends it again after the key is set.
      await flag('The store is not connected to the delivery platform yet');
      log('warn', 'Order not sent: the shop has no platform key yet', { shop: shop.id, ref });
      return { sent: false, reason: 'NO_PLATFORM_KEY' };
    }
    const plan = platformOrder(order, shop.settings);
    if ('skip' in plan) return { sent: false, reason: plan.skip };
    if ('problems' in plan) {
      await flag(plan.problems.join('; '));
      log('warn', 'Order not sent', { shop: shop.id, ref, problems: plan.problems });
      return { sent: false, reason: plan.problems.join('; ') };
    }
    let answer = await createOnPlatform(key, plan.body);
    // The hold lapsed while the shopper paid (or the store sat on the order): book the slot without it if it still has room.
    if (answer.status === 409 && answer.body.code === 'HOLD_EXPIRED' && 'slotHoldId' in plan.body) {
      const { slotHoldId: _lapsed, ...withoutHold } = plan.body;
      log('info', 'The slot hold lapsed: booking the slot without it', { shop: shop.id, ref });
      answer = await createOnPlatform(key, withoutHold);
    }
    // The reference is already booked, with other details (the order changed in the store since): it is booked, not refused.
    if (answer.status === 409 && answer.body.code === 'IDEMPOTENCY_CONFLICT') {
      log('info', 'Already booked with earlier details', { shop: shop.id, ref });
      markBooked(shop, ref, '');
      return { sent: true, orderNo: null, repeat: true };
    }
    if (answer.status >= 400) {
      const why = `${answer.body.code ?? answer.status}: ${answer.body.message ?? 'refused'}`;
      await flag(why);
      log('warn', 'The platform refused the order', { shop: shop.id, ref, why });
      return { sent: false, reason: why };
    }
    log('info', 'Order sent', { shop: shop.id, ref, orderNo: answer.body.orderNo });
    markBooked(shop, ref, answer.body.orderNo ?? '');
    return { sent: true, orderNo: answer.body.orderNo };
  }

  async function cancelOrder(shop: Shop, externalRef: string) {
    const key = open(shop.platformKey);
    if (!key) return { cancelled: false };
    const answer = await platform.cancelOrder(key, externalRef).catch((e: Error) => {
      throw new RetryLater(e.message);
    });
    if (answer.status >= 500 || answer.status === 429) throw new RetryLater(`The platform answered ${answer.status}`);
    // 404: never sent (or sent under another reference); 409: already on the road. Both are for staff, not a retry.
    if (answer.status >= 400) log('warn', 'The platform did not cancel the order', { shop: shop.id, ref: externalRef, code: answer.body.code });
    return { cancelled: answer.status < 300 };
  }

  const shopify = (shop: Shop) => {
    const token = open(shop.shopifyToken);
    if (!token) throw new HttpError(409, 'The app is not installed on this shop');
    return new ShopifyAdmin(shopifyBase(shop.domain), token, fetchImpl);
  };
  const woo = (shop: Shop) => {
    const key = open(shop.wooKey);
    const secret = open(shop.wooSecret);
    if (!key || !secret) throw new HttpError(409, 'The shop has no REST key for the connector');
    return new WooApi(shop.domain, key, secret, fetchImpl);
  };

  /**
   * Runs a call to a store's API. One the store says to retry (throttled, down) becomes a retry of the whole delivery;
   * one it refuses outright is logged and answered, since sending it again would be refused again.
   */
  async function storeCall<T>(fn: () => Promise<T>): Promise<T | { ok: false; error: string }> {
    try {
      return await fn();
    } catch (e) {
      if ((e instanceof ShopifyError || e instanceof WooError) && !e.retry) {
        log('error', 'The store refused the update', { why: e.message });
        return { ok: false, error: e.message };
      }
      if (e instanceof HttpError) throw e;
      throw new RetryLater((e as Error).message);
    }
  }

  async function shopifyWebhook(req: IncomingMessage, raw: Buffer, claim: () => void) {
    if (!config.shopify) throw new HttpError(404, 'Shopify is not set up');
    if (!shopifyWebhookOk(raw, header(req, 'x-shopify-hmac-sha256'), config.shopify.clientSecret)) throw new HttpError(401, 'Bad signature');
    claim();
    const domain = header(req, 'x-shopify-shop-domain') ?? '';
    const topic = header(req, 'x-shopify-topic') ?? '';
    const shop = store.shop(`shopify:${domain}`);
    // Compliance webhooks: the connector keeps no shopper data beyond what is in flight; a shop's own data goes on request.
    if (topic === 'customers/data_request' || topic === 'customers/redact') return { ok: true };
    if (topic === 'shop/redact') {
      store.remove(`shopify:${domain}`);
      return { ok: true };
    }
    if (!shop) throw new HttpError(404, 'Unknown shop');
    const body = JSON.parse(raw.toString('utf8')) as ShopifyOrder;
    if (topic === 'app/uninstalled') {
      store.update(shop.id, (s) => ({ ...s, shopifyToken: null }));
      return { ok: true };
    }
    const flag = async (problem: string) => {
      await storeCall(() => shopify(shop).flag(String(body.id), 'delivery-not-booked'));
      log('warn', 'Flagged on Shopify', { shop: shop.id, order: body.id, problem });
    };
    // A paid order is booked when it is paid; a cash on delivery one when it is placed, since it is paid only at the door.
    if (topic === 'orders/paid' || (topic === 'orders/create' && isCashOnDelivery(body))) {
      const order = fromShopifyOrder(body, shop.settings.hubs);
      return order ? sendOrder(shop, order, flag) : { sent: false, reason: 'Not delivered in India' };
    }
    if (topic === 'orders/cancelled') return cancelOrder(shop, `shopify-${body.id}`);
    return { ok: true, ignored: topic };
  }

  async function wooWebhook(req: IncomingMessage, raw: Buffer, shopKey: string, claim: () => void) {
    const shop = store.shop(`woo:${shopKey}`);
    if (!shop) throw new HttpError(404, 'Unknown shop');
    // WooCommerce pings a new webhook with a form body and no signature.
    if (!header(req, 'x-wc-webhook-signature') && /^webhook_id=\d+$/.test(raw.toString('utf8'))) return { ok: true };
    const secret = open(shop.wooWebhookSecret);
    if (!secret || !wooWebhookOk(raw, header(req, 'x-wc-webhook-signature'), secret)) throw new HttpError(401, 'Bad signature');
    claim();
    const body = JSON.parse(raw.toString('utf8')) as WooOrder;
    const flag = async (problem: string) => {
      await storeCall(() => woo(shop).note(String(body.id), `Delivery not booked: ${problem}`, false));
    };
    if (body.status === 'cancelled') return cancelOrder(shop, `woo-${shopKey}-${body.id}`);
    if (!WOO_READY.has(body.status)) return { sent: false, reason: `Waiting: the order is ${body.status}` };
    const order = fromWooOrder(body, shopKey, shop.settings.hubs);
    return order ? sendOrder(shop, order, flag) : { sent: false, reason: 'Not delivered in India' };
  }

  // ---- status back to the store ----

  interface PlatformEvent {
    type: string;
    /** Rises with every event; of two about one order, the higher is the later change. */
    sequence?: number;
    data: { order?: { externalRef?: string | null; orderNo?: string }; trip?: { tripNo?: string; milestone?: string; trackingUrl?: string | null } };
  }

  async function platformEvent(req: IncomingMessage, raw: Buffer, shopId: string, claim: () => void) {
    const shop = store.shop(shopId);
    if (!shop) throw new HttpError(404, 'Unknown shop');
    const secret = open(shop.platformEventSecret);
    const sig = { id: header(req, 'webhook-id'), timestamp: header(req, 'webhook-timestamp'), signature: header(req, 'webhook-signature') };
    if (!secret || !platformEventOk(sig, raw, secret)) throw new HttpError(401, 'Bad signature');
    claim();
    const event = JSON.parse(raw.toString('utf8')) as PlatformEvent;
    const ref = event.data.order?.externalRef ?? '';
    const storeId = shop.kind === 'shopify' ? /^shopify-(\d+)$/.exec(ref)?.[1] : new RegExp(`^woo-${shopId.slice(4).replace(/[^A-Za-z0-9-]/g, '')}-(\\d+)$`).exec(ref)?.[1];
    if (!storeId) return { ok: true, ignored: 'Not an order of this store' };
    const sequence = typeof event.sequence === 'number' && Number.isSafeInteger(event.sequence) ? event.sequence : null;
    // A trip status retried late, after a newer one was written, would set the shopper's view back: skip it.
    if (sequence != null && event.type.startsWith('trip.') && (shop.sequences?.[storeId] ?? 0) > sequence) {
      return { ok: true, ignored: 'Older than a status already written' };
    }
    const result = await writeStatus(shop, storeId, event);
    // Only trip statuses are compared, so only they are kept: an order event (a slot change) numbered above a trip move
    // that committed later must not hide that move (review of L38).
    if (sequence != null && event.type.startsWith('trip.')) {
      // Saved onto the shop as it is now, keeping the higher of the two: another event may have been written meanwhile.
      store.update(shop.id, (s) => ({ ...s, sequences: remember(s.sequences, storeId, Math.max(s.sequences?.[storeId] ?? 0, sequence)) }));
    }
    return result;
  }

  async function writeStatus(shop: Shop, storeId: string, event: PlatformEvent) {
    const trip = event.data.trip ?? {};
    const milestone = event.type === 'order.delivered' ? 'delivered' : event.type === 'order.returned' ? 'returned' : event.type === 'order.cancelled' ? 'cancelled' : trip.milestone;
    const words = milestone ? MILESTONE_TEXT[milestone] : undefined;
    if (shop.kind === 'shopify') return shopifyStatus(shop, storeId, event, milestone);
    return storeCall(async () => {
      const api = woo(shop);
      if (event.type === 'trip.assigned' && trip.trackingUrl) await api.update(storeId, { meta_data: [{ key: '_lms_tracking_url', value: trip.trackingUrl }] });
      if (words && (event.type === 'trip.assigned' || event.type === 'trip.status_changed' || event.type === 'order.cancelled')) {
        await api.note(storeId, trip.trackingUrl && event.type === 'trip.assigned' ? `${words}. Track it: ${trip.trackingUrl}` : words, true);
      }
      if (event.type === 'order.delivered') await api.update(storeId, { status: 'completed' });
      if (event.type === 'order.returned') await api.note(storeId, `${MILESTONE_TEXT.returned}.`, false);
      return { ok: true };
    });
  }

  async function shopifyStatus(shop: Shop, orderId: string, event: PlatformEvent, milestone: string | undefined) {
    const trip = event.data.trip ?? {};
    return storeCall(async () => {
      const api = shopify(shop);
      let fulfilment: string | null = shop.fulfilments[orderId] ?? null;
      if (!fulfilment && (event.type === 'trip.assigned' || event.type === 'trip.status_changed')) {
        fulfilment = await api.fulfil(orderId, { company: shop.settings.carrierName, number: trip.tripNo ?? event.data.order?.orderNo ?? orderId, url: trip.trackingUrl ?? null });
        const made = fulfilment;
        // Saved onto the shop as it is now: other deliveries may have changed it during the call to Shopify.
        if (made) store.update(shop.id, (s) => ({ ...s, fulfilments: { ...s.fulfilments, [orderId]: made } }));
      }
      const status = milestone ? SHOPIFY_EVENT[milestone] : undefined;
      if (fulfilment && status && event.type !== 'order.delivered') await api.fulfilmentEvent(fulfilment, status, MILESTONE_TEXT[milestone ?? ''] ?? status);
      if (event.type === 'order.cancelled' || event.type === 'order.returned') await api.flag(orderId, event.type === 'order.cancelled' ? 'delivery-cancelled' : 'delivery-returned');
      return { ok: true, fulfilment };
    });
  }

  // ---- install ----

  async function shopifyInstall(q: URLSearchParams) {
    if (!config.shopify) throw new HttpError(404, 'Shopify is not set up');
    const shop = q.get('shop');
    if (!shopDomainOk(shop) || !shopifyQueryOk(q, config.shopify.clientSecret)) throw new HttpError(400, 'Open the app from your Shopify admin');
    const url = authorizeUrl(shopifyBase(shop), config.shopify.clientId, `${config.publicUrl}/shopify/callback`, installState(shop, config.shopify.clientSecret));
    return { redirect: url };
  }

  async function shopifyCallback(q: URLSearchParams) {
    if (!config.shopify) throw new HttpError(404, 'Shopify is not set up');
    const shop = q.get('shop');
    const code = q.get('code');
    if (!shopDomainOk(shop) || !code || !shopifyQueryOk(q, config.shopify.clientSecret) || !installStateOk(q.get('state'), shop, config.shopify.clientSecret)) {
      throw new HttpError(400, 'This install link is not valid or has expired: open the app from your Shopify admin again');
    }
    const token = await ShopifyAdmin.exchangeCode(shopifyBase(shop), config.shopify.clientId, config.shopify.clientSecret, code, fetchImpl);
    const id = `shopify:${shop}`;
    const before = store.shop(id);
    const saved: Shop = before
      ? { ...before, shopifyToken: sealer.seal(token) }
      : {
          id, kind: 'shopify', domain: shop, platformKey: null, platformEventSecret: null, shopifyToken: sealer.seal(token), wooKey: null, wooSecret: null,
          wooWebhookSecret: null, settings: { ...DEFAULT_SETTINGS }, fulfilments: {}, installedAt: new Date().toISOString(),
        };
    store.save(saved);
    await new ShopifyAdmin(shopifyBase(shop), token, fetchImpl).subscribe(`${config.publicUrl}/shopify/webhooks`);
    log('info', 'Shopify app installed', { shop });
    return { text: 'Installed. Your logistics operator will connect the store to your account and choose its hubs.' };
  }

  // ---- routing ----

  /**
   * Runs a delivery once: a repeat answers as before without redoing it; a failure is forgotten so the retry runs.
   * The handler calls `claim` once the signature is good, and only then is the delivery id marked as seen: an unsigned
   * request carrying a real delivery's id must neither be answered 200 nor make the real one look like a repeat.
   */
  async function once<T>(deliveryId: string | undefined, fn: (claim: () => void) => Promise<T>): Promise<T | { ok: true; repeat: true }> {
    let claimed = false;
    const claim = () => {
      if (!deliveryId) return;
      if (!store.firstSeen(deliveryId)) throw new Repeat();
      claimed = true;
    };
    try {
      return await fn(claim);
    } catch (e) {
      if (e instanceof Repeat) return { ok: true, repeat: true };
      if (claimed && deliveryId) store.forget(deliveryId);
      throw e;
    }
  }

  return async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://connector');
    const path = url.pathname;
    try {
      if (req.method === 'GET' && path === '/healthz') return send(res, 200, 'ok');
      if (req.method === 'GET' && path === '/shopify/install') {
        const r = await shopifyInstall(url.searchParams);
        return send(res, 302, '', { location: r.redirect });
      }
      if (req.method === 'GET' && path === '/shopify/callback') return send(res, 200, (await shopifyCallback(url.searchParams)).text);
      if (req.method !== 'POST') throw new HttpError(404, 'Not found');
      const raw = await readBody(req);
      if (path === '/shopify/webhooks') {
        const id = header(req, 'x-shopify-event-id') ?? header(req, 'x-shopify-webhook-id');
        return send(res, 200, await once(id && `shopify:${id}`, (claim) => shopifyWebhook(req, raw, claim)));
      }
      const wooMatch = /^\/woocommerce\/([A-Za-z0-9-]{1,40})\/webhooks$/.exec(path);
      if (wooMatch) {
        const id = header(req, 'x-wc-webhook-delivery-id');
        return send(res, 200, await once(id && `woo:${wooMatch[1]}:${id}`, (claim) => wooWebhook(req, raw, wooMatch[1], claim)));
      }
      const eventMatch = /^\/events\/((?:shopify|woo):[A-Za-z0-9.-]{1,80})$/.exec(path);
      if (eventMatch) {
        const id = header(req, 'webhook-id');
        return send(res, 200, await once(id && `event:${eventMatch[1]}:${id}`, (claim) => platformEvent(req, raw, eventMatch[1], claim)));
      }
      throw new HttpError(404, 'Not found');
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { message: e.message });
      if (e instanceof RetryLater) {
        log('warn', 'Will be retried', { path, why: e.message });
        return send(res, 503, { message: 'Try again later' });
      }
      if (e instanceof SyntaxError) return send(res, 400, { message: 'Not JSON' });
      log('error', 'Failed', { path, why: (e as Error).message });
      return send(res, 500, { message: 'Failed' });
    }
  };
}
