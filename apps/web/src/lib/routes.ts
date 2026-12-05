/**
 * Routes and stops (apps/api/src/modules/routes.ts, src/domain/routes.ts). Pure: the checks the API makes on a new
 * route and on a new order of stops, and how routes read on screen.
 */
import type { FailReason, ParcelProgress } from './parcels';
import type { BookedSlot } from './slots';
import type { TripStatus } from './types';

export type RouteStatus = 'PLANNED' | 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
export type StopStatus = 'PLANNED' | 'PENDING' | 'ARRIVED' | 'DONE' | 'FAILED' | 'CANCELLED';
export type StopKind = 'PICKUP' | 'DROP';

export interface RouteStop {
  id: string;
  seq: number;
  kind: StopKind;
  status: StopStatus;
  plannedAt: string | null;
  /** Locked by a planner: re-planning keeps it in its place among the fixed stops. */
  locked: boolean;
  order: { id: string; orderNo: string; status: string; parcels: number | null; weightKg: number; volumeL?: number | null; consigneePhone?: string | null };
  trip: { id: string; tripNo: string; status: TripStatus; failReason?: FailReason | null } | null;
  /** Labelled parcels loaded and dropped (RTS-3); null for an order without labels. */
  parcels?: ParcelProgress | null;
  place: { name: string; address: string; city: string; pincode: string | null; lat: number | null; lng: number | null };
  window: { from: string | null; to: string | null };
  slot: BookedSlot | null;
  /**
   * The city entry rule the assigned vehicle would break at this stop at its planned time (PRD CTY-1), for stops still
   * to come; null when none does or no vehicle is assigned.
   */
  entryBan?: { ruleId: string; name: string; verify: boolean } | null;
}

export interface RouteView {
  id: string;
  routeNo: string;
  date: string;
  from: string;
  to: string;
  startsAt: string;
  endsAt: string;
  status: RouteStatus;
  hub: { id: string; code: string; name: string; addressLine: string; lat?: number | null; lng?: number | null };
  vehicle: { id: string; regNo: string; vehicleType: string; payloadKg: number } | null;
  driver: { id: string; name: string } | null;
  note: string | null;
  cancelNote: string | null;
  orders: number;
  /** Everything it carries, and the most on board at once in the stop order. */
  load: { totalKg: number; peakKg: number; peakVolumeL?: number };
  /** The fixed hire for the whole route (staff only); null when each trip is paid by the earning rule. */
  hirePricePaise?: number | null;
  stops: RouteStop[];
}

/** A vehicle free in the route's shift that carries its heaviest moment (GET /routes/:id/vehicles). */
export interface RouteVehicle {
  vehicle: { id: string; regNo: string; vehicleType: string; payloadKg: number; owner: { id: string; name: string } };
  /** Employed drivers on shift first; onShift is null for gig drivers (PRD FLT-1, FLT-2). */
  drivers: { id: string; name: string; employment?: 'GIG' | 'EMPLOYED'; onShift?: boolean | null }[];
}

/** An open order a route could take. */
export interface RouteCandidate {
  id: string;
  orderNo: string;
  vehicleType: string;
  reportingAt: string;
  packages: number | null;
  weightKg: number;
  dropName: string;
  dropCity: string;
  dropPincode: string | null;
  fromHub: boolean;
  customer: { id: string; name: string };
  slot: BookedSlot | null;
}

export const ROUTE_STATUS_TEXT: Record<RouteStatus, string> = {
  PLANNED: 'Planned', ASSIGNED: 'Assigned', IN_PROGRESS: 'On the road', COMPLETED: 'Completed', CANCELLED: 'Cancelled',
};
export const STOP_STATUS_TEXT: Record<StopStatus, string> = {
  PLANNED: 'Planned', PENDING: 'Pending', ARRIVED: 'Driver there', DONE: 'Done', FAILED: 'Failed', CANCELLED: 'Cancelled',
};
export const STOP_KIND_TEXT: Record<StopKind, string> = { PICKUP: 'Pick up', DROP: 'Drop' };

/** Orders one route can carry (MAX_ROUTE_ORDERS in the API). */
export const MAX_ROUTE_ORDERS = 80;

export interface RouteForm { hubId: string; date: string; from: string; to: string; note: string }
export type RouteErrors = Partial<Record<keyof RouteForm, string>>;

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export const blankRoute = (date: string): RouteForm => ({ hubId: '', date, from: '08:00', to: '20:00', note: '' });

/** `today` is the local date (YYYY-MM-DD); a route is planned for it or a later day. */
export function validateRoute(v: RouteForm, today: string): RouteErrors {
  const out: RouteErrors = {};
  if (!v.hubId) out.hubId = 'Choose the hub';
  if (!DATE.test(v.date)) out.date = 'Choose the day';
  else if (v.date < today) out.date = 'Today or a later day';
  const from = v.from.trim();
  const to = v.to.trim();
  if (!TIME.test(from) || from === '24:00') out.from = 'A time as HH:MM (24-hour)';
  if (!TIME.test(to)) out.to = 'A time as HH:MM (24:00 for midnight)';
  else if (!out.from && minutes(to) <= minutes(from)) out.to = 'Must end after it starts, the same day';
  if (v.note.trim().length > 300) out.note = 'At most 300 characters';
  return out;
}

export function routeBody(v: RouteForm): Record<string, unknown> {
  return { hubId: v.hubId, date: v.date, from: v.from.trim(), to: v.to.trim(), ...(v.note.trim() ? { note: v.note.trim() } : {}) };
}

/** Whether the driver has not reached a stop yet, so it can still be moved. */
export const movable = (s: Pick<RouteStop, 'status'>): boolean => s.status === 'PLANNED' || s.status === 'PENDING';

/**
 * The stops' ids after moving one up (-1) or down (+1), or null when the API would refuse it: past either end, onto a
 * stop the driver has reached, or a drop before its own pickup.
 */
export function moveStop(stops: readonly Pick<RouteStop, 'id' | 'kind' | 'status' | 'order'>[], index: number, delta: -1 | 1): string[] | null {
  const other = index + delta;
  if (index < 0 || index >= stops.length || other < 0 || other >= stops.length) return null;
  const [a, b] = [stops[index], stops[other]];
  if (!movable(a) || !movable(b)) return null;
  // Swapping a pickup with its own drop would put the drop first.
  if (a.order.id === b.order.id) return null;
  const ids = stops.map((s) => s.id);
  [ids[index], ids[other]] = [ids[other], ids[index]];
  return ids;
}

/** Whether staff can still change the route's stops. */
export const editable = (status: RouteStatus): boolean => status === 'PLANNED' || status === 'ASSIGNED' || status === 'IN_PROGRESS';

/**
 * Whether the route still takes orders: a planned one does, and an assigned or running one does until its shift ends,
 * each order going to its driver at once (PRD RTS-5).
 */
export function takesOrders(r: Pick<RouteView, 'status' | 'endsAt'>, now: Date): boolean {
  if (r.status === 'PLANNED') return true;
  return (r.status === 'ASSIGNED' || r.status === 'IN_PROGRESS') && new Date(r.endsAt).getTime() > now.getTime();
}

/** The weight of the ticked orders, to set against what the vehicle has left. */
export const pickedKg = (items: readonly Pick<RouteCandidate, 'id' | 'weightKg'>[], picked: readonly string[]): number =>
  items.filter((o) => picked.includes(o.id)).reduce((kg, o) => kg + o.weightKg, 0);

/** Orders of a route that can move to another route: any on a planned route; on an assigned one, those not yet started. */
export function movableOrders(route: Pick<RouteView, 'status' | 'stops'>): { id: string; orderNo: string }[] {
  const out = new Map<string, string>();
  for (const s of route.stops) {
    if (s.kind !== 'DROP') continue;
    if (route.status === 'PLANNED' || (route.status === 'ASSIGNED' && s.trip?.status === 'ASSIGNED')) out.set(s.order.id, s.order.orderNo);
  }
  return [...out.entries()].map(([id, orderNo]) => ({ id, orderNo }));
}

/** Routes an order can move to: the same hub and day, planned, or assigned with its shift not over. */
export function moveTargets<R extends Pick<RouteView, 'id' | 'status' | 'endsAt'>>(from: Pick<RouteView, 'id'>, routes: readonly R[], now: Date): R[] {
  return routes.filter((r) => r.id !== from.id && (r.status === 'PLANNED' || (r.status === 'ASSIGNED' && new Date(r.endsAt) > now)));
}
