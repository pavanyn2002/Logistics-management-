// Stores, warehouses and hubs (PRD HUB-1 to HUB-4, task L27). Pure: the module loads hubs and zones and calls these.
//
// A hub serves the places of its own zones and PIN codes, never more than its city serves (excluded zones still
// apply). A hub that names neither serves its whole city. Where several hubs serve a place, the lowest priority number
// goes first, then the nearest (when the place has a point), then the code.

import { haversineKm } from './eway';
import { CityZones, PlaceRef, ZoneRef, cityServes, zoneContains } from './zones';

/** A merchant's own code for a hub (a Shopify location id, "WH-01"): unique per owner, used in URLs and orders. */
const HUB_CODE = /^[A-Za-z0-9._-]{1,40}$/;
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PIN = /^[1-9][0-9]{5}$/;
const MAX_WINDOWS_PER_DAY = 3;
/** Two years of dates: enough to enter next year's holidays before this year's are over. */
const MAX_HOLIDAYS = 730;

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export interface TimeWindow { from: string; to: string }
export type OpeningHours = Record<Weekday, TimeWindow[]>;

/** What deciding which hubs serve a place needs. */
export interface HubArea {
  id: string;
  code: string;
  cityId: string;
  priority: number;
  lat: number;
  lng: number;
  /** PIN codes or 3 to 5 digit prefixes. */
  pincodes: string[];
  /** The hub's own serviceable zones that are switched on, in its city. */
  zones: ZoneRef[];
  /**
   * The hub was set up with no zones and no PIN codes, so it serves its whole city. Decided from what was set up, not
   * from the zones still switched on: a hub whose only zone is switched off serves nothing rather than everything.
   */
  wholeCity: boolean;
}

export interface RankedHub<H extends HubArea> { hub: H; distanceKm: number | null }

type Checked<T> = ({ ok: true } & T) | { ok: false; message: string };

export function validateHubCode(input: string): Checked<{ code: string }> {
  const code = String(input).trim();
  return HUB_CODE.test(code)
    ? { ok: true, code }
    : { ok: false, message: 'The hub code must be 1 to 40 letters, digits, dots, underscores or hyphens' };
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

function checkDay(day: string, input: unknown): Checked<{ windows: TimeWindow[] }> {
  if (!Array.isArray(input)) return { ok: false, message: `Opening hours for ${day} must be a list of windows` };
  if (input.length > MAX_WINDOWS_PER_DAY) return { ok: false, message: `At most ${MAX_WINDOWS_PER_DAY} windows a day (${day})` };
  const windows: TimeWindow[] = [];
  for (const w of input as unknown[]) {
    const keys = w && typeof w === 'object' ? Object.keys(w) : [];
    const { from, to } = (w ?? {}) as { from?: unknown; to?: unknown };
    if (keys.length !== 2 || typeof from !== 'string' || typeof to !== 'string' || !TIME.test(from) || !TIME.test(to)) {
      return { ok: false, message: `Each window on ${day} is { "from": "HH:MM", "to": "HH:MM" } (24-hour, 24:00 for midnight)` };
    }
    if (minutes(to) <= minutes(from)) return { ok: false, message: `A window on ${day} must end after it starts (${from}–${to})` };
    windows.push({ from, to });
  }
  const sorted = [...windows].sort((a, b) => minutes(a.from) - minutes(b.from));
  for (let i = 1; i < sorted.length; i++) {
    if (minutes(sorted[i].from) < minutes(sorted[i - 1].to)) return { ok: false, message: `Windows on ${day} overlap` };
  }
  return { ok: true, windows: sorted };
}

/** Opening hours by weekday; a day left out is closed. */
export function validateOpeningHours(input: unknown): Checked<{ hours: OpeningHours }> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'Opening hours must be an object of weekdays (mon to sun), each a list of windows' };
  }
  const unknownDay = Object.keys(input).find((k) => !(WEEKDAYS as readonly string[]).includes(k));
  if (unknownDay) return { ok: false, message: `"${unknownDay}" is not a weekday: use mon, tue, wed, thu, fri, sat, sun` };
  const hours = {} as OpeningHours;
  for (const day of WEEKDAYS) {
    const checked = checkDay(day, (input as Record<string, unknown>)[day] ?? []);
    if (!checked.ok) return checked;
    hours[day] = checked.windows;
  }
  return { ok: true, hours };
}

/** Closed days as unique, sorted calendar dates (YYYY-MM-DD). */
export function normaliseHolidays(input: readonly string[]): Checked<{ holidays: string[] }> {
  const set = new Set<string>();
  for (const raw of input) {
    const d = String(raw).trim();
    const parsed = new Date(`${d}T00:00:00Z`);
    if (!DATE.test(d) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== d) {
      return { ok: false, message: `"${d}" is not a date (YYYY-MM-DD)` };
    }
    set.add(d);
  }
  if (set.size > MAX_HOLIDAYS) return { ok: false, message: `At most ${MAX_HOLIDAYS} holidays` };
  return { ok: true, holidays: [...set].sort() };
}

/** Whether the hub delivers to the place: inside its city's service, and inside its own area when it names one. */
export function hubServes(hub: HubArea, city: CityZones, place: PlaceRef): boolean {
  if (!cityServes(city, place)) return false;
  if (hub.wholeCity) return true;
  if (hub.zones.some((z) => zoneContains(z, place))) return true;
  const pin = place.pincode ?? '';
  return PIN.test(pin) && hub.pincodes.some((prefix) => pin.startsWith(prefix));
}

const hasPoint = (p: PlaceRef): p is PlaceRef & { lat: number; lng: number } =>
  typeof p.lat === 'number' && typeof p.lng === 'number' && Number.isFinite(p.lat) && Number.isFinite(p.lng);

/** Hubs in the order a place should be served from: priority, then distance, then code. A new list. */
export function rankHubs<H extends HubArea>(hubs: readonly H[], place: PlaceRef): RankedHub<H>[] {
  const point = hasPoint(place) ? place : null;
  return hubs
    .map((hub) => ({ hub, distanceKm: point ? Math.round(haversineKm(point.lat, point.lng, hub.lat, hub.lng) * 10) / 10 : null }))
    .sort((a, b) =>
      a.hub.priority - b.hub.priority
      || (a.distanceKm ?? 0) - (b.distanceKm ?? 0)
      || a.hub.code.localeCompare(b.hub.code));
}
