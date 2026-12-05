import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { DomainError, notFound } from '../common/errors';
import { lockOrder } from '../common/order-lock';
import { PrismaService } from '../common/prisma.service';
import { LatLng, PlanOrder, PlanProblem, PlanVehicle, SeqStop, UnplannedReason, estimateMatrix, planStopsProblem, replanRoute, timeline } from '../domain/route-plan';
import { MAX_ROUTE_ORDERS, minutesLate, routeStatus, stopDoneAt, stopStatus } from '../domain/routes';
import { localDate, localInstant } from '../domain/slots';
import { RoutePlannerService } from './route-planner';
import { RoutesService, shiftWindow } from './routes';
import { SettingsService } from './settings';
import { CURRENT_SLOT, bookedSlotView } from './slots';

type Tx = Prisma.TransactionClient;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
/** Orders one plan takes, and vehicles it may use. */
export const MAX_PLAN_ORDERS = 200;
export const MAX_PLAN_VEHICLES = 30;
/** Creating a plan's routes claims every order in one transaction. */
const APPLY_TIMEOUT_MS = 60_000;

// ---------- DTOs ----------

class ShiftDto {
  @IsUUID() hubId: string;
  @Matches(DATE, { message: 'date is a local date as YYYY-MM-DD' }) date: string;
  @Matches(TIME, { message: 'from is a time as HH:MM' }) from: string;
  @Matches(TIME, { message: 'to is a time as HH:MM (24:00 for midnight)' }) to: string;
}

class FleetDto {
  @IsInt() @Min(1) @Max(80_000) payloadKg: number;
  /** Parcels a vehicle of this kind takes at once; empty counts weight only. */
  @IsOptional() @IsInt() @Min(1) @Max(10_000) maxParcels?: number;
  @IsInt() @Min(1) @Max(MAX_PLAN_VEHICLES) count: number;
}

class PlanDto extends ShiftDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_PLAN_ORDERS) @ArrayUnique() @IsUUID('all', { each: true }) orderIds: string[];
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => FleetDto) fleet: FleetDto[];
}

class PlanStopDto {
  @IsUUID() orderId: string;
  @IsIn(['PICKUP', 'DROP']) kind: 'PICKUP' | 'DROP';
}

class PlanRouteDto {
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(2 * MAX_ROUTE_ORDERS) @ValidateNested({ each: true }) @Type(() => PlanStopDto) stops: PlanStopDto[];
}

class ApplyPlanDto extends ShiftDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_PLAN_VEHICLES) @ValidateNested({ each: true }) @Type(() => PlanRouteDto) routes: PlanRouteDto[];
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

class CandidatesQuery {
  @IsUUID() hubId: string;
  @Matches(DATE, { message: 'date is a local date as YYYY-MM-DD' }) date: string;
}

class BoardQuery {
  @Matches(DATE, { message: 'date is a local date as YYYY-MM-DD' }) date: string;
  @IsOptional() @IsUUID() hubId?: string;
}

class LockStopDto {
  @IsBoolean() locked: boolean;
}

class MoveOrderDto {
  @IsUUID() orderId: string;
  @IsUUID() toRouteId: string;
}

// ---------- building a problem ----------

const PLAN_ORDER = {
  select: {
    id: true, orderNo: true, status: true, routeId: true, hubId: true, paymentStatus: true, weightKg: true, packages: true, reportingAt: true, expectedDeliveryAt: true,
    pickupName: true, pickupLat: true, pickupLng: true, dropName: true, dropAddress: true, dropCity: true, dropLat: true, dropLng: true,
    slotBookings: CURRENT_SLOT,
    dispatch: { select: { status: true } }, offers: { where: { status: { in: ['SENT', 'ACCEPTED'] } }, select: { id: true } },
  },
} satisfies Prisma.OrderDefaultArgs;
type PlanOrderRow = Prisma.OrderGetPayload<typeof PLAN_ORDER>;

type Skipped = 'NOT_AVAILABLE' | 'NO_LOCATION' | 'OUTSIDE_SHIFT';
const REASON_TEXT: Record<UnplannedReason | Skipped, string> = {
  TOO_HEAVY: 'heavier than any vehicle in the fleet carries',
  TOO_MANY_PARCELS: 'more parcels than any vehicle in the fleet takes',
  NO_FIT: 'no vehicle reaches it within its window, the shift and the load',
  NOT_AVAILABLE: 'not open for a route',
  NO_LOCATION: 'its pickup or drop has no map point',
  OUTSIDE_SHIFT: 'its delivery window is outside the shift',
};

/** Why an order cannot go on a route of this hub now; null when it can (the checks `claimOrder` makes again). */
function unavailable(o: PlanOrderRow, hubId: string): string | null {
  if (o.routeId) return 'already on a route';
  if (o.status !== 'OPEN') return `the order is ${o.status}`;
  if (o.paymentStatus === 'AWAITING') return 'to be paid online first';
  if (o.hubId && o.hubId !== hubId) return 'it ships from another hub';
  if (o.dispatch && (o.dispatch.status === 'SEARCHING' || o.dispatch.status === 'OFFERED')) return 'a driver search is running for it';
  if (o.offers.length) return 'it is offered to a supplier';
  return null;
}

interface Built {
  problem: Omit<PlanProblem, 'vehicles'>;
  skipped: { order: PlanOrderRow; reason: Skipped; message: string }[];
  shiftS: number;
}

/**
 * The orders as a planning problem for one hub and shift: point 0 the hub, a hub order loaded there, any other picked up
 * where it is from its reporting time; a drop in its slot, or by its promise time, within the shift. For a new plan
 * (`PLAN`) an order not open or due outside the shift is left out; for a route's own orders (`ROUTE`) it stays, due by
 * the shift's end.
 */
function buildProblem(hub: LatLng & { id: string }, orders: PlanOrderRow[], startsAt: Date, endsAt: Date, routing: { speedKmph: number; roadFactorBp: number; serviceMinutes: number }, mode: 'PLAN' | 'ROUTE'): Built {
  const shiftS = Math.round((endsAt.getTime() - startsAt.getTime()) / 1000);
  const rel = (d: Date) => Math.round((d.getTime() - startsAt.getTime()) / 1000);
  const points: LatLng[] = [{ lat: hub.lat, lng: hub.lng }];
  const planned: PlanOrder[] = [];
  const skipped: Built['skipped'] = [];
  for (const o of orders) {
    const why = mode === 'PLAN' ? unavailable(o, hub.id) : null;
    if (why) { skipped.push({ order: o, reason: 'NOT_AVAILABLE', message: why }); continue; }
    const fromHub = o.hubId === hub.id;
    if (o.dropLat == null || o.dropLng == null || (!fromHub && (o.pickupLat == null || o.pickupLng == null))) {
      skipped.push({ order: o, reason: 'NO_LOCATION', message: REASON_TEXT.NO_LOCATION });
      continue;
    }
    const slot = o.slotBookings[0];
    const [from, to] = slot ? [rel(slot.startsAt), rel(slot.endsAt)] : [0, o.expectedDeliveryAt ? rel(o.expectedDeliveryAt) : shiftS];
    let window: [number, number] = [Math.max(0, from), Math.min(shiftS, to)];
    let pickupFrom = fromHub ? 0 : Math.max(0, rel(o.reportingAt));
    if (window[1] < window[0] || pickupFrom > shiftS) {
      if (mode === 'PLAN') {
        skipped.push({ order: o, reason: 'OUTSIDE_SHIFT', message: REASON_TEXT.OUTSIDE_SHIFT });
        continue;
      }
      window = [0, shiftS];
      pickupFrom = Math.min(pickupFrom, shiftS);
    }
    let pickup = 0;
    if (!fromHub) { pickup = points.length; points.push({ lat: o.pickupLat!, lng: o.pickupLng! }); }
    const drop = points.length;
    points.push({ lat: o.dropLat, lng: o.dropLng });
    planned.push({ id: o.id, weightKg: o.weightKg, parcels: o.packages ?? 1, pickup, drop, pickupFrom, dropWindow: window });
  }
  return {
    problem: { orders: planned, matrix: estimateMatrix(points, routing.speedKmph, routing.roadFactorBp), serviceS: routing.serviceMinutes * 60 },
    skipped,
    shiftS,
  };
}

const km = (m: number) => Math.round(m / 100) / 10;
/** Whole seconds from a shift's start to now; 0 before it starts. */
const secondsIn = (startsAt: Date, now: Date) => Math.max(0, Math.ceil((now.getTime() - startsAt.getTime()) / 1000));

@Injectable()
export class RoutePlanningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planner: RoutePlannerService,
    private readonly routes: RoutesService,
    private readonly settings: SettingsService,
  ) {}

  private async routing() {
    const s = await this.settings.get();
    return {
      speedKmph: s.fares.citySpeedKmph, roadFactorBp: s.routing.roadFactorBp, serviceMinutes: s.routing.serviceMinutes, lateGraceMinutes: s.routing.lateGraceMinutes,
      // The map tiles the operator set (Settings → maps), for the plan on a map; none means a list only.
      tiles: s.maps.tileUrl ? { url: s.maps.tileUrl, attribution: s.maps.tileAttribution } : null,
    };
  }

  /** The hub routes start from: it needs a map point; a new plan needs it open too. */
  private async plannableHub(hubId: string, opts: { open: boolean } = { open: true }) {
    const hub = await this.prisma.hub.findUnique({ where: { id: hubId }, select: { id: true, name: true, active: true, lat: true, lng: true } });
    if (!hub) throw notFound('Hub');
    if (opts.open && !hub.active) throw new DomainError('HUB_CLOSED', `${hub.name} is closed`, 409);
    if (hub.lat == null || hub.lng == null) throw new DomainError('HUB_NO_LOCATION', `${hub.name} has no map point; set it to plan routes`, 409);
    return { ...hub, lat: hub.lat, lng: hub.lng };
  }

  /**
   * Orders a plan for the hub and day could take: open, from the hub or no hub, booked into a slot that day first, then
   * orders without a slot that are ready by the day's end and not due before it starts, newest first, so a backlog of
   * stale orders never pushes the day's own out of the list (bug 254).
   */
  async candidates(q: CandidatesQuery) {
    const dayStart = localInstant(q.date, 0);
    const dayEnd = localInstant(q.date, 24 * 60);
    const open: Prisma.OrderWhereInput = {
      status: 'OPEN', routeId: null, paymentStatus: { not: 'AWAITING' }, OR: [{ hubId: q.hubId }, { hubId: null }],
      NOT: { dispatch: { is: { status: { in: ['SEARCHING', 'OFFERED'] } } } }, offers: { none: { status: { in: ['SENT', 'ACCEPTED'] } } },
    };
    const select = {
      id: true, orderNo: true, hubId: true, vehicleType: true, reportingAt: true, packages: true, weightKg: true, dropName: true, dropCity: true, dropPincode: true,
      dropLat: true, customer: { select: { id: true, name: true } }, slotBookings: CURRENT_SLOT,
    } satisfies Prisma.OrderSelect;
    const slotted = await this.prisma.order.findMany({
      where: { ...open, slotBookings: { some: { status: 'CONFIRMED', date: q.date } } }, select, orderBy: { reportingAt: 'asc' }, take: MAX_PLAN_ORDERS,
    });
    const unslotted = slotted.length >= MAX_PLAN_ORDERS ? [] : await this.prisma.order.findMany({
      where: {
        ...open, slotBookings: { none: { status: 'CONFIRMED' } }, reportingAt: { lt: dayEnd },
        AND: [{ OR: [{ expectedDeliveryAt: null }, { expectedDeliveryAt: { gte: dayStart } }] }],
      },
      select, orderBy: { reportingAt: 'desc' }, take: MAX_PLAN_ORDERS - slotted.length,
    });
    const orders = [...slotted, ...unslotted];
    return {
      items: orders.map(({ slotBookings, dropLat, ...o }) => ({ ...o, fromHub: o.hubId === q.hubId, mapped: dropLat != null, slot: slotBookings[0] ? bookedSlotView(slotBookings[0]) : null })),
    };
  }

  /**
   * Plans the orders into routes for a fleet (PRD RTS-4): grouped and ordered within their windows, the vehicles'
   * capacity (kg and parcels) and the shift, least distance first. Nothing is saved: the planner reads the plan, then
   * creates its routes (`apply`). Orders that cannot be planned are listed with the reason.
   */
  async plan(dto: PlanDto, now = new Date()) {
    const { startsAt, endsAt } = shiftWindow(dto.date, dto.from, dto.to);
    if (endsAt <= now) throw new DomainError('SHIFT_OVER', 'This shift is over', 409);
    if (dto.fleet.reduce((n, f) => n + f.count, 0) > MAX_PLAN_VEHICLES) throw new DomainError('BAD_REQUEST', `A plan uses at most ${MAX_PLAN_VEHICLES} vehicles`, 400);
    const hub = await this.plannableHub(dto.hubId);
    const rows = await this.prisma.order.findMany({ where: { id: { in: dto.orderIds } }, ...PLAN_ORDER });
    if (rows.length !== dto.orderIds.length) throw notFound('Order');
    const routing = await this.routing();
    const built = buildProblem(hub, rows, startsAt, endsAt, routing, 'PLAN');
    // A shift already under way is planned from now, not from its start (bug 249); a route carries at most
    // MAX_ROUTE_ORDERS orders, so a plan never makes a route its own apply would refuse (bug 246).
    const window: [number, number] = [secondsIn(startsAt, now), built.shiftS];
    const vehicles: PlanVehicle[] = dto.fleet.flatMap((f, k) =>
      Array.from({ length: f.count }, (_v, n) => ({ key: `${k}:${n}`, payloadKg: f.payloadKg, maxParcels: f.maxParcels ?? null, window, maxOrders: MAX_ROUTE_ORDERS })),
    );
    const problem: PlanProblem = { ...built.problem, vehicles };
    const answer = await this.planner.plan(problem);
    const byId = new Map(rows.map((o) => [o.id, o]));
    const at = (s: number) => new Date(startsAt.getTime() + s * 1000);
    return {
      solver: answer.solver, note: answer.note, travel: 'ESTIMATE' as const, startsAt, endsAt, tiles: routing.tiles, hub: { id: hub.id, name: hub.name, lat: hub.lat, lng: hub.lng },
      routes: answer.routes.map((r) => {
        const vehicle = vehicles.find((v) => v.key === r.vehicle)!;
        const tl = timeline(r.stops, vehicle, problem);
        return {
          payloadKg: vehicle.payloadKg, maxParcels: vehicle.maxParcels, distanceKm: km(r.distanceM), minutes: Math.ceil(r.durationS / 60), peakKg: tl.peakKg,
          endsAt: at(vehicle.window[0] + r.durationS),
          stops: r.stops.map((s) => {
            const o = byId.get(s.orderId)!;
            const atHub = s.kind === 'PICKUP' && o.hubId === hub.id;
            const [lat, lng] = atHub ? [hub.lat, hub.lng] : s.kind === 'PICKUP' ? [o.pickupLat!, o.pickupLng!] : [o.dropLat!, o.dropLng!];
            return { orderId: o.id, orderNo: o.orderNo, kind: s.kind, plannedAt: at(s.arrival), place: atHub ? hub.name : s.kind === 'PICKUP' ? o.pickupName : `${o.dropName}, ${o.dropCity}`, lat, lng };
          }),
        };
      }),
      unassigned: [
        ...built.skipped.map((s) => ({ orderId: s.order.id, orderNo: s.order.orderNo, reason: s.reason, message: s.message })),
        ...answer.unassigned.map((u) => ({ orderId: u.orderId, orderNo: byId.get(u.orderId)!.orderNo, reason: u.reason, message: REASON_TEXT[u.reason] })),
      ],
    };
  }

  /**
   * Creates the routes of a plan the planner accepted, in one transaction: each a planned route of the hub with its stops
   * in the order given and their planned times. Every order is claimed as when added by hand, so one taken meanwhile
   * stops the whole plan, naming it.
   */
  async apply(dto: ApplyPlanDto, user: AuthUser, now = new Date()) {
    const { startsAt, endsAt } = shiftWindow(dto.date, dto.from, dto.to);
    const hub = await this.plannableHub(dto.hubId);
    const all = dto.routes.flatMap((r) => r.stops.map((s) => s.orderId));
    for (const [i, r] of dto.routes.entries()) {
      const problem = planStopsProblem(r.stops);
      if (problem) throw new DomainError('BAD_STOP_ORDER', `Route ${i + 1}: ${problem}`, 422);
      if (r.stops.length / 2 > MAX_ROUTE_ORDERS) throw new DomainError('ROUTE_FULL', `A route carries at most ${MAX_ROUTE_ORDERS} orders`, 409);
    }
    const orderIds = [...new Set(all)];
    if (orderIds.length * 2 !== all.length) throw new DomainError('BAD_REQUEST', 'An order is on two routes of the plan', 400);
    // As many orders as a plan takes (bug 247): each is locked and claimed in the one transaction.
    if (orderIds.length > MAX_PLAN_ORDERS) throw new DomainError('BAD_REQUEST', `A plan takes at most ${MAX_PLAN_ORDERS} orders`, 400);
    const routing = await this.routing();
    const ids = await this.prisma.$transaction(async (tx) => {
      // Lock the orders in one fixed order, as adding orders by hand does (bug 234).
      for (const orderId of [...orderIds].sort()) await lockOrder(tx, orderId);
      const rows = await tx.order.findMany({ where: { id: { in: orderIds } }, ...PLAN_ORDER });
      if (rows.length !== orderIds.length) throw notFound('Order');
      const built = buildProblem(hub, rows, startsAt, endsAt, routing, 'ROUTE');
      const noMap = built.skipped.find((s) => s.reason === 'NO_LOCATION');
      if (noMap) throw new DomainError('NO_LOCATION', `${noMap.order.orderNo}: ${noMap.message}`, 422);
      const created: string[] = [];
      for (const r of dto.routes) {
        const route = await this.routes.newRoute(tx, { hubId: hub.id, date: dto.date, startsAt, endsAt, note: dto.note }, user);
        for (const orderId of new Set(r.stops.map((s) => s.orderId))) await this.routes.claimOrder(tx, route, orderId);
        await this.writeStops(tx, route.id, r.stops, built, startsAt, null, { fromS: secondsIn(startsAt, now) });
        created.push(route.id);
      }
      return created;
    }, { timeout: APPLY_TIMEOUT_MS });
    return { items: await Promise.all(ids.map((id) => this.routes.get(id, user))) };
  }

  /**
   * Creates or renumbers a route's stops in the given order, with planned times. The first `reached` stops keep their
   * planned times (the driver has been there; bug 252); the rest are timed from the last of them, or from the hub,
   * leaving no earlier than `fromS` seconds into the shift (now, for a shift under way).
   */
  private async writeStops(tx: Tx, routeId: string, seq: readonly SeqStop[], built: Built, startsAt: Date, existing: Map<string, string> | null, opts: { fromS: number; reached?: number }) {
    const reached = opts.reached ?? 0;
    const byId = new Map(built.problem.orders.map((o) => [o.id, o]));
    const last = reached > 0 ? seq[reached - 1] : null;
    const start = last ? (last.kind === 'PICKUP' ? byId.get(last.orderId)!.pickup : byId.get(last.orderId)!.drop) : 0;
    const vehicle: PlanVehicle = { key: 'route', payloadKg: Infinity, maxParcels: null, window: [Math.min(opts.fromS, built.shiftS), built.shiftS], start };
    const tl = timeline(seq.slice(reached), vehicle, built.problem, byId);
    for (const [i, s] of seq.entries()) {
      const plannedAt = i < reached ? undefined : new Date(startsAt.getTime() + tl.arrivals[i - reached] * 1000);
      const id = existing?.get(`${s.orderId}:${s.kind}`);
      if (!id) {
        await tx.routeStop.create({ data: { routeId, orderId: s.orderId, kind: s.kind, seq: i + 1, plannedAt } });
        continue;
      }
      const moved = await tx.routeStop.updateMany({ where: { id, routeId }, data: { seq: i + 1, ...(plannedAt ? { plannedAt } : {}) } });
      if (moved.count !== 1) throw new DomainError('STALE_ROUTE', 'The route changed meanwhile. Refresh and try again.', 409);
    }
  }

  /**
   * Orders one route's stops again (PRD RTS-5): stops the driver has reached stay first, locked stops keep their place
   * among them, and the rest go where they are cheapest within their windows and the vehicle's load. Stops not yet
   * reached are timed again from the last stop reached, and from now on a route already under way.
   */
  async replan(id: string, user: AuthUser, now = new Date()) {
    await this.prisma.$transaction(async (tx) => {
      const route = await this.routes.lockedRoute(tx, id);
      if (route.status === 'CANCELLED') throw new DomainError('ROUTE_CANCELLED', 'The route is cancelled', 409);
      // A route already planned may re-plan at a hub closed since; only its map point is needed.
      const hub = await this.plannableHub(route.hubId, { open: false });
      const stops = await tx.routeStop.findMany({ where: { routeId: id }, orderBy: { seq: 'asc' } });
      if (stops.length === 0) throw new DomainError('ROUTE_EMPTY', 'Add orders to the route first', 409);
      const trips = await tx.trip.findMany({ where: { routeId: id, status: { not: 'CANCELLED' } }, select: { orderId: true, status: true, returnToSender: true } });
      const tripOf = new Map(trips.map((t) => [t.orderId, t]));
      const status = (s: (typeof stops)[number]) => stopStatus(s.kind, tripOf.get(s.orderId) ?? null);
      if (routeStatus(route.status, stops.map((s) => ({ kind: s.kind, status: status(s) }))) === 'COMPLETED') throw new DomainError('ROUTE_COMPLETED', 'The route is finished', 409);
      const rows = await tx.order.findMany({ where: { id: { in: [...new Set(stops.map((s) => s.orderId))] } }, ...PLAN_ORDER });
      const built = buildProblem(hub, rows, route.startsAt, route.endsAt, await this.routing(), 'ROUTE');
      const noMap = built.skipped.find((s) => s.reason === 'NO_LOCATION');
      if (noMap) throw new DomainError('NO_LOCATION', `${noMap.order.orderNo}: ${noMap.message}`, 422);
      const payloadKg = route.vehicleId ? (await tx.vehicle.findUniqueOrThrow({ where: { id: route.vehicleId }, select: { payloadKg: true } })).payloadKg : Infinity;
      const fromS = secondsIn(route.startsAt, now);
      const vehicle: PlanVehicle = { key: 'route', payloadKg, maxParcels: null, window: [Math.min(fromS, built.shiftS), built.shiftS] };
      const marked = stops.map((s) => ({ orderId: s.orderId, kind: s.kind, locked: s.locked, reached: !(status(s) === 'PLANNED' || status(s) === 'PENDING') }));
      const seq = replanRoute(marked, vehicle, { ...built.problem, vehicles: [vehicle] });
      const reached = marked.filter((s) => s.reached).length;
      await this.writeStops(tx, id, seq, built, route.startsAt, new Map(stops.map((s) => [`${s.orderId}:${s.kind}`, s.id])), { fromS, reached });
      if (route.vehicleId) await this.routes.checkLoad(tx, id, payloadKg);
    });
    return this.routes.get(id, user);
  }

  /** Locks or unlocks a stop: re-planning keeps a locked stop in its place among the fixed ones (PRD RTS-5). */
  async lockStop(id: string, stopId: string, dto: LockStopDto, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      const route = await this.routes.lockedRoute(tx, id);
      if (route.status === 'CANCELLED') throw new DomainError('ROUTE_CANCELLED', 'The route is cancelled', 409);
      const done = await tx.routeStop.updateMany({ where: { id: stopId, routeId: id }, data: { locked: dto.locked } });
      if (done.count !== 1) throw notFound('Stop');
    });
    return this.routes.get(id, user);
  }

  /**
   * Moves an order from one planned route to another of the same hub (PRD RTS-5), at the end of its stops (a hub order
   * loaded with the others at the start). Both routes are locked in one fixed order, so two moves cannot deadlock.
   */
  async moveOrder(id: string, dto: MoveOrderDto, user: AuthUser) {
    if (dto.toRouteId === id) throw new DomainError('BAD_REQUEST', 'The order is already on this route', 400);
    await this.prisma.$transaction(async (tx) => {
      const [first, second] = [id, dto.toRouteId].sort();
      const locked = new Map([[first, await this.routes.lockedRoute(tx, first)], [second, await this.routes.lockedRoute(tx, second)]]);
      const from = locked.get(id)!;
      const to = locked.get(dto.toRouteId)!;
      for (const r of [from, to]) if (r.status !== 'PLANNED') throw new DomainError('ROUTE_NOT_PLANNED', `${r.routeNo} is ${r.status}; move orders between planned routes only`, 409);
      if (from.hubId !== to.hubId) throw new DomainError('WRONG_HUB', `${to.routeNo} is at another hub`, 409);
      // Routes first, then the order, as adding orders does: a cancel of the order waits instead of deadlocking (bug 248).
      await lockOrder(tx, dto.orderId);
      const order = await tx.order.findUnique({ where: { id: dto.orderId }, select: { id: true, hubId: true } });
      const removed = await tx.routeStop.deleteMany({ where: { routeId: id, orderId: dto.orderId } });
      if (!order || removed.count === 0) throw notFound('Order on this route');
      const onTarget = new Set((await tx.routeStop.findMany({ where: { routeId: to.id }, select: { orderId: true } })).map((s) => s.orderId));
      if (onTarget.size + 1 > MAX_ROUTE_ORDERS) throw new DomainError('ROUTE_FULL', `A route carries at most ${MAX_ROUTE_ORDERS} orders`, 409);
      const moved = await tx.order.updateMany({ where: { id: dto.orderId, routeId: id }, data: { routeId: to.id } });
      if (moved.count !== 1) throw new DomainError('STALE_ROUTE', 'The order changed meanwhile. Refresh and try again.', 409);
      await this.routes.placeStops(tx, to.id, [dto.orderId], order.hubId === to.hubId ? new Set([dto.orderId]) : new Set());
    });
    return { from: await this.routes.get(id, user), to: await this.routes.get(dto.toRouteId, user) };
  }

  /**
   * The route board (PRD RTS-7): a day's routes by hub with planned against actual, late and failed stops, and each
   * driver's progress. Staff only.
   */
  async board(q: BoardQuery, now = new Date()) {
    const { lateGraceMinutes } = await this.routing();
    const routes = await this.prisma.route.findMany({
      where: { date: q.date, status: { not: 'CANCELLED' }, ...(q.hubId ? { hubId: q.hubId } : {}) },
      include: {
        hub: { select: { id: true, code: true, name: true } },
        vehicle: { select: { id: true, regNo: true } },
        driver: { select: { id: true, name: true, phone: true } },
        stops: { orderBy: { seq: 'asc' }, select: { id: true, kind: true, orderId: true, plannedAt: true, order: { select: { orderNo: true, dropName: true } } } },
        trips: {
          where: { status: { not: 'CANCELLED' } },
          select: { orderId: true, status: true, returnToSender: true, lastLocationAt: true, events: { where: { type: 'STATE_CHANGE' }, orderBy: { createdAt: 'asc' }, select: { toStatus: true, createdAt: true } } },
        },
      },
      orderBy: [{ startsAt: 'asc' }, { routeNo: 'asc' }],
      take: 200,
    });
    const items = routes.map((r) => {
      const tripOf = new Map(r.trips.map((t) => [t.orderId, t]));
      const stops = r.stops.map((s) => {
        const trip = tripOf.get(s.orderId) ?? null;
        const status = stopStatus(s.kind, trip);
        const doneAt = trip ? stopDoneAt(s.kind, trip.events) : null;
        const finished = status === 'DONE' || status === 'FAILED' || status === 'CANCELLED';
        // A stop not yet driven to is late only once the route is out; a planned route's stops are not "late".
        const late = r.status === 'ASSIGNED' && status !== 'CANCELLED' ? minutesLate(s.plannedAt, finished ? doneAt : null, now, lateGraceMinutes) : 0;
        return { id: s.id, kind: s.kind, orderNo: s.order.orderNo, status, plannedAt: s.plannedAt, doneAt: finished ? doneAt : null, minutesLate: late };
      });
      const drops = stops.filter((s) => s.kind === 'DROP');
      const next = stops.find((s) => s.status === 'PENDING' || s.status === 'ARRIVED' || s.status === 'PLANNED') ?? null;
      const lastSeen = r.trips.map((t) => t.lastLocationAt).filter((d): d is Date => d != null).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
      return {
        id: r.id, routeNo: r.routeNo, hub: r.hub, status: routeStatus(r.status, stops), startsAt: r.startsAt, endsAt: r.endsAt, vehicle: r.vehicle, driver: r.driver,
        stops: stops.length, drops: drops.length, delivered: drops.filter((s) => s.status === 'DONE').length, failed: drops.filter((s) => s.status === 'FAILED').length,
        late: stops.filter((s) => s.minutesLate > 0).length, behindMinutes: Math.max(0, ...stops.filter((s) => s.status !== 'DONE' && s.status !== 'FAILED').map((s) => s.minutesLate)),
        next: next ? { kind: next.kind, orderNo: next.orderNo, plannedAt: next.plannedAt } : null,
        lastSeenAt: lastSeen, detail: stops,
      };
    });
    const sum = (f: (i: (typeof items)[number]) => number) => items.reduce((n, i) => n + f(i), 0);
    return {
      date: q.date, today: localDate(now) === q.date, graceMinutes: lateGraceMinutes, items,
      totals: { routes: items.length, drops: sum((i) => i.drops), delivered: sum((i) => i.delivered), failed: sum((i) => i.failed), late: sum((i) => i.late) },
    };
  }
}

@Controller()
export class RoutePlanningController {
  constructor(private readonly planning: RoutePlanningService) {}

  @Get('route-planning/candidates')
  @Roles(Role.ADMIN, Role.OPS)
  candidates(@Query() q: CandidatesQuery) {
    return this.planning.candidates(q);
  }

  @Post('route-planning/plan')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  plan(@Body() dto: PlanDto) {
    return this.planning.plan(dto);
  }

  @Post('route-planning/apply')
  @Roles(Role.ADMIN, Role.OPS)
  apply(@Body() dto: ApplyPlanDto, @CurrentUser() user: AuthUser) {
    return this.planning.apply(dto, user);
  }

  /** Staff only (no role opens it to drivers or suppliers). */
  @Get('route-planning/board')
  board(@Query() q: BoardQuery) {
    return this.planning.board(q);
  }

  @Post('routes/:id/replan')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  replan(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.planning.replan(id, user);
  }

  @Put('routes/:id/stops/:stopId/lock')
  @Roles(Role.ADMIN, Role.OPS)
  lockStop(@Param('id', ParseUUIDPipe) id: string, @Param('stopId', ParseUUIDPipe) stopId: string, @Body() dto: LockStopDto, @CurrentUser() user: AuthUser) {
    return this.planning.lockStop(id, stopId, dto, user);
  }

  @Post('routes/:id/move-order')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  moveOrder(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MoveOrderDto, @CurrentUser() user: AuthUser) {
    return this.planning.moveOrder(id, dto, user);
  }
}
