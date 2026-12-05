import { normalisePhone } from './format';

/**
 * Forms of the console screens added late in task L11: a drop change taken for a customer (PRD TRP-15), carriers
 * (CAR-1 to CAR-3) and the vehicle catalogue (SVC-3). The API checks everything again; these give the message early.
 */

type Result<B, K extends string> = { body: B; errors: null } | { body: null; errors: Partial<Record<K, string>> };

export const SAME_CITY: readonly string[] = ['CITY_ON_DEMAND', 'CITY_SCHEDULED'];
export const SERVICE_TYPES = ['INTERCITY_FTL', 'CITY_ON_DEMAND', 'CITY_SCHEDULED'] as const;
const PINCODE = /^[1-9]\d{5}$/;
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const TYPE_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;

// ---------- drop change (TRP-15) ----------

/** A same-city order whose vehicle has not reached the drop; the API also refuses carrier trips and paid fares. */
export function mayChangeDrop(o: { serviceType?: string | null; status: string }): boolean {
  return SAME_CITY.includes(o.serviceType ?? '') && ['OPEN', 'ASSIGNED', 'IN_PROGRESS'].includes(o.status);
}

export interface DropForm {
  dropName: string;
  dropAddress: string;
  dropPincode: string;
  dropLat: string;
  dropLng: string;
  consigneePhone: string;
}

export interface DropBody {
  dropName: string;
  dropAddress: string;
  dropPincode?: string;
  dropLat?: number;
  dropLng?: number;
  consigneePhone?: string;
}

const coord = (raw: string, max: number): number | null | undefined => {
  if (!raw.trim()) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) && Math.abs(n) <= max ? n : null;
};

/** A new drop; an order priced from a map point needs the new point too (the fare is worked out from it). */
export function dropChangeBody(f: DropForm, needsLocation: boolean): Result<DropBody, keyof DropForm> {
  const errors: Partial<Record<keyof DropForm, string>> = {};
  const name = f.dropName.trim();
  const address = f.dropAddress.trim();
  if (name.length < 2 || name.length > 160) errors.dropName = 'Enter the receiver or place name (2 to 160 characters)';
  if (address.length < 2 || address.length > 300) errors.dropAddress = 'Enter the address (2 to 300 characters)';
  if (f.dropPincode.trim() && !PINCODE.test(f.dropPincode.trim())) errors.dropPincode = 'A PIN code is six digits';
  const lat = coord(f.dropLat, 90);
  const lng = coord(f.dropLng, 180);
  if (lat === null) errors.dropLat = 'Latitude is a number between -90 and 90';
  if (lng === null) errors.dropLng = 'Longitude is a number between -180 and 180';
  if (lat !== null && lng !== null && (lat === undefined) !== (lng === undefined)) errors[lat === undefined ? 'dropLat' : 'dropLng'] = 'Give both coordinates, or neither';
  if (needsLocation && lat === undefined && lng === undefined) errors.dropLat = 'This order was priced from a map point: give the new drop’s coordinates';
  let phone: string | undefined;
  if (f.consigneePhone.trim()) {
    phone = normalisePhone(f.consigneePhone) ?? undefined;
    if (!phone) errors.consigneePhone = 'Enter a 10-digit mobile number';
  }
  if (Object.keys(errors).length) return { body: null, errors };
  return {
    body: {
      dropName: name,
      dropAddress: address,
      ...(f.dropPincode.trim() ? { dropPincode: f.dropPincode.trim() } : {}),
      ...(lat !== undefined && lat !== null && lng !== undefined && lng !== null ? { dropLat: lat, dropLng: lng } : {}),
      ...(phone ? { consigneePhone: phone } : {}),
    },
    errors: null,
  };
}

// ---------- carriers (CAR-1 to CAR-3) ----------

export interface CarrierForm {
  name: string;
  enabled: boolean;
  config: string;
  webhookSecret: string;
  pan: string;
}

export interface CarrierBody {
  name?: string;
  enabled: boolean;
  config: Record<string, unknown>;
  webhookSecret?: string;
  pan?: string;
}

/**
 * A carrier's settings. Credentials come back masked ("…abcd"), so a masked value is refused rather than saved over
 * the real one: the admin types the token again whenever they save.
 */
export function carrierBody(f: CarrierForm): Result<CarrierBody, keyof CarrierForm> {
  const errors: Partial<Record<keyof CarrierForm, string>> = {};
  const name = f.name.trim();
  if (name && (name.length < 2 || name.length > 100)) errors.name = 'A name is 2 to 100 characters';
  let config: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(f.config.trim() || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    config = parsed as Record<string, unknown>;
    if (Object.values(config).some((v) => typeof v === 'string' && v.startsWith('…'))) errors.config = 'Type the credentials again: a masked value (…) cannot be saved';
  } catch {
    errors.config = 'The settings must be a JSON object, e.g. {"authToken": "…"}';
  }
  const secret = f.webhookSecret.trim();
  if (secret && (secret.length < 8 || secret.length > 200)) errors.webhookSecret = 'The webhook secret is 8 to 200 characters';
  const pan = f.pan.trim().toUpperCase();
  if (pan && !PAN.test(pan)) errors.pan = 'A PAN looks like ABCDE1234F';
  if (Object.keys(errors).length) return { body: null, errors };
  return { body: { ...(name ? { name } : {}), enabled: f.enabled, config, ...(secret ? { webhookSecret: secret } : {}), ...(pan ? { pan } : {}) }, errors: null };
}

/** Settings shown for editing: masked credentials are left out so they are typed again, never saved masked. */
export function editableConfig(config: Record<string, unknown> | undefined): string {
  const kept = Object.fromEntries(Object.entries(config ?? {}).filter(([, v]) => !(typeof v === 'string' && v.startsWith('…'))));
  return JSON.stringify(kept, null, 2);
}

/** The API cancels a booked carrier only before the courier has the goods (its trip assigned or at the pickup). */
export function mayCancelCarrier(b: { status: string; trip: { status: string } | null }): boolean {
  return b.status === 'BOOKED' && (!b.trip || ['ASSIGNED', 'AT_PICKUP'].includes(b.trip.status));
}

// ---------- vehicle catalogue (SVC-3) ----------

export interface VehicleTypeForm {
  code: string;
  name: string;
  payloadKg: string;
  bodyLengthMm: string;
  bodyWidthMm: string;
  bodyHeightMm: string;
  gvwKg: string;
  serviceTypes: string[];
  sortOrder: string;
}

export interface VehicleTypeBody {
  code?: string;
  name: string;
  payloadKg: number;
  /** On a change, null clears a size that was set. */
  bodyLengthMm?: number | null;
  bodyWidthMm?: number | null;
  bodyHeightMm?: number | null;
  /** Gross vehicle weight, laden (city entry rules by weight); null clears it on a change. */
  gvwKg?: number | null;
  serviceTypes: string[];
  sortOrder?: number;
}

const whole = (raw: string): number | null => (/^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null);

/** A catalogue entry; the code is fixed once made (orders and rules refer to it). */
export function vehicleTypeBody(f: VehicleTypeForm, creating: boolean): Result<VehicleTypeBody, keyof VehicleTypeForm> {
  const errors: Partial<Record<keyof VehicleTypeForm, string>> = {};
  const code = f.code.trim().toUpperCase();
  if (creating && !TYPE_CODE.test(code)) errors.code = '2 to 40 capital letters, digits or underscores, starting with a letter (e.g. EV_THREE_WHEELER)';
  const name = f.name.trim();
  if (name.length < 2 || name.length > 80) errors.name = 'A name is 2 to 80 characters';
  const payload = whole(f.payloadKg);
  if (payload === null || payload < 1 || payload > 80_000) errors.payloadKg = 'Payload is 1 to 80,000 kg';
  const dims: [keyof VehicleTypeForm & keyof VehicleTypeBody, number][] = [['bodyLengthMm', 25_000], ['bodyWidthMm', 5_000], ['bodyHeightMm', 5_000]];
  const sizes: Partial<VehicleTypeBody> = {};
  for (const [key, max] of dims) {
    const raw = f[key] as string;
    if (!raw.trim()) {
      // Left blank on a change: the size is cleared (sending nothing would keep the old one).
      if (!creating) (sizes as Record<string, null>)[key] = null;
      continue;
    }
    const v = whole(raw);
    if (v === null || v < 100 || v > max) errors[key] = `100 to ${max.toLocaleString('en-IN')} mm, or empty`;
    else (sizes as Record<string, number>)[key] = v;
  }
  if (!f.gvwKg.trim()) {
    if (!creating) sizes.gvwKg = null;
  } else {
    const gvw = whole(f.gvwKg);
    if (gvw === null || gvw < 100 || gvw > 60_000) errors.gvwKg = '100 to 60,000 kg, or empty';
    else sizes.gvwKg = gvw;
  }
  const services = f.serviceTypes.filter((s) => (SERVICE_TYPES as readonly string[]).includes(s));
  if (!services.length) errors.serviceTypes = 'Choose at least one service type';
  let sortOrder: number | undefined;
  if (f.sortOrder.trim()) {
    const v = whole(f.sortOrder);
    if (v === null || v > 100_000) errors.sortOrder = '0 to 100,000';
    else sortOrder = v;
  }
  if (Object.keys(errors).length || payload === null) return { body: null, errors };
  return {
    body: { ...(creating ? { code } : {}), name, payloadKg: payload, ...sizes, serviceTypes: [...new Set(services)], ...(sortOrder !== undefined ? { sortOrder } : {}) },
    errors: null,
  };
}
