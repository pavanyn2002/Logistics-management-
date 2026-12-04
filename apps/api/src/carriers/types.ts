import type { IncomingHttpHeaders } from 'node:http';

/**
 * A carrier's progress, in one vocabulary for every carrier (PRD CAR-1; TRD 16.7). Each adapter maps its carrier's own
 * status words onto these; the platform maps these onto trip states.
 */
export type CarrierState = 'SEARCHING' | 'COURIER_ASSIGNED' | 'AT_PICKUP' | 'PICKED_UP' | 'AT_DROP' | 'DELIVERED' | 'CANCELLED' | 'RETURNED';

export const CARRIER_STATES: readonly CarrierState[] = ['SEARCHING', 'COURIER_ASSIGNED', 'AT_PICKUP', 'PICKED_UP', 'AT_DROP', 'DELIVERED', 'CANCELLED', 'RETURNED'];

export interface CarrierStop {
  name: string;
  phone: string | null;
  address: string;
  city: string;
  state: string;
  pincode: string | null;
  lat: number | null;
  lng: number | null;
}

/** What a carrier is asked to move: built from an order, with nothing about the customer's price. */
export interface CarrierJob {
  /** Our order number, given to the carrier as its client reference. Stops carry the state's name, not its GST code. */
  reference: string;
  vehicleType: string;
  weightKg: number;
  material: string;
  packages: number | null;
  pickup: CarrierStop;
  drop: CarrierStop;
  pickupAt: Date;
}

export interface CarrierQuote {
  costPaise: number;
}

export interface CarrierBooked {
  externalRef: string;
  costPaise: number;
  rawStatus: string;
  state: CarrierState | null;
  trackingUrl: string | null;
}

/** One status update from a carrier, by callback or by asking. */
export interface CarrierUpdate {
  externalRef: string;
  rawStatus: string;
  state: CarrierState | null;
  /** The same update arriving again has the same key, so it is stored and applied once. */
  dedupeKey: string;
  courierName?: string | null;
  courierVehicle?: string | null;
  trackingUrl?: string | null;
  podUrl?: string | null;
  /** The update as received, kept with the booking. */
  payload: Record<string, unknown>;
}

/** Thrown by adapters. `refused` means the carrier answered no; otherwise it could not be reached or understood. */
export class CarrierError extends Error {
  constructor(
    message: string,
    readonly refused: boolean,
  ) {
    super(message);
  }
}

/** Adapter settings and credentials, as stored (encrypted) on the carrier account. */
export type CarrierConfig = Record<string, unknown>;

export interface CarrierAdapter {
  readonly code: string;
  readonly name: string;
  /** Test adapters are refused in production (PRD CAR-1). */
  readonly testOnly: boolean;
  /** Checks and normalises the settings an admin enters; throws a CarrierError (refused) explaining what is wrong. */
  checkConfig(config: CarrierConfig): CarrierConfig;
  /** Why this carrier cannot take the job (vehicle type, weight, missing details), or null. Answers without calling out. */
  unservedReason(job: CarrierJob, config: CarrierConfig): string | null;
  quote(job: CarrierJob, config: CarrierConfig): Promise<CarrierQuote>;
  book(job: CarrierJob, config: CarrierConfig): Promise<CarrierBooked>;
  /** Throws a refused CarrierError when the carrier will not cancel (the courier has the goods, say). */
  cancel(externalRef: string, config: CarrierConfig): Promise<void>;
  track(externalRef: string, config: CarrierConfig): Promise<CarrierUpdate>;
  /** `config` is the account's settings, for carriers whose callbacks are checked in a way the admin sets up. */
  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders, secret: string, config: CarrierConfig): boolean;
  parseWebhook(body: unknown): CarrierUpdate[];
}

/** "60.00" (rupees, as carriers send money) to 6000 paise, exactly. */
export function rupeesToPaise(value: unknown): number {
  const text = typeof value === 'number' ? value.toFixed(2) : String(value ?? '');
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) throw new CarrierError(`The carrier sent an amount that is not money: ${text.slice(0, 20)}`, false);
  return Number(m[1]) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
}

/** A phone number as carriers in India want it: 91 and the ten digits. */
export function indianPhone(phone: string | null): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? `91${digits.slice(-10)}` : null;
}
