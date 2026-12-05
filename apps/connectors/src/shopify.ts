import { createHmac, randomBytes } from 'node:crypto';
import { moneyToPaise, type StoreOrder } from './orders.js';
import { sameText } from './signatures.js';

/**
 * Shopify (PRD STF-4): the app a merchant installs. Paid orders come in by webhook and become platform orders; the
 * platform's status events become a fulfilment with tracking and fulfilment events on the Shopify order. Slots are offered
 * with the embedded picker on the cart page, saved as cart attributes (`delivery_slot`, `delivery_hold`, `delivery_hub`),
 * which arrive on the order as note attributes; Shopify Plus stores can place it in checkout with a checkout extension.
 */

export const SHOPIFY_API_VERSION = '2025-10';
export const SHOPIFY_SCOPES = 'read_orders,write_orders,read_locations,read_merchant_managed_fulfillment_orders,write_merchant_managed_fulfillment_orders';

/** Only a real myshopify.com domain: it becomes part of every address the connector calls. */
export const shopDomainOk = (shop: string | null | undefined): shop is string => !!shop && /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/.test(shop);

interface ShopifyAddress {
  name?: string | null; first_name?: string | null; last_name?: string | null; address1?: string | null; address2?: string | null;
  city?: string | null; province_code?: string | null; zip?: string | null; phone?: string | null; latitude?: number | null; longitude?: number | null;
  country_code?: string | null;
}

/** The fields of Shopify's order webhook payload the connector reads. */
/** The webhooks the app subscribes to. */
export const SHOPIFY_TOPICS = ['ORDERS_CREATE', 'ORDERS_PAID', 'ORDERS_CANCELLED', 'APP_UNINSTALLED'];

export interface ShopifyOrder {
  id: number;
  name: string;
  created_at: string;
  phone?: string | null;
  total_price?: string;
  /** What is still to pay: less than the total when part was paid by a gift card. */
  total_outstanding?: string;
  location_id?: number | null;
  shipping_address?: ShopifyAddress | null;
  line_items: Array<{ quantity: number; grams?: number | null; requires_shipping?: boolean }>;
  note_attributes?: Array<{ name: string; value: string }>;
  /** The payment methods used: a manual "Cash on Delivery (COD)" method for orders paid at the door. */
  payment_gateway_names?: string[];
}

/** Whether the shopper pays at the door: Shopify's manual cash on delivery method, however the store named it. */
export function isCashOnDelivery(o: ShopifyOrder): boolean {
  return (o.payment_gateway_names ?? []).some((g) => /cash on delivery|\bcod\b/i.test(g));
}

const attr = (o: ShopifyOrder, name: string) => o.note_attributes?.find((a) => a.name === name)?.value?.trim() || null;

/** The store order for a Shopify order, or null when it does not ship to an address in India. */
export function fromShopifyOrder(o: ShopifyOrder, hubs: Record<string, string>): StoreOrder | null {
  const a = o.shipping_address;
  if (!a || (a.country_code && a.country_code !== 'IN')) return null;
  return {
    externalRef: `shopify-${o.id}`,
    label: o.name,
    address: {
      name: a.name || [a.first_name, a.last_name].filter(Boolean).join(' ') || 'Customer',
      line1: a.address1 ?? '', line2: a.address2 ?? '', city: a.city ?? '', state: a.province_code ?? '', zip: a.zip ?? '',
      phone: a.phone || o.phone || '', lat: a.latitude ?? null, lng: a.longitude ?? null,
    },
    items: o.line_items.map((i) => ({ quantity: i.quantity, grams: i.grams ?? null, shipped: i.requires_shipping !== false })),
    hubCode: attr(o, 'delivery_hub') ?? (o.location_id != null ? (hubs[String(o.location_id)] ?? null) : null),
    slotId: attr(o, 'delivery_slot'),
    holdId: attr(o, 'delivery_hold'),
    valueRupees: Number(o.total_price ?? 0) || 0,
    codPaise: isCashOnDelivery(o) ? (moneyToPaise(o.total_outstanding) ?? moneyToPaise(o.total_price) ?? 0) : 0,
    placedAt: new Date(o.created_at),
  };
}

// ---------- install (OAuth) ----------

/** How long an install link stays good. */
const STATE_TTL_MS = 10 * 60_000;

/** A state value bound to the shop and signed, so the callback needs nothing stored. */
export function installState(shop: string, appSecret: string, now = Date.now()): string {
  const body = `${randomBytes(12).toString('hex')}.${shop}.${now + STATE_TTL_MS}`;
  return `${body}.${createHmac('sha256', appSecret).update(body).digest('hex')}`;
}

export function installStateOk(state: string | null, shop: string, appSecret: string, now = Date.now()): boolean {
  if (!state) return false;
  const parts = state.split('.');
  const sig = parts.pop() ?? '';
  const body = parts.join('.');
  const expires = Number(parts[parts.length - 1]);
  const stateShop = parts.slice(1, -1).join('.');
  return stateShop === shop && expires > now && sameText(createHmac('sha256', appSecret).update(body).digest('hex'), sig);
}

export function authorizeUrl(base: string, clientId: string, redirectUri: string, state: string): string {
  const u = new URL('/admin/oauth/authorize', base);
  u.search = new URLSearchParams({ client_id: clientId, scope: SHOPIFY_SCOPES, redirect_uri: redirectUri, state }).toString();
  return u.href;
}

// ---------- the Admin API ----------

type Fetch = typeof fetch;

export class ShopifyError extends Error {
  constructor(message: string, readonly retry: boolean) {
    super(message);
  }
}

/** Shopify's Admin GraphQL API for one installed shop. `base` is https://<shop> (a fake server in tests). */
export class ShopifyAdmin {
  constructor(private readonly base: string, private readonly token: string, private readonly fetchImpl: Fetch = fetch) {}

  static async exchangeCode(base: string, clientId: string, clientSecret: string, code: string, fetchImpl: Fetch = fetch): Promise<string> {
    const res = await fetchImpl(new URL('/admin/oauth/access_token', base), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string };
    if (!res.ok || !body.access_token) throw new ShopifyError(`Shopify refused the install (${res.status})`, false);
    return body.access_token;
  }

  async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await this.fetchImpl(new URL(`/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, this.base), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Shopify-Access-Token': this.token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 429 || res.status >= 500) throw new ShopifyError(`Shopify answered ${res.status}`, true);
    const body = (await res.json().catch(() => ({}))) as { data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }> };
    if (!res.ok || body.errors?.length) {
      const throttled = body.errors?.some((e) => e.extensions?.code === 'THROTTLED');
      throw new ShopifyError(`Shopify: ${body.errors?.map((e) => e.message).join('; ') ?? res.status}`, throttled === true);
    }
    return body.data as T;
  }

  /** Subscribes the shop's order webhooks to the connector (orders/create only books cash on delivery orders). */
  async subscribe(callbackUrl: string) {
    for (const topic of SHOPIFY_TOPICS) {
      const d = await this.graphql<{ webhookSubscriptionCreate: { userErrors: Array<{ message: string }> } }>(
        `mutation($topic: WebhookSubscriptionTopic!, $url: URL!) { webhookSubscriptionCreate(topic: $topic, webhookSubscription: { callbackUrl: $url, format: JSON }) { userErrors { message } } }`,
        { topic, url: callbackUrl },
      );
      const errors = d.webhookSubscriptionCreate.userErrors.filter((e) => !/already been taken/i.test(e.message));
      if (errors.length) throw new ShopifyError(`Shopify: ${errors.map((e) => e.message).join('; ')}`, false);
    }
  }

  /**
   * Fulfils what is still open on the order, with the tracking link, and tells the shopper. Returns the fulfilment id.
   * When nothing is open the order was fulfilled already, by this connector (its note of it lost) or by hand: that
   * fulfilment is answered, so the status events still reach it.
   */
  async fulfil(orderId: string, tracking: { company: string; number: string; url: string | null }): Promise<string | null> {
    const d = await this.graphql<{ order: { fulfillmentOrders: { nodes: Array<{ id: string; status: string }> }; fulfillments?: Array<{ id: string; status: string }> } | null }>(
      `query($id: ID!) { order(id: $id) { fulfillmentOrders(first: 10) { nodes { id status } } fulfillments(first: 5) { id status } } }`,
      { id: `gid://shopify/Order/${orderId}` },
    );
    const open = (d.order?.fulfillmentOrders.nodes ?? []).filter((f) => f.status === 'OPEN' || f.status === 'IN_PROGRESS');
    if (open.length === 0) return (d.order?.fulfillments ?? []).find((f) => f.status === 'SUCCESS')?.id ?? null;
    const r = await this.graphql<{ fulfillmentCreate: { fulfillment: { id: string } | null; userErrors: Array<{ message: string }> } }>(
      `mutation($f: FulfillmentInput!) { fulfillmentCreate(fulfillment: $f) { fulfillment { id } userErrors { message } } }`,
      {
        f: {
          lineItemsByFulfillmentOrder: open.map((f) => ({ fulfillmentOrderId: f.id })),
          trackingInfo: { company: tracking.company, number: tracking.number, ...(tracking.url ? { url: tracking.url } : {}) },
          notifyCustomer: true,
        },
      },
    );
    if (r.fulfillmentCreate.userErrors.length) throw new ShopifyError(`Shopify: ${r.fulfillmentCreate.userErrors.map((e) => e.message).join('; ')}`, false);
    return r.fulfillmentCreate.fulfillment?.id ?? null;
  }

  async fulfilmentEvent(fulfillmentId: string, status: string, message: string) {
    const r = await this.graphql<{ fulfillmentEventCreate: { userErrors: Array<{ message: string }> } }>(
      `mutation($e: FulfillmentEventInput!) { fulfillmentEventCreate(fulfillmentEvent: $e) { userErrors { message } } }`,
      { e: { fulfillmentId, status, message } },
    );
    if (r.fulfillmentEventCreate.userErrors.length) throw new ShopifyError(`Shopify: ${r.fulfillmentEventCreate.userErrors.map((e) => e.message).join('; ')}`, false);
  }

  /** Tags the order and adds a line to its note, for things the merchant should see (an order not sent, a cancellation). */
  async flag(orderId: string, tag: string) {
    await this.graphql(`mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`, { id: `gid://shopify/Order/${orderId}`, tags: [tag] });
  }
}
