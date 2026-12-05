// Routes and stops (PRD RTS-1, RTS-2, RTS-6; task L29). Pure: the module loads routes, stops and trips and calls these.
//
// A route is one vehicle and driver working a hub's orders on one date and shift. Each order on it has a pickup stop
// and a drop stop; when the route is assigned every order gets its own trip, so each stop keeps the trip's proof of
// delivery, arrival check and failed delivery (TRP-12, TRP-14). A stop's status is read from its order's trip, never
// stored twice.

import type { TripStatus } from '@prisma/client';

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Orders one route can carry; a hub with more splits them over more routes. */
export const MAX_ROUTE_ORDERS = 80;
/** How far ahead a route is planned. */
export const MAX_ROUTE_DAYS_AHEAD = 60;

export type StopKind = 'PICKUP' | 'DROP';

/**
 * Whether an order's goods are loaded at the route's hub: an order shipped from it, but not a reverse pickup (PRD
 * RTS-9), which is collected at its address and brought to the hub.
 */
export const loadsAtHub = (o: { hubId: string | null; toHub: boolean }, hubId: string): boolean => o.hubId === hubId && !o.toHub;
/** What is stored on the route; the rest is read from its trips. */
export type StoredRouteStatus = 'PLANNED' | 'ASSIGNED' | 'CANCELLED';
export type RouteStatus = StoredRouteStatus | 'IN_PROGRESS' | 'COMPLETED';
/** PLANNED: the route has no driver yet. PENDING: not reached. ARRIVED: the driver is there. */
export type StopStatus = 'PLANNED' | 'PENDING' | 'ARRIVED' | 'DONE' | 'FAILED' | 'CANCELLED';

export interface StopTrip {
  status: TripStatus;
  returnToSender: boolean;
}

/** A shift as minutes after local midnight; it ends after it starts, on the same day (24:00 at the latest). */
export function shiftOf(from: string, to: string): { ok: true; startMin: number; endMin: number } | { ok: false; message: string } {
  if (!TIME.test(from) || !TIME.test(to)) return { ok: false, message: 'from and to are times as HH:MM (24-hour, 24:00 for midnight)' };
  const startMin = toMinutes(from);
  const endMin = toMinutes(to);
  if (startMin === 1440 || endMin <= startMin) return { ok: false, message: `A shift must end after it starts, on the same day (${from}–${to})` };
  return { ok: true, startMin, endMin };
}

const PICKUP_DONE: ReadonlySet<TripStatus> = new Set(['LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING', 'RETURNED', 'REBOOKED', 'POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED']);
const DROP_PENDING: ReadonlySet<TripStatus> = new Set(['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT']);
const DROP_FAILED: ReadonlySet<TripStatus> = new Set(['HELD', 'RETURNING', 'RETURNED', 'REBOOKED']);

/**
 * A stop's status from its order's trip (null before the route is assigned). A drop that failed stays FAILED after
 * the goods are back and their return is proven; goods held and sent out again are PENDING again.
 */
export function stopStatus(kind: StopKind, trip: StopTrip | null): StopStatus {
  if (!trip) return 'PLANNED';
  if (trip.status === 'CANCELLED') return 'CANCELLED';
  if (kind === 'PICKUP') {
    if (trip.status === 'ASSIGNED') return 'PENDING';
    if (trip.status === 'AT_PICKUP') return 'ARRIVED';
    return PICKUP_DONE.has(trip.status) ? 'DONE' : 'PENDING';
  }
  if (DROP_PENDING.has(trip.status)) return 'PENDING';
  if (trip.status === 'AT_DROP') return 'ARRIVED';
  if (DROP_FAILED.has(trip.status)) return 'FAILED';
  return trip.returnToSender ? 'FAILED' : 'DONE';
}

/** Whether a stop is finished: delivered, failed or its trip cancelled. */
const finished = (s: StopStatus) => s === 'DONE' || s === 'FAILED' || s === 'CANCELLED';

/**
 * The route's status: as stored until it is assigned; then IN_PROGRESS once any stop has moved, and COMPLETED when
 * every drop is finished. (A route whose last order leaves is cancelled, so an assigned route always has stops.)
 */
export function routeStatus(stored: StoredRouteStatus, stops: readonly { kind: StopKind; status: StopStatus }[]): RouteStatus {
  if (stored !== 'ASSIGNED') return stored;
  const drops = stops.filter((s) => s.kind === 'DROP');
  if (drops.length > 0 && drops.every((s) => finished(s.status))) return 'COMPLETED';
  return stops.some((s) => s.status !== 'PENDING' && s.status !== 'PLANNED') ? 'IN_PROGRESS' : 'ASSIGNED';
}

export interface OrderedStop {
  id: string;
  orderId: string;
  kind: StopKind;
  status: StopStatus;
}

/**
 * Checks a new order of a route's stops (ids, first to last) against the current one: the same stops, each order's
 * pickup before its drop, and every stop the driver has reached or finished left where it is. Null when it is fine.
 */
export function stopOrderProblem(current: readonly OrderedStop[], proposed: readonly string[]): string | null {
  if (proposed.length !== current.length || new Set(proposed).size !== proposed.length) return 'List every stop of the route once';
  const byId = new Map(current.map((s) => [s.id, s]));
  if (proposed.some((id) => !byId.has(id))) return 'List every stop of the route once';
  for (const [i, s] of current.entries()) {
    if (s.status !== 'PLANNED' && s.status !== 'PENDING' && proposed[i] !== s.id) return 'A stop the driver has reached or finished stays where it is';
  }
  const pickedUp = new Set<string>();
  for (const id of proposed) {
    const s = byId.get(id)!;
    if (s.kind === 'PICKUP') pickedUp.add(s.orderId);
    else if (current.some((c) => c.orderId === s.orderId && c.kind === 'PICKUP') && !pickedUp.has(s.orderId)) return 'An order is picked up before it is dropped';
  }
  return null;
}

/**
 * The most the vehicle carries at once, walking the stops in order: an order's weight goes on at its pickup and comes
 * off at its drop (a van loaded at its hub carries everything at first; one that picks up on the way, less). Checked
 * against the vehicle's payload when the route is assigned or an order is added to it (PRD RTS-4 capacity).
 */
export function peakLoadKg(stops: readonly { kind: StopKind; orderId: string; weightKg: number }[]): number {
  return peakLoad(stops, (s) => s.weightKg);
}

/** The same walk for any amount: litres of load space (PRD RTS-4 volume), an order without one counting none. */
export function peakLoad<S extends { kind: StopKind; orderId: string }>(stops: readonly S[], amount: (s: S) => number): number {
  let load = 0;
  let peak = 0;
  const onBoard = new Set<string>();
  for (const s of stops) {
    if (s.kind === 'PICKUP' && !onBoard.has(s.orderId)) {
      onBoard.add(s.orderId);
      load += amount(s);
      peak = Math.max(peak, load);
    } else if (s.kind === 'DROP' && onBoard.delete(s.orderId)) {
      load -= amount(s);
    }
  }
  return peak;
}

/** Litres of load space a vehicle type's body holds, from its inside length, width and height in mm; null if unknown. */
export function bodyVolumeL(t: { bodyLengthMm: number | null; bodyWidthMm: number | null; bodyHeightMm: number | null } | null | undefined): number | null {
  if (!t?.bodyLengthMm || !t.bodyWidthMm || !t.bodyHeightMm) return null;
  return Math.floor((t.bodyLengthMm * t.bodyWidthMm * t.bodyHeightMm) / 1_000_000);
}

/** Trip statuses that mean the drop is behind it: handed over, or failed and held or going back. */
const DROP_DONE: ReadonlySet<TripStatus> = new Set(['UNLOADED', 'HELD', 'RETURNING', 'RETURNED', 'REBOOKED', 'POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED']);

/** When a stop was finished, from its trip's status changes (oldest first): a pickup once loaded, a drop once handed over or failed. */
export function stopDoneAt(kind: StopKind, events: readonly { toStatus: TripStatus | null; createdAt: Date }[]): Date | null {
  const marks = kind === 'PICKUP' ? PICKUP_DONE : DROP_DONE;
  return events.find((e) => e.toStatus != null && marks.has(e.toStatus))?.createdAt ?? null;
}

/**
 * Minutes a stop is late against its planned time (PRD RTS-7): finished after it, or not finished and the time has
 * passed. Within the grace it is not late (0); a stop with no planned time never is.
 */
export function minutesLate(plannedAt: Date | null, doneAt: Date | null, now: Date, graceMin: number): number {
  if (!plannedAt) return 0;
  const at = doneAt ?? now;
  const late = Math.floor((at.getTime() - plannedAt.getTime()) / 60_000);
  return late > graceMin ? late : 0;
}
