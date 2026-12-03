import { createHmac } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { randomToken, safeEqual } from '../common/crypto';
import { CarrierAdapter, CarrierBooked, CarrierConfig, CarrierError, CarrierJob, CarrierQuote, CarrierState, CarrierUpdate } from './types';

const STATES: Record<string, CarrierState> = {
  searching: 'SEARCHING', assigned: 'COURIER_ASSIGNED', at_pickup: 'AT_PICKUP', picked_up: 'PICKED_UP',
  at_drop: 'AT_DROP', delivered: 'DELIVERED', cancelled: 'CANCELLED', returned: 'RETURNED',
};

interface MockOrder {
  status: string;
  job: CarrierJob;
  costPaise: number;
  courierName: string | null;
  podUrl: string | null;
}

interface MockConfig {
  /** Price of every job. */
  ratePaise: number;
  /** Vehicle types it carries; empty carries every type. */
  vehicleTypes: string[];
  /** Behaviour switches for tests. */
  refuseBooking: boolean;
  refuseCancel: boolean;
  unreachable: boolean;
}

/**
 * A pretend carrier for tests and demonstrations (PRD CAR-1): books instantly, keeps its orders in memory, and signs
 * its callbacks with HMAC-SHA256 (hex) in `X-Mock-Signature`. Refused in production.
 */
export class MockCarrier implements CarrierAdapter {
  readonly code = 'mock';
  readonly name = 'Test carrier';
  readonly testOnly = true;

  /** The carrier's side, for tests to move orders along as a courier would. */
  static readonly orders = new Map<string, MockOrder>();

  static move(ref: string, status: keyof typeof STATES, extra: Partial<Pick<MockOrder, 'courierName' | 'podUrl'>> = {}) {
    const o = MockCarrier.orders.get(ref);
    if (!o) throw new Error(`No mock order ${ref}`);
    Object.assign(o, { status }, extra);
  }

  /** The signature the mock carrier would send for this body. */
  static sign(body: string, secret: string) {
    return createHmac('sha256', secret).update(body).digest('hex');
  }

  checkConfig(config: CarrierConfig): CarrierConfig {
    const ratePaise = config.ratePaise ?? 20_000;
    if (!Number.isInteger(ratePaise) || (ratePaise as number) < 0) throw new CarrierError('ratePaise must be a whole number of paise', true);
    const vehicleTypes = config.vehicleTypes ?? [];
    if (!Array.isArray(vehicleTypes) || vehicleTypes.some((v) => typeof v !== 'string')) throw new CarrierError('vehicleTypes must be a list of vehicle type codes', true);
    const flags = ['refuseBooking', 'refuseCancel', 'unreachable'] as const;
    for (const f of flags) if (config[f] !== undefined && typeof config[f] !== 'boolean') throw new CarrierError(`${f} must be true or false`, true);
    return { ratePaise, vehicleTypes, refuseBooking: config.refuseBooking === true, refuseCancel: config.refuseCancel === true, unreachable: config.unreachable === true };
  }

  unservedReason(job: CarrierJob, config: CarrierConfig): string | null {
    const c = config as unknown as MockConfig;
    if (c.vehicleTypes.length && !c.vehicleTypes.includes(job.vehicleType)) return `does not carry ${job.vehicleType}`;
    return null;
  }

  private reach(config: CarrierConfig) {
    if ((config as unknown as MockConfig).unreachable) throw new CarrierError('The test carrier did not answer', false);
  }

  async quote(job: CarrierJob, config: CarrierConfig): Promise<CarrierQuote> {
    this.reach(config);
    return { costPaise: (config as unknown as MockConfig).ratePaise };
  }

  async book(job: CarrierJob, config: CarrierConfig): Promise<CarrierBooked> {
    this.reach(config);
    const c = config as unknown as MockConfig;
    if (c.refuseBooking) throw new CarrierError('The test carrier has no courier for this job', true);
    const ref = `MOCK-${randomToken(6)}`;
    MockCarrier.orders.set(ref, { status: 'searching', job, costPaise: c.ratePaise, courierName: null, podUrl: null });
    return { externalRef: ref, costPaise: c.ratePaise, rawStatus: 'searching', state: 'SEARCHING', trackingUrl: `https://carrier.test/track/${ref}` };
  }

  async cancel(externalRef: string, config: CarrierConfig): Promise<void> {
    this.reach(config);
    const o = MockCarrier.orders.get(externalRef);
    if (!o) throw new CarrierError('The test carrier has no such order', true);
    if ((config as unknown as MockConfig).refuseCancel || ['picked_up', 'at_drop', 'delivered'].includes(o.status)) {
      throw new CarrierError('The test carrier will not cancel an order its courier has picked up', true);
    }
    o.status = 'cancelled';
  }

  async track(externalRef: string, config: CarrierConfig): Promise<CarrierUpdate> {
    this.reach(config);
    const o = MockCarrier.orders.get(externalRef);
    if (!o) throw new CarrierError('The test carrier has no such order', true);
    return this.update({ ref: externalRef, status: o.status, courierName: o.courierName, podUrl: o.podUrl }, `poll:${o.status}`);
  }

  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders, secret: string): boolean {
    const given = headers['x-mock-signature'];
    return typeof given === 'string' && safeEqual(given.toLowerCase(), MockCarrier.sign(rawBody.toString('utf8'), secret));
  }

  /** `{ref, status, eventId, courierName?, courierVehicle?, podUrl?}`, or a list of them under `events`. */
  parseWebhook(body: unknown): CarrierUpdate[] {
    const b = (body ?? {}) as Record<string, unknown>;
    const list = Array.isArray(b.events) ? (b.events as Record<string, unknown>[]) : [b];
    return list.map((e) => {
      if (typeof e.ref !== 'string' || typeof e.status !== 'string' || typeof e.eventId !== 'string') throw new CarrierError('A test carrier event needs ref, status and eventId', true);
      return this.update(e, `event:${e.eventId}`);
    });
  }

  private update(e: Record<string, unknown>, dedupeKey: string): CarrierUpdate {
    const raw = String(e.status);
    return {
      externalRef: String(e.ref), rawStatus: raw, state: STATES[raw] ?? null, dedupeKey,
      courierName: (e.courierName as string | null | undefined) ?? undefined,
      courierVehicle: (e.courierVehicle as string | null | undefined) ?? undefined,
      podUrl: (e.podUrl as string | null | undefined) ?? undefined,
      payload: e,
    };
  }
}
