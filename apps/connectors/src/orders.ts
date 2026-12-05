import type { ShopSettings } from './store.js';
import { gstStateCode } from './states.js';

/** A store's order, in the few fields the platform needs, whichever store it came from. */
export interface StoreOrder {
  /** The platform reference: `shopify-<id>` or `woo-<site>-<id>`; the platform makes one order per reference. */
  externalRef: string;
  /** What the merchant calls it (#1001). */
  label: string;
  address: { name: string; line1: string; line2: string; city: string; state: string; zip: string; phone: string; lat?: number | null; lng?: number | null };
  items: Array<{ quantity: number; grams: number | null; shipped: boolean }>;
  /** The hub the store chose, if any (from the slot picker or the store's location). */
  hubCode: string | null;
  slotId: string | null;
  holdId: string | null;
  valueRupees: number;
  /** The amount the driver takes at the door for the store (cash on delivery), in paise; 0 when it is paid. */
  codPaise: number;
  /** When the shopper placed it: the reporting time counts from here, so a retried webhook sends the same request. */
  placedAt: Date;
}

const SLOT_ID = /^[0-9a-fA-F-]{36}@\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const HUB_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

/** A store's money figure ("1499.5", "1,499.50") in paise, without floating point; null when it is not a figure. */
export function moneyToPaise(raw: string | null | undefined): number | null {
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec((raw ?? '').replace(/,/g, '').trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
}

const clip = (s: string, max: number) => s.trim().replace(/\s+/g, ' ').slice(0, max);

/** A phone number as the platform takes it: digits, with India's code dropped from a 12-digit number. */
export function phoneDigits(raw: string): string | null {
  let d = raw.replace(/\D+/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d.length >= 10 && d.length <= 15 ? d : null;
}

export type OrderPlan = { skip: string } | { problems: string[] } | { body: Record<string, unknown> };

/**
 * The platform order for a store's order, or why it is skipped (nothing to ship) or cannot be sent (the merchant must fix
 * the order or the connector's settings). Pure: the same input always gives the same order, so a retried webhook sends
 * the same request and the platform's idempotency holds.
 */
export function platformOrder(o: StoreOrder, s: ShopSettings): OrderPlan {
  const shipped = o.items.filter((i) => i.shipped && i.quantity > 0);
  if (shipped.length === 0) return { skip: 'Nothing in the order needs delivering' };
  const problems: string[] = [];
  const state = gstStateCode(o.address.state);
  if (!state) problems.push(`The delivery state "${o.address.state}" is not an Indian state`);
  const line = clip([o.address.line1, o.address.line2].filter(Boolean).join(', '), 300);
  if (line.length < 2) problems.push('The delivery address is empty');
  if (clip(o.address.city, 80).length < 2) problems.push('The delivery city is empty');
  const hubCode = o.hubCode ?? s.defaultHubCode;
  if (!hubCode || !HUB_CODE.test(hubCode)) problems.push('No hub for this order: set the default hub, or map the store location to a hub');
  if (problems.length) return { problems };

  const grams = shipped.reduce((sum, i) => sum + (i.grams && i.grams > 0 ? i.grams : s.gramsPerItem) * i.quantity, 0);
  const packages = shipped.reduce((sum, i) => sum + i.quantity, 0);
  const pin = o.address.zip.replace(/\s+/g, '');
  const phone = phoneDigits(o.address.phone);
  const slot = o.slotId && SLOT_ID.test(o.slotId) ? o.slotId : null;
  const body: Record<string, unknown> = {
    externalRef: o.externalRef,
    hubCode,
    serviceType: s.serviceType,
    dropName: clip(o.address.name, 160).padEnd(2, '.'),
    dropAddress: line,
    dropCity: clip(o.address.city, 80),
    dropState: state,
    material: clip(s.material, 160),
    weightKg: Math.min(80_000, Math.max(1, Math.ceil(grams / 1000))),
    packages: Math.min(100_000, packages),
    vehicleType: s.vehicleType,
    reportingAt: new Date(o.placedAt.getTime() + s.leadMinutes * 60_000).toISOString(),
    notes: clip(`Store order ${o.label}`, 500),
    declaredValueRupees: Math.max(0, Math.floor(o.valueRupees)),
  };
  if (/^[1-9][0-9]{5}$/.test(pin)) body.dropPincode = pin;
  if (phone) body.consigneePhone = phone;
  if (o.address.lat != null && o.address.lng != null) Object.assign(body, { dropLat: o.address.lat, dropLng: o.address.lng });
  if (o.codPaise > 0) body.codPaise = o.codPaise;
  if (slot) {
    body.slotId = slot;
    if (o.holdId && UUID.test(o.holdId)) body.slotHoldId = o.holdId;
  }
  return { body };
}

/** The platform's trip milestones in words a shopper reads on the store's order page. */
export const MILESTONE_TEXT: Record<string, string> = {
  assigned: 'A delivery partner is assigned',
  at_pickup: 'The delivery partner is collecting your order',
  picked_up: 'Your order has been picked up',
  in_transit: 'Your order is on the way',
  at_drop: 'The delivery partner has arrived',
  delivered: 'Delivered',
  held: 'The delivery is held: we will be in touch',
  returning: 'The delivery could not be made and is coming back',
  returned: 'The order came back to the store',
  cancelled: 'The delivery was cancelled',
};

/** Shopify fulfilment event statuses for the platform's milestones (none for milestones Shopify has no word for). */
export const SHOPIFY_EVENT: Record<string, string> = {
  at_pickup: 'READY_FOR_PICKUP',
  picked_up: 'PICKED_UP',
  in_transit: 'IN_TRANSIT',
  at_drop: 'OUT_FOR_DELIVERY',
  delivered: 'DELIVERED',
  held: 'DELAYED',
  returning: 'ATTEMPTED_DELIVERY',
  returned: 'FAILURE',
};
