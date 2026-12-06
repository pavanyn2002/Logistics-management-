/**
 * The booking app's rules as pure functions (task L10): what the forms send, what they refuse before sending, and
 * how a booking's progress reads. The server checks everything again; these only spare the customer a round trip.
 */
import { ApiError } from '../lib/api';
import type { TripStatus } from '../lib/types';
import { distanceKm, type LatLng } from './location';
import type { BookKey } from './strings.en';
import type { BookingOrder, BookingQuote, BookingServiceType, Cancellation, OrderStatus } from './types';

export const MAX_WEIGHT_KG = 80_000;
/** Only the form's sanity cap: how many helpers may be booked is a setting the API checks (`fares.maxHelpers`, L46). */
export const MAX_HELPERS = 20;
export const MAX_DECLARED_RUPEES = 20_000_000;
/** Pickup and drop closer than this are almost certainly the same point pasted twice. */
export const MIN_TRIP_KM = 0.2;
const PINCODE = /^[1-9]\d{5}$/;

export interface QuoteForm {
  pickup: LatLng | null;
  drop: LatLng | null;
  pickupPincode: string;
  dropPincode: string;
  weightKg: string;
  vehicleType: string;
  helpers: string;
  when: 'NOW' | 'LATER';
  /** `datetime-local` value, read as India time whatever the device's time zone. */
  at: string;
  declaredValue: string;
  carrierRisk: boolean;
}

export interface QuoteBody {
  serviceType: BookingServiceType;
  pickupLat: number;
  pickupLng: number;
  dropLat: number;
  dropLng: number;
  pickupPincode?: string;
  dropPincode?: string;
  weightKg: number;
  vehicleType?: string;
  helpers: number;
  pickupAt?: string;
  declaredValueRupees?: number;
  carrierRisk?: boolean;
}

export type FormErrors<F> = Partial<Record<keyof F, BookKey>>;

const wholeNumber = (raw: string): number | null => (/^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null);

/**
 * A `datetime-local` value as an instant, or null when it is not a real time. The value is India time (IST, no
 * daylight saving), so a laptop set to another zone books the hour the customer typed for the driver in Bengaluru.
 */
export function localToIso(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const d = new Date(`${value}:00+05:30`);
  if (Number.isNaN(d.getTime())) return null;
  // Date accepts 31 June as 1 July; refuse a day or hour the calendar does not have.
  const ist = new Date(d.getTime() + 330 * 60_000);
  if (ist.getUTCFullYear() !== +m[1] || ist.getUTCMonth() + 1 !== +m[2] || ist.getUTCDate() !== +m[3] || ist.getUTCHours() !== +m[4]) return null;
  return d.toISOString();
}

export interface PriceRow {
  id: string;
  /** The server's wording of a fare line, or a text key of the app's own rows. */
  label: string | { key: BookKey };
  amountPaise: number;
}

/**
 * Every row of the price before booking (PRD BKG-10; no drip pricing): the fare lines, carrier's risk when chosen,
 * fees or credits from earlier cancellations, and GST. They add up to the total payable.
 */
export function priceRows(q: Pick<BookingQuote, 'lines' | 'liability' | 'earlierCancellationsPaise' | 'taxPaise'>): PriceRow[] {
  const rows: PriceRow[] = q.lines.map((l, i) => ({ id: `${l.code}-${i}`, label: l.label, amountPaise: l.amountPaise }));
  if (q.liability.riskChargePaise > 0) rows.push({ id: 'carrier-risk', label: { key: 'carrierRiskLine' }, amountPaise: q.liability.riskChargePaise });
  if (q.earlierCancellationsPaise !== 0) rows.push({ id: 'earlier', label: { key: 'earlierCancellations' }, amountPaise: q.earlierCancellationsPaise });
  if (q.taxPaise > 0) rows.push({ id: 'gst', label: { key: 'gst' }, amountPaise: q.taxPaise });
  return rows;
}

/** The quote request, or the fields to fix. "Now" is on-demand; a later time is a scheduled trip. */
export function quoteBody(f: QuoteForm, now = Date.now()): { body: QuoteBody; errors: null } | { body: null; errors: FormErrors<QuoteForm> } {
  const errors: FormErrors<QuoteForm> = {};
  if (!f.pickup) errors.pickup = 'errPickup';
  if (!f.drop) errors.drop = 'errDrop';
  if (f.pickup && f.drop && distanceKm(f.pickup, f.drop) < MIN_TRIP_KM) errors.drop = 'errSamePlace';
  if (f.pickupPincode.trim() && !PINCODE.test(f.pickupPincode.trim())) errors.pickupPincode = 'errPincode';
  if (f.dropPincode.trim() && !PINCODE.test(f.dropPincode.trim())) errors.dropPincode = 'errPincode';
  const weight = wholeNumber(f.weightKg);
  if (weight === null || weight < 1 || weight > MAX_WEIGHT_KG) errors.weightKg = 'errWeight';
  const helpers = f.helpers.trim() ? wholeNumber(f.helpers) : 0;
  if (helpers === null || helpers > MAX_HELPERS) errors.helpers = 'errHelpers';
  let pickupAt: string | undefined;
  if (f.when === 'LATER') {
    const iso = localToIso(f.at);
    if (!iso) errors.at = 'errWhen';
    else if (new Date(iso).getTime() <= now) errors.at = 'errWhenPast';
    else pickupAt = iso;
  }
  let declared: number | undefined;
  if (f.declaredValue.trim()) {
    const v = wholeNumber(f.declaredValue.replace(/,/g, ''));
    if (v === null || v > MAX_DECLARED_RUPEES) errors.declaredValue = 'errDeclared';
    else declared = v;
  }
  if (f.carrierRisk && !declared) errors.declaredValue = 'errDeclaredForRisk';
  if (Object.keys(errors).length || !f.pickup || !f.drop || weight === null || helpers === null) return { body: null, errors };
  const body: QuoteBody = {
    serviceType: f.when === 'LATER' ? 'CITY_SCHEDULED' : 'CITY_ON_DEMAND',
    pickupLat: f.pickup.lat,
    pickupLng: f.pickup.lng,
    dropLat: f.drop.lat,
    dropLng: f.drop.lng,
    weightKg: weight,
    helpers,
  };
  if (f.pickupPincode.trim()) body.pickupPincode = f.pickupPincode.trim();
  if (f.dropPincode.trim()) body.dropPincode = f.dropPincode.trim();
  if (f.vehicleType) body.vehicleType = f.vehicleType;
  if (pickupAt) body.pickupAt = pickupAt;
  if (declared !== undefined) body.declaredValueRupees = declared;
  if (f.carrierRisk) body.carrierRisk = true;
  return { body, errors: null };
}

export interface DetailsForm {
  pickupName: string;
  pickupAddress: string;
  dropName: string;
  dropAddress: string;
  consigneePhone: string;
  material: string;
  packages: string;
  notes: string;
  goodsAccepted: boolean;
}

export interface OrderBody {
  quoteId: string;
  pickupName: string;
  pickupAddress: string;
  dropName: string;
  dropAddress: string;
  consigneePhone?: string;
  material: string;
  packages?: number;
  notes?: string;
  goodsAccepted: string;
  declaredValueRupees?: number;
  carrierRisk?: boolean;
  confirmDuplicate?: boolean;
  /** Left out for cash to the driver, the default. */
  paymentMode?: 'ONLINE';
  /** The receiver pays the driver at the drop instead (PRD BKG-14); cash or UPI, never online. */
  receiverPays?: true;
  expectedPricePaise: number;
}

/** A ten-digit Indian mobile number, with or without +91 or a leading 0. */
export function mobile(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, '').replace(/^(\+91|91|0)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

const between = (raw: string, min: number, max: number): boolean => raw.trim().length >= min && raw.trim().length <= max;

/** The booking request on a quote, or the fields to fix. The goods list must have been accepted. */
export function orderBody(
  f: DetailsForm,
  quote: { quoteId: string; bookingPricePaise: number },
  ctx: { goodsVersion: string; declaredValueRupees?: number; carrierRisk?: boolean; confirmDuplicate?: boolean; payOnline?: boolean; receiverPays?: boolean },
): { body: OrderBody; errors: null } | { body: null; errors: FormErrors<DetailsForm> } {
  const errors: FormErrors<DetailsForm> = {};
  if (!between(f.pickupName, 2, 160)) errors.pickupName = 'errName';
  if (!between(f.pickupAddress, 2, 300)) errors.pickupAddress = 'errAddress';
  if (!between(f.dropName, 2, 160)) errors.dropName = 'errName';
  if (!between(f.dropAddress, 2, 300)) errors.dropAddress = 'errAddress';
  const phone = f.consigneePhone.trim() ? mobile(f.consigneePhone) : undefined;
  if (phone === null) errors.consigneePhone = 'errPhone';
  // Whoever pays at the drop must be reachable: the driver calls them before handing over.
  else if (ctx.receiverPays && !phone) errors.consigneePhone = 'errReceiverPhone';
  if (!between(f.material, 2, 160)) errors.material = 'errMaterial';
  const packages = f.packages.trim() ? wholeNumber(f.packages) : undefined;
  if (packages === null || (packages !== undefined && (packages < 1 || packages > 100_000))) errors.packages = 'errPackages';
  if (f.notes.trim().length > 500) errors.notes = 'errNotes';
  if (!f.goodsAccepted) errors.goodsAccepted = 'errGoods';
  if (Object.keys(errors).length) return { body: null, errors };
  const body: OrderBody = {
    quoteId: quote.quoteId,
    pickupName: f.pickupName.trim(),
    pickupAddress: f.pickupAddress.trim(),
    dropName: f.dropName.trim(),
    dropAddress: f.dropAddress.trim(),
    material: f.material.trim(),
    goodsAccepted: ctx.goodsVersion,
    expectedPricePaise: quote.bookingPricePaise,
  };
  if (phone) body.consigneePhone = phone;
  if (packages) body.packages = packages;
  if (f.notes.trim()) body.notes = f.notes.trim();
  if (ctx.declaredValueRupees !== undefined) body.declaredValueRupees = ctx.declaredValueRupees;
  if (ctx.carrierRisk) body.carrierRisk = true;
  if (ctx.confirmDuplicate) body.confirmDuplicate = true;
  if (ctx.receiverPays) body.receiverPays = true;
  else if (ctx.payOnline) body.paymentMode = 'ONLINE';
  return { body, errors: null };
}

/** Refusals the booking app explains in the customer's language; any other shows the server's message. */
const KNOWN: Record<string, BookKey> = {
  NOT_SERVICEABLE: 'err_NOT_SERVICEABLE',
  NO_RATE: 'err_NO_RATE',
  RECEIVER_PHONE_NEEDED: 'errReceiverPhone',
  RECEIVER_PAYS_FEES_OWED: 'errReceiverOwes',
  PICKUP_IN_PAST: 'errWhenPast',
  OVER_CAPACITY: 'err_OVER_CAPACITY',
  VEHICLE_NOT_OFFERED: 'err_VEHICLE_NOT_OFFERED',
  SERVICE_TYPE_DISABLED: 'err_SERVICE_TYPE_DISABLED',
  CUSTOMER_INACTIVE: 'err_CUSTOMER_INACTIVE',
  CHANNEL_CLOSED: 'err_CHANNEL_CLOSED',
  SAME_CITY_ONLY: 'err_NOT_SERVICEABLE',
  QUOTE_USED: 'err_QUOTE_USED',
  QUOTE_EXPIRED: 'err_QUOTE_EXPIRED',
  NOT_CANCELLABLE: 'err_NOT_CANCELLABLE',
  TRIP_NOT_LIVE: 'err_TRIP_NOT_LIVE',
  NO_RECEIPT: 'err_NO_RECEIPT',
  INVALID_CREDENTIALS: 'err_INVALID_CREDENTIALS',
  RATE_LIMITED: 'err_RATE_LIMITED',
  NETWORK: 'err_NETWORK',
  ONLINE_PAYMENT_OFF: 'err_ONLINE_PAYMENT_OFF',
  PAYMENT_CLOSED: 'err_PAYMENT_CLOSED',
  PAYMENT_UNAVAILABLE: 'err_PAYMENT_UNAVAILABLE',
  ALREADY_PAID: 'err_ALREADY_PAID',
  PREPAID_DROP_LOCKED: 'err_PREPAID_DROP_LOCKED',
};

export function errorKey(err: unknown): BookKey | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 0) return 'err_NETWORK';
  return KNOWN[err.code] ?? null;
}

/** `details` of a refusal, read safely. */
export function detail<T>(err: unknown, key: string): T | undefined {
  if (!(err instanceof ApiError) || typeof err.details !== 'object' || err.details === null) return undefined;
  return (err.details as Record<string, unknown>)[key] as T | undefined;
}

/** What the cancel button does: cancel free, cancel with a fee to confirm, or call the operator. */
export function cancelAction(c: Cancellation): { kind: 'FREE' } | { kind: 'FEE'; feePaise: number } | { kind: 'CALL' } {
  if (!c.cancellable || c.stage === 'LOCKED' || c.stage === 'CARRIER') return { kind: 'CALL' };
  return c.feePaise > 0 ? { kind: 'FEE', feePaise: c.feePaise } : { kind: 'FREE' };
}

export const FINISHED: OrderStatus[] = ['DELIVERED', 'RETURNED', 'CANCELLED'];
export const isFinished = (o: Pick<BookingOrder, 'status'>): boolean => FINISHED.includes(o.status);
/** Orders the customer can still cancel from the app (the server decides the fee and the stage). */
export const mayCancel = (o: Pick<BookingOrder, 'status' | 'channel'>): boolean => o.channel === 'BOOKING' && (o.status === 'OPEN' || o.status === 'ASSIGNED');

/** The steps a booking shows, and how far it got. A returned or cancelled booking ends where it stopped. */
export type Step = 'BOOKED' | 'ASSIGNED' | 'AT_PICKUP' | 'ON_THE_WAY' | 'DELIVERED';
const STEPS: Step[] = ['BOOKED', 'ASSIGNED', 'AT_PICKUP', 'ON_THE_WAY', 'DELIVERED'];
const TRIP_STEP: Partial<Record<TripStatus, Step>> = {
  ASSIGNED: 'ASSIGNED',
  AT_PICKUP: 'AT_PICKUP',
  LOADED: 'ON_THE_WAY',
  IN_TRANSIT: 'ON_THE_WAY',
  AT_DROP: 'ON_THE_WAY',
  HELD: 'ON_THE_WAY',
  RETURNING: 'ON_THE_WAY',
  UNLOADED: 'DELIVERED',
  POD_SUBMITTED: 'DELIVERED',
  POD_VERIFIED: 'DELIVERED',
  SETTLED: 'DELIVERED',
  CLOSED: 'DELIVERED',
};

export function progress(o: Pick<BookingOrder, 'status' | 'trip'>): { steps: Step[]; reached: number; ended: 'CANCELLED' | 'RETURNED' | null } {
  if (o.status === 'RETURNED' || o.trip?.status === 'RETURNED') return { steps: STEPS.slice(0, 4), reached: 3, ended: 'RETURNED' };
  const fromTrip = o.trip && o.trip.status !== 'CANCELLED' ? TRIP_STEP[o.trip.status] : undefined;
  const step = o.status === 'DELIVERED' ? 'DELIVERED' : (fromTrip ?? (o.status === 'ASSIGNED' ? 'ASSIGNED' : 'BOOKED'));
  return { steps: STEPS, reached: STEPS.indexOf(step), ended: o.status === 'CANCELLED' ? 'CANCELLED' : null };
}

/** Preset messages to the driver are open while the trip is live (the server's rule, `trip-messages.ts`). */
const MESSAGE_LIVE: TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'HELD', 'RETURNING'];
export const canMessage = (o: Pick<BookingOrder, 'trip'>): boolean => !!o.trip && MESSAGE_LIVE.includes(o.trip.status);

/** Calling the driver through the masked number (the server's rule, `domain/calls.ts`). */
const CALL_LIVE: TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING', 'RETURNED'];
export const canCall = (o: Pick<BookingOrder, 'trip'>): boolean => !!o.trip && CALL_LIVE.includes(o.trip.status);

/** A tracking link is shown only as a tracking page over https (or this very site, in development). */
export function safeTrackingUrl(url: string | null | undefined, origin: string): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const sameSite = u.origin === new URL(origin).origin;
    return (u.protocol === 'https:' || sameSite) && u.pathname.startsWith('/track/') ? u.toString() : null;
  } catch {
    return null;
  }
}

/** A colour from the install's settings, if it is a plain hex colour; anything else falls back to the default. */
export const safeColor = (c: string | null | undefined, fallback: string): string => (c && /^#[0-9a-f]{6}$/i.test(c) ? c : fallback);

/** A name with whichever of the phone and email are set; a missing one is left out, never shown as "null". */
export const contactLine = (c: { name: string; phone: string | null; email: string | null }): string => [c.name, c.phone, c.email].filter(Boolean).join(', ');
