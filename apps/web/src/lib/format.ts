import type { DocType, TripStatus } from './types';

/** The business runs on India time; a screen opened elsewhere shows the same day and hour the office and the API use. */
const INDIA = 'Asia/Kolkata';
const INDIA_OFFSET = '+05:30';
const INDIA_OFFSET_MS = 330 * 60_000;
const DATE = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: INDIA });
const DATE_TIME = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: INDIA });
const TIME = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: INDIA });

function parse(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export const fmtDate = (value: string | null | undefined): string => {
  const d = parse(value);
  return d ? DATE.format(d) : '—';
};
export const fmtDateTime = (value: string | null | undefined): string => {
  const d = parse(value);
  return d ? DATE_TIME.format(d) : '—';
};
export const fmtTime = (value: string | null | undefined): string => {
  const d = parse(value);
  return d ? TIME.format(d) : '—';
};

/** A date and time in a screen language (`en`, `hi`, `kn`), Indian style. */
export function fmtDateTimeIn(value: string | null | undefined, lang: string): string {
  const d = parse(value);
  // India time on every device, so the hour shown is the hour the driver and the office see.
  return d ? new Intl.DateTimeFormat(`${lang}-IN`, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: INDIA }).format(d) : '—';
}

/** "3 min ago", "2 h ago", then the date; in another screen language through the browser's own wording. */
export function fmtAgo(value: string | null | undefined, now = Date.now(), lang = 'en'): string {
  const d = parse(value);
  if (!d) return '—';
  const mins = Math.round((now - d.getTime()) / 60_000);
  if (lang !== 'en' && mins < 60 * 24) {
    const rel = new Intl.RelativeTimeFormat(`${lang}-IN`, { numeric: 'auto' });
    return mins < 60 ? rel.format(-Math.max(mins, 0), 'minute') : rel.format(-Math.round(mins / 60), 'hour');
  }
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
  return lang === 'en' ? fmtDateTime(value) : fmtDateTimeIn(value, lang);
}

/** Whole days from now until the date (negative when past). */
export function daysUntil(value: string | null | undefined, now = Date.now()): number | null {
  const d = parse(value);
  return d ? Math.ceil((d.getTime() - now) / 86_400_000) : null;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Value for <input type="datetime-local">, as India time: the same clock the screens show it back on. */
export function toLocalInput(d: Date): string {
  const i = new Date(d.getTime() + INDIA_OFFSET_MS);
  return `${i.getUTCFullYear()}-${pad(i.getUTCMonth() + 1)}-${pad(i.getUTCDate())}T${pad(i.getUTCHours())}:${pad(i.getUTCMinutes())}`;
}
/** Value for <input type="date">. */
export function toDateInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/;
/** datetime-local value, read as India time, to the ISO string the API expects; null if it is not a date. */
export function localInputToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(WALL_CLOCK.test(value) ? `${value}${INDIA_OFFSET}` : value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** "POD_SUBMITTED" -> "Pod submitted" for enums without a hand-written label. */
export function humanize(code: string | null | undefined): string {
  if (!code) return '—';
  const s = code.replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const TRIP_STATUS_LABEL: Record<TripStatus, string> = {
  ASSIGNED: 'Assigned',
  AT_PICKUP: 'At pickup',
  LOADED: 'Loaded',
  IN_TRANSIT: 'In transit',
  AT_DROP: 'At drop',
  UNLOADED: 'Unloaded',
  HELD: 'Held after failed delivery',
  RETURNING: 'Returning to sender',
  RETURNED: 'Back with sender',
  POD_SUBMITTED: 'POD submitted',
  POD_VERIFIED: 'POD verified',
  SETTLED: 'Settled',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled',
  REBOOKED: 'Booked again (missed delivery)',
};

const LABELS: Record<string, string> = {
  ...TRIP_STATUS_LABEL,
  RCM: 'Reverse charge (RCM)',
  FORWARD: 'Forward charge',
  INDIVIDUAL_HUF: 'Individual / HUF',
  PER_TRIP: 'Per trip',
  PER_TONNE: 'Per tonne',
  PER_KM: 'Per km',
  UPI: 'UPI',
  FASTAG: 'FASTag',
  ORG: 'Organisation',
  RC: 'Registration certificate (RC)',
  PUC: 'Pollution certificate (PUC)',
  PAN: 'PAN card',
  AADHAAR: 'Aadhaar (last 4 digits only)',
  GST_CERTIFICATE: 'GST certificate',
  TDS_DECLARATION: 'TDS declaration',
  DRIVING_LICENCE: 'Driving licence',
  ADMIN: 'Admin',
  OPS: 'Operations',
  IN_PROGRESS: 'In progress',
  SOS: 'SOS',
  EWAY_BILL: 'E-way bill',
  EWAY_EXPIRY: 'E-way bill expiry',
  GEOFENCE: 'Location mismatch',
  GEOFENCE_MISMATCH: 'Location mismatch',
};

export const label = (code: string | null | undefined): string => (code ? (LABELS[code] ?? humanize(code)) : '—');

export type Tone = 'green' | 'amber' | 'red' | 'blue' | 'grey' | 'critical';

const TONES: Record<string, Tone> = {
  ACTIVE: 'green', VERIFIED: 'green', PAID: 'green', DELIVERED: 'green', CONFIRMED: 'green', ACCEPTED: 'green', RESOLVED: 'green',
  POD_VERIFIED: 'green', SETTLED: 'green', CLOSED: 'grey',
  PENDING: 'amber', UNVERIFIED: 'amber', DRAFT: 'amber', SENT: 'amber', ACKNOWLEDGED: 'amber', WARN: 'amber', POD_SUBMITTED: 'amber', MEDIUM: 'amber', ISSUED: 'amber',
  HELD: 'amber', RETURNING: 'amber', RETURNED: 'amber', REBOOKED: 'amber',
  SUSPENDED: 'red', REJECTED: 'red', CANCELLED: 'red', BLOCK: 'red', DECLINED: 'red', HIGH: 'red', CRITICAL: 'critical',
  OPEN: 'blue', ASSIGNED: 'blue', AT_PICKUP: 'blue', LOADED: 'blue', IN_TRANSIT: 'blue', AT_DROP: 'blue', UNLOADED: 'blue', IN_PROGRESS: 'blue', APPROVED: 'blue',
  WITHDRAWN: 'grey', LOW: 'grey',
  // L16 payments and refunds
  PROCESSED: 'green', CREATED: 'amber', AWAITING: 'amber', FAILED: 'red', EXPIRED: 'grey',
};

export const toneFor = (code: string | null | undefined): Tone => (code ? (TONES[code] ?? 'grey') : 'grey');

export const VEHICLE_DOC_TYPES: DocType[] = ['RC', 'FITNESS', 'INSURANCE', 'PUC', 'ROAD_TAX', 'PERMIT', 'OTHER'];
export const PARTY_DOC_TYPES: DocType[] = ['DRIVING_LICENCE', 'PAN', 'AADHAAR', 'GST_CERTIFICATE', 'AGREEMENT', 'TDS_DECLARATION', 'OTHER'];
export const LICENCE_CLASSES = ['LMV', 'TRANS', 'HMV', 'HGMV'] as const;
export const CHARGE_KINDS = ['DETENTION', 'LOADING', 'UNLOADING', 'EXPENSE_CLAIM', 'SHORTAGE', 'DAMAGE', 'LATE_DELIVERY', 'TOLL', 'OTHER'] as const;
export const CONSENT_PURPOSES = ['ONBOARDING', 'TRIP_TRACKING', 'PAYMENTS', 'MARKETING'] as const;
export const LANGUAGE_LABELS: Record<string, string> = { en: 'English', hi: 'हिन्दी (Hindi)', kn: 'ಕನ್ನಡ (Kannada)' };

/** A consent text as the API serves it (`GET /public/consent-texts/:purpose`). */
export interface ConsentText {
  purpose: string;
  version: string;
  language: string;
  title: string;
  text: string;
}

/** GST state codes (first two digits of a GSTIN). */
export const STATES: Record<string, string> = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
  '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh',
  '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam',
  '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
  '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep',
  '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman & Nicobar Islands', '36': 'Telangana',
  '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other territory',
};
export const STATE_OPTIONS = Object.entries(STATES).sort(([a], [b]) => a.localeCompare(b)).map(([code, name]) => ({ value: code, label: `${code} · ${name}` }));
export const stateName = (code: string | null | undefined): string => (code ? `${STATES[code] ?? 'State'} (${code})` : '—');

// ---- validation rules, mirroring the API DTOs ----

export const RE = {
  pan: /^[A-Z]{5}[0-9]{4}[A-Z]$/,
  gstin: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/,
  ifsc: /^[A-Z]{4}0[A-Z0-9]{6}$/,
  state: /^[0-9]{2}$/,
  bankAccount: /^[0-9]{6,18}$/,
  last4: /^[0-9]{4}$/,
  eway: /^[0-9]{12}$/,
  otp: /^[0-9]{6}$/,
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  regNo: /^[A-Za-z]{2}[ -]?[0-9]{1,2}[ -]?[A-Za-z]{0,3}[ -]?[0-9]{4}$|^[0-9]{2}[ -]?BH[ -]?[0-9]{4}[ -]?[A-Za-z]{1,2}$/,
};

/** Same normalisation as the API: 10 digits starting 6–9, with an optional +91 / 0 prefix. */
export function normalisePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits.length === 11 && digits.startsWith('0') ? digits.slice(1) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

export const phoneError = (raw: string, required = true): string | undefined => {
  if (!raw.trim()) return required ? 'Enter a mobile number' : undefined;
  return normalisePhone(raw) ? undefined : 'Enter a valid 10-digit mobile number';
};

/** Whole number within a range, as the API's @IsInt @Min @Max. */
export function intError(raw: string, min: number, max: number, required = true): string | undefined {
  if (!raw.trim()) return required ? 'Required' : undefined;
  if (!/^\d+$/.test(raw.trim())) return 'Enter a whole number';
  const n = Number(raw);
  if (n < min) return `Must be at least ${min.toLocaleString('en-IN')}`;
  if (n > max) return `Must be at most ${max.toLocaleString('en-IN')}`;
  return undefined;
}

export function textError(raw: string, min: number, max: number, required = true): string | undefined {
  const s = raw.trim();
  if (!s) return required ? 'Required' : undefined;
  if (s.length < min) return `Must be at least ${min} characters`;
  if (raw.length > max) return `Must be at most ${max} characters`;
  return undefined;
}

/** Drops empty strings so optional fields are simply omitted from the request. */
export function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === '' || v === undefined || v === null) continue;
    out[k] = v;
  }
  return out as Partial<T>;
}

export const mapsUrl = (lat: number, lng: number): string => `https://www.google.com/maps?q=${lat},${lng}`;
