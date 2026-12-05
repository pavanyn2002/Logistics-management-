/**
 * Stores, warehouses and hubs (apps/api/src/modules/hubs.ts, src/domain/hubs.ts). Pure: the same checks the API makes,
 * so a mistyped window or date is refused here with the API's own wording before anything is sent.
 */
import { normalisePhone } from './format';
import { parsePincodes } from './zones';
import type { PickedParty } from '../ui';

export const HUB_KINDS = ['STORE', 'WAREHOUSE', 'DARK_STORE', 'HUB'] as const;
export type HubKind = (typeof HUB_KINDS)[number];
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const WEEKDAY_NAMES: Record<Weekday, string> = {
  mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
};

export interface TimeWindow { from: string; to: string }

export interface Hub {
  id: string;
  ownerId: string;
  owner: { id: string; name: string };
  code: string;
  name: string;
  kind: HubKind;
  addressLine: string;
  pincode: string;
  lat: number;
  lng: number;
  cityId: string;
  city: { id: string; code: string; name: string };
  contactName: string | null;
  contactPhone: string | null;
  openingHours: Record<Weekday, TimeWindow[]>;
  holidays: string[];
  vehicleTypes: string[];
  zones: { id: string; name: string; active: boolean }[];
  pincodes: string[];
  priority: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

const HUB_CODE = /^[A-Za-z0-9._-]{1,40}$/;
const PINCODE = /^[1-9][0-9]{5}$/;
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_WINDOWS_PER_DAY = 3;

type Checked<T> = ({ ok: true } & T) | { ok: false; message: string };

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** One day's opening hours as typed: "09:00-13:00, 14:00-21:00". Blank is closed. */
export function parseDayHours(text: string): Checked<{ windows: TimeWindow[] }> {
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length > MAX_WINDOWS_PER_DAY) return { ok: false, message: `At most ${MAX_WINDOWS_PER_DAY} windows a day` };
  const windows: TimeWindow[] = [];
  for (const part of parts) {
    const [from = '', to = '', extra] = part.split(/\s*[-–]\s*/);
    if (extra !== undefined || !TIME.test(from) || !TIME.test(to)) return { ok: false, message: `"${part}" is not a window: write it as 09:00-21:00 (24-hour, 24:00 for midnight)` };
    if (minutes(to) <= minutes(from)) return { ok: false, message: `${part} ends before it starts` };
    windows.push({ from, to });
  }
  const sorted = [...windows].sort((a, b) => minutes(a.from) - minutes(b.from));
  for (let i = 1; i < sorted.length; i++) {
    if (minutes(sorted[i].from) < minutes(sorted[i - 1].to)) return { ok: false, message: 'The windows overlap' };
  }
  return { ok: true, windows: sorted };
}

export const formatDayHours = (windows: readonly TimeWindow[]): string => windows.map((w) => `${w.from}-${w.to}`).join(', ');

/** Closed days typed as YYYY-MM-DD, separated by commas, spaces or lines; unique and sorted. */
export function parseHolidays(text: string): Checked<{ holidays: string[] }> {
  const set = new Set<string>();
  for (const d of text.split(/[\s,;]+/).filter(Boolean)) {
    const parsed = new Date(`${d}T00:00:00Z`);
    if (!DATE.test(d) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== d) return { ok: false, message: `"${d}" is not a date (YYYY-MM-DD)` };
    set.add(d);
  }
  return { ok: true, holidays: [...set].sort() };
}

export interface HubForm {
  owner: PickedParty | null;
  code: string;
  name: string;
  kind: HubKind;
  addressLine: string;
  pincode: string;
  lat: string;
  lng: string;
  contactName: string;
  contactPhone: string;
  hours: Record<Weekday, string>;
  holidays: string;
  vehicleTypes: string[];
  zoneIds: string[];
  pincodes: string;
  priority: string;
  active: boolean;
}

export type HubErrors = Partial<Record<keyof HubForm, string>>;

export function blankHub(): HubForm {
  const day = '09:00-21:00';
  return {
    owner: null, code: '', name: '', kind: 'STORE', addressLine: '', pincode: '', lat: '', lng: '', contactName: '', contactPhone: '',
    hours: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: '' },
    holidays: '', vehicleTypes: [], zoneIds: [], pincodes: '', priority: '100', active: true,
  };
}

const coordError = (raw: string, limit: number): string | undefined => {
  if (!raw.trim()) return 'Required: the hub\'s map point decides its city and the distance to customers';
  const n = Number(raw.trim());
  return Number.isFinite(n) && Math.abs(n) <= limit ? undefined : `Enter a number from -${limit} to ${limit}`;
};

export function validateHub(v: HubForm, mode: 'create' | 'edit'): HubErrors {
  const out: HubErrors = {};
  if (mode === 'create') {
    if (!v.owner) out.owner = 'Choose the customer who owns the hub';
    if (!HUB_CODE.test(v.code.trim())) out.code = '1 to 40 letters, digits, dots, underscores or hyphens (the store\'s own code)';
  }
  const name = v.name.trim();
  if (name.length < 2 || name.length > 120) out.name = 'Name is 2 to 120 characters';
  const address = v.addressLine.trim();
  if (address.length < 5 || address.length > 300) out.addressLine = 'Address is 5 to 300 characters';
  if (!PINCODE.test(v.pincode.trim())) out.pincode = 'A six-digit PIN code';
  const lat = coordError(v.lat, 90);
  const lng = coordError(v.lng, 180);
  if (lat) out.lat = lat;
  if (lng) out.lng = lng;
  if (v.contactPhone.trim() && !normalisePhone(v.contactPhone)) out.contactPhone = 'Enter a valid 10-digit mobile number';
  for (const day of WEEKDAYS) {
    const checked = parseDayHours(v.hours[day]);
    if (!checked.ok) {
      out.hours = `${WEEKDAY_NAMES[day]}: ${checked.message}`;
      break;
    }
  }
  const holidays = parseHolidays(v.holidays);
  if (!holidays.ok) out.holidays = holidays.message;
  const pins = parsePincodes(v.pincodes);
  if (!pins.ok) out.pincodes = pins.message;
  const priority = v.priority.trim();
  if (!/^\d+$/.test(priority) || Number(priority) > 10000) out.priority = 'A whole number from 0 to 10,000';
  return out;
}

/** The POST (create) or PATCH (edit) body. Owner and code are sent only when creating: they never change. */
export function hubBody(v: HubForm, mode: 'create' | 'edit'): Record<string, unknown> {
  const hours = Object.fromEntries(WEEKDAYS.map((d) => {
    const checked = parseDayHours(v.hours[d]);
    return [d, checked.ok ? checked.windows : []];
  }));
  const holidays = parseHolidays(v.holidays);
  const pins = parsePincodes(v.pincodes);
  const contactName = v.contactName.trim();
  const contactPhone = v.contactPhone.trim() ? normalisePhone(v.contactPhone) : null;
  return {
    ...(mode === 'create' ? { ownerId: v.owner?.id, code: v.code.trim() } : {}),
    name: v.name.trim(), kind: v.kind, addressLine: v.addressLine.trim(), pincode: v.pincode.trim(),
    lat: Number(v.lat.trim()), lng: Number(v.lng.trim()),
    // Blank on an edit clears what was stored; on a new hub it is simply left out.
    ...(contactName ? { contactName } : mode === 'edit' ? { contactName: null } : {}),
    ...(contactPhone ? { contactPhone } : mode === 'edit' ? { contactPhone: null } : {}),
    openingHours: hours,
    holidays: holidays.ok ? holidays.holidays : [],
    vehicleTypes: v.vehicleTypes,
    zoneIds: v.zoneIds,
    pincodes: pins.ok ? pins.pincodes : [],
    priority: Number(v.priority.trim()),
    active: v.active,
  };
}

export function hubToForm(h: Hub): HubForm {
  return {
    owner: { id: h.owner.id, name: h.owner.name, phone: null },
    code: h.code, name: h.name, kind: h.kind, addressLine: h.addressLine, pincode: h.pincode, lat: String(h.lat), lng: String(h.lng),
    contactName: h.contactName ?? '', contactPhone: h.contactPhone ?? '',
    hours: Object.fromEntries(WEEKDAYS.map((d) => [d, formatDayHours(h.openingHours[d] ?? [])])) as Record<Weekday, string>,
    holidays: h.holidays.join(', '), vehicleTypes: h.vehicleTypes, zoneIds: h.zones.map((z) => z.id), pincodes: h.pincodes.join(', '),
    priority: String(h.priority), active: h.active,
  };
}

/** How the hub's area reads in a list. */
export function areaText(h: Pick<Hub, 'zones' | 'pincodes' | 'city'>): string {
  if (h.zones.length === 0 && h.pincodes.length === 0) return `All of ${h.city.name}`;
  const parts = [...h.zones.map((z) => (z.active ? z.name : `${z.name} (off)`)), ...h.pincodes];
  return parts.length <= 5 ? parts.join(', ') : `${parts.slice(0, 5).join(', ')} and ${parts.length - 5} more`;
}
