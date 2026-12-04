import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { safeEqual } from '../common/crypto';
import { CarrierAdapter, CarrierBooked, CarrierConfig, CarrierError, CarrierJob, CarrierQuote, CarrierState, CarrierStop, CarrierUpdate, indianPhone } from './types';

/**
 * Porter business API v1 (PRD CAR-2; task L18). Porter's API books **two-wheelers only**, one pickup and one drop, for
 * pickup now (no scheduled pickup), prepaid from the Porter wallet. Credentials come from Porter's enterprise team
 * (porter.in/api-integrations); its contract ("Porter API Contract 1.0") is sent on approval and was not readable when
 * this was built (4 Dec 2026). Built from the operations the contract lists (Get Quote, Create Order, Track Order,
 * Cancel Order, Webhook) and the field names public integrations use. ⚠ To confirm on Porter's UAT host with a test
 * key (task L18 live check), each listed in docs/CARRIERS.md: the track path (`/v1/` or `/v1.1/`), the error body, what
 * `live` and `ended` mean exactly, the webhook body and how Porter authenticates it.
 */
const HOSTS = { test: 'https://pfe-apigw-uat.porter.in', production: 'https://pfe-apigw.porter.in' } as const;
const TIMEOUT_MS = 15_000;
/** Porter collects now; a job due later than this is booked nearer the time. */
export const PORTER_ADVANCE_MIN = 30;
const DEFAULT_VEHICLES: Record<string, string> = { TWO_WHEELER: '2 Wheeler' };
const DEFAULT_MAX_KG = 20;

interface PorterConfig {
  apiKey: string;
  environment: keyof typeof HOSTS;
  /** Our vehicle type code to the vehicle name in Porter's quote (`vehicles[].type`). */
  vehicleTypes: Record<string, string>;
  maxKg: number;
  trackVersion: 'v1' | 'v1.1';
  /** The header Porter is set up to send the webhook secret in (as given, or as `Bearer <secret>`). */
  webhookHeader: string;
}

/** Porter's order statuses and webhook events to ours. A reopened order lost its rider and is being reassigned. */
const STATES: Record<string, CarrierState> = {
  open: 'SEARCHING', created: 'SEARCHING', order_created: 'SEARCHING', reopened: 'SEARCHING', order_reopen: 'SEARCHING', order_reopened: 'SEARCHING',
  accepted: 'COURIER_ASSIGNED', order_accepted: 'COURIER_ASSIGNED',
  live: 'PICKED_UP', order_start_trip: 'PICKED_UP',
  ended: 'DELIVERED', completed: 'DELIVERED', order_end_job: 'DELIVERED', order_ended: 'DELIVERED',
  cancelled: 'CANCELLED', canceled: 'CANCELLED', order_cancel: 'CANCELLED', order_cancelled: 'CANCELLED',
};

/** Our state for a Porter status or event word, or null for one we do not know (it changes nothing). */
export function porterState(raw: string | null): CarrierState | null {
  if (!raw) return null;
  return STATES[raw.trim().toLowerCase().replace(/[\s-]+/g, '_')] ?? null;
}

type Json = Record<string, unknown>;
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

const str = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));

/** Porter's money, `{currency: "INR", minor_amount: 6000}`, in paise; null when it is not a whole, non-negative amount in rupees. */
export function porterPaise(v: unknown): number | null {
  if (!v || typeof v !== 'object') return null;
  const m = v as Json;
  if (m.currency !== undefined && m.currency !== 'INR') return null;
  const n = m.minor_amount;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** A mobile number as Porter's order wants it: +91 and the ten digits. */
const plus91 = (phone: string | null) => {
  const p = indianPhone(phone);
  return p ? `+${p}` : null;
};

export class PorterCarrier implements CarrierAdapter {
  readonly code = 'porter';
  readonly name = 'Porter';
  readonly testOnly = false;

  constructor(
    private readonly http: FetchLike = (url, init) => fetch(url, init),
    private readonly now: () => number = () => Date.now(),
  ) {}

  checkConfig(config: CarrierConfig): CarrierConfig {
    if (typeof config.apiKey !== 'string' || config.apiKey.trim().length < 8) throw new CarrierError('apiKey is the API key from Porter (the test key for test, the live key for production)', true);
    const environment = config.environment ?? 'test';
    if (environment !== 'test' && environment !== 'production') throw new CarrierError('environment is test or production', true);
    const vehicleTypes = config.vehicleTypes ?? DEFAULT_VEHICLES;
    if (!vehicleTypes || typeof vehicleTypes !== 'object' || Array.isArray(vehicleTypes) || !Object.keys(vehicleTypes).length) {
      throw new CarrierError("vehicleTypes maps our vehicle type codes to the vehicle names in Porter's quote, e.g. {\"TWO_WHEELER\": \"2 Wheeler\"}", true);
    }
    for (const [ours, theirs] of Object.entries(vehicleTypes as Record<string, unknown>)) {
      if (typeof theirs !== 'string' || !theirs.trim() || theirs.length > 40) throw new CarrierError(`vehicleTypes.${ours} is the vehicle name Porter quotes, such as "2 Wheeler"`, true);
    }
    const maxKg = config.maxKg ?? DEFAULT_MAX_KG;
    if (typeof maxKg !== 'number' || !Number.isFinite(maxKg) || maxKg <= 0 || maxKg > 2000) throw new CarrierError('maxKg is the most a Porter vehicle is given, in kg (20 for a two-wheeler)', true);
    const trackVersion = config.trackVersion ?? 'v1';
    if (trackVersion !== 'v1' && trackVersion !== 'v1.1') throw new CarrierError('trackVersion is v1 or v1.1, as Porter\'s contract gives the track call', true);
    const webhookHeader = config.webhookHeader ?? 'authorization';
    if (typeof webhookHeader !== 'string' || !/^[A-Za-z0-9-]{2,60}$/.test(webhookHeader)) throw new CarrierError('webhookHeader is the header name Porter sends the webhook secret in', true);
    const types = Object.fromEntries(Object.entries(vehicleTypes as Record<string, string>).map(([k, v]) => [k, v.trim()]));
    return { apiKey: config.apiKey.trim(), environment, vehicleTypes: types, maxKg, trackVersion, webhookHeader: webhookHeader.toLowerCase() };
  }

  unservedReason(job: CarrierJob, config: CarrierConfig): string | null {
    const c = config as unknown as PorterConfig;
    if (!c.vehicleTypes[job.vehicleType]) return `has no vehicle set for ${job.vehicleType} (Porter's API books two-wheelers only)`;
    if (job.weightKg > c.maxKg) return `carries at most ${c.maxKg} kg`;
    if (job.pickup.lat == null || job.pickup.lng == null || job.drop.lat == null || job.drop.lng == null) return 'needs the map point of the pickup and of the drop';
    if (!indianPhone(job.pickup.phone) || !indianPhone(job.drop.phone)) return 'needs a contact mobile number at pickup and drop';
    if (job.pickupAt.getTime() > this.now() + PORTER_ADVANCE_MIN * 60_000) return `collects now only; book it within ${PORTER_ADVANCE_MIN} minutes of the reporting time`;
    return null;
  }

  private async call(c: PorterConfig, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Json> {
    let res: { status: number; text(): Promise<string> };
    try {
      res = await this.http(`${HOSTS[c.environment]}${path}`, {
        method, headers: { 'x-api-key': c.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new CarrierError(`Porter did not answer: ${(err as Error).message}`, false);
    }
    let text: string;
    try {
      text = await res.text();
    } catch (err) {
      // Cut off mid-answer: Porter may have done what was asked.
      throw new CarrierError(`Porter's answer was cut off: ${(err as Error).message}`, false);
    }
    let json: Json | null = null;
    try {
      const parsed: unknown = text ? JSON.parse(text) : {};
      json = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Json) : null;
    } catch {
      json = null;
    }
    // Porter's answers can carry their own code ({"code": 200, "message": ...}): a 2xx whose body says otherwise failed.
    const bodyCode = json && typeof json.code === 'number' ? json.code : null;
    const status = res.status >= 200 && res.status < 300 && bodyCode != null && (bodyCode < 200 || bodyCode >= 300) ? bodyCode : res.status;
    if (status >= 200 && status < 300) {
      if (!json) throw new CarrierError(`Porter answered ${res.status} with something that is not JSON`, false);
      return json;
    }
    const detail = errorDetail(json) || `HTTP ${status}`;
    if (status === 401 || status === 403) throw new CarrierError(`Porter refused the API key (${detail}); a test key works only with test, a live key only with production`, true);
    // A repeated request id means Porter may already hold the order: not a no, an unknown.
    const duplicate = /duplicate/i.test(detail);
    const refused = status >= 400 && status < 500 && status !== 408 && status !== 429 && !duplicate;
    throw new CarrierError(`Porter ${refused ? 'refused' : 'failed'}: ${detail}`, refused);
  }

  private async fare(job: CarrierJob, c: PorterConfig): Promise<number> {
    const json = await this.call(c, 'POST', '/v1/get_quote', {
      pickup_details: { lat: job.pickup.lat, lng: job.pickup.lng },
      drop_details: { lat: job.drop.lat, lng: job.drop.lng },
      customer: { name: job.pickup.name.slice(0, 100), mobile: { country_code: '+91', number: (indianPhone(job.pickup.phone) ?? '').slice(2) } },
    });
    const wanted = c.vehicleTypes[job.vehicleType].toLowerCase();
    const vehicles = Array.isArray(json.vehicles) ? (json.vehicles as Json[]) : [];
    const vehicle = vehicles.find((v) => String(v.type ?? '').trim().toLowerCase() === wanted);
    if (!vehicle) throw new CarrierError(`Porter offers no ${c.vehicleTypes[job.vehicleType]} between these points`, true);
    const paise = porterPaise(vehicle.fare);
    if (paise == null || paise === 0) throw new CarrierError(`Porter quoted a ${c.vehicleTypes[job.vehicleType]} without a usable fare`, false);
    return paise;
  }

  async quote(job: CarrierJob, config: CarrierConfig): Promise<CarrierQuote> {
    return { costPaise: await this.fare(job, config as unknown as PorterConfig) };
  }

  /**
   * Prices the job first (Porter's create answer may carry no fare, and an unserved point is refused before anything is
   * placed), then places it. Any failure of the pricing step is a refusal: nothing was placed, so no one need look for it.
   * A fare of 0 in the create answer is not believed: the quote is kept. The request id is our order number and the
   * time, so a rebooking after a cancel is a new request and Porter's dashboard still finds it by the order number.
   */
  async book(job: CarrierJob, config: CarrierConfig): Promise<CarrierBooked> {
    const c = config as unknown as PorterConfig;
    let quoted: number;
    try {
      quoted = await this.fare(job, c);
    } catch (err) {
      if (err instanceof CarrierError && !err.refused) throw new CarrierError(`Porter could not price the job, so nothing was placed: ${err.message}`, true);
      throw err;
    }
    const json = await this.call(c, 'POST', '/v1/orders/create', {
      request_id: `${job.reference.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 22)}-${this.now().toString(36)}`,
      delivery_instructions: { instructions_list: [{ type: 'text', description: `${job.material}${job.packages ? `, ${job.packages} package(s)` : ''}, ${job.weightKg} kg`.slice(0, 250) }] },
      pickup_details: { address: address(job.pickup) },
      drop_details: { address: address(job.drop) },
      additional_comments: `Order ${job.reference}`.slice(0, 250),
    });
    const orderId = str(json.order_id);
    if (!orderId) throw new CarrierError('Porter answered without an order id; check its dashboard before booking again', false);
    const raw = str(json.status) ?? 'open';
    return {
      externalRef: orderId, costPaise: positive(porterPaise(json.estimated_fare_details)) ?? positive(porterPaise(json.estimated_price)) ?? quoted,
      rawStatus: raw, state: porterState(raw) ?? 'SEARCHING', trackingUrl: httpsUrl(json.tracking_url),
    };
  }

  async cancel(externalRef: string, config: CarrierConfig): Promise<void> {
    await this.call(config as unknown as PorterConfig, 'POST', `/v1/orders/${encodeURIComponent(externalRef)}/cancel`, {});
  }

  /** Porter allows about one look-up a minute per order; the platform asks every minute at most. */
  async track(externalRef: string, config: CarrierConfig): Promise<CarrierUpdate> {
    const c = config as unknown as PorterConfig;
    const json = await this.call(c, 'GET', `/${c.trackVersion}/orders/${encodeURIComponent(externalRef)}`);
    const raw = str(json.status);
    if (!raw) throw new CarrierError(`Porter sent order ${externalRef} without a status`, false);
    const p = (json.partner_info ?? null) as Json | null;
    return {
      // The rider is part of the key: after a reopen, another rider's acceptance is a new update.
      externalRef: str(json.order_id) ?? externalRef, rawStatus: raw, state: porterState(raw), dedupeKey: `poll:${raw}:${p ? (str(p.vehicle_number) ?? str(p.name) ?? '') : ''}`,
      courierName: p ? str(p.name) : null, courierVehicle: p ? str(p.vehicle_number) : null,
      trackingUrl: httpsUrl(json.tracking_url) ?? undefined, payload: json,
    };
  }

  /**
   * The webhook secret, as given or as `Bearer <secret>`, in the header Porter was set up to send (`webhookHeader`).
   * ⚠ Porter's own scheme is not confirmed; a body signature would replace this.
   */
  verifyWebhook(_rawBody: Buffer, headers: IncomingHttpHeaders, secret: string, config: CarrierConfig): boolean {
    const given = headers[(config as unknown as PorterConfig).webhookHeader ?? 'authorization'];
    if (typeof given !== 'string' || !given || !secret) return false;
    // Digests compared, so neither the secret nor its length shows in the time taken.
    const digest = (v: string) => createHash('sha256').update(v).digest('hex');
    return safeEqual(digest(given.trim().replace(/^Bearer\s+/i, '')), digest(secret));
  }

  parseWebhook(body: unknown): CarrierUpdate[] {
    const b = (body ?? {}) as Json;
    const ref = str(b.order_id) ?? str((b.order_details as Json | undefined)?.order_id);
    const event = str(b.event) ?? str(b.event_type) ?? str(b.status);
    if (!ref || !event) return [];
    // Without a time, the body itself keys the event, so a second acceptance after a reopen is not taken for a repeat.
    const at = str(b.event_ts) ?? str(b.timestamp) ?? str(b.updated_at) ?? createHash('sha256').update(JSON.stringify(b)).digest('hex').slice(0, 16);
    const p = (b.partner_info ?? (b.order_details as Json | undefined)?.partner_info ?? null) as Json | null;
    return [{
      externalRef: ref, rawStatus: event, state: porterState(event), dedupeKey: `webhook:${event}:${at}`,
      courierName: p ? str(p.name) : undefined, courierVehicle: p ? str(p.vehicle_number) : undefined,
      trackingUrl: httpsUrl(b.tracking_url) ?? undefined, payload: b,
    }];
  }
}

const positive = (n: number | null) => (n != null && n > 0 ? n : null);

function address(s: CarrierStop) {
  return {
    apartment_address: '', street_address1: s.address.slice(0, 250), street_address2: '', landmark: '',
    city: s.city, state: s.state, pincode: s.pincode ?? '', country: 'India',
    lat: s.lat, lng: s.lng, contact_details: { name: s.name.slice(0, 100), phone_number: plus91(s.phone) },
  };
}

/** A link from the carrier is kept only when it is https (it is shown to staff as a link). */
function httpsUrl(v: unknown): string | null {
  const s = str(v);
  return s && /^https:\/\/[^\s"'<>]{3,500}$/.test(s) ? s : null;
}

function errorDetail(json: Json | null): string {
  if (!json) return '';
  const err = json.error;
  const parts = [
    typeof json.message === 'string' ? json.message : null,
    typeof err === 'string' ? err : err && typeof err === 'object' ? str((err as Json).message) ?? str((err as Json).code) : null,
    typeof json.code === 'string' ? json.code : null,
  ].filter(Boolean);
  return [...new Set(parts)].join('; ').slice(0, 300);
}
