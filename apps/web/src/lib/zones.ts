/**
 * Cities and zones (apps/api/src/modules/cities.ts, src/domain/zones.ts). Pure: the same checks the API makes, so a
 * pasted shape or PIN code list is refused here with the API's own wording before anything is sent.
 */
import { RE } from './format';

export type ZoneKind = 'SERVICEABLE' | 'EXCLUDED';
export const ZONE_KINDS: ZoneKind[] = ['SERVICEABLE', 'EXCLUDED'];

export interface City {
  id: string;
  code: string;
  name: string;
  stateCode: string;
  timezone: string;
  centreLat: number | null;
  centreLng: number | null;
  scheduledTransitDays: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  _count?: { zones: number };
}

/** GeoJSON Polygon or MultiPolygon, [longitude, latitude]. */
export type Geometry = { type: 'Polygon'; coordinates: number[][][] } | { type: 'MultiPolygon'; coordinates: number[][][][] };

export interface Zone {
  id: string;
  cityId: string;
  name: string;
  kind: ZoneKind;
  geometry: Geometry | null;
  pincodes: string[];
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export const MAX_ZONE_POINTS = 5000;
const MAX_POLYGONS = 50;
const MAX_PINCODES = 2000;
const PIN_PREFIX = /^[1-9][0-9]{2,5}$/;
const CITY_CODE = /^[a-z][a-z0-9-]{1,39}$/;

type Checked<T> = ({ ok: true } & T) | { ok: false; message: string };

/** PIN codes or 3 to 5 digit prefixes, separated by commas, spaces or new lines; returned unique and sorted. */
export function parsePincodes(text: string): Checked<{ pincodes: string[] }> {
  const set = new Set<string>();
  for (const p of text.split(/[\s,;]+/).filter(Boolean)) {
    if (!PIN_PREFIX.test(p)) return { ok: false, message: `"${p}" is not a PIN code or a 3 to 5 digit PIN code prefix` };
    set.add(p);
  }
  if (set.size > MAX_PINCODES) return { ok: false, message: `A zone may list at most ${MAX_PINCODES} PIN codes` };
  return { ok: true, pincodes: [...set].sort() };
}

const isPosition = (p: unknown): p is [number, number] =>
  Array.isArray(p) && p.length >= 2 && p.length <= 3 && p.every((n) => typeof n === 'number' && Number.isFinite(n))
  && Math.abs(p[0] as number) <= 180 && Math.abs(p[1] as number) <= 90;

/** The API's validateGeometry: a Polygon or MultiPolygon with closed rings of at least 4 points, at most 5,000 points. */
export function checkGeometry(input: unknown): Checked<{ geometry: Geometry }> {
  const g = input as { type?: unknown; coordinates?: unknown } | null;
  if (!g || typeof g !== 'object' || (g.type !== 'Polygon' && g.type !== 'MultiPolygon') || !Array.isArray(g.coordinates)) {
    return { ok: false, message: 'The zone shape must be a GeoJSON Polygon or MultiPolygon' };
  }
  const polygons = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as unknown[];
  if (polygons.length === 0 || polygons.length > MAX_POLYGONS) return { ok: false, message: `A MultiPolygon holds 1 to ${MAX_POLYGONS} polygons` };
  let points = 0;
  for (const polygon of polygons) {
    if (!Array.isArray(polygon) || polygon.length === 0) return { ok: false, message: 'Each polygon needs at least one ring' };
    for (const ring of polygon as unknown[]) {
      if (!Array.isArray(ring) || ring.length < 4) return { ok: false, message: 'Each ring needs at least 4 points' };
      if (!ring.every(isPosition)) return { ok: false, message: 'Each point must be [longitude, latitude] in degrees (longitude first, as GeoJSON)' };
      const first = ring[0] as number[];
      const last = ring[ring.length - 1] as number[];
      if (first[0] !== last[0] || first[1] !== last[1]) return { ok: false, message: 'Each ring must be closed: its last point repeats its first' };
      points += ring.length;
      if (points > MAX_ZONE_POINTS) return { ok: false, message: `A zone shape may have at most ${MAX_ZONE_POINTS} points; simplify it` };
    }
  }
  return { ok: true, geometry: { type: g.type, coordinates: g.coordinates } as Geometry };
}

/**
 * Pasted GeoJSON to a zone shape. Blank means no shape. A Feature, or a FeatureCollection holding exactly one
 * feature (what map tools export), is unwrapped to its geometry.
 */
export function parseGeometry(text: string): Checked<{ geometry: Geometry | null }> {
  if (!text.trim()) return { ok: true, geometry: null };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, message: 'This is not valid JSON. Paste a GeoJSON Polygon or MultiPolygon.' };
  }
  const v = value as { type?: unknown; geometry?: unknown; features?: unknown } | null;
  if (v && v.type === 'FeatureCollection') {
    if (!Array.isArray(v.features) || v.features.length !== 1) return { ok: false, message: 'Paste one shape: this FeatureCollection does not hold exactly one feature' };
    value = (v.features[0] as { geometry?: unknown } | null)?.geometry;
  } else if (v && v.type === 'Feature') {
    value = v.geometry;
  }
  return checkGeometry(value);
}

/** A zone needs a shape, PIN codes, or both; an excluded zone needs its PIN codes (API: ZONE_EMPTY, EXCLUDED_ZONE_NEEDS_PINCODES). */
export function zoneContentError(kind: ZoneKind, hasShape: boolean, pincodeCount: number): string | null {
  if (!hasShape && pincodeCount === 0) return 'A zone needs a shape, PIN codes, or both';
  if (kind === 'EXCLUDED' && pincodeCount === 0) return 'An excluded zone needs its PIN codes too, so requests that send only PIN codes are kept out';
  return null;
}

export interface ZoneForm {
  name: string;
  kind: ZoneKind;
  pincodes: string;
  geometry: string;
  active: boolean;
}

export type ZoneErrors = Partial<Record<keyof ZoneForm, string>>;

export function validateZone(v: ZoneForm): ZoneErrors {
  const out: ZoneErrors = {};
  const name = v.name.trim();
  if (name.length < 2 || name.length > 80) out.name = 'Name is 2 to 80 characters';
  const pins = parsePincodes(v.pincodes);
  const shape = parseGeometry(v.geometry);
  if (!pins.ok) out.pincodes = pins.message;
  if (!shape.ok) out.geometry = shape.message;
  if (pins.ok && shape.ok) {
    const content = zoneContentError(v.kind, shape.geometry !== null, pins.pincodes.length);
    if (content) out[v.kind === 'EXCLUDED' ? 'pincodes' : 'geometry'] = content;
  }
  return out;
}

/** The POST or PATCH body. On an edit an empty shape is sent as null, which removes the stored one. */
export function zoneBody(v: ZoneForm): Record<string, unknown> {
  const pins = parsePincodes(v.pincodes);
  const shape = parseGeometry(v.geometry);
  return {
    name: v.name.trim(), kind: v.kind, active: v.active,
    pincodes: pins.ok ? pins.pincodes : [],
    geometry: shape.ok ? shape.geometry : null,
  };
}

export function zoneToForm(z: Zone): ZoneForm {
  return { name: z.name, kind: z.kind, pincodes: z.pincodes.join(', '), geometry: z.geometry ? JSON.stringify(z.geometry, null, 2) : '', active: z.active };
}

/** Number of points in a stored shape, for the zone list. */
export function pointCount(g: Geometry | null): number {
  if (!g) return 0;
  const polygons = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  return polygons.reduce((n, p) => n + p.reduce((m, ring) => m + ring.length, 0), 0);
}

// ---------- cities ----------

export interface CityForm {
  code: string;
  name: string;
  stateCode: string;
  timezone: string;
  centreLat: string;
  centreLng: string;
  scheduledTransitDays: string;
  active: boolean;
}

export type CityErrors = Partial<Record<keyof CityForm, string>>;

const isTimezone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-IN', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const coordError = (raw: string, limit: number): string | null => {
  if (!raw.trim()) return null;
  const n = Number(raw.trim());
  return Number.isFinite(n) && Math.abs(n) <= limit ? null : `Enter a number from -${limit} to ${limit}`;
};

export function validateCity(v: CityForm, mode: 'create' | 'edit', hadCentre = false): CityErrors {
  const out: CityErrors = {};
  if (mode === 'create' && !CITY_CODE.test(v.code.trim())) out.code = '2 to 40 lowercase letters, digits or hyphens, starting with a letter (e.g. bengaluru)';
  const name = v.name.trim();
  if (name.length < 2 || name.length > 80) out.name = 'Name is 2 to 80 characters';
  if (!RE.state.test(v.stateCode)) out.stateCode = 'Choose the GST state';
  if (v.timezone.trim() && (v.timezone.length > 60 || !isTimezone(v.timezone.trim()))) out.timezone = 'Use an IANA time zone name such as Asia/Kolkata';
  const lat = coordError(v.centreLat, 90);
  const lng = coordError(v.centreLng, 180);
  if (lat) out.centreLat = lat;
  if (lng) out.centreLng = lng;
  if (!lat && !lng && !!v.centreLat.trim() !== !!v.centreLng.trim()) out[v.centreLat.trim() ? 'centreLng' : 'centreLat'] = 'Give both latitude and longitude, or neither';
  // The API keeps a stored centre when none is sent: it can be moved, not removed.
  if (mode === 'edit' && hadCentre && !v.centreLat.trim() && !v.centreLng.trim()) out.centreLat = 'A saved centre can be moved but not removed: enter the new centre';
  const days = v.scheduledTransitDays.trim();
  if (days && (!/^\d+$/.test(days) || Number(days) < 1 || Number(days) > 30)) out.scheduledTransitDays = 'Enter 1 to 30 days';
  return out;
}

export function cityBody(v: CityForm, mode: 'create' | 'edit'): Record<string, unknown> {
  const body: Record<string, unknown> = { name: v.name.trim(), stateCode: v.stateCode, active: v.active };
  if (mode === 'create') body.code = v.code.trim();
  if (v.timezone.trim()) body.timezone = v.timezone.trim();
  if (v.centreLat.trim() && v.centreLng.trim()) {
    body.centreLat = Number(v.centreLat.trim());
    body.centreLng = Number(v.centreLng.trim());
  }
  if (v.scheduledTransitDays.trim()) body.scheduledTransitDays = Number(v.scheduledTransitDays.trim());
  return body;
}

export function cityToForm(c: City): CityForm {
  return {
    code: c.code, name: c.name, stateCode: c.stateCode, timezone: c.timezone, centreLat: c.centreLat == null ? '' : String(c.centreLat),
    centreLng: c.centreLng == null ? '' : String(c.centreLng), scheduledTransitDays: String(c.scheduledTransitDays), active: c.active,
  };
}
