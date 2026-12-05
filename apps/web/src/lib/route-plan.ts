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
  dropName: string;
  dropCity: string;
  dropPincode: string | null;
  fromHub: boolean;
  /** Whether its drop has a map point; one without cannot be planned. */
  mapped: boolean;
  customer: { id: string; name: string };
  slot: BookedSlot | null;
}

export type UnplannedReason = 'TOO_HEAVY' | 'TOO_MANY_PARCELS' | 'NO_FIT' | 'NOT_AVAILABLE' | 'NO_LOCATION' | 'OUTSIDE_SHIFT';

export interface PlanStop { orderId: string; orderNo: string; kind: StopKind; plannedAt: string; place: string; lat: number; lng: number }
export interface PlanRoute { payloadKg: number; maxParcels: number | null; distanceKm: number; minutes: number; peakKg: number; endsAt: string; stops: PlanStop[] }
export interface Plan {
  solver: 'VROOM' | 'BUILTIN';
  note: string | null;
  travel: 'ESTIMATE';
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

/** One kind of vehicle in the fleet: how many, what each carries. Text as typed. */
export interface FleetRow { payloadKg: string; maxParcels: string; count: string }
export type FleetErrors = Partial<Record<keyof FleetRow, string>>[];

export const blankFleetRow = (): FleetRow => ({ payloadKg: '750', maxParcels: '', count: '2' });

const WHOLE = /^\d+$/;
const whole = (v: string, min: number, max: number): number | null => (WHOLE.test(v.trim()) && Number(v) >= min && Number(v) <= max ? Number(v) : null);

/** What the API refuses in a fleet: a payload 1–80,000 kg, parcels empty or 1–10,000, 1–30 vehicles in all. */
export function validateFleet(rows: readonly FleetRow[]): { rows: FleetErrors; total: string | null } {
  const errors = rows.map((r) => {
    const e: Partial<Record<keyof FleetRow, string>> = {};
    if (whole(r.payloadKg, 1, 80_000) == null) e.payloadKg = 'Kilograms, 1 to 80,000';
    if (r.maxParcels.trim() && whole(r.maxParcels, 1, 10_000) == null) e.maxParcels = 'Empty, or 1 to 10,000';
    if (whole(r.count, 1, MAX_PLAN_VEHICLES) == null) e.count = `1 to ${MAX_PLAN_VEHICLES}`;
    return e;
  });
  const total = rows.reduce((n, r) => n + (whole(r.count, 1, MAX_PLAN_VEHICLES) ?? 0), 0);
  return { rows: errors, total: rows.length === 0 ? 'Add a vehicle' : total > MAX_PLAN_VEHICLES ? `At most ${MAX_PLAN_VEHICLES} vehicles in all` : null };
}

export const fleetValid = (v: ReturnType<typeof validateFleet>): boolean => !v.total && v.rows.every((e) => Object.keys(e).length === 0);

export function fleetBody(rows: readonly FleetRow[]): { payloadKg: number; maxParcels?: number; count: number }[] {
  return rows.map((r) => ({ payloadKg: Number(r.payloadKg), ...(r.maxParcels.trim() ? { maxParcels: Number(r.maxParcels) } : {}), count: Number(r.count) }));
}

/** The plan's routes as the API creates them: each route's stops in order. */
export function applyBody(plan: Pick<Plan, 'routes'>): { routes: { stops: { orderId: string; kind: StopKind }[] }[] } {
  return { routes: plan.routes.map((r) => ({ stops: r.stops.map(({ orderId, kind }) => ({ orderId, kind })) })) };
}

/** Orders on a plan's routes, and the kilograms they carry. */
export function planTotals(plan: Pick<Plan, 'routes' | 'unassigned'>): { routes: number; orders: number; left: number; km: number } {
  const orders = plan.routes.reduce((n, r) => n + r.stops.filter((s) => s.kind === 'DROP').length, 0);
  const km = Math.round(plan.routes.reduce((d, r) => d + r.distanceKm, 0) * 10) / 10;
  return { routes: plan.routes.length, orders, left: plan.unassigned.length, km };
}

// ---------- the board ----------

export interface BoardStop { id: string; kind: StopKind; orderNo: string; status: StopStatus; plannedAt: string | null; doneAt: string | null; minutesLate: number }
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
  next: { kind: StopKind; orderNo: string; plannedAt: string | null } | null;
  lastSeenAt: string | null;
  detail: BoardStop[];
}
export interface Board {
  date: string;
  today: boolean;
  graceMinutes: number;
  items: BoardRoute[];
  totals: { routes: number; drops: number; delivered: number; failed: number; late: number };
}

/** Drops finished (delivered or failed) of all. */
export const progressOf = (r: Pick<BoardRoute, 'drops' | 'delivered' | 'failed'>): { done: number; of: number } => ({ done: r.delivered + r.failed, of: r.drops });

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
