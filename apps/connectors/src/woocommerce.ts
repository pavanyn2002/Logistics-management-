import { moneyToPaise, type StoreOrder } from './orders.js';

/**
 * WooCommerce (PRD STF-5): the store sends order webhooks to the connector (WooCommerce → Settings → Advanced →
 * Webhooks, topic "Order updated", signed with a secret); orders that are paid or cash on delivery ("processing")
 * become platform orders. Status events come back as order notes the shopper sees, the tracking link in the order's
 * meta, and "completed" when delivered. The companion plugin (`woocommerce-plugin/`) puts the slot picker in the
 * checkout and saves the shopper's choice in the order's meta (`_lms_slot_id`, `_lms_hold_id`, `_lms_hub_code`).
 */

interface WooAddress { first_name?: string; last_name?: string; company?: string; address_1?: string; address_2?: string; city?: string; state?: string; postcode?: string; country?: string; phone?: string }

/** The fields of WooCommerce's order webhook payload the connector reads. */
export interface WooOrder {
  id: number;
  number?: string;
  status: string;
  date_created_gmt?: string;
  total?: string;
  /** The payment gateway: `cod` for WooCommerce's cash on delivery. */
  payment_method?: string;
  shipping?: WooAddress;
  billing?: WooAddress;
  line_items: Array<{ quantity: number; meta_data?: Array<{ key: string; value: unknown }> }>;
  shipping_lines?: Array<{ method_id?: string; instance_id?: string }>;
  meta_data?: Array<{ key: string; value: unknown }>;
}

/** Orders in these states are ready to deliver: paid, or cash on delivery (which WooCommerce also puts in "processing"). */
export const WOO_READY = new Set(['processing']);

const meta = (o: WooOrder, key: string) => {
  const v = o.meta_data?.find((m) => m.key === key)?.value;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};

/** The store order for a WooCommerce order (`site` is the shop's id), or null when it does not ship to India. */
export function fromWooOrder(o: WooOrder, site: string, hubs: Record<string, string>): StoreOrder | null {
  const a = o.shipping?.address_1 ? o.shipping : o.billing;
  if (!a || (a.country && a.country !== 'IN')) return null;
  const method = o.shipping_lines?.[0];
  const byMethod = method ? (hubs[`${method.method_id}:${method.instance_id}`] ?? hubs[method.method_id ?? ''] ?? null) : null;
  return {
    externalRef: `woo-${site}-${o.id}`,
    label: `#${o.number ?? o.id}`,
    address: {
      name: [a.first_name, a.last_name].filter(Boolean).join(' ') || a.company || 'Customer',
      line1: a.address_1 ?? '', line2: a.address_2 ?? '', city: a.city ?? '', state: a.state ?? '', zip: a.postcode ?? '',
      phone: o.shipping?.phone || o.billing?.phone || '',
    },
    items: o.line_items.map((i) => ({ quantity: i.quantity, grams: null, shipped: true })),
    hubCode: meta(o, '_lms_hub_code') ?? byMethod,
    slotId: meta(o, '_lms_slot_id'),
    holdId: meta(o, '_lms_hold_id'),
    valueRupees: Number(o.total ?? 0) || 0,
    codPaise: o.payment_method === 'cod' ? (moneyToPaise(o.total) ?? 0) : 0,
    placedAt: new Date(o.date_created_gmt ? `${o.date_created_gmt.replace(/Z?$/, '')}Z` : Date.now()),
  };
}

export class WooError extends Error {
  constructor(message: string, readonly retry: boolean) {
    super(message);
  }
}

/** The store's REST API (`/wp-json/wc/v3`), with a REST key the merchant made for the connector (read and write). */
export class WooApi {
  constructor(private readonly site: string, private readonly key: string, private readonly secret: string, private readonly fetchImpl: typeof fetch = fetch) {}

  private async call(method: string, path: string, body: unknown) {
    const res = await this.fetchImpl(new URL(`/wp-json/wc/v3${path}`, this.site), {
      method,
      headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${this.key}:${this.secret}`).toString('base64')}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new WooError(`WooCommerce answered ${res.status}`, res.status === 429 || res.status >= 500);
    return res.json().catch(() => ({}));
  }

  /** A note on the order; `forShopper` sends it to the shopper too. */
  note(orderId: string, note: string, forShopper: boolean) {
    return this.call('POST', `/orders/${encodeURIComponent(orderId)}/notes`, { note, customer_note: forShopper });
  }

  update(orderId: string, change: { status?: string; meta_data?: Array<{ key: string; value: string }> }) {
    return this.call('PUT', `/orders/${encodeURIComponent(orderId)}`, change);
  }
}
