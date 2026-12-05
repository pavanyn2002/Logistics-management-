/**
 * Route mode (PRD RTS-2; task L31): a driver on a multi-stop route works through its stops in order. What the app
 * gets from GET /routes, and the pure rules the home screen uses to show it.
 */
export type RouteStatus = 'PLANNED' | 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
/** A stop's status; the server may add one this build does not know, so any other string is kept as it is. */
export type StopStatus = 'PLANNED' | 'PENDING' | 'ARRIVED' | 'DONE' | 'FAILED' | 'CANCELLED';

export interface RouteStop {
  id: string;
  seq: number;
  kind: 'PICKUP' | 'DROP';
  status: StopStatus | (string & {});
  plannedAt: string | null;
  order: { id: string; orderNo: string; parcels: number | null; weightKg: number; volumeL: number | null };
  trip: { id: string; tripNo: string; status: string; failReason: string | null } | null;
  place: { name: string; address: string; city: string; pincode: string; lat: number | null; lng: number | null };
  window: { from: string | null; to: string | null } | null;
  parcels: { of: number; loaded: number; dropped: number } | null;
}

export interface DriverRoute {
  id: string;
  routeNo: string;
  date: string;
  /** The shift, as HH:MM in India time. */
  from: string;
  to: string;
  status: RouteStatus | (string & {});
  hub: { id: string; code: string; name: string; addressLine: string; lat: number; lng: number };
  vehicle: { regNo: string } | null;
  stops: RouteStop[];
}

const INDIA_OFFSET_MS = 330 * 60_000;
const FINISHED: ReadonlySet<string> = new Set(['DONE', 'FAILED', 'CANCELLED']);
const KNOWN_STOP: ReadonlySet<string> = new Set(['PLANNED', 'PENDING', 'ARRIVED', 'DONE', 'FAILED', 'CANCELLED']);
/** Which route to show first when there are several today: the one on the road, then the ones still to start. */
const ROUTE_ORDER: readonly string[] = ['IN_PROGRESS', 'ASSIGNED', 'PLANNED', 'COMPLETED'];

/** Today's date in India (YYYY-MM-DD), whatever time zone the phone is set to. India has no daylight saving. */
export function todayInIndia(now: number = Date.now()): string {
  return new Date(now + INDIA_OFFSET_MS).toISOString().slice(0, 10);
}

/** A moment as HH:MM in India time; null for a missing or broken value. */
export function clockInIndia(iso: string | null | undefined): string | null {
  const ms = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(ms)) return null;
  return new Date(ms + INDIA_OFFSET_MS).toISOString().slice(11, 16);
}

/** A stop still to be worked: not delivered, failed or cancelled. An unknown status counts as still to do. */
export function isStopOpen(stop: Pick<RouteStop, 'status'>): boolean {
  return !FINISHED.has(stop.status);
}

/** The index of the stop to work next (the first one still open), or -1 when every stop is finished. */
export function nextStopIndex(stops: readonly Pick<RouteStop, 'status'>[]): number {
  return stops.findIndex(isStopOpen);
}

/** The string key of a stop's status, or null for a status this build does not know (shown as the server sent it). */
export function stopStatusKey(status: string): `stop.${StopStatus}` | null {
  return KNOWN_STOP.has(status) ? (`stop.${status}` as `stop.${StopStatus}`) : null;
}

/** Driving directions to a point in Google Maps; null when the stop has no point (the address is shown instead). */
export function directionsUrl(lat: number | null | undefined, lng: number | null | undefined): string | null {
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
}

/** The routes to show today: not cancelled, the one on the road first, then by shift start. */
export function routesToShow(routes: readonly DriverRoute[]): DriverRoute[] {
  const rank = (r: DriverRoute) => {
    const i = ROUTE_ORDER.indexOf(r.status);
    return i < 0 ? ROUTE_ORDER.length : i;
  };
  return routes.filter((r) => r.status !== 'CANCELLED').sort((a, b) => rank(a) - rank(b) || a.from.localeCompare(b.from));
}

/** Stops in route order (the server sends them so; sorting again keeps the screen right if it ever does not). */
export function stopsInOrder(stops: readonly RouteStop[]): RouteStop[] {
  return [...stops].sort((a, b) => a.seq - b.seq);
}

/** How many of a stop's labelled parcels are done: loaded at a pickup, delivered at a drop. Null with no labels. */
export function stopParcels(stop: Pick<RouteStop, 'kind' | 'parcels'>): { done: number; of: number } | null {
  if (!stop.parcels) return null;
  return { done: stop.kind === 'PICKUP' ? stop.parcels.loaded : stop.parcels.dropped, of: stop.parcels.of };
}
