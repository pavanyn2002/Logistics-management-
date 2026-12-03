// Cities and serviceable zones (PRD SVC-2, TRD 16.5). Pure: the module loads the zones and calls these.
//
// A zone is a polygon (GeoJSON, [longitude, latitude]), a list of PIN codes, or both. A place with
// coordinates is matched against the polygon; a place without them (platforms that send only PIN codes,
// until geocoding is connected) or a zone without a polygon is matched by PIN code. A zone that cannot
// decide contains nothing.

/** GeoJSON Polygon or MultiPolygon, as stored. */
export type Geometry =
  | { type: 'Polygon'; coordinates: number[][][] }
  | { type: 'MultiPolygon'; coordinates: number[][][][] };

export interface BBox { minLng: number; minLat: number; maxLng: number; maxLat: number }

export type ZoneKind = 'SERVICEABLE' | 'EXCLUDED';

export interface ZoneRef {
  id: string;
  kind: ZoneKind;
  geometry: Geometry | null;
  /** 3 to 6 digit prefixes: "560" is every Bengaluru PIN code, "560017" one PIN code. */
  pincodes: string[];
}

export interface CityZones { id: string; code: string; name: string; zones: ZoneRef[] }

/** Where a pickup or drop is. */
export interface PlaceRef { pincode?: string | null; lat?: number | null; lng?: number | null }

/** Enough for a city's districts drawn by hand or exported from a map tool; more is a sign of a raw boundary file. */
export const MAX_ZONE_POINTS = 5000;
const MAX_POLYGONS = 50;
const PIN_PREFIX = /^[1-9][0-9]{2,5}$/;
const PIN = /^[1-9][0-9]{5}$/;
const MAX_PINCODES = 2000;

type Checked<T> = ({ ok: true } & T) | { ok: false; message: string };

const isPosition = (p: unknown): p is [number, number] =>
  Array.isArray(p) && p.length >= 2 && p.length <= 3 && p.every((n) => typeof n === 'number' && Number.isFinite(n))
  && Math.abs(p[0] as number) <= 180 && Math.abs(p[1] as number) <= 90;

/** A GeoJSON Polygon or MultiPolygon a zone can hold, and its bounding box. */
export function validateGeometry(input: unknown): Checked<{ bbox: BBox }> {
  const g = input as { type?: unknown; coordinates?: unknown } | null;
  if (!g || typeof g !== 'object' || (g.type !== 'Polygon' && g.type !== 'MultiPolygon') || !Array.isArray(g.coordinates)) {
    return { ok: false, message: 'The zone shape must be a GeoJSON Polygon or MultiPolygon' };
  }
  const polygons = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as unknown[];
  if (polygons.length === 0 || polygons.length > MAX_POLYGONS) {
    return { ok: false, message: `A MultiPolygon holds 1 to ${MAX_POLYGONS} polygons` };
  }
  const bbox: BBox = { minLng: 180, minLat: 90, maxLng: -180, maxLat: -90 };
  let points = 0;
  for (const polygon of polygons) {
    if (!Array.isArray(polygon) || polygon.length === 0) return { ok: false, message: 'Each polygon needs at least one ring' };
    for (const ring of polygon as unknown[]) {
      if (!Array.isArray(ring) || ring.length < 4) return { ok: false, message: 'Each ring needs at least 4 points' };
      if (!ring.every(isPosition)) {
        return { ok: false, message: 'Each point must be [longitude, latitude] in degrees (longitude first, as GeoJSON)' };
      }
      const [first, last] = [ring[0] as number[], ring[ring.length - 1] as number[]];
      if (first[0] !== last[0] || first[1] !== last[1]) return { ok: false, message: 'Each ring must be closed: its last point repeats its first' };
      points += ring.length;
      if (points > MAX_ZONE_POINTS) return { ok: false, message: `A zone shape may have at most ${MAX_ZONE_POINTS} points; simplify it` };
      for (const [lng, lat] of ring as number[][]) {
        bbox.minLng = Math.min(bbox.minLng, lng);
        bbox.maxLng = Math.max(bbox.maxLng, lng);
        bbox.minLat = Math.min(bbox.minLat, lat);
        bbox.maxLat = Math.max(bbox.maxLat, lat);
      }
    }
  }
  return { ok: true, bbox };
}

/** Unique, sorted PIN code prefixes (3 to 6 digits, not starting with 0). */
export function normalisePincodes(input: readonly string[]): Checked<{ pincodes: string[] }> {
  const set = new Set<string>();
  for (const raw of input) {
    const p = String(raw).trim();
    if (!PIN_PREFIX.test(p)) return { ok: false, message: `"${p}" is not a PIN code or a 3 to 5 digit PIN code prefix` };
    set.add(p);
  }
  if (set.size > MAX_PINCODES) return { ok: false, message: `A zone may list at most ${MAX_PINCODES} PIN codes` };
  return { ok: true, pincodes: [...set].sort() };
}

/** Even-odd ray casting over every ring, so holes fall out. */
function inPolygon(polygon: number[][][], lng: number, lat: number): boolean {
  let inside = false;
  for (const ring of polygon) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

const hasPoint = (p: PlaceRef): p is PlaceRef & { lat: number; lng: number } =>
  typeof p.lat === 'number' && typeof p.lng === 'number' && Number.isFinite(p.lat) && Number.isFinite(p.lng);

export function zoneContains(zone: ZoneRef, place: PlaceRef): boolean {
  if (zone.geometry && hasPoint(place)) {
    const polygons = zone.geometry.type === 'Polygon' ? [zone.geometry.coordinates] : zone.geometry.coordinates;
    return polygons.some((polygon) => inPolygon(polygon, place.lng, place.lat));
  }
  const pin = place.pincode ?? '';
  return PIN.test(pin) && zone.pincodes.some((prefix) => pin.startsWith(prefix));
}

/** In one of the city's serviceable zones and in none of its excluded ones. */
export const cityServes = (city: CityZones, place: PlaceRef): boolean =>
  city.zones.some((z) => z.kind === 'SERVICEABLE' && zoneContains(z, place))
  && !city.zones.some((z) => z.kind === 'EXCLUDED' && zoneContains(z, place));

/** The first city (in list order) whose zones serve the place, or null. */
export function cityAt<C extends CityZones>(cities: readonly C[], place: PlaceRef): C | null {
  return cities.find((c) => cityServes(c, place)) ?? null;
}

export type SameCity<C extends CityZones = CityZones> =
  | { ok: true; city: C }
  | { ok: false; code: 'PLACE_REQUIRED' | 'NOT_SERVICEABLE' | 'CROSS_CITY'; message: string };

/**
 * Whether a same-city trip is served (TRD 16.5): pickup and drop each in a serviceable zone of one city.
 * Where two cities' zones overlap, a city both ends share wins; the list's order breaks a tie.
 */
export function resolveSameCity<C extends CityZones>(cities: readonly C[], pickup: PlaceRef, drop: PlaceRef): SameCity<C> {
  for (const [end, place] of [['pickup', pickup], ['drop', drop]] as const) {
    if (!hasPoint(place) && !PIN.test(place.pincode ?? '')) {
      return { ok: false, code: 'PLACE_REQUIRED', message: `Send the ${end} PIN code or its coordinates: same-city service is checked against the service zones` };
    }
  }
  const from = cities.filter((c) => cityServes(c, pickup));
  const to = cities.filter((c) => cityServes(c, drop));
  const shared = from.find((c) => to.includes(c));
  if (shared) return { ok: true, city: shared };
  if (from.length === 0) return { ok: false, code: 'NOT_SERVICEABLE', message: 'The pickup is outside the service zones' };
  if (to.length === 0) return { ok: false, code: 'NOT_SERVICEABLE', message: 'The drop is outside the service zones' };
  return {
    ok: false,
    code: 'CROSS_CITY',
    message: `The pickup is in ${from[0].name} and the drop in ${to[0].name}: same-city service needs both ends in one city`,
  };
}
