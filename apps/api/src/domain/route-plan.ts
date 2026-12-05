/**
 * Route planning (PRD RTS-4, RTS-5; task L30), as pure functions: travel estimates, a route's timeline and load, a
 * built-in solver (cheapest insertion within time windows and capacity), re-planning one route around its locked and
 * reached stops, and the translation to and from VROOM, the self-hosted open-source solver.
 *
 * Times are seconds from the start of the shift; point 0 is the hub, where every route starts and ends. Travel comes
 * from a matrix per routing profile (road times from the maps provider, or straight-line estimates); capacity is
 * weight, parcels and volume; a city's goods-vehicle entry rules (PRD CTY-1) block a vehicle class from points at times.
 */

export interface LatLng { lat: number; lng: number }
export interface Matrix { durations: number[][]; distances: number[][] }

export type PlanStopKind = 'PICKUP' | 'DROP';

export interface PlanOrder {
  id: string;
  weightKg: number;
  parcels: number;
  /** Point index of the pickup (0 when the goods are at the hub) and of the drop. */
  pickup: number;
  drop: number;
  /** Earliest pickup (the order's reporting time), and the drop's window. */
  pickupFrom: number;
  dropWindow: [number, number];
  /** Litres the goods take; none counts nothing. */
  volumeL?: number;
}

export interface PlanVehicle {
  key: string;
  payloadKg: number;
  /** Parcels it takes at once; null when only weight counts. */
  maxParcels: number | null;
  /** Its shift: leaves no earlier than the first, back at the hub by the second. */
  window: [number, number];
  /** Orders it may carry in one route; none means no limit. */
  maxOrders?: number;
  /** Point it leaves from (the last stop reached, when re-timing a route on the road); the hub (0) by default. */
  start?: number;
  /** Litres of load space; null or none when volume is not counted. */
  volumeL?: number | null;
  /** Its routing profile: the matrix in `PlanProblem.matrices` it drives by; the default matrix otherwise. */
  profile?: string;
  /** Its class under the city's entry rules: the blocks in `PlanProblem.blocked` it must keep out of. */
  entry?: string;
  /**
   * The first stops of a sequence already made (re-timing a route on the road): their load is on board, but the vehicle
   * is at `start` at `window[0]`, so they add no travel or time. None by default.
   */
  skip?: number;
}

/** Times (seconds from the shift's start, start inclusive, end exclusive) a vehicle may not be at a point. */
export type Blocks = [number, number][];

export interface PlanProblem {
  orders: PlanOrder[];
  vehicles: PlanVehicle[];
  matrix: Matrix;
  /** Time at each stop: loading at a pickup, handing over at a drop. */
  serviceS: number;
  /** Matrices by routing profile, for fleets mixing vehicles that drive differently (a two-wheeler, a truck). */
  matrices?: Record<string, Matrix>;
  /** By entry class, then by point: when vehicles of that class may not be there (PRD CTY-1). */
  blocked?: Record<string, Record<number, Blocks>>;
}

/** The matrix a vehicle drives by. */
export const matrixOf = (problem: Pick<PlanProblem, 'matrix' | 'matrices'>, vehicle: PlanVehicle): Matrix => (vehicle.profile && problem.matrices?.[vehicle.profile]) || problem.matrix;
const blocksOf = (problem: Pick<PlanProblem, 'blocked'>, vehicle: PlanVehicle) => (vehicle.entry ? problem.blocked?.[vehicle.entry] : undefined);

/**
 * The earliest time from t at which a stop of `serviceS` seconds overlaps no block: a vehicle kept out waits outside
 * the zone until the ban ends, and does not start a stop it could not finish before the next one begins.
 */
export function clearOfBlocks(t: number, blocks: Blocks | undefined, serviceS: number): number {
  if (!blocks?.length) return t;
  const span = Math.max(serviceS, 1);
  for (let moved = true; moved; ) {
    moved = false;
    for (const [s, e] of blocks) if (t < e && t + span > s) { t = e; moved = true; }
  }
  return t;
}

/** The times a stop may begin within a window, the blocks taken out (VROOM's several time windows). */
export function allowedWindows(window: [number, number], blocks: Blocks | undefined, serviceS: number): [number, number][] {
  if (!blocks?.length) return [window];
  const span = Math.max(serviceS, 1);
  const out: [number, number][] = [];
  let from = window[0];
  for (const [s, e] of [...blocks].sort((a, b) => a[0] - b[0])) {
    const lastFree = s - span;
    if (from <= Math.min(lastFree, window[1])) out.push([from, Math.min(lastFree, window[1])]);
    from = Math.max(from, e);
  }
  if (from <= window[1]) out.push([from, window[1]]);
  return out;
}

export interface PlannedStop { orderId: string; kind: PlanStopKind; arrival: number }
export interface PlannedRoute { vehicle: string; stops: PlannedStop[]; distanceM: number; durationS: number }
export type UnplannedReason = 'TOO_HEAVY' | 'TOO_MANY_PARCELS' | 'TOO_BULKY' | 'ENTRY_BLOCKED' | 'NO_FIT';
export interface PlanResult { routes: PlannedRoute[]; unassigned: { orderId: string; reason: UnplannedReason }[] }

/** A route's stops as a sequence: which order, picked up or dropped. */
export interface SeqStop { orderId: string; kind: PlanStopKind }

// ---------- travel ----------

const EARTH_RADIUS_M = 6_371_000;

/** Straight-line metres between two points. */
export function haversineM(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Road distances and times estimated from straight lines: the distance times a road factor (basis points, 13000 = 1.3),
 * at an average city speed. Used until a maps provider gives a road matrix.
 */
export function estimateMatrix(points: readonly LatLng[], speedKmph: number, roadFactorBp: number): Matrix {
  const metresPerSecond = (speedKmph * 1000) / 3600;
  const distances = points.map((a) => points.map((b) => Math.round((haversineM(a, b) * roadFactorBp) / 10_000)));
  const durations = distances.map((row) => row.map((m) => Math.round(m / metresPerSecond)));
  return { durations, distances };
}

/**
 * Expected arrival at each of the stops still ahead, driven in order from where the vehicle is now (its live position,
 * or the last stop it made) at `fromMs`, a stop's service time at each: what a route board shows against plan.
 * Milliseconds since the epoch; estimates from straight lines (the board reads many routes at once).
 */
export function etasFrom(start: LatLng, points: readonly LatLng[], fromMs: number, speedKmph: number, roadFactorBp: number, serviceS: number): number[] {
  const { durations } = estimateMatrix([start, ...points], speedKmph, roadFactorBp);
  const out: number[] = [];
  let t = fromMs;
  for (let k = 1; k <= points.length; k++) {
    t += durations[k - 1][k] * 1000;
    out.push(t);
    t += serviceS * 1000;
  }
  return out;
}

// ---------- one route ----------

export interface Timeline {
  /** Arrival at each stop, seconds from the shift's start. */
  arrivals: number[];
  distanceM: number;
  /** From leaving the hub to being back. */
  durationS: number;
  /** Seconds late, summed over the stops and the return to the hub. */
  lateS: number;
  /** Whether the load stays within the vehicle at every moment. */
  fits: boolean;
  peakKg: number;
  peakVolumeL: number;
  /** The drops' arrival times added up: lower when receivers get their goods sooner. */
  dropTimeS: number;
}

/** Whether this much on board is more than the vehicle takes (weight, parcels or litres). */
const over = (v: PlanVehicle, kg: number, parcels: number, volume: number) =>
  kg > v.payloadKg || (v.maxParcels != null && parcels > v.maxParcels) || (v.volumeL != null && volume > v.volumeL);

/**
 * Drives a sequence of stops: from the hub at the vehicle's start, waiting at a stop until its window opens, a stop's
 * service time at each, back to the hub. Lateness and load are reported, not refused, so callers decide.
 */
export function timeline(seq: readonly SeqStop[], vehicle: PlanVehicle, problem: Pick<PlanProblem, 'orders' | 'matrix' | 'serviceS' | 'matrices' | 'blocked'>, byId?: Map<string, PlanOrder>): Timeline {
  const orders = byId ?? new Map(problem.orders.map((o) => [o.id, o]));
  const { durations, distances } = matrixOf(problem, vehicle);
  const blocks = blocksOf(problem, vehicle);
  let volume = 0;
  let peakVolumeL = 0;
  let at = vehicle.start ?? 0;
  let t = vehicle.window[0];
  let distanceM = 0;
  let lateS = 0;
  let kg = 0;
  let parcels = 0;
  let peakKg = 0;
  let fits = true;
  let dropTimeS = 0;
  const arrivals: number[] = [];
  const skip = vehicle.skip ?? 0;
  for (const [k, s] of seq.entries()) {
    const o = orders.get(s.orderId);
    if (!o) throw new Error(`Unknown order ${s.orderId}`);
    const sign = s.kind === 'PICKUP' ? 1 : -1;
    if (k < skip) {
      // Made already: only its load counts.
      arrivals.push(t);
      kg += sign * o.weightKg;
      parcels += sign * o.parcels;
      volume += sign * (o.volumeL ?? 0);
      peakKg = Math.max(peakKg, kg);
      peakVolumeL = Math.max(peakVolumeL, volume);
      if (over(vehicle, kg, parcels, volume)) fits = false;
      continue;
    }
    const to = s.kind === 'PICKUP' ? o.pickup : o.drop;
    t += durations[at][to];
    distanceM += distances[at][to];
    const [from, until] = s.kind === 'PICKUP' ? [o.pickupFrom, vehicle.window[1]] : o.dropWindow;
    if (t < from) t = from;
    t = clearOfBlocks(t, blocks?.[to], problem.serviceS);
    arrivals.push(t);
    if (s.kind === 'DROP') dropTimeS += t;
    if (t > until) lateS += t - until;
    t += problem.serviceS;
    at = to;
    kg += sign * o.weightKg;
    parcels += sign * o.parcels;
    volume += sign * (o.volumeL ?? 0);
    peakKg = Math.max(peakKg, kg);
    peakVolumeL = Math.max(peakVolumeL, volume);
    if (over(vehicle, kg, parcels, volume)) fits = false;
  }
  if (seq.length > skip) {
    t += durations[at][0];
    distanceM += distances[at][0];
    if (t > vehicle.window[1]) lateS += t - vehicle.window[1];
  }
  return { arrivals, distanceM, durationS: seq.length > skip ? t - vehicle.window[0] : 0, lateS, fits, peakKg, peakVolumeL, dropTimeS };
}

/** Pickup places tried for an order picked up away from the hub: the few with the shortest detour, not every place. */
const PICKUP_CANDIDATES = 4;

/**
 * The places to try an order's pickup, the ones adding the least distance first. Trying only a few keeps a plan's work
 * near the square of its stops rather than the cube, so the built-in planner answers in moments for a full plan.
 */
function cheapPickups(seq: readonly SeqStop[], order: PlanOrder, vehicle: PlanVehicle, problem: Pick<PlanProblem, 'matrix' | 'matrices'>, byId: Map<string, PlanOrder>, after: number): number[] {
  const d = matrixOf(problem, vehicle).distances;
  const pointAt = (k: number) => {
    if (k < (vehicle.skip ?? 0)) return vehicle.start ?? 0;
    if (k >= seq.length) return 0;
    const o = byId.get(seq[k].orderId)!;
    return seq[k].kind === 'PICKUP' ? o.pickup : o.drop;
  };
  const places: { i: number; detour: number }[] = [];
  for (let i = after; i <= seq.length; i++) {
    const a = pointAt(i - 1);
    const b = pointAt(i);
    places.push({ i, detour: d[a][order.pickup] + d[order.pickup][b] - d[a][b] });
  }
  return places.sort((x, y) => x.detour - y.detour || x.i - y.i).slice(0, PICKUP_CANDIDATES).map((p) => p.i);
}

/** Orders on a sequence of stops. */
const ordersOn = (seq: readonly SeqStop[]) => seq.filter((s) => s.kind === 'DROP').length;

/** The stops of one order inserted at positions i (pickup) and j (drop, counted after the pickup is in). */
function inserted(seq: readonly SeqStop[], orderId: string, i: number | null, j: number): SeqStop[] {
  const out = [...seq];
  if (i != null) out.splice(i, 0, { orderId, kind: 'PICKUP' });
  out.splice(j, 0, { orderId, kind: 'DROP' });
  return out;
}

interface Insertion { seq: SeqStop[]; lateS: number; distanceM: number; dropTimeS: number }

/** Distances this close are the same road for planning (rounding, a few metres): then the sooner deliveries win. */
const SAME_DISTANCE_BP = 50;
const SAME_DISTANCE_M = 50;

/** Whether a is a better place than b: less late, then shorter, then delivering sooner. */
function better(a: Omit<Insertion, 'seq'>, b: Omit<Insertion, 'seq'>): boolean {
  if (a.lateS !== b.lateS) return a.lateS < b.lateS;
  const tolerance = Math.max(SAME_DISTANCE_M, (Math.min(a.distanceM, b.distanceM) * SAME_DISTANCE_BP) / 10_000);
  if (Math.abs(a.distanceM - b.distanceM) > tolerance) return a.distanceM < b.distanceM;
  return a.dropTimeS < b.dropTimeS;
}

/**
 * The cheapest place for one order in a route: within the load, then least late, then least distance, then the receivers
 * served soonest. A hub order is
 * loaded with the pickups the route starts with (or, when that load is full, back at the hub later); any other is picked
 * up anywhere before its drop. `after` keeps the new
 * stops behind the stops already fixed at the front (reached by the driver). Null when no place keeps the load.
 */
function cheapestInsertion(
  seq: readonly SeqStop[], order: PlanOrder, vehicle: PlanVehicle, problem: PlanProblem, byId: Map<string, PlanOrder>,
  opts: { pickupAt?: number | 'NONE'; after?: number; onTime?: boolean; reload?: boolean } = {},
): Insertion | null {
  const after = opts.after ?? 0;
  const pickups: (number | null)[] = [];
  let lead = -1;
  if (opts.pickupAt === 'NONE') pickups.push(null);
  else if (opts.pickupAt != null) pickups.push(opts.pickupAt);
  else if (order.pickup === 0) {
    lead = after;
    while (lead < seq.length && seq[lead].kind === 'PICKUP' && byId.get(seq[lead].orderId)?.pickup === 0) lead++;
    pickups.push(lead);
  } else pickups.push(...cheapPickups(seq, order, vehicle, problem, byId, after));
  const route = new RouteState(seq, vehicle, problem, new Map(byId).set(order.id, order));
  const d = matrixOf(problem, vehicle).distances;
  let best: (Omit<Insertion, 'seq'> & { i: number | null; j: number }) | null = null;
  const tryAt = (places: (number | null)[]) => {
    for (const i of places) {
      // With the pickup already on the route (`NONE`), the drop goes after it. `j` is the drop's place in the route as
      // it is, before the pickup goes in (j === i: straight after the pickup).
      const pickedAt = i == null ? seq.findIndex((s) => s.orderId === order.id && s.kind === 'PICKUP') : -1;
      for (let j = i == null ? Math.max(after, pickedAt + 1) : i; j <= seq.length; j++) {
        // The distance is known before driving the route: skip a place that cannot beat the best on time (exact, as
        // `better` would refuse it), so most places are never driven.
        const distanceM = route.distanceM + route.detour(d, order, i, j);
        if (best && best.lateS === 0 && distanceM - best.distanceM > Math.max(SAME_DISTANCE_M, (best.distanceM * SAME_DISTANCE_BP) / 10_000)) continue;
        const here = route.drive(order, i, j, opts.onTime ?? false);
        if (!here) continue;
        if (!best || better(here, best)) best = { ...here, i, j };
      }
    }
  };
  tryAt(pickups);
  // A hub order that does not fit the first load goes on a later one: back to the hub to load it, as a van runs
  // several trips from its hub in a shift.
  // Only places after the first load are tried: every place inside it adds nothing to the distance, so they would crowd
  // out the end of the route (review of L30b).
  if (!best && lead >= 0 && lead < seq.length && opts.reload !== false) tryAt(cheapPickups(seq, order, vehicle, problem, byId, lead + 1));
  const found = best as (Omit<Insertion, 'seq'> & { i: number | null; j: number }) | null;
  return found && { seq: inserted(seq, order.id, found.i, found.i == null ? found.j : found.j + 1), lateS: found.lateS, distanceM: found.distanceM, dropTimeS: found.dropTimeS };
}

/**
 * A route held as numbers with the state before each stop, so a new order's stops are checked by driving only from
 * where they go in, without copying the route: the same sums as `timeline`, a stop at a time.
 */
class RouteState {
  private readonly point: number[] = [];
  private readonly from: number[] = [];
  private readonly until: number[] = [];
  private readonly kg: number[] = [];
  private readonly parcels: number[] = [];
  private readonly volume: number[] = [];
  private readonly isDrop: boolean[] = [];
  /** State before stop k (k = length: after the last stop, before going back). */
  private readonly before: { at: number; t: number; dist: number; late: number; kg: number; parcels: number; volume: number; fits: boolean; dropT: number }[] = [];
  private readonly m: Matrix;
  private readonly blocks: Record<number, Blocks> | undefined;
  readonly distanceM: number;

  constructor(seq: readonly SeqStop[], private readonly vehicle: PlanVehicle, private readonly problem: PlanProblem, byId: Map<string, PlanOrder>) {
    this.m = matrixOf(problem, vehicle);
    this.blocks = blocksOf(problem, vehicle);
    for (const s of seq) {
      const o = byId.get(s.orderId);
      if (!o) throw new Error(`Unknown order ${s.orderId}`);
      const pickup = s.kind === 'PICKUP';
      this.point.push(pickup ? o.pickup : o.drop);
      this.from.push(pickup ? o.pickupFrom : o.dropWindow[0]);
      this.until.push(pickup ? vehicle.window[1] : o.dropWindow[1]);
      this.kg.push(pickup ? o.weightKg : -o.weightKg);
      this.parcels.push(pickup ? o.parcels : -o.parcels);
      this.volume.push(pickup ? (o.volumeL ?? 0) : -(o.volumeL ?? 0));
      this.isDrop.push(!pickup);
    }
    const st = { at: vehicle.start ?? 0, t: vehicle.window[0], dist: 0, late: 0, kg: 0, parcels: 0, volume: 0, fits: true, dropT: 0 };
    for (let k = 0; k < seq.length; k++) {
      this.before.push({ ...st });
      if (k < this.skip) this.carry(st, this.kg[k], this.parcels[k], this.volume[k]);
      else this.visit(st, this.point[k], this.from[k], this.until[k], this.kg[k], this.parcels[k], this.volume[k], this.isDrop[k]);
    }
    this.before.push({ ...st });
    this.distanceM = st.dist + this.m.distances[st.at][0];
  }

  private get skip() { return this.vehicle.skip ?? 0; }

  private visit(st: RouteState['before'][number], to: number, from: number, until: number, kg: number, parcels: number, volume: number, isDrop: boolean) {
    st.t += this.m.durations[st.at][to];
    st.dist += this.m.distances[st.at][to];
    if (st.t < from) st.t = from;
    st.t = clearOfBlocks(st.t, this.blocks?.[to], this.problem.serviceS);
    if (isDrop) st.dropT += st.t;
    if (st.t > until) st.late += st.t - until;
    st.t += this.problem.serviceS;
    st.at = to;
    this.carry(st, kg, parcels, volume);
  }

  /** A stop's load on or off, the vehicle checked against it. */
  private carry(st: RouteState['before'][number], kg: number, parcels: number, volume: number) {
    st.kg += kg;
    st.parcels += parcels;
    st.volume += volume;
    if (over(this.vehicle, st.kg, st.parcels, st.volume)) st.fits = false;
  }

  /** Point of the stop before place k (the start for the first) and at place k (the hub after the last). */
  private prev(k: number) { return k <= this.skip ? (this.vehicle.start ?? 0) : this.point[k - 1]; }
  private next(k: number) { return k >= this.point.length ? 0 : this.point[k]; }

  /** Metres added by the pickup at place i (none for null) and the drop at place j of the route as it is. */
  detour(d: number[][], o: PlanOrder, i: number | null, j: number): number {
    const p = o.pickup;
    const q = o.drop;
    if (i === j) return d[this.prev(i)][p] + d[p][q] + d[q][this.next(i)] - d[this.prev(i)][this.next(i)];
    const drop = d[this.prev(j)][q] + d[q][this.next(j)] - d[this.prev(j)][this.next(j)];
    return i == null ? drop : d[this.prev(i)][p] + d[p][this.next(i)] - d[this.prev(i)][this.next(i)] + drop;
  }

  /** Drives the route with the order's pickup at place i and drop at place j; null when over the load (or late, if asked). */
  drive(o: PlanOrder, i: number | null, j: number, onTime: boolean): Omit<Insertion, 'seq'> | null {
    const n = this.point.length;
    const k0 = i ?? j;
    if (k0 < this.skip) return null;
    const st = { ...this.before[k0] };
    if (!st.fits || (onTime && st.late > 0)) return null;
    for (let k = k0; k <= n; k++) {
      if (k === i) this.visit(st, o.pickup, o.pickupFrom, this.vehicle.window[1], o.weightKg, o.parcels, o.volumeL ?? 0, false);
      if (k === j) this.visit(st, o.drop, o.dropWindow[0], o.dropWindow[1], -o.weightKg, -o.parcels, -(o.volumeL ?? 0), true);
      if (k < n) this.visit(st, this.point[k], this.from[k], this.until[k], this.kg[k], this.parcels[k], this.volume[k], this.isDrop[k]);
      if (!st.fits || (onTime && st.late > 0)) return null;
    }
    st.t += this.m.durations[st.at][0];
    st.dist += this.m.distances[st.at][0];
    if (st.t > this.vehicle.window[1]) st.late += st.t - this.vehicle.window[1];
    if (onTime && st.late > 0) return null;
    return { lateS: st.late, distanceM: st.dist, dropTimeS: st.dropT };
  }
}

// ---------- the built-in solver ----------

/**
 * Orders no vehicle of the fleet could ever carry, with the reason, and the problem without them: checked before any
 * solver, so each says the same (VROOM would only call them unassigned).
 */
export function splitUnplannable(problem: PlanProblem): { problem: PlanProblem; unassigned: PlanResult['unassigned'] } {
  const most = (limits: (number | null | undefined)[]) => (limits.some((p) => p == null) ? Infinity : Math.max(0, ...(limits as number[])));
  const maxKg = Math.max(0, ...problem.vehicles.map((v) => v.payloadKg));
  const maxParcels = most(problem.vehicles.map((v) => v.maxParcels));
  const maxVolume = most(problem.vehicles.map((v) => v.volumeL));
  const unassigned: PlanResult['unassigned'] = [];
  const orders = problem.orders.filter((o) => {
    if (o.weightKg > maxKg) unassigned.push({ orderId: o.id, reason: 'TOO_HEAVY' });
    else if (o.parcels > maxParcels) unassigned.push({ orderId: o.id, reason: 'TOO_MANY_PARCELS' });
    else if ((o.volumeL ?? 0) > maxVolume) unassigned.push({ orderId: o.id, reason: 'TOO_BULKY' });
    else if (problem.vehicles.length && problem.vehicles.every((v) => keptOut(problem, v, o))) unassigned.push({ orderId: o.id, reason: 'ENTRY_BLOCKED' });
    else return true;
    return false;
  });
  return { problem: { ...problem, orders }, unassigned };
}

/** A pickup may begin from the order's reporting time until its drop is due. */
const pickupWindow = (o: PlanOrder): [number, number] => [o.pickupFrom, Math.max(o.pickupFrom, o.dropWindow[1])];

/** Whether the city's entry rules leave this vehicle no time to make the order's pickup or drop within its window. */
function keptOut(problem: PlanProblem, v: PlanVehicle, o: PlanOrder): boolean {
  const blocks = blocksOf(problem, v);
  if (!blocks) return false;
  const shut = (window: [number, number], point: number) => allowedWindows(window, blocks[point], problem.serviceS).length === 0;
  return shut(pickupWindow(o), o.pickup) || shut(o.dropWindow, o.drop);
}

/**
 * Why VROOM cannot plan this problem as it is, or null: it takes one set of time windows per stop, so a fleet whose
 * vehicles the entry rules keep out at different times is planned by the built-in planner, which times each vehicle.
 */
export function vroomCannot(problem: PlanProblem): string | null {
  const classes = new Set(problem.vehicles.map((v) => v.entry ?? ''));
  const blocking = [...classes].filter((c) => Object.values(problem.blocked?.[c] ?? {}).some((b) => b.length));
  return classes.size > 1 && blocking.length ? 'the city\'s entry rules keep this fleet\'s vehicles out at different times' : null;
}

/**
 * Plans the orders onto the vehicles: each order, earliest drop deadline first, goes where it adds the least distance
 * without making any stop late or overloading the vehicle. An order no vehicle can take is left out with the reason.
 * Deterministic: the same problem gives the same plan.
 */
export function planGreedy(input: PlanProblem): PlanResult {
  const { problem, unassigned } = splitUnplannable(input);
  const byId = new Map(problem.orders.map((o) => [o.id, o]));
  const routes = problem.vehicles.map((v) => ({ vehicle: v, seq: [] as SeqStop[] }));
  const ordered = [...problem.orders].sort((a, b) => a.dropWindow[1] - b.dropWindow[1] || a.dropWindow[0] - b.dropWindow[0] || (a.id < b.id ? -1 : 1));
  for (const order of ordered) {
    // A vehicle goes back to its hub for another load only when no vehicle takes the order on the load it has.
    const best = cheapestRoute(routes, order, problem, byId, false) ?? cheapestRoute(routes, order, problem, byId, true);
    if (!best) { unassigned.push({ orderId: order.id, reason: 'NO_FIT' }); continue; }
    best.route.seq = best.ins.seq;
  }
  return { routes: routes.filter((r) => r.seq.length).map((r) => planned(r.vehicle, r.seq, problem, byId)), unassigned };
}

/** The route an order adds the least distance to, on time and within the load; null when none takes it. */
function cheapestRoute(routes: { vehicle: PlanVehicle; seq: SeqStop[] }[], order: PlanOrder, problem: PlanProblem, byId: Map<string, PlanOrder>, reload: boolean) {
  let best: { route: (typeof routes)[number]; ins: Insertion; added: number } | null = null;
  for (const route of routes) {
    if (route.vehicle.maxOrders != null && ordersOn(route.seq) >= route.vehicle.maxOrders) continue;
    const ins = cheapestInsertion(route.seq, order, route.vehicle, problem, byId, { onTime: true, reload });
    if (!ins || ins.lateS > 0) continue;
    const added = ins.distanceM - (route.seq.length ? timeline(route.seq, route.vehicle, problem, byId).distanceM : 0);
    if (!best || added < best.added) best = { route, ins, added };
  }
  return best;
}

function planned(vehicle: PlanVehicle, seq: SeqStop[], problem: PlanProblem, byId: Map<string, PlanOrder>): PlannedRoute {
  const tl = timeline(seq, vehicle, problem, byId);
  return { vehicle: vehicle.key, stops: seq.map((s, i) => ({ ...s, arrival: tl.arrivals[i] })), distanceM: tl.distanceM, durationS: tl.durationS };
}

// ---------- re-planning one route ----------

export interface ReplanStop extends SeqStop {
  /** Reached or finished by the driver: stays where it is, at the front. */
  reached: boolean;
  /** Locked by a planner: keeps its place among the other fixed stops. */
  locked: boolean;
}

/**
 * Orders one route's stops again (PRD RTS-5): reached stops stay first, locked stops keep their order among the fixed
 * ones, and every other order is put back where it is cheapest, as late as least possible. Every stop stays on the
 * route; one that cannot be on time is placed where it is least late.
 */
export function replanRoute(stops: readonly ReplanStop[], vehicle: PlanVehicle, problem: PlanProblem): SeqStop[] {
  const byId = new Map(problem.orders.map((o) => [o.id, o]));
  const plain = ({ orderId, kind }: SeqStop): SeqStop => ({ orderId, kind });
  // The driver's reached stops first, as they happened in the current order; then the locked ones, in their order.
  const reached = stops.filter((s) => s.reached).map(plain);
  let seq: SeqStop[] = [...reached, ...stops.filter((s) => !s.reached && s.locked).map(plain)];
  const free = stops.filter((s) => !s.reached && !s.locked);
  const orders = [...new Set(free.map((s) => s.orderId))]
    .map((id) => byId.get(id)!)
    .sort((a, b) => a.dropWindow[1] - b.dropWindow[1] || (a.id < b.id ? -1 : 1));
  for (const order of orders) {
    const mine = free.filter((s) => s.orderId === order.id);
    if (mine.length === 2) {
      seq = (cheapestInsertion(seq, order, vehicle, problem, byId, { after: reached.length })
        // Over the load wherever it goes: keep it whole at the end rather than lose it.
        ?? { seq: inserted(seq, order.id, seq.length, seq.length + 1) }).seq;
    } else if (mine[0].kind === 'DROP') {
      seq = (cheapestInsertion(seq, order, vehicle, problem, byId, { after: reached.length, pickupAt: 'NONE' }) ?? { seq: inserted(seq, order.id, null, seq.length) }).seq;
    } else {
      seq = pickupBeforeDrop(seq, order, vehicle, problem, byId, reached.length);
    }
  }
  return seq;
}

/** A free pickup whose drop is fixed: the cheapest place between the reached stops and its drop. */
function pickupBeforeDrop(seq: SeqStop[], order: PlanOrder, vehicle: PlanVehicle, problem: PlanProblem, byId: Map<string, PlanOrder>, after: number): SeqStop[] {
  const dropAt = seq.findIndex((s) => s.orderId === order.id && s.kind === 'DROP');
  const last = dropAt < 0 ? seq.length : Math.max(after, dropAt);
  let best: (Insertion & { fits: boolean }) | null = null;
  for (let i = after; i <= last; i++) {
    const next = [...seq.slice(0, i), { orderId: order.id, kind: 'PICKUP' as const }, ...seq.slice(i)];
    const tl = timeline(next, vehicle, problem, byId);
    const here = { seq: next, fits: tl.fits, lateS: tl.lateS, distanceM: tl.distanceM, dropTimeS: tl.dropTimeS };
    if (!best || (here.fits && !best.fits) || (here.fits === best.fits && better(here, best))) best = here;
  }
  return best!.seq;
}

// ---------- applying a plan ----------

/** Why a list of stops cannot be a route: each order once picked up and once dropped, the pickup first. */
export function planStopsProblem(stops: readonly SeqStop[]): string | null {
  const seen = new Map<string, { pickup: number; drop: number }>();
  for (const [i, s] of stops.entries()) {
    const e = seen.get(s.orderId) ?? { pickup: -1, drop: -1 };
    if (s.kind === 'PICKUP') { if (e.pickup !== -1) return 'An order is picked up twice'; e.pickup = i; }
    else { if (e.drop !== -1) return 'An order is dropped twice'; e.drop = i; }
    seen.set(s.orderId, e);
  }
  for (const e of seen.values()) {
    if (e.pickup === -1 || e.drop === -1) return 'Every order needs a pickup and a drop';
    if (e.drop < e.pickup) return 'A drop comes before its pickup';
  }
  return null;
}

// ---------- VROOM ----------

/** Capacity in VROOM when a vehicle does not count parcels or volume: more than any route carries. */
const NO_LIMIT = 1_000_000_000;

/**
 * The problem as VROOM's input: one vehicle per vehicle, one shipment per order (pickup and delivery), capacity in kg
 * and parcels, our own travel matrix (so VROOM needs no road engine of its own).
 */
export function toVroom(problem: PlanProblem) {
  const profile = (v: PlanVehicle) => v.profile ?? 'car';
  // One entry class at most reaches VROOM (vroomCannot): its blocks become each stop's time windows.
  const blocks = problem.vehicles[0] ? blocksOf(problem, problem.vehicles[0]) : undefined;
  const windows = (w: [number, number], point: number) => {
    const open = allowedWindows(w, blocks?.[point], problem.serviceS);
    return open.length ? open : [w];
  };
  return {
    vehicles: problem.vehicles.map((v, i) => ({
      id: i + 1, profile: profile(v), start_index: v.start ?? 0, end_index: 0, capacity: [v.payloadKg, v.maxParcels ?? NO_LIMIT, v.volumeL ?? NO_LIMIT], time_window: v.window,
      // A pickup and a drop each count as a task.
      ...(v.maxOrders != null ? { max_tasks: 2 * v.maxOrders } : {}),
    })),
    shipments: problem.orders.map((o, k) => ({
      amount: [o.weightKg, o.parcels, o.volumeL ?? 0],
      pickup: { id: 2 * k + 1, location_index: o.pickup, service: problem.serviceS, time_windows: windows(pickupWindow(o), o.pickup) },
      delivery: { id: 2 * k + 2, location_index: o.drop, service: problem.serviceS, time_windows: windows(o.dropWindow, o.drop) },
    })),
    matrices: Object.fromEntries([...new Set(problem.vehicles.map(profile))].map((p) => {
      const m = problem.vehicles.map((v) => (profile(v) === p ? matrixOf(problem, v) : null)).find((x) => x)!;
      return [p, { durations: m.durations, distances: m.distances }];
    })),
  };
}

interface VroomOutput {
  code: number;
  error?: string;
  routes?: { vehicle: number; steps: { type: string; id?: number }[] }[];
  unassigned?: { id: number; type?: string }[];
}

/**
 * VROOM's answer as a plan, with arrivals worked out by our own timeline (the same matrix), so both solvers' plans read
 * the same. Throws on an answer that is not a solution or names stops we did not send.
 */
export function fromVroom(output: unknown, problem: PlanProblem): PlanResult {
  const out = output as VroomOutput;
  if (!out || typeof out !== 'object' || out.code !== 0 || !Array.isArray(out.routes)) throw new Error(`VROOM gave no solution${out?.error ? `: ${out.error}` : ''}`);
  const byId = new Map(problem.orders.map((o) => [o.id, o]));
  const orderOf = (id: number | undefined) => {
    const o = id != null && Number.isInteger(id) && id > 0 ? problem.orders[Math.floor((id - 1) / 2)] : undefined;
    if (!o) throw new Error(`VROOM named a stop we did not send (${id})`);
    return o;
  };
  const routes = out.routes.map((r) => {
    const vehicle = problem.vehicles[r.vehicle - 1];
    if (!vehicle) throw new Error(`VROOM named a vehicle we did not send (${r.vehicle})`);
    const seq: SeqStop[] = r.steps
      .filter((s) => s.type === 'pickup' || s.type === 'delivery')
      .map((s) => ({ orderId: orderOf(s.id).id, kind: s.type === 'pickup' ? 'PICKUP' : 'DROP' }));
    const problemAt = planStopsProblem(seq);
    if (problemAt) throw new Error(`VROOM's route is not valid: ${problemAt}`);
    return planned(vehicle, seq, problem, byId);
  });
  const unassigned = [...new Set((out.unassigned ?? []).map((u) => orderOf(u.id).id))].map((orderId) => ({ orderId, reason: 'NO_FIT' as const }));
  return { routes: routes.filter((r) => r.stops.length), unassigned };
}
