import { createHmac } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { safeEqual } from '../common/crypto';
import { CarrierAdapter, CarrierBooked, CarrierConfig, CarrierError, CarrierJob, CarrierQuote, CarrierState, CarrierUpdate, indianPhone, rupeesToPaise } from './types';

/**
 * Borzo (formerly WeFast) Business API, India (PRD CAR-2). Docs: https://borzodelivery.com/in/business-api/doc
 * (API 1.6 as in Borzo's India Postman collection; read 3 Dec 2026). ⚠ To confirm with a Borzo test account (task L9
 * live check): the callback signature's encoding, and the cancel and order-lookup calls, which the docs read so far
 * did not show verbatim.
 */
const HOSTS = { test: 'https://robotapitest-in.borzodelivery.com', production: 'https://robot-in.borzodelivery.com' } as const;
const TIMEOUT_MS = 15_000;

/** Borzo India vehicle types and what each carries. */
const BORZO_VEHICLES: Record<number, { name: string; maxKg: number }> = {
  1: { name: 'Mini 3-wheeler', maxKg: 100 },
  2: { name: 'Tata Ace 8 ft', maxKg: 1000 },
  3: { name: 'Tata Ace 7 ft', maxKg: 750 },
  5: { name: 'Tempo', maxKg: 200 },
  8: { name: 'Motorbike', maxKg: 20 },
};
const DEFAULT_VEHICLES: Record<string, number> = { TWO_WHEELER: 8, THREE_WHEELER: 1, TATA_ACE: 3, PICKUP_8FT: 2 };

interface BorzoConfig {
  authToken: string;
  environment: keyof typeof HOSTS;
  apiVersion: string;
  /** Our vehicle type code to Borzo's vehicle_type_id. */
  vehicleTypes: Record<string, number>;
  paymentMethod: 'balance' | 'bank_card';
}

/** Borzo's delivery (drop point) statuses to ours. Unlisted ones (delayed, reattempts in progress) change nothing. */
const DELIVERY_STATES: Record<string, CarrierState> = {
  invalid: 'SEARCHING', draft: 'SEARCHING', planned: 'SEARCHING',
  courier_assigned: 'COURIER_ASSIGNED', courier_departed: 'COURIER_ASSIGNED',
  courier_at_pickup: 'AT_PICKUP',
  parcel_picked_up: 'PICKED_UP', active: 'PICKED_UP',
  courier_arrived: 'AT_DROP',
  finished: 'DELIVERED', reattempt_finished: 'DELIVERED',
  canceled: 'CANCELLED', deleted: 'CANCELLED',
  return_planned: 'RETURNED', return_courier_assigned: 'RETURNED', return_courier_departed: 'RETURNED',
  return_courier_picked_up: 'RETURNED', return_finished: 'RETURNED',
};
const ORDER_STATES: Record<string, CarrierState> = { new: 'SEARCHING', available: 'SEARCHING', reactivated: 'SEARCHING', active: 'COURIER_ASSIGNED', completed: 'DELIVERED', canceled: 'CANCELLED' };

/** Our state from Borzo's order status and its drop point's delivery status (the order's own status wins on cancel). */
export function borzoState(orderStatus: string | null, deliveryStatus: string | null): CarrierState | null {
  if (orderStatus === 'canceled') return 'CANCELLED';
  if (deliveryStatus && DELIVERY_STATES[deliveryStatus]) return DELIVERY_STATES[deliveryStatus];
  if (deliveryStatus) return null;
  return orderStatus ? (ORDER_STATES[orderStatus] ?? null) : null;
}

type Json = Record<string, unknown>;
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

const str = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));

export class BorzoCarrier implements CarrierAdapter {
  readonly code = 'borzo';
  readonly name = 'Borzo';
  readonly testOnly = false;

  constructor(private readonly http: FetchLike = (url, init) => fetch(url, init)) {}

  checkConfig(config: CarrierConfig): CarrierConfig {
    if (typeof config.authToken !== 'string' || config.authToken.trim().length < 8) throw new CarrierError('authToken is the API token from the Borzo business account', true);
    const environment = config.environment ?? 'test';
    if (environment !== 'test' && environment !== 'production') throw new CarrierError('environment is test or production', true);
    const vehicleTypes = (config.vehicleTypes ?? DEFAULT_VEHICLES) as Record<string, unknown>;
    if (typeof vehicleTypes !== 'object' || Array.isArray(vehicleTypes)) throw new CarrierError('vehicleTypes maps our vehicle type codes to Borzo vehicle type ids', true);
    for (const [ours, id] of Object.entries(vehicleTypes)) {
      if (!BORZO_VEHICLES[id as number]) throw new CarrierError(`vehicleTypes.${ours}: Borzo vehicle type ids are ${Object.keys(BORZO_VEHICLES).join(', ')}`, true);
    }
    const paymentMethod = config.paymentMethod ?? 'balance';
    if (paymentMethod !== 'balance' && paymentMethod !== 'bank_card') throw new CarrierError('paymentMethod is balance or bank_card', true);
    const apiVersion = config.apiVersion ?? '1.6';
    if (typeof apiVersion !== 'string' || !/^1\.\d{1,2}$/.test(apiVersion)) throw new CarrierError('apiVersion looks like 1.6', true);
    return { authToken: config.authToken.trim(), environment, vehicleTypes, paymentMethod, apiVersion };
  }

  unservedReason(job: CarrierJob, config: CarrierConfig): string | null {
    const c = config as unknown as BorzoConfig;
    const id = c.vehicleTypes[job.vehicleType];
    if (!id) return `has no vehicle set for ${job.vehicleType}`;
    if (job.weightKg > BORZO_VEHICLES[id].maxKg) return `carries at most ${BORZO_VEHICLES[id].maxKg} kg in a ${BORZO_VEHICLES[id].name}`;
    if (!indianPhone(job.pickup.phone) || !indianPhone(job.drop.phone)) return 'needs a contact mobile number at pickup and drop';
    return null;
  }

  private body(job: CarrierJob, c: BorzoConfig) {
    const point = (s: CarrierJob['pickup'], first: boolean) => ({
      address: [s.address, s.pincode].filter(Boolean).join(', ').slice(0, 350),
      ...(s.lat != null && s.lng != null ? { latitude: s.lat, longitude: s.lng } : {}),
      contact_person: { phone: indianPhone(s.phone), name: s.name.slice(0, 100) },
      client_order_id: job.reference.slice(0, 32),
      // A pickup time already past (an order handed over after a long search) is left out: Borzo collects as soon as it can.
      ...(first && job.pickupAt.getTime() > Date.now() + 60_000 ? { required_start_datetime: job.pickupAt.toISOString().replace(/\.\d{3}Z$/, 'Z') } : {}),
    });
    return {
      matter: job.material.slice(0, 5000) || 'Goods', vehicle_type_id: c.vehicleTypes[job.vehicleType],
      total_weight_kg: Math.ceil(job.weightKg), payment_method: c.paymentMethod,
      points: [point(job.pickup, true), point(job.drop, false)],
    };
  }

  private async call(c: BorzoConfig, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Json> {
    const url = `${HOSTS[c.environment]}/api/business/${c.apiVersion}/${path}`;
    let res: { status: number; text(): Promise<string> };
    try {
      res = await this.http(url, {
        method, headers: { 'X-DV-Auth-Token': c.authToken, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new CarrierError(`Borzo did not answer: ${(err as Error).message}`, false);
    }
    let json: Json;
    try {
      json = JSON.parse(await res.text()) as Json;
    } catch {
      throw new CarrierError(`Borzo answered ${res.status} with something that is not JSON`, false);
    }
    if (res.status === 200 && json.is_successful === true) return json;
    const errors = Array.isArray(json.errors) ? (json.errors as unknown[]).map(String) : [];
    const detail = [...errors, json.parameter_errors ? JSON.stringify(json.parameter_errors).slice(0, 300) : ''].filter(Boolean).join('; ');
    // A 400 is Borzo saying no (bad address, no balance, cannot cancel); anything else is Borzo failing.
    throw new CarrierError(`Borzo refused: ${detail || `HTTP ${res.status}`}`, res.status === 400 && !errors.includes('unexpected_error') && !errors.includes('requests_limit_exceeded'));
  }

  async quote(job: CarrierJob, config: CarrierConfig): Promise<CarrierQuote> {
    const json = await this.call(config as unknown as BorzoConfig, 'POST', 'calculate-order', this.body(job, config as unknown as BorzoConfig));
    const order = json.order as Json | undefined;
    if (Array.isArray(json.warnings) && json.warnings.length) throw new CarrierError(`Borzo cannot price this job: ${JSON.stringify(json.parameter_warnings ?? json.warnings).slice(0, 300)}`, true);
    return { costPaise: rupeesToPaise(order?.payment_amount) };
  }

  async book(job: CarrierJob, config: CarrierConfig): Promise<CarrierBooked> {
    const json = await this.call(config as unknown as BorzoConfig, 'POST', 'create-order', this.body(job, config as unknown as BorzoConfig));
    const order = json.order as Json | undefined;
    if (!order || order.order_id === undefined) throw new CarrierError('Borzo booked without an order id', false);
    const u = this.fromOrder(order, 'book');
    return { externalRef: u.externalRef, costPaise: rupeesToPaise(order.payment_amount), rawStatus: u.rawStatus, state: u.state, trackingUrl: u.trackingUrl ?? null };
  }

  async cancel(externalRef: string, config: CarrierConfig): Promise<void> {
    await this.call(config as unknown as BorzoConfig, 'POST', 'cancel-order', { order_id: Number(externalRef) });
  }

  async track(externalRef: string, config: CarrierConfig): Promise<CarrierUpdate> {
    const json = await this.call(config as unknown as BorzoConfig, 'GET', `orders?order_id=${encodeURIComponent(externalRef)}`);
    const order = (Array.isArray(json.orders) ? (json.orders as Json[]) : []).find((o) => String(o.order_id) === externalRef);
    if (!order) throw new CarrierError(`Borzo has no order ${externalRef}`, true);
    const u = this.fromOrder(order, 'poll');
    return { ...u, dedupeKey: `poll:${u.rawStatus}` };
  }

  /** HMAC-SHA256 of the raw body with the callback secret, in X-DV-Signature; hex or base64 accepted (⚠ confirm which). */
  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders, secret: string): boolean {
    const given = headers['x-dv-signature'];
    if (typeof given !== 'string' || !given) return false;
    const mac = createHmac('sha256', secret).update(rawBody).digest();
    return safeEqual(given.trim().toLowerCase(), mac.toString('hex')) || safeEqual(given.trim(), mac.toString('base64'));
  }

  parseWebhook(body: unknown): CarrierUpdate[] {
    const b = (body ?? {}) as Json;
    const type = String(b.event_type ?? '');
    const at = String(b.event_datetime ?? '');
    if (type.startsWith('order_') && b.order && typeof b.order === 'object') {
      const u = this.fromOrder(b.order as Json, 'webhook');
      return [{ ...u, dedupeKey: `${type}:${u.rawStatus}:${at}`, payload: b }];
    }
    if (type.startsWith('delivery_') && b.delivery && typeof b.delivery === 'object') {
      const d = b.delivery as Json;
      if (d.order_id === undefined) return [];
      const status = str(d.status);
      return [{
        externalRef: String(d.order_id), rawStatus: `delivery:${status}`, state: borzoState(null, status), dedupeKey: `${type}:${status}:${at}`,
        trackingUrl: str(d.tracking_url) ?? undefined, courierName: courierName(d.courier), payload: b,
      }];
    }
    return [];
  }

  private fromOrder(order: Json, source: string): CarrierUpdate {
    const points = Array.isArray(order.points) ? (order.points as Json[]) : [];
    const drop = points[points.length - 1] ?? {};
    const delivery = (drop.delivery ?? null) as Json | null;
    const orderStatus = str(order.status);
    const deliveryStatus = delivery ? str(delivery.status) : null;
    return {
      externalRef: String(order.order_id), rawStatus: `${orderStatus}/${deliveryStatus ?? '-'}`, state: borzoState(orderStatus, deliveryStatus),
      dedupeKey: `${source}:${orderStatus}/${deliveryStatus}`, trackingUrl: str(drop.tracking_url) ?? undefined,
      courierName: courierName(order.courier), podUrl: str(drop.place_photo_url) ?? str(drop.sign_photo_url) ?? undefined, payload: order,
    };
  }
}

function courierName(courier: unknown): string | undefined {
  if (!courier || typeof courier !== 'object') return undefined;
  const c = courier as Json;
  return [c.name, c.surname].filter((x) => typeof x === 'string' && x).join(' ') || undefined;
}
