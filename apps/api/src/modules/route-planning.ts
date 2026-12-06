import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Prisma, Role, RouteStatus, StopKind, TripStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { DomainError, notFound } from '../common/errors';
import { lockOrder } from '../common/order-lock';
import { PrismaService } from '../common/prisma.service';
import { MAX_PAISE } from '../common/dto';
import { blocksAt, entryClass, rulesOn } from '../domain/entry';
import { RouteProfile, routeProfile } from '../domain/maps';
import {
  Blocks, LatLng, Matrix, PlanOrder, PlanProblem, PlanVehicle, SeqStop, UnplannedReason, estimateMatrix, etasFrom, planStopsProblem, replanRoute, timeline,
} from '../domain/route-plan';
import { MAX_ROUTE_ORDERS, StopTrip, bodyVolumeL, loadsAtHub, minutesLate, routeStatus, stopDoneAt, stopStatus } from '../domain/routes';
import { localDate, localInstant } from '../domain/slots';
import { etaChanged } from '../domain/webhooks';
import { PlaceRef } from '../domain/zones';
import { FleetService } from './fleet';
import { EntryRulesService } from './entry-rules';
import { MapsService } from './maps';
import { RoutePlannerService } from './route-planner';
import { RoutesService, shiftWindow } from './routes';
import { SettingsService } from './settings';
import { CURRENT_SLOT, bookedSlotView } from './slots';
import { recordOrderEvent } from './webhooks';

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

/**
 * A kind of vehicle: a vehicle type (its payload, load space, gross weight and how it is routed), any of which may be
 * given instead or over it; without a type, a payload at least.
 */
class VehicleFieldsDto {
  @IsOptional() @IsString() @MaxLength(40) vehicleType?: string;
  @IsOptional() @IsInt() @Min(1) @Max(80_000) payloadKg?: number;
  /** Parcels a vehicle of this kind takes at once; empty counts weight only. */
  @IsOptional() @IsInt() @Min(1) @Max(10_000) maxParcels?: number;
  /** Litres of load space; empty takes the type's body size, else volume is not counted. */
  @IsOptional() @IsInt() @Min(1) @Max(200_000) volumeL?: number;
  /** Gross vehicle weight, for the city's entry rules; empty takes the type's, else every rule binds it. */
  @IsOptional() @IsInt() @Min(100) @Max(60_000) gvwKg?: number;
}

class FleetDto extends VehicleFieldsDto {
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

/** A route of a plan; the vehicle it was planned for times its stops (road times, entry rules) as the plan did. */
class PlanRouteDto extends VehicleFieldsDto {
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
  /** Why, when the order leaves an assigned route: its trip there is cancelled. */
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  /** Onto an assigned route: the order's hire, added to a fixed route hire; empty pays it by the earning rule. */
  @IsOptional() @IsInt() @Min(1) @Max(MAX_PAISE) hirePricePaise?: number;
}

// ---------- building a problem ----------

const PLAN_ORDER = {
  select: {
    id: true, orderNo: true, status: true, routeId: true, hubId: true, toHub: true, paymentStatus: true, weightKg: true, packages: true, volumeL: true, reportingAt: true, expectedDeliveryAt: true,
    pickupName: true, pickupPincode: true, pickupLat: true, pickupLng: true, dropName: true, dropAddress: true, dropCity: true, dropPincode: true, dropLat: true, dropLng: true,
    slotBookings: CURRENT_SLOT,
    dispatch: { select: { status: true } }, offers: { where: { status: { in: ['SENT', 'ACCEPTED'] } }, select: { id: true } },
  },
} satisfies Prisma.OrderDefaultArgs;
type PlanOrderRow = Prisma.OrderGetPayload<typeof PLAN_ORDER>;

type Skipped = 'NOT_AVAILABLE' | 'NO_LOCATION' | 'OUTSIDE_SHIFT';
const REASON_TEXT: Record<UnplannedReason | Skipped, string> = {
  TOO_HEAVY: 'heavier than any vehicle in the fleet carries',
  TOO_MANY_PARCELS: 'more parcels than any vehicle in the fleet takes',
  TOO_BULKY: 'bulkier than any vehicle in the fleet holds',
  ENTRY_BLOCKED: 'the city\'s entry rules keep the fleet\'s vehicles out of its pickup or drop all through its window',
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

type PlanHub = LatLng & { id: string; pincode: string; cityId: string };

interface Built {
  orders: PlanOrder[];
  /** Point 0 the hub, then each order's pickup (away from the hub) and drop; a live position may be added last. */
  points: LatLng[];
  /** The same points as places, for zone entry rules (PIN code or map point). */
  places: PlaceRef[];
  serviceS: number;
  skipped: { order: PlanOrderRow; reason: Skipped; message: string }[];
  shiftS: number;
}

/** Puts a point on the problem (a live position); its index. */
function addPoint(built: Built, p: LatLng): number {
  built.points.push({ lat: p.lat, lng: p.lng });
  built.places.push({ lat: p.lat, lng: p.lng });
  return built.points.length - 1;
}

/** What a vehicle carries, how it is routed, and what the city's entry rules see of it. */
interface VehicleSpec {
  vehicleType: string | null;
  payloadKg: number;
  maxParcels: number | null;
  volumeL: number | null;
  gvwKg: number | null;
  profile: RouteProfile;
  /** No vehicle yet (a planned route): its stops are timed without entry rules, which are checked once one is assigned. */
  unknown?: boolean;
}

/** A route with no vehicle yet: timed as a small goods vehicle, carrying anything. */
const NO_VEHICLE: VehicleSpec = { vehicleType: null, payloadKg: Infinity, maxParcels: null, volumeL: null, gvwKg: null, profile: 'CAR', unknown: true };

export type Travel = 'ROAD' | 'MIXED' | 'ESTIMATE';

/**
 * The orders as a planning problem for one hub and shift: point 0 the hub, a hub order loaded there, any other picked up
 * where it is from its reporting time; a drop in its slot, or by its promise time, within the shift. For a new plan
 * (`PLAN`) an order not open or due outside the shift is left out; for a route's own orders (`ROUTE`) it stays, due by
 * the shift's end.
 */
function buildProblem(hub: PlanHub, orders: PlanOrderRow[], startsAt: Date, endsAt: Date, routing: { serviceMinutes: number }, mode: 'PLAN' | 'ROUTE'): Built {
  const shiftS = Math.round((endsAt.getTime() - startsAt.getTime()) / 1000);
  const rel = (d: Date) => Math.round((d.getTime() - startsAt.getTime()) / 1000);
  const points: LatLng[] = [{ lat: hub.lat, lng: hub.lng }];
  const places: PlaceRef[] = [{ lat: hub.lat, lng: hub.lng, pincode: hub.pincode }];
  const planned: PlanOrder[] = [];
  const skipped: Built['skipped'] = [];
  for (const o of orders) {
    const why = mode === 'PLAN' ? unavailable(o, hub.id) : null;
    if (why) { skipped.push({ order: o, reason: 'NOT_AVAILABLE', message: why }); continue; }
    const fromHub = loadsAtHub(o, hub.id);
    if (o.dropLat == null || o.dropLng == null || (!fromHub && (o.pickupLat == null || o.pickupLng == null))) {
      skipped.push({ order: o, reason: 'NO_LOCATION', message: REASON_TEXT.NO_LOCATION });
      continue;
    }
    const slot = o.slotBookings[0];
    // A reverse pickup's slot is when it is collected: the drop at the hub has no window but the shift.
    const [from, to] = o.toHub ? [0, shiftS] : slot ? [rel(slot.startsAt), rel(slot.endsAt)] : [0, o.expectedDeliveryAt ? rel(o.expectedDeliveryAt) : shiftS];
    let window: [number, number] = [Math.max(0, from), Math.min(shiftS, to)];
    let pickupFrom = fromHub ? 0 : Math.max(0, rel(o.reportingAt), o.toHub && slot ? rel(slot.startsAt) : 0);
    if (window[1] < window[0] || pickupFrom > shiftS) {
      if (mode === 'PLAN') {
        skipped.push({ order: o, reason: 'OUTSIDE_SHIFT', message: REASON_TEXT.OUTSIDE_SHIFT });
        continue;
      }
      window = [0, shiftS];
      pickupFrom = Math.min(pickupFrom, shiftS);
    }
    let pickup = 0;
    if (!fromHub) {
      pickup = points.length;
      points.push({ lat: o.pickupLat!, lng: o.pickupLng! });
      places.push({ lat: o.pickupLat, lng: o.pickupLng, pincode: o.pickupPincode });
    }
    const drop = points.length;
    points.push({ lat: o.dropLat, lng: o.dropLng });
    places.push({ lat: o.dropLat, lng: o.dropLng, pincode: o.dropPincode });
    planned.push({ id: o.id, weightKg: o.weightKg, parcels: o.packages ?? 1, volumeL: o.volumeL ?? undefined, pickup, drop, pickupFrom, dropWindow: window });
  }
  return { orders: planned, points, places, serviceS: routing.serviceMinutes * 60, skipped, shiftS };
}

/** The point of a stop of a sequence in a built problem. */
function pointOf(built: Built, s: SeqStop): number {
  const o = built.orders.find((x) => x.id === s.orderId)!;
  return s.kind === 'PICKUP' ? o.pickup : o.drop;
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
    private readonly maps: MapsService,
    private readonly entryRules: EntryRulesService,
    private readonly fleet: FleetService,
  ) {}

  private async routing() {
    const s = await this.settings.get();
    return {
      speedKmph: s.fares.citySpeedKmph, roadFactorBp: s.routing.roadFactorBp, serviceMinutes: s.routing.serviceMinutes, lateGraceMinutes: s.routing.lateGraceMinutes,
      // Payload bands for how each vehicle is routed, the live signal's freshness and the arrival move platforms hear of (L46).
      bands: { twoWheelerMaxPayloadKg: s.routing.twoWheelerMaxPayloadKg, truckMinPayloadKg: s.routing.truckMinPayloadKg },
      staleSignalMs: s.tracking.staleSignalMinutes * 60_000, etaChangeMinutes: s.webhooks.etaChangeMinutes,
      // The map tiles the operator set (Settings → maps), for the plan on a map; none means a list only.
      tiles: s.maps.tileUrl ? { url: s.maps.tileUrl, attribution: s.maps.tileAttribution } : null,
    };
  }

  /** The hub routes start from: it needs a map point; a new plan needs it open too. */
  private async plannableHub(hubId: string, opts: { open: boolean } = { open: true }): Promise<PlanHub & { name: string }> {
    const hub = await this.prisma.hub.findUnique({ where: { id: hubId }, select: { id: true, name: true, active: true, lat: true, lng: true, pincode: true, cityId: true } });
    if (!hub) throw notFound('Hub');
    if (opts.open && !hub.active) throw new DomainError('HUB_CLOSED', `${hub.name} is closed`, 409);
    if (hub.lat == null || hub.lng == null) throw new DomainError('HUB_NO_LOCATION', `${hub.name} has no map point; set it to plan routes`, 409);
    return { ...hub, lat: hub.lat, lng: hub.lng };
  }

  /** Each kind of vehicle as the planner sees it: a vehicle type's values, any given value over them. */
  private async specsOf(fields: readonly VehicleFieldsDto[]): Promise<VehicleSpec[]> {
    const { bands } = await this.routing();
    const codes = [...new Set(fields.map((f) => f.vehicleType).filter((c): c is string => !!c))];
    const types = codes.length
      ? await this.prisma.vehicleType.findMany({ where: { code: { in: codes } }, select: { code: true, payloadKg: true, gvwKg: true, bodyLengthMm: true, bodyWidthMm: true, bodyHeightMm: true } })
      : [];
    const byCode = new Map(types.map((t) => [t.code, t]));
    return fields.map((f) => {
      const t = f.vehicleType ? byCode.get(f.vehicleType) : undefined;
      if (f.vehicleType && !t) throw new DomainError('UNKNOWN_VEHICLE_TYPE', `There is no vehicle type ${f.vehicleType}`, 422);
      const payloadKg = f.payloadKg ?? t?.payloadKg;
      if (payloadKg == null) throw new DomainError('BAD_REQUEST', 'Give each kind of vehicle a vehicle type or a payload', 400);
      return {
        vehicleType: t?.code ?? null, payloadKg, maxParcels: f.maxParcels ?? null, volumeL: f.volumeL ?? bodyVolumeL(t), gvwKg: f.gvwKg ?? t?.gvwKg ?? null,
        profile: routeProfile({ code: t?.code ?? '', payloadKg }, bands),
      };
    });
  }

  /** The vehicle assigned to a route, as the planner sees it; a route with none is timed without entry rules. */
  private async routeSpec(tx: Tx, vehicleId: string | null): Promise<VehicleSpec> {
    if (!vehicleId) return NO_VEHICLE;
    const cap = await this.routes.capacityOf(tx, vehicleId);
    return { vehicleType: cap.vehicleType, payloadKg: cap.payloadKg, maxParcels: null, volumeL: cap.volumeL, gvwKg: cap.gvwKg, profile: routeProfile({ code: cap.vehicleType, payloadKg: cap.payloadKg }, (await this.routing()).bands) };
  }

  /**
   * The travel and entry rules of a problem for these vehicles: a road matrix from the maps provider for each routing
   * profile in use (cells it could not answer estimated), and when each vehicle's class may not be at each point under
   * the city's entry rules that day (PRD CTY-1). `cachedOnly` (inside a transaction) asks the provider nothing.
   */
  private async prepare(built: Built, specs: readonly VehicleSpec[], ctx: { cityId: string; date: string; startsAt: Date }, opts: { cachedOnly?: boolean } = {}) {
    const routing = await this.routing();
    const estimate = estimateMatrix(built.points, routing.speedKmph, routing.roadFactorBp);
    const matrices: Record<string, Matrix> = {};
    let answered = 0;
    let of = 0;
    let failure: string | null = null;
    for (const profile of new Set(specs.map((s) => s.profile))) {
      const road = await this.maps.matrix(built.points, profile, opts);
      answered += road.answered;
      of += road.of;
      failure ??= road.failure;
      matrices[profile] = {
        distances: road.distances.map((row, i) => row.map((m, j) => m ?? estimate.distances[i][j])),
        durations: road.durations.map((row, i) => row.map((t, j) => t ?? estimate.durations[i][j])),
      };
    }
    const travel: Travel = answered === 0 ? 'ESTIMATE' : answered < of ? 'MIXED' : 'ROAD';
    const travelNote = failure
      ? `${travel === 'ESTIMATE' ? 'Travel times are' : 'Some travel times are'} straight-line estimates: ${failure}.`
      : travel === 'MIXED' ? 'The maps provider had no road between some points; those legs are straight-line estimates.' : null;
    const rules = rulesOn(await this.entryRules.forCity(ctx.cityId), ctx.date);
    const entries = specs.map((s) => (s.unknown ? '' : entryClass(rules, s.gvwKg)));
    const blocked: Record<string, Record<number, Blocks>> = {};
    for (const key of new Set(entries.filter(Boolean))) {
      const ids = new Set(key.split(','));
      const bound = rules.filter((r) => ids.has(r.id));
      const byPoint: Record<number, Blocks> = {};
      for (const [i, place] of built.places.entries()) {
        const b = blocksAt(bound, place, ctx.date, ctx.startsAt);
        if (b.length) byPoint[i] = b;
      }
      blocked[key] = byPoint;
    }
    const problem: Omit<PlanProblem, 'vehicles'> = { orders: built.orders, matrix: estimate, matrices, blocked, serviceS: built.serviceS };
    // A vehicle of unknown gross weight is kept out by every rule, as an unknown compliance check fails closed; say so,
    // as it keeps a small van out of heavy-vehicle bans until its weight is entered (review of L30b).
    const unweighed = rules.some((r) => r.minGvwKg != null) ? specs.filter((s) => !s.unknown && s.gvwKg == null).length : 0;
    const entryNote = unweighed
      ? `${unweighed === 1 ? 'One kind of vehicle has' : `${unweighed} kinds of vehicle have`} no gross weight, so every entry rule keeps ${unweighed === 1 ? 'it' : 'them'} out, the heavy-vehicle bans included: choose a vehicle type with its gross weight, or give the gross weight.`
      : null;
    return { problem, entries, travel, travelNote, rulesInForce: rules.length, entryNote };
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
      id: true, orderNo: true, hubId: true, toHub: true, vehicleType: true, reportingAt: true, packages: true, weightKg: true, volumeL: true, dropName: true, dropCity: true, dropPincode: true,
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
      items: orders.map(({ slotBookings, dropLat, ...o }) => ({ ...o, fromHub: loadsAtHub(o, q.hubId), mapped: dropLat != null, slot: slotBookings[0] ? bookedSlotView(slotBookings[0]) : null })),
    };
  }

  /**
   * Plans the orders into routes for a fleet (PRD RTS-4): grouped and ordered within their windows, the vehicles'
   * capacity (kg, parcels and litres), the shift and the city's entry rules, by road times from the maps provider where
   * it answers, least distance first. Nothing is saved: the planner reads the plan, then creates its routes (`apply`).
   * Orders that cannot be planned are listed with the reason.
   */
  async plan(dto: PlanDto, now = new Date()) {
    const { startsAt, endsAt } = shiftWindow(dto.date, dto.from, dto.to);
    if (endsAt <= now) throw new DomainError('SHIFT_OVER', 'This shift is over', 409);
    if (dto.fleet.reduce((n, f) => n + f.count, 0) > MAX_PLAN_VEHICLES) throw new DomainError('BAD_REQUEST', `A plan uses at most ${MAX_PLAN_VEHICLES} vehicles`, 400);
    const hub = await this.plannableHub(dto.hubId);
    const specs = await this.specsOf(dto.fleet);
    const rows = await this.prisma.order.findMany({ where: { id: { in: dto.orderIds } }, ...PLAN_ORDER });
    if (rows.length !== dto.orderIds.length) throw notFound('Order');
    const routing = await this.routing();
    const built = buildProblem(hub, rows, startsAt, endsAt, routing, 'PLAN');
    const prepared = await this.prepare(built, specs, { cityId: hub.cityId, date: dto.date, startsAt });
    // A shift already under way is planned from now, not from its start (bug 249); a route carries at most
    // MAX_ROUTE_ORDERS orders, so a plan never makes a route its own apply would refuse (bug 246).
    const window: [number, number] = [secondsIn(startsAt, now), built.shiftS];
    const specOf = new Map<string, VehicleSpec>();
    const vehicles: PlanVehicle[] = dto.fleet.flatMap((f, k) =>
      Array.from({ length: f.count }, (_v, n) => {
        const spec = specs[k];
        specOf.set(`${k}:${n}`, spec);
        return {
          key: `${k}:${n}`, payloadKg: spec.payloadKg, maxParcels: spec.maxParcels, volumeL: spec.volumeL, window, maxOrders: MAX_ROUTE_ORDERS,
          profile: spec.profile, entry: prepared.entries[k] || undefined,
        };
      }),
    );
    const problem: PlanProblem = { ...prepared.problem, vehicles };
    const answer = await this.planner.plan(problem);
    const byId = new Map(rows.map((o) => [o.id, o]));
    const at = (s: number) => new Date(startsAt.getTime() + s * 1000);
    // Employed drivers with a shift here covering the whole of it (PRD FLT-2): the planner sees when the plan needs more.
    const onShift = await this.fleet.onShift(hub.id, { startsAt, endsAt });
    const shiftNote = onShift > 0 && answer.routes.length > onShift
      ? `The plan makes ${answer.routes.length} routes, and ${onShift} employed driver${onShift === 1 ? ' has a shift' : 's have shifts'} here covering the whole of it: add shifts, or give the rest to gig drivers or a carrier`
      : null;
    return {
      solver: answer.solver, note: answer.note, travel: prepared.travel, travelNote: prepared.travelNote, entryRules: prepared.rulesInForce, entryNote: prepared.entryNote, onShift, shiftNote,
      startsAt, endsAt, tiles: routing.tiles, hub: { id: hub.id, name: hub.name, lat: hub.lat, lng: hub.lng },
      routes: answer.routes.map((r) => {
        const vehicle = vehicles.find((v) => v.key === r.vehicle)!;
        const spec = specOf.get(r.vehicle)!;
        const tl = timeline(r.stops, vehicle, problem);
        return {
          vehicleType: spec.vehicleType, payloadKg: spec.payloadKg, maxParcels: spec.maxParcels, volumeL: spec.volumeL, gvwKg: spec.gvwKg,
          distanceKm: km(r.distanceM), minutes: Math.ceil(r.durationS / 60), peakKg: tl.peakKg, peakVolumeL: tl.peakVolumeL,
          endsAt: at(vehicle.window[0] + r.durationS),
          stops: r.stops.map((s) => {
            const o = byId.get(s.orderId)!;
            const atHub = s.kind === 'PICKUP' && loadsAtHub(o, hub.id);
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
   * in the order given and their planned times, timed for the vehicle it was planned for. Every order is claimed as when
   * added by hand, so one taken meanwhile stops the whole plan, naming it.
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
    // A route given no vehicle (an older page) is timed as one with no vehicle yet.
    const specs = await Promise.all(dto.routes.map(async (r) => (r.vehicleType || r.payloadKg ? (await this.specsOf([r]))[0] : NO_VEHICLE)));
    const ctx = { cityId: hub.cityId, date: dto.date, startsAt };
    // Road times are asked before any row is locked; the transaction reads them back from the cache.
    const before = await this.prisma.order.findMany({ where: { id: { in: orderIds } }, ...PLAN_ORDER });
    await this.prepare(buildProblem(hub, before, startsAt, endsAt, routing, 'ROUTE'), specs, ctx);
    const ids = await this.prisma.$transaction(async (tx) => {
      // Lock the orders in one fixed order, as adding orders by hand does (bug 234).
      for (const orderId of [...orderIds].sort()) await lockOrder(tx, orderId);
      const rows = await tx.order.findMany({ where: { id: { in: orderIds } }, ...PLAN_ORDER });
      if (rows.length !== orderIds.length) throw notFound('Order');
      const built = buildProblem(hub, rows, startsAt, endsAt, routing, 'ROUTE');
      const noMap = built.skipped.find((s) => s.reason === 'NO_LOCATION');
      if (noMap) throw new DomainError('NO_LOCATION', `${noMap.order.orderNo}: ${noMap.message}`, 422);
      const prepared = await this.prepare(built, specs, ctx, { cachedOnly: true });
      const window: [number, number] = [Math.min(secondsIn(startsAt, now), built.shiftS), built.shiftS];
      const created: string[] = [];
      for (const [k, r] of dto.routes.entries()) {
        const route = await this.routes.newRoute(tx, { hubId: hub.id, date: dto.date, startsAt, endsAt, note: dto.note }, user);
        for (const orderId of new Set(r.stops.map((s) => s.orderId))) await this.routes.claimOrder(tx, route, orderId);
        const vehicle: PlanVehicle = { key: 'route', payloadKg: Infinity, maxParcels: null, window, profile: specs[k].profile, entry: prepared.entries[k] || undefined };
        await this.writeStops(tx, route.id, r.stops, prepared.problem, vehicle, startsAt, null);
        created.push(route.id);
      }
      return created;
    }, { timeout: APPLY_TIMEOUT_MS });
    return { items: await Promise.all(ids.map((id) => this.routes.get(id, user))) };
  }

  /**
   * Creates or renumbers a route's stops in the given order, with planned times driven by `vehicle`. Its first `skip`
   * stops (reached by the driver) keep their planned times (bug 252); the rest are timed from where the vehicle is.
   * Returns each stop's new place and time (none for one reached).
   */
  private async writeStops(tx: Tx, routeId: string, seq: readonly SeqStop[], problem: Omit<PlanProblem, 'vehicles'>, vehicle: PlanVehicle, startsAt: Date, existing: Map<string, string> | null) {
    const reached = vehicle.skip ?? 0;
    const tl = timeline(seq, vehicle, problem);
    const written = new Map<string, { seq: number; plannedAt: Date | undefined }>();
    for (const [i, s] of seq.entries()) {
      const plannedAt = i < reached ? undefined : new Date(startsAt.getTime() + tl.arrivals[i] * 1000);
      written.set(`${s.orderId}:${s.kind}`, { seq: i + 1, plannedAt });
      const id = existing?.get(`${s.orderId}:${s.kind}`);
      if (!id) {
        await tx.routeStop.create({ data: { routeId, orderId: s.orderId, kind: s.kind, seq: i + 1, plannedAt } });
        continue;
      }
      const moved = await tx.routeStop.updateMany({ where: { id, routeId }, data: { seq: i + 1, ...(plannedAt ? { plannedAt } : {}) } });
      if (moved.count !== 1) throw new DomainError('STALE_ROUTE', 'The route changed meanwhile. Refresh and try again.', 409);
    }
    return written;
  }

  /**
   * Tells each platform whose order's arrival a re-plan of an assigned route moved by the `webhooks.etaChangeMinutes` setting or more (task L40),
   * at the order's drop stop: the stop its trip events report (`route.plannedArrivalAt`), so both speak of the same
   * time; for a reverse pickup that is the arrival back at the hub. Written in the re-plan's transaction.
   */
  private async tellEtaChanges(
    tx: Tx, route: { routeNo: string; date: string }, stops: readonly { id: string; orderId: string; kind: StopKind; plannedAt: Date | null; toldPlannedAt: Date | null }[],
    written: Map<string, { seq: number; plannedAt: Date | undefined }>,
    etaChangeMinutes: number,
  ) {
    const settled: { id: string; at: string }[] = [];
    for (const s of stops) {
      if (s.kind !== 'DROP') continue;
      const now = written.get(`${s.orderId}:${s.kind}`);
      if (!now?.plannedAt) continue;
      // Compared with what the platform last heard (the assignment's or a trip event's time, or the last change told),
      // so re-plans that each move it a little still tell once they add up; an order added on the road, which heard no
      // time yet, is told its first one (review of L40).
      const known = s.toldPlannedAt ?? s.plannedAt;
      if (known && !etaChanged(known, now.plannedAt, etaChangeMinutes)) {
        if (!s.toldPlannedAt) settled.push({ id: s.id, at: known.toISOString() });
        continue;
      }
      await tx.routeStop.update({ where: { id: s.id }, data: { toldPlannedAt: now.plannedAt } });
      await recordOrderEvent(tx, s.orderId, 'order.eta_changed', {
        route: { routeNo: route.routeNo, date: route.date, stopSeq: now.seq, plannedArrivalAt: now.plannedAt.toISOString(), previousPlannedArrivalAt: known?.toISOString() ?? null },
      });
    }
    // The time known before this re-plan is kept as the baseline, in one statement (review of L40): not the stop's
    // `plannedAt`, which `writeStops` has already moved. Stored as UTC, as Prisma stores dates.
    if (settled.length) {
      await tx.$executeRaw`UPDATE "RouteStop" AS r SET "toldPlannedAt" = (v.at::timestamptz AT TIME ZONE 'UTC')
        FROM unnest(${settled.map((x) => x.id)}::text[], ${settled.map((x) => x.at)}::text[]) AS v(id, at)
        WHERE r.id = v.id AND r."toldPlannedAt" IS NULL`;
    }
  }

  /** Where a route's driver is now: the freshest position its trips sent in the last minutes, or null. */
  private async livePosition(routeId: string, now: Date): Promise<LatLng | null> {
    const since = new Date(now.getTime() - (await this.routing()).staleSignalMs);
    const trip = await this.prisma.trip.findFirst({
      where: { routeId, status: { not: 'CANCELLED' }, lastLocationAt: { gte: since, lte: now }, lastLat: { not: null }, lastLng: { not: null } },
      orderBy: { lastLocationAt: 'desc' }, select: { lastLat: true, lastLng: true },
    });
    return trip ? { lat: trip.lastLat!, lng: trip.lastLng! } : null;
  }

  /**
   * Orders one route's stops again (PRD RTS-5): stops the driver has reached stay first (their load still on board),
   * locked stops keep their place among them, and the rest go where they are cheapest within their windows, the
   * vehicle's load and the city's entry rules. A route on the road is re-timed from the driver's live position now,
   * as fleets re-plan mid-day; without a fresh position, from the last stop reached.
   */
  async replan(id: string, user: AuthUser, now = new Date()) {
    const first = await this.prisma.route.findUnique({ where: { id }, select: { hubId: true, status: true, startsAt: true, endsAt: true, date: true, vehicleId: true } });
    if (!first) throw notFound('Route');
    // A route already planned may re-plan at a hub closed since; only its map point is needed.
    const hub = await this.plannableHub(first.hubId, { open: false });
    const routing = await this.routing();
    const live = first.status === 'ASSIGNED' && now >= first.startsAt ? await this.livePosition(id, now) : null;
    const ctx = { cityId: hub.cityId, date: first.date, startsAt: first.startsAt };
    // Road times are asked before the route is locked; the transaction reads them back from the cache.
    const warm = await this.prisma.order.findMany({ where: { routeId: id }, ...PLAN_ORDER });
    if (warm.length) {
      const built = buildProblem(hub, warm, first.startsAt, first.endsAt, routing, 'ROUTE');
      if (live) addPoint(built, live);
      await this.prepare(built, [await this.routeSpec(this.prisma, first.vehicleId)], ctx);
    }
    await this.prisma.$transaction(async (tx) => {
      const route = await this.routes.lockedRoute(tx, id);
      if (route.status === 'CANCELLED') throw new DomainError('ROUTE_CANCELLED', 'The route is cancelled', 409);
      const stops = await tx.routeStop.findMany({ where: { routeId: id }, orderBy: { seq: 'asc' } });
      if (stops.length === 0) throw new DomainError('ROUTE_EMPTY', 'Add orders to the route first', 409);
      const trips = await tx.trip.findMany({ where: { routeId: id, status: { not: 'CANCELLED' } }, select: { orderId: true, status: true, returnToSender: true } });
      const tripOf = new Map(trips.map((t) => [t.orderId, t]));
      const status = (s: (typeof stops)[number]) => stopStatus(s.kind, tripOf.get(s.orderId) ?? null);
      if (routeStatus(route.status, stops.map((s) => ({ kind: s.kind, status: status(s) }))) === 'COMPLETED') throw new DomainError('ROUTE_COMPLETED', 'The route is finished', 409);
      const rows = await tx.order.findMany({ where: { id: { in: [...new Set(stops.map((s) => s.orderId))] } }, ...PLAN_ORDER });
      const built = buildProblem(hub, rows, route.startsAt, route.endsAt, routing, 'ROUTE');
      const noMap = built.skipped.find((s) => s.reason === 'NO_LOCATION');
      if (noMap) throw new DomainError('NO_LOCATION', `${noMap.order.orderNo}: ${noMap.message}`, 422);
      const spec = await this.routeSpec(tx, route.vehicleId);
      const liveAt = live && route.status === 'ASSIGNED' ? addPoint(built, live) : null;
      const prepared = await this.prepare(built, [spec], ctx, { cachedOnly: true });
      const marked = stops.map((s) => ({ orderId: s.orderId, kind: s.kind, locked: s.locked, reached: !(status(s) === 'PLANNED' || status(s) === 'PENDING') }));
      const reachedStops = marked.filter((s) => s.reached);
      const fromS = Math.min(secondsIn(route.startsAt, now), built.shiftS);
      const lastReached = reachedStops.length ? pointOf(built, reachedStops[reachedStops.length - 1]) : 0;
      const vehicle: PlanVehicle = {
        key: 'route', payloadKg: spec.payloadKg, maxParcels: spec.maxParcels, volumeL: spec.volumeL, window: [fromS, built.shiftS],
        profile: spec.profile, entry: prepared.entries[0] || undefined, start: liveAt ?? lastReached, skip: reachedStops.length,
      };
      const problem: PlanProblem = { ...prepared.problem, vehicles: [vehicle] };
      const seq = replanRoute(marked, vehicle, problem);
      const written = await this.writeStops(tx, id, seq, prepared.problem, vehicle, route.startsAt, new Map(stops.map((s) => [`${s.orderId}:${s.kind}`, s.id])));
      if (route.vehicleId) await this.routes.checkLoad(tx, id, spec);
      // Only a route given to a driver has arrivals a receiver waits on; a planned route changes freely.
      if (route.status === 'ASSIGNED') {
        await this.tellEtaChanges(tx, route, stops, written, routing.etaChangeMinutes);
        // Its receivers' windows are worked out again by the next receiver tick (task L41); a window being told at this
        // moment is then claimed against a stale mark and worked out again (review of L41).
        await tx.trip.updateMany({ where: { routeId: id, status: { in: ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT'] } }, data: { windowRecheckAt: new Date() } });
      }
    }, { timeout: APPLY_TIMEOUT_MS });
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
   * Moves an order from one route to another of the same hub (PRD RTS-5), planned or assigned: off the first as taking
   * it off does (on an assigned route its trip, not yet started, is cancelled, with the reason), onto the second as
   * adding it does (on an assigned route it is given to the driver at once, within the vehicle's load), in one
   * transaction, so it is never on neither. Both routes are locked in one fixed order, then the order (bug 248).
   */
  async moveOrder(id: string, dto: MoveOrderDto, user: AuthUser) {
    if (dto.toRouteId === id) throw new DomainError('BAD_REQUEST', 'The order is already on this route', 400);
    const tripIds = await this.prisma.$transaction(async (tx) => {
      const [a, b] = [id, dto.toRouteId].sort();
      const locked = new Map([[a, await this.routes.lockedRoute(tx, a)], [b, await this.routes.lockedRoute(tx, b)]]);
      const from = locked.get(id)!;
      const to = locked.get(dto.toRouteId)!;
      for (const r of [from, to]) if (r.status === 'CANCELLED') throw new DomainError('ROUTE_CANCELLED', `${r.routeNo} is cancelled`, 409);
      if (from.hubId !== to.hubId) throw new DomainError('WRONG_HUB', `${to.routeNo} is at another hub`, 409);
      await this.routes.removeOrderIn(tx, from, dto.orderId, dto.note, user);
      return this.routes.addOrdersIn(tx, to, [dto.orderId], dto.hirePricePaise, user);
    }, { timeout: APPLY_TIMEOUT_MS });
    await this.routes.notifyAdded(dto.toRouteId, tripIds);
    return { from: await this.routes.get(id, user), to: await this.routes.get(dto.toRouteId, user) };
  }

  /**
   * The route board (PRD RTS-7): a day's routes by hub with planned against actual, late and failed stops, each
   * driver's progress, and for a route on the road when each stop ahead is expected, from the driver's live position
   * (or the last stop made) now, so a route running behind shows before its stops are missed. Staff only.
   */
  async board(q: BoardQuery, now = new Date()) {
    const routing = await this.routing();
    const since = now.getTime() - routing.staleSignalMs;
    const routes = await this.prisma.route.findMany({
      where: { date: q.date, status: { not: 'CANCELLED' }, ...(q.hubId ? { hubId: q.hubId } : {}) },
      include: BOARD_INCLUDE,
      orderBy: [{ startsAt: 'asc' }, { routeNo: 'asc' }],
      take: 200,
    });
    const items = routes.map((r) => boardRow(r, now, since, routing));
    const sum = (f: (i: (typeof items)[number]) => number) => items.reduce((n, i) => n + f(i), 0);
    return {
      date: q.date, today: localDate(now) === q.date, graceMinutes: routing.lateGraceMinutes, items,
      totals: { routes: items.length, drops: sum((i) => i.drops), delivered: sum((i) => i.delivered), failed: sum((i) => i.failed), late: sum((i) => i.late) },
      transfers: await this.transfers(q),
    };
  }

  /**
   * Hub-to-hub transfers of the day (PRD HUB-5), shown on both hubs' boards: sent from the hub (they run as its routes'
   * stops or as single trips) and coming in to it. Without a hub, every transfer of the day.
   */
  private async transfers(q: BoardQuery) {
    const rows = await this.prisma.order.findMany({
      where: {
        transferToHubId: q.hubId ? undefined : { not: null },
        ...(q.hubId ? { OR: [{ hubId: q.hubId, transferToHubId: { not: null } }, { transferToHubId: q.hubId }] } : {}),
        status: { not: 'CANCELLED' },
        reportingAt: { gte: localInstant(q.date, 0), lt: localInstant(q.date, 24 * 60) },
      },
      select: {
        id: true, orderNo: true, status: true, reportingAt: true, expectedDeliveryAt: true, weightKg: true, packages: true, hubId: true,
        hub: { select: { id: true, code: true, name: true } }, transferToHub: { select: { id: true, code: true, name: true } },
        trips: {
          where: { status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'desc' }, take: 1,
          select: {
            id: true, tripNo: true, status: true, returnToSender: true, route: { select: { routeNo: true } },
            events: { where: { type: 'STATE_CHANGE' }, orderBy: { createdAt: 'asc' }, select: { toStatus: true, createdAt: true } },
          },
        },
      },
      orderBy: [{ reportingAt: 'asc' }, { orderNo: 'asc' }],
      take: 200,
    });
    return rows.map((o) => {
      const trip = o.trips[0] ?? null;
      return {
        orderId: o.id, orderNo: o.orderNo, status: o.status, reportingAt: o.reportingAt, expectedDeliveryAt: o.expectedDeliveryAt, weightKg: o.weightKg, packages: o.packages,
        direction: !q.hubId ? null : o.hubId === q.hubId ? ('OUT' as const) : ('IN' as const),
        from: o.hub, to: o.transferToHub,
        trip: trip
          ? { id: trip.id, tripNo: trip.tripNo, status: trip.status, routeNo: trip.route?.routeNo ?? null, stop: stopStatus('DROP', trip), deliveredAt: stopDoneAt('DROP', trip.events) }
          : null,
      };
    });
  }

  /** One route as the board shows it, with each stop ahead's expected arrival (for the receiver's "you are next", L36). */
  async progress(routeId: string, now = new Date()) {
    const r = await this.prisma.route.findUnique({ where: { id: routeId }, include: BOARD_INCLUDE });
    if (!r || r.status === 'CANCELLED') return null;
    const routing = await this.routing();
    return boardRow(r, now, now.getTime() - routing.staleSignalMs, routing);
  }
}

/** What the board reads of a route. */
const BOARD_INCLUDE = {
  hub: { select: { id: true, code: true, name: true, lat: true, lng: true } },
  vehicle: { select: { id: true, regNo: true } },
  driver: { select: { id: true, name: true, phone: true } },
  stops: {
    orderBy: { seq: 'asc' },
    select: { id: true, kind: true, orderId: true, plannedAt: true, order: { select: { orderNo: true, dropName: true, hubId: true, toHub: true, pickupLat: true, pickupLng: true, dropLat: true, dropLng: true } } },
  },
  trips: {
    where: { status: { not: 'CANCELLED' } },
    select: {
      orderId: true, status: true, returnToSender: true, lastLocationAt: true, lastLat: true, lastLng: true,
      events: { where: { type: 'STATE_CHANGE' }, orderBy: { createdAt: 'asc' }, select: { toStatus: true, createdAt: true } },
    },
  },
} satisfies Prisma.RouteInclude;

interface BoardRoute {
  id: string; routeNo: string; hubId: string; status: RouteStatus; startsAt: Date; endsAt: Date;
  hub: { id: string; code: string; name: string; lat: number; lng: number };
  vehicle: { id: string; regNo: string } | null;
  driver: { id: string; name: string; phone: string | null } | null;
  stops: { id: string; kind: StopKind; orderId: string; plannedAt: Date | null; order: { orderNo: string; hubId: string | null; toHub: boolean; pickupLat: number | null; pickupLng: number | null; dropLat: number | null; dropLng: number | null } }[];
  trips: (StopTrip & { orderId: string; lastLocationAt: Date | null; lastLat: number | null; lastLng: number | null; events: { toStatus: TripStatus | null; createdAt: Date }[] })[];
}

/** One route on the board: its stops against plan, and for a route on the road, each stop ahead's expected arrival. */
function boardRow(r: BoardRoute, now: Date, since: number, routing: { lateGraceMinutes: number; speedKmph: number; roadFactorBp: number; serviceMinutes: number }) {
  const grace = routing.lateGraceMinutes;
  const tripOf = new Map(r.trips.map((t) => [t.orderId, t]));
  const pointAt = (s: BoardRoute['stops'][number]): LatLng | null => {
    const o = s.order;
    // A hub's own order is loaded at the hub; a reverse pickup is collected at its address and brought to the hub.
    if (s.kind === 'PICKUP' && loadsAtHub(o, r.hubId)) return { lat: r.hub.lat, lng: r.hub.lng };
    const [lat, lng] = s.kind === 'PICKUP' ? [o.pickupLat, o.pickupLng] : [o.dropLat, o.dropLng];
    return lat != null && lng != null ? { lat, lng } : null;
  };
  const stops = r.stops.map((s) => {
    const trip = tripOf.get(s.orderId) ?? null;
    const status = stopStatus(s.kind, trip);
    const doneAt = trip ? stopDoneAt(s.kind, trip.events) : null;
    const finished = status === 'DONE' || status === 'FAILED' || status === 'CANCELLED';
    // A stop not yet driven to is late only once the route is out; a planned route's stops are not "late".
    const late = r.status === 'ASSIGNED' && status !== 'CANCELLED' ? minutesLate(s.plannedAt, finished ? doneAt : null, now, grace) : 0;
    return { id: s.id, kind: s.kind, orderId: s.orderId, orderNo: s.order.orderNo, toHub: s.order.toHub, status, plannedAt: s.plannedAt, doneAt: finished ? doneAt : null, minutesLate: late, etaAt: null as Date | null, expectedLateMinutes: 0 };
  });
  // Expected arrivals for a route on the road: from the driver's fresh position, else the last stop made, else the hub.
  const ahead = stops.map((_s, i) => i).filter((i) => stops[i].status === 'PLANNED' || stops[i].status === 'PENDING' || stops[i].status === 'ARRIVED');
  let etaFrom: 'LIVE' | 'LAST_STOP' | 'HUB' | null = null;
  if (r.status === 'ASSIGNED' && ahead.length && now >= r.startsAt) {
    const fresh = r.trips
      .filter((t) => t.lastLocationAt && t.lastLocationAt.getTime() >= since && t.lastLat != null && t.lastLng != null)
      .sort((x, y) => y.lastLocationAt!.getTime() - x.lastLocationAt!.getTime())[0];
    const lastDone = stops.map((_s, i) => i).filter((i) => stops[i].status === 'DONE' || stops[i].status === 'FAILED').pop();
    const lastPoint = lastDone != null ? pointAt(r.stops[lastDone]) : null;
    const start = fresh ? { lat: fresh.lastLat!, lng: fresh.lastLng! } : (lastPoint ?? { lat: r.hub.lat, lng: r.hub.lng });
    etaFrom = fresh ? 'LIVE' : lastPoint ? 'LAST_STOP' : 'HUB';
    const points = ahead.map((i) => pointAt(r.stops[i]));
    // A stop with no map point ends the chain: what follows it cannot be timed.
    const gap = points.findIndex((p) => p == null);
    const timed = points.slice(0, gap < 0 ? points.length : gap) as LatLng[];
    const etas = etasFrom(start, timed, now.getTime(), routing.speedKmph, routing.roadFactorBp, routing.serviceMinutes * 60);
    for (const [n, ms] of etas.entries()) {
      const s = stops[ahead[n]];
      s.etaAt = new Date(ms);
      s.expectedLateMinutes = minutesLate(s.plannedAt, s.etaAt, s.etaAt, grace);
    }
  }
  const drops = stops.filter((s) => s.kind === 'DROP');
  const next = stops.find((s) => s.status === 'PENDING' || s.status === 'ARRIVED' || s.status === 'PLANNED') ?? null;
  const lastSeen = r.trips.map((t) => t.lastLocationAt).filter((d): d is Date => d != null).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const open = stops.filter((s) => s.status !== 'DONE' && s.status !== 'FAILED');
  return {
    id: r.id, routeNo: r.routeNo, hub: { id: r.hub.id, code: r.hub.code, name: r.hub.name }, status: routeStatus(r.status, stops), startsAt: r.startsAt, endsAt: r.endsAt,
    vehicle: r.vehicle, driver: r.driver,
    stops: stops.length, drops: drops.length, delivered: drops.filter((s) => s.status === 'DONE').length, failed: drops.filter((s) => s.status === 'FAILED').length,
    late: stops.filter((s) => s.minutesLate > 0).length,
    behindMinutes: Math.max(0, ...open.map((s) => Math.max(s.minutesLate, s.expectedLateMinutes))),
    expectedLate: open.filter((s) => s.expectedLateMinutes > 0).length, etaFrom,
    next: next ? { kind: next.kind, orderNo: next.orderNo, plannedAt: next.plannedAt, etaAt: next.etaAt } : null,
    lastSeenAt: lastSeen, detail: stops,
  };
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
