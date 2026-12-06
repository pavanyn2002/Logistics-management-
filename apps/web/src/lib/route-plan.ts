/**
 * Route planning and the route board (apps/api/src/modules/route-planning.ts; PRD RTS-4, RTS-5, RTS-7). Pure: the
 * planner's fleet form, the bodies sent, and how plans and the board read on screen.
 */
import type { BookedSlot } from './slots';
import type { RouteStatus, StopKind, StopStatus } from './routes';

/** Orders one plan takes, and vehicles it may use (MAX_PLAN_ORDERS, MAX_PLAN_VEHICLES in the API). */
export const MAX_PLAN_ORDERS = 200;
export const MAX_PLAN_VEHICLES = 30;

export interface PlanCandidate {
  id: string;
  orderNo: string;
  reportingAt: string;
  packages: number | null;
  weightKg: number;
  volumeL: number | null;
  dropName: string;
  dropCity: string;
  dropPincode: string | null;
  fromHub: boolean;
  /** Whether its drop has a map point; one without cannot be planned. */
  mapped: boolean;
  customer: { id: string; name: string };
  slot: BookedSlot | null;
}

export type UnplannedReason = 'TOO_HEAVY' | 'TOO_MANY_PARCELS' | 'TOO_BULKY' | 'ENTRY_BLOCKED' | 'NO_FIT' | 'NOT_AVAILABLE' | 'NO_LOCATION' | 'OUTSIDE_SHIFT';

export interface PlanStop { orderId: string; orderNo: string; kind: StopKind; plannedAt: string; place: string; lat: number; lng: number }
export interface PlanRoute {
  vehicleType: string | null;
  payloadKg: number;
  maxParcels: number | null;
  volumeL: number | null;
  gvwKg: number | null;
  distanceKm: number;
  minutes: number;
  peakKg: number;
  peakVolumeL: number;
  endsAt: string;
  stops: PlanStop[];
}
/** Where travel times came from: the maps provider's roads, partly, or straight-line estimates. */
export type Travel = 'ROAD' | 'MIXED' | 'ESTIMATE';
export interface Plan {
  solver: 'VROOM' | 'BUILTIN';
  note: string | null;
  travel: Travel;
  /** Why road times were not (all) used; null when they were, or when no maps provider is set. */
  travelNote: string | null;
  /** Set when a kind of vehicle has no gross weight while the city has weight-banded entry rules (they then keep it out). */
  entryNote?: string | null;
  /** Employed drivers with a shift at the hub covering the plan, and a note when it needs more routes (PRD FLT-2). */
  onShift?: number;
  shiftNote?: string | null;
  /** The city's goods-vehicle entry rules in force that day, which the plan kept to. */
  entryRules: number;
  startsAt: string;
  endsAt: string;
  tiles: { url: string; attribution: string } | null;
  hub: { id: string; name: string; lat: number; lng: number };
  routes: PlanRoute[];
  unassigned: { orderId: string; orderNo: string; reason: UnplannedReason; message: string }[];
}

/**
 * Route colours, told apart on the usual light map tiles; they repeat after eight routes. Kept here, not with the map,
 * so the planner page does not load the map library just for its colour swatches.
 */
export const ROUTE_COLOURS = ['#0b62c4', '#b3261e', '#17734a', '#8a5200', '#6b3fa0', '#00796b', '#c2185b', '#455a64'];

/** What a plan request asked, as one string: a plan is shown only while the form still asks exactly that. */
export function planRequestKey(r: { hubId: string; date: string; from: string; to: string; orderIds: readonly string[]; fleet: readonly unknown[] }): string {
  return JSON.stringify([r.hubId, r.date, r.from, r.to, [...r.orderIds].sort(), r.fleet]);
}

export const SOLVER_TEXT: Record<Plan['solver'], string> = { VROOM: 'VROOM route planner', BUILTIN: 'built-in planner' };

export const TRAVEL_TEXT: Record<Travel, string> = {
  ROAD: 'Travel times are road times from the maps provider.',
  MIXED: 'Travel times are road times from the maps provider, with straight-line estimates where it had no road.',
  ESTIMATE: 'Travel times are estimated from straight-line distances at the city speed (Settings → routing, fares); set up a maps provider for road times.',
};

/**
 * One kind of vehicle in the fleet: a vehicle type (its payload, load space and gross weight) or values typed in, any
 * of which count over the type's; how many. Text as typed.
 */
export interface FleetRow { vehicleType: string; payloadKg: string; maxParcels: string; volumeL: string; gvwKg: string; count: string }
export type FleetErrors = Partial<Record<keyof FleetRow, string>>[];

export const blankFleetRow = (): FleetRow => ({ vehicleType: '', payloadKg: '750', maxParcels: '', volumeL: '', gvwKg: '', count: '2' });

const WHOLE = /^\d+$/;
const whole = (v: string, min: number, max: number): number | null => (WHOLE.test(v.trim()) && Number(v) >= min && Number(v) <= max ? Number(v) : null);

/**
 * What the API refuses in a fleet: a vehicle type or a payload 1–80,000 kg, parcels empty or 1–10,000, litres empty or
 * 1–200,000, gross weight empty or 100–60,000 kg, 1–30 vehicles in all.
 */
export function validateFleet(rows: readonly FleetRow[]): { rows: FleetErrors; total: string | null } {
  const errors = rows.map((r) => {
    const e: Partial<Record<keyof FleetRow, string>> = {};
    if (r.payloadKg.trim() ? whole(r.payloadKg, 1, 80_000) == null : !r.vehicleType) e.payloadKg = r.vehicleType ? 'Empty for the type\'s, or 1 to 80,000' : 'Kilograms, 1 to 80,000';
    if (r.maxParcels.trim() && whole(r.maxParcels, 1, 10_000) == null) e.maxParcels = 'Empty, or 1 to 10,000';
    if (r.volumeL.trim() && whole(r.volumeL, 1, 200_000) == null) e.volumeL = 'Empty, or 1 to 200,000';
    if (r.gvwKg.trim() && whole(r.gvwKg, 100, 60_000) == null) e.gvwKg = 'Empty, or 100 to 60,000';
    if (whole(r.count, 1, MAX_PLAN_VEHICLES) == null) e.count = `1 to ${MAX_PLAN_VEHICLES}`;
    return e;
  });
  const total = rows.reduce((n, r) => n + (whole(r.count, 1, MAX_PLAN_VEHICLES) ?? 0), 0);
  return { rows: errors, total: rows.length === 0 ? 'Add a vehicle' : total > MAX_PLAN_VEHICLES ? `At most ${MAX_PLAN_VEHICLES} vehicles in all` : null };
}

export const fleetValid = (v: ReturnType<typeof validateFleet>): boolean => !v.total && v.rows.every((e) => Object.keys(e).length === 0);

export interface VehicleFields { vehicleType?: string; payloadKg?: number; maxParcels?: number; volumeL?: number; gvwKg?: number }

export function fleetBody(rows: readonly FleetRow[]): (VehicleFields & { count: number })[] {
  const n = (v: string) => (v.trim() ? Number(v) : undefined);
  return rows.map((r) => {
    const fields: VehicleFields = { vehicleType: r.vehicleType || undefined, payloadKg: n(r.payloadKg), maxParcels: n(r.maxParcels), volumeL: n(r.volumeL), gvwKg: n(r.gvwKg) };
    return { ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)), count: Number(r.count) };
  });
}

/** The plan's routes as the API creates them: each route's stops in order, and the vehicle it was planned for (its timing). */
export function applyBody(plan: Pick<Plan, 'routes'>): { routes: (VehicleFields & { stops: { orderId: string; kind: StopKind }[] })[] } {
  return {
    routes: plan.routes.map((r) => ({
      ...(r.vehicleType ? { vehicleType: r.vehicleType } : {}),
      payloadKg: r.payloadKg,
      ...(r.maxParcels != null ? { maxParcels: r.maxParcels } : {}),
      ...(r.volumeL != null ? { volumeL: r.volumeL } : {}),
      ...(r.gvwKg != null ? { gvwKg: r.gvwKg } : {}),
      stops: r.stops.map(({ orderId, kind }) => ({ orderId, kind })),
    })),
  };
}

/** A plan route's vehicle in a few words: "a 750 kg Tata Ace, 2,000 litres". */
export function vehicleLabel(r: Pick<PlanRoute, 'vehicleType' | 'payloadKg' | 'volumeL'>, typeName?: string): string {
  const kind = r.vehicleType ? `${r.payloadKg} kg ${typeName ?? r.vehicleType}` : `${r.payloadKg} kg vehicle`;
  return r.volumeL != null ? `a ${kind}, ${r.volumeL.toLocaleString('en-IN')} litres` : `a ${kind}`;
}

/** Orders on a plan's routes, and the kilograms they carry. */
export function planTotals(plan: Pick<Plan, 'routes' | 'unassigned'>): { routes: number; orders: number; left: number; km: number } {
  const orders = plan.routes.reduce((n, r) => n + r.stops.filter((s) => s.kind === 'DROP').length, 0);
  const km = Math.round(plan.routes.reduce((d, r) => d + r.distanceKm, 0) * 10) / 10;
  return { routes: plan.routes.length, orders, left: plan.unassigned.length, km };
}

// ---------- the board ----------

export interface BoardStop {
  id: string;
  kind: StopKind;
  orderNo: string;
  status: StopStatus;
  plannedAt: string | null;
  doneAt: string | null;
  minutesLate: number;
  /** When the stop is expected, for a route on the road (from the driver's position now); null otherwise. */
  etaAt: string | null;
  /** Minutes past its planned time (and the grace) it is expected; 0 when on time. */
  expectedLateMinutes: number;
}
export interface BoardRoute {
  id: string;
  routeNo: string;
  hub: { id: string; code: string; name: string };
  status: RouteStatus;
  startsAt: string;
  endsAt: string;
  vehicle: { id: string; regNo: string } | null;
  driver: { id: string; name: string; phone: string | null } | null;
  stops: number;
  drops: number;
  delivered: number;
  failed: number;
  late: number;
  behindMinutes: number;
  /** Stops ahead expected after their planned time and the grace. */
  expectedLate: number;
  /** Where the expected times are driven from: the driver's live position, the last stop made, or the hub. */
  etaFrom: 'LIVE' | 'LAST_STOP' | 'HUB' | null;
  next: { kind: StopKind; orderNo: string; plannedAt: string | null; etaAt: string | null } | null;
  lastSeenAt: string | null;
  detail: BoardStop[];
}
export interface Board {
  date: string;
  today: boolean;
  graceMinutes: number;
  items: BoardRoute[];
  totals: { routes: number; drops: number; delivered: number; failed: number; late: number };
  /** Hub-to-hub transfers of the day (PRD HUB-5): out of the hub chosen and in to it; all of them with no hub. */
  transfers: BoardTransfer[];
}

export interface BoardTransfer {
  orderId: string;
  orderNo: string;
  status: string;
  reportingAt: string;
  expectedDeliveryAt: string | null;
  weightKg: number;
  packages: number | null;
  /** Relative to the hub chosen; null when the board shows every hub. */
  direction: 'IN' | 'OUT' | null;
  from: { id: string; code: string; name: string };
  to: { id: string; code: string; name: string };
  trip: { id: string; tripNo: string; status: string; routeNo: string | null; stop: StopStatus; deliveredAt: string | null } | null;
}

/** Where a transfer is: not yet sent, on its way (on a route or a trip), delivered, or failed. */
export function transferState(t: Pick<BoardTransfer, 'trip'>): { tone: 'ok' | 'warn' | 'bad' | 'muted'; text: string } {
  if (!t.trip) return { tone: 'muted', text: 'Not yet on a route or trip' };
  if (t.trip.stop === 'DONE') return { tone: 'ok', text: 'Delivered' };
  if (t.trip.stop === 'FAILED') return { tone: 'bad', text: 'Not delivered' };
  if (t.trip.stop === 'ARRIVED') return { tone: 'warn', text: 'At the receiving hub' };
  return { tone: 'warn', text: t.trip.routeNo ? `On route ${t.trip.routeNo}` : `On trip ${t.trip.tripNo}` };
}

/** Drops finished (delivered or failed) of all. */
export const progressOf = (r: Pick<BoardRoute, 'drops' | 'delivered' | 'failed'>): { done: number; of: number } => ({ done: r.delivered + r.failed, of: r.drops });

export const ETA_FROM_TEXT: Record<NonNullable<BoardRoute['etaFrom']>, string> = {
  LIVE: 'from the driver\'s live position',
  LAST_STOP: 'from the last stop made (no fresh position)',
  HUB: 'from the hub (no stop made, no fresh position)',
};

/** How a route reads against its plan: on time, how far behind, or done. */
const behind = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min behind` : `${min} min behind`);

export function punctuality(r: Pick<BoardRoute, 'status' | 'behindMinutes' | 'late'>): { tone: 'ok' | 'warn' | 'bad' | 'muted'; text: string } {
  if (r.status === 'PLANNED') return { tone: 'muted', text: 'Not assigned' };
  // Assigned but not started: grey until its first stop is due, then as late as it is (bug 253).
  if (r.status === 'ASSIGNED' && r.behindMinutes === 0) return { tone: 'muted', text: 'Not started' };
  if (r.status === 'ASSIGNED') return { tone: r.behindMinutes >= 60 ? 'bad' : 'warn', text: `Not started, ${behind(r.behindMinutes)}` };
  if (r.status === 'COMPLETED') return r.late ? { tone: 'warn', text: `Done, ${r.late} late` } : { tone: 'ok', text: 'Done on time' };
  if (r.behindMinutes >= 60) return { tone: 'bad', text: behind(r.behindMinutes) };
  if (r.behindMinutes > 0) return { tone: 'warn', text: behind(r.behindMinutes) };
  return { tone: 'ok', text: 'On time' };
}
