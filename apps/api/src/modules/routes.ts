import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Prisma, Role, RouteStatus } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AnyUser, AuthUser, CurrentUser, Roles, isStaff } from '../common/auth';
import { MAX_PAISE } from '../common/dto';
import { DomainError, notFound } from '../common/errors';
import { lockOrder } from '../common/order-lock';
import { markCut } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { financialYear, seriesNumber } from '../domain/eway';
import { localMinuteOfDay } from '../domain/fares';
import { splitPaise, sumPaise } from '../domain/money';
import { EntryRuleRef, breachAt } from '../domain/entry';
import { parcelProgress } from '../domain/parcels';
import { MAX_ROUTE_DAYS_AHEAD, MAX_ROUTE_ORDERS, StopKind, bodyVolumeL, loadsAtHub, peakLoad, peakLoadKg, routeStatus, shiftOf, stopOrderProblem, stopStatus } from '../domain/routes';
import { EntryRulesService } from './entry-rules';
import { localDate, localInstant, timeOf } from '../domain/slots';
import { CURRENT_SLOT, bookedSlotView } from './slots';
import { SourcingService, busyIn } from './sourcing';
import { TripsService } from './trips';
import { lockRoute } from './route-hire';
import { SettingsService } from './settings';

/** Routes listed at once. */
const ROUTE_LIST_LIMIT = 200;

type Tx = Prisma.TransactionClient;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
/** Serialises changes to one route (stops added, moved, removed; assigned; cancelled). */
/** Assigning creates a trip per order in one transaction. */
const ASSIGN_TIMEOUT_MS = 60_000;

// ---------- DTOs ----------

class CreateRouteDto {
  @IsUUID() hubId: string;
  @Matches(DATE, { message: 'date is a local date as YYYY-MM-DD' }) date: string;
  @Matches(TIME, { message: 'from is a time as HH:MM' }) from: string;
  @Matches(TIME, { message: 'to is a time as HH:MM (24:00 for midnight)' }) to: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

class RouteQuery {
  @IsOptional() @IsUUID() hubId?: string;
  @IsOptional() @Matches(DATE, { message: 'date is a local date as YYYY-MM-DD' }) date?: string;
  @IsOptional() @IsIn(Object.values(RouteStatus)) status?: RouteStatus;
}

class AddOrdersDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_ROUTE_ORDERS) @ArrayUnique() @IsUUID('all', { each: true }) orderIds: string[];
  /**
   * On a route already assigned: the hire for these orders, split over them and added to a fixed route hire. Empty
   * pays each by the driver earning rule.
   */
  @IsOptional() @IsInt() @Min(1) @Max(MAX_PAISE) hirePricePaise?: number;
}

class RemoveOrderDto {
  @IsUUID() orderId: string;
  /** Needed once the route is assigned: taking the order off cancels its trip. */
  @IsOptional() @IsString() @MinLength(3) @MaxLength(300) note?: string;
}

class ReorderStopsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2 * MAX_ROUTE_ORDERS) @IsUUID('all', { each: true }) stopIds: string[];
}

class AssignRouteDto {
  @IsUUID() vehicleId: string;
  @IsUUID() driverId: string;
  /** The route's whole hire, split over its orders' trips; empty pays each by the driver earning rule (FARE-4). */
  @IsOptional() @IsInt() @Min(1) @Max(MAX_PAISE) hirePricePaise?: number;
  @IsOptional() @IsString() @MinLength(10) @MaxLength(500) overrideReason?: string;
}

class CancelRouteDto {
  @IsString() @MinLength(3) @MaxLength(300) note: string;
}

// ---------- reads ----------

const ORDER_OF_STOP = {
  select: {
    id: true, orderNo: true, status: true, hubId: true, toHub: true, receiverNote: true, packages: true, weightKg: true, volumeL: true, reportingAt: true, expectedDeliveryAt: true, consigneePhone: true,
    pickupName: true, pickupAddress: true, pickupCity: true, pickupPincode: true, pickupLat: true, pickupLng: true,
    dropName: true, dropAddress: true, dropCity: true, dropPincode: true, dropLat: true, dropLng: true,
    slotBookings: CURRENT_SLOT,
    parcels: { select: { loadedAt: true, droppedAt: true } },
  },
} satisfies Prisma.OrderDefaultArgs;

const ROUTE_INCLUDE = {
  hub: { select: { id: true, code: true, name: true, addressLine: true, lat: true, lng: true, pincode: true, cityId: true } },
  vehicle: { select: { id: true, regNo: true, vehicleType: true, payloadKg: true, gvwKg: true } },
  driver: { select: { id: true, name: true } },
  stops: { orderBy: { seq: 'asc' }, include: { order: ORDER_OF_STOP } },
  trips: { select: { id: true, tripNo: true, orderId: true, status: true, returnToSender: true, failReason: true } },
} satisfies Prisma.RouteInclude;

type LoadedRoute = Prisma.RouteGetPayload<{ include: typeof ROUTE_INCLUDE }>;
type StopOrder = LoadedRoute['stops'][number]['order'];

/** Where a stop is: its order's pickup or drop. */
function placeOf(kind: StopKind, o: StopOrder) {
  return kind === 'PICKUP'
    ? { name: o.pickupName, address: o.pickupAddress, city: o.pickupCity, pincode: o.pickupPincode, lat: o.pickupLat, lng: o.pickupLng }
    : { name: o.dropName, address: o.dropAddress, city: o.dropCity, pincode: o.dropPincode, lat: o.dropLat, lng: o.dropLng };
}

/** A stop's time window: a pickup from the order's reporting time; a drop in its delivery slot, or by its promise date. */
function windowOf(kind: StopKind, o: StopOrder): { from: Date | null; to: Date | null } {
  const slot = o.slotBookings[0];
  // A reverse pickup is collected in its slot and brought to the hub (L36).
  if (o.toHub) return kind === 'PICKUP' ? (slot ? { from: slot.startsAt, to: slot.endsAt } : { from: o.reportingAt, to: null }) : { from: null, to: null };
  if (kind === 'PICKUP') return { from: o.reportingAt, to: null };
  return slot ? { from: slot.startsAt, to: slot.endsAt } : { from: null, to: o.expectedDeliveryAt };
}

/**
 * The entry rule a stop's planned time breaks for the route's vehicle (PRD CTY-1: dispatch warns), or null. A stop
 * at the hub is where the hub is.
 */
/** A city's entry rules and the minutes a stop takes, for the routes' warnings. */
interface EntryCheck { rules: readonly EntryRuleRef[]; serviceMinutes: number }

function entryBan(r: LoadedRoute, s: LoadedRoute['stops'][number], check: EntryCheck) {
  if (!r.vehicle || !s.plannedAt || !check.rules.length) return null;
  // The same place and stop length as the planner: the hub with its PIN code, the whole stop (review of L30b).
  const atHub = s.kind === 'PICKUP' && loadsAtHub(s.order, r.hub.id);
  const p = atHub ? { lat: r.hub.lat, lng: r.hub.lng, pincode: r.hub.pincode } : { lat: placeOf(s.kind, s.order).lat, lng: placeOf(s.kind, s.order).lng, pincode: placeOf(s.kind, s.order).pincode };
  const rule = breachAt(check.rules, p, r.vehicle.gvwKg, localDate(s.plannedAt), localMinuteOfDay(s.plannedAt), check.serviceMinutes);
  return rule ? { ruleId: rule.id, name: rule.name, verify: rule.verify } : null;
}

/** A route as staff, its driver and its supplier see it. No prices; the receiver's number for staff only. */
function routeView(r: LoadedRoute, staff: boolean, check: EntryCheck = { rules: [], serviceMinutes: 0 }) {
  const tripOf = new Map(r.trips.filter((t) => t.status !== 'CANCELLED').map((t) => [t.orderId, t]));
  const stops = r.stops.map((s) => {
    const trip = tripOf.get(s.orderId) ?? null;
    const slot = s.order.slotBookings[0];
    const status = stopStatus(s.kind, trip);
    return {
      id: s.id, seq: s.seq, kind: s.kind, status, plannedAt: s.plannedAt, locked: s.locked,
      order: { id: s.order.id, orderNo: s.order.orderNo, status: s.order.status, parcels: s.order.packages, weightKg: s.order.weightKg, volumeL: s.order.volumeL, toHub: s.order.toHub, receiverNote: s.order.receiverNote, ...(staff ? { consigneePhone: s.order.consigneePhone } : {}) },
      trip: trip ? { id: trip.id, tripNo: trip.tripNo, status: trip.status, failReason: trip.failReason } : null,
      // Labelled parcels loaded and dropped (RTS-3); null for an order without labels.
      parcels: parcelProgress(s.order.parcels),
      place: placeOf(s.kind, s.order), window: windowOf(s.kind, s.order), slot: slot ? bookedSlotView(slot) : null,
      // For staff, and only for stops still to come: a stop already made cannot be moved out of a ban.
      ...(staff ? { entryBan: status === 'PLANNED' || status === 'PENDING' ? entryBan(r, s, check) : null } : {}),
    };
  });
  const endsNextDay = localDate(r.endsAt) !== r.date;
  return {
    id: r.id, routeNo: r.routeNo, date: r.date, from: timeOf(localMinuteOfDay(r.startsAt)), to: endsNextDay ? '24:00' : timeOf(localMinuteOfDay(r.endsAt)),
    startsAt: r.startsAt, endsAt: r.endsAt, status: routeStatus(r.status, stops), hub: r.hub, vehicle: r.vehicle, driver: r.driver,
    note: r.note, cancelNote: r.cancelNote, orders: new Set(r.stops.map((s) => s.orderId)).size,
    load: {
      totalKg: r.stops.reduce((kg, s) => (s.kind === 'DROP' ? kg + s.order.weightKg : kg), 0), peakKg: peakLoadKg(r.stops.map((s) => ({ kind: s.kind, orderId: s.orderId, weightKg: s.order.weightKg }))),
      peakVolumeL: peakLoad(r.stops, (s) => s.order.volumeL ?? 0),
    },
    ...(staff ? { hirePricePaise: r.hirePricePaise } : {}),
    stops,
  };
}

/** A route's shift as instants: a local day today or later, within the planning horizon, one day long. */
export function shiftWindow(date: string, from: string, to: string): { startsAt: Date; endsAt: Date } {
  const shift = shiftOf(from, to);
  if (!shift.ok) throw new DomainError('BAD_REQUEST', shift.message, 400);
  let startsAt: Date;
  try {
    startsAt = localInstant(date, shift.startMin);
  } catch {
    throw new DomainError('BAD_REQUEST', `${date} is not a date`, 400);
  }
  if (date < localDate(new Date())) throw new DomainError('BAD_REQUEST', 'A route is planned for today or a later day', 400);
  if (startsAt.getTime() - Date.now() > MAX_ROUTE_DAYS_AHEAD * 86_400_000) throw new DomainError('BAD_REQUEST', `A route is planned at most ${MAX_ROUTE_DAYS_AHEAD} days ahead`, 400);
  return { startsAt, endsAt: localInstant(date, shift.endMin) };
}

/** Prefixes an order's refusal with its number, so a refused route says which order stopped it. */
function forOrder(orderNo: string, err: unknown): unknown {
  if (!(err instanceof DomainError)) return err;
  const body = err.getResponse() as { code: string; message: string; details?: unknown };
  return new DomainError(body.code, `${orderNo}: ${body.message}`, err.getStatus(), body.details);
}

@Injectable()
export class RoutesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sourcing: SourcingService,
    private readonly trips: TripsService,
    private readonly entry: EntryRulesService,
    private readonly settings: SettingsService,
  ) {}

  /** Each city's entry rules with the minutes a stop takes, for staff's warnings on the routes. */
  private async checksOf(routes: readonly LoadedRoute[], staff: boolean): Promise<(cityId: string | null) => EntryCheck> {
    const cities = staff ? [...new Set(routes.filter((r) => r.vehicle).map((r) => r.hub.cityId).filter((c): c is string => !!c))] : [];
    if (!cities.length) return () => ({ rules: [], serviceMinutes: 0 });
    const serviceMinutes = (await this.settings.get()).routing.serviceMinutes;
    const rules = new Map(await Promise.all(cities.map(async (c) => [c, await this.entry.forCity(c)] as const)));
    return (cityId) => ({ rules: (cityId ? rules.get(cityId) : undefined) ?? [], serviceMinutes });
  }

  /** Drivers see the routes they drive, suppliers their vehicles' routes, staff all. */
  private scope(user: AuthUser): Prisma.RouteWhereInput {
    if (isStaff(user)) return {};
    if (!user.partyId) return { id: '-' };
    return user.role === Role.DRIVER ? { driverId: user.partyId } : { OR: [{ supplierId: user.partyId }, { driverId: user.partyId }] };
  }

  async create(dto: CreateRouteDto, user: AuthUser) {
    const { startsAt, endsAt } = shiftWindow(dto.date, dto.from, dto.to);
    const hub = await this.prisma.hub.findUnique({ where: { id: dto.hubId } });
    if (!hub) throw notFound('Hub');
    if (!hub.active) throw new DomainError('HUB_CLOSED', `${hub.name} is closed`, 409);
    const route = await this.prisma.$transaction((tx) => this.newRoute(tx, { hubId: hub.id, date: dto.date, startsAt, endsAt, note: dto.note }, user));
    return this.get(route.id, user);
  }

  /** A new planned route, numbered in the transaction. */
  async newRoute(tx: Tx, r: { hubId: string; date: string; startsAt: Date; endsAt: Date; note?: string }, user: AuthUser) {
    const fy = financialYear(new Date());
    const routeNo = seriesNumber('RUT', fy, await this.prisma.nextCounter(tx, `RUT/${fy}`));
    return tx.route.create({ data: { routeNo, hubId: r.hubId, date: r.date, startsAt: r.startsAt, endsAt: r.endsAt, note: r.note?.trim() || null, createdById: user.id } });
  }

  async list(q: RouteQuery, user: AuthUser) {
    const found = await this.prisma.route.findMany({
      where: { ...this.scope(user), ...(q.hubId ? { hubId: q.hubId } : {}), ...(q.date ? { date: q.date } : {}), ...(q.status ? { status: q.status } : {}) },
      include: ROUTE_INCLUDE,
      orderBy: [{ startsAt: 'desc' }, { routeNo: 'desc' }],
      take: ROUTE_LIST_LIMIT + 1,
    });
    const routes = found.slice(0, ROUTE_LIST_LIMIT);
    const staff = isStaff(user);
    const checkOf = await this.checksOf(routes, staff);
    const answer = { items: routes.map((r) => routeView(r, staff, checkOf(r.hub.cityId))) };
    // More routes than the limit: the answer says it was cut (X-List-Cut).
    return found.length > ROUTE_LIST_LIMIT ? markCut(answer, ROUTE_LIST_LIMIT) : answer;
  }

  async get(id: string, user: AuthUser) {
    const route = await this.prisma.route.findFirst({ where: { id, ...this.scope(user) }, include: ROUTE_INCLUDE });
    if (!route) throw notFound('Route');
    const staff = isStaff(user);
    return routeView(route, staff, (await this.checksOf([route], staff))(route.hub.cityId));
  }

  /**
   * Orders a planned route could take: open, paid for, on no route, nobody finding them a vehicle, and from the route's
   * hub or from no hub. Earliest due first.
   */
  async candidates(id: string) {
    const route = await this.prisma.route.findUnique({ where: { id }, select: { hubId: true } });
    if (!route) throw notFound('Route');
    const orders = await this.prisma.order.findMany({
      where: {
        status: 'OPEN', routeId: null, paymentStatus: { not: 'AWAITING' }, OR: [{ hubId: route.hubId }, { hubId: null }],
        // A search that ended does not hold the order; a running one does.
        NOT: { dispatch: { is: { status: { in: ['SEARCHING', 'OFFERED'] } } } }, offers: { none: { status: { in: ['SENT', 'ACCEPTED'] } } },
      },
      select: {
        id: true, orderNo: true, hubId: true, toHub: true, vehicleType: true, reportingAt: true, packages: true, weightKg: true, dropName: true, dropCity: true, dropPincode: true,
        customer: { select: { id: true, name: true } }, slotBookings: CURRENT_SLOT,
      },
      orderBy: { reportingAt: 'asc' },
      take: 200,
    });
    return { items: orders.map(({ slotBookings, ...o }) => ({ ...o, fromHub: loadsAtHub(o, route.hubId), slot: slotBookings[0] ? bookedSlotView(slotBookings[0]) : null })) };
  }

  /**
   * Vehicles that could take the route: active, free in its shift (busyIn), carrying its heaviest moment, smallest
   * first, each with its drivers free then. Compliance is checked when the route is assigned.
   */
  async vehicles(id: string) {
    const route = await this.prisma.route.findUnique({
      where: { id },
      include: { stops: { orderBy: { seq: 'asc' }, select: { kind: true, orderId: true, order: { select: { weightKg: true } } } } },
    });
    if (!route) throw notFound('Route');
    const peakKg = peakLoadKg(route.stops.map((s) => ({ kind: s.kind, orderId: s.orderId, weightKg: s.order.weightKg })));
    const free = busyIn(route.startsAt, route.endsAt, { id, startsAt: route.startsAt });
    const vehicles = await this.prisma.vehicle.findMany({
      where: { status: 'ACTIVE', payloadKg: { gte: peakKg }, owner: { status: 'ACTIVE' }, trips: { none: free } },
      select: { id: true, regNo: true, vehicleType: true, payloadKg: true, ownerId: true, owner: { select: { id: true, name: true } } },
      orderBy: [{ payloadKg: 'asc' }, { regNo: 'asc' }],
      take: 200,
    });
    const ownerIds = [...new Set(vehicles.map((v) => v.ownerId))];
    const hubOwner = (await this.prisma.hub.findUniqueOrThrow({ where: { id: route.hubId }, select: { ownerId: true } })).ownerId;
    const drivers = await this.prisma.party.findMany({
      where: {
        roles: { has: 'DRIVER' }, status: 'ACTIVE', OR: [{ id: { in: ownerIds } }, { parentId: { in: ownerIds } }], driverTrips: { none: free },
        // Another merchant's own drivers carry only that merchant's orders (PRD FLT-1).
        AND: [{ OR: [{ employerId: null }, { employerId: hubOwner }] }],
      },
      select: {
        id: true, name: true, parentId: true, employment: true,
        shifts: { where: { hubId: route.hubId, cancelledAt: null, startsAt: { lte: route.startsAt }, endsAt: { gte: route.endsAt } }, select: { id: true }, take: 1 },
      },
    });
    // Employed drivers on shift here first, then gig drivers; employed drivers off shift are listed but refused on assigning.
    const rank = (d: (typeof drivers)[number]) => (d.employment === 'EMPLOYED' ? (d.shifts.length ? 0 : 2) : 1);
    return {
      peakKg,
      items: vehicles.map(({ ownerId, ...v }) => ({
        vehicle: v,
        drivers: drivers
          .filter((d) => d.id === ownerId || d.parentId === ownerId)
          .sort((a, b) => rank(a) - rank(b))
          .map((d) => ({ id: d.id, name: d.name, employment: d.employment, onShift: d.employment === 'EMPLOYED' ? d.shifts.length > 0 : null })),
      })),
    };
  }

  /**
   * Adds open orders to a route: each a pickup then a drop at the end, in the order given (PRD RTS-1). On an assigned
   * route, even one on the road, each is given to its driver at once, within the vehicle's payload (PRD RTS-5).
   */
  async addOrders(id: string, dto: AddOrdersDto, user: AuthUser) {
    const tripIds = await this.prisma.$transaction(async (tx) => this.addOrdersIn(tx, await this.lockedRoute(tx, id), dto.orderIds, dto.hirePricePaise, user), { timeout: ASSIGN_TIMEOUT_MS });
    await this.notifyAdded(id, tripIds);
    return this.get(id, user);
  }

  /** Tells an assigned route's driver of the orders just given to them; nothing for a planned route. */
  async notifyAdded(id: string, tripIds: string[]) {
    if (tripIds.length) await this.notifyAssigned(id, tripIds);
  }

  /**
   * Adds orders to a route locked in this transaction; on an assigned route, gives each its trip with the route's crew
   * within the vehicle's load (PRD RTS-5). The trips made, for the driver's message.
   */
  async addOrdersIn(tx: Tx, route: Awaited<ReturnType<RoutesService['lockedRoute']>>, orderIds: string[], hirePricePaise: number | undefined, user: AuthUser): Promise<string[]> {
    const id = route.id;
    if (route.status === 'CANCELLED') throw new DomainError('ROUTE_CANCELLED', 'The route is cancelled', 409);
    const assigned = route.status === 'ASSIGNED';
    // A route on the road takes new orders until its shift ends (PRD RTS-5), each given to its driver at once.
    if (assigned && route.endsAt.getTime() <= Date.now()) throw new DomainError('SHIFT_OVER', `${route.routeNo}'s shift is over; plan the orders on another route`, 409);
    if (!assigned && hirePricePaise != null) throw new DomainError('BAD_REQUEST', 'The hire is set when the route is assigned', 400);
    if (hirePricePaise != null && hirePricePaise < orderIds.length) throw new DomainError('BAD_REQUEST', 'The hire must be at least one paisa per order', 400);
    const onRoute = new Set((await tx.routeStop.findMany({ where: { routeId: id }, select: { orderId: true } })).map((s) => s.orderId));
    if (onRoute.size + orderIds.length > MAX_ROUTE_ORDERS) throw new DomainError('ROUTE_FULL', `A route carries at most ${MAX_ROUTE_ORDERS} orders`, 409);
    // Lock the orders in one fixed order, so two planners adding the same orders cannot deadlock (bug 234).
    for (const orderId of [...orderIds].sort()) await lockOrder(tx, orderId);
    const added: [string, string][] = [];
    const fromHub = new Set<string>();
    for (const orderId of orderIds) {
      const claimed = await this.claimOrder(tx, route, orderId);
      added.push([orderId, claimed.orderNo]);
      if (claimed.fromHub) fromHub.add(orderId);
    }
    await this.placeStops(tx, id, orderIds, assigned ? new Set() : fromHub);
    if (!assigned) return [];
    await this.checkLoad(tx, id, await this.capacityOf(tx, route.vehicleId!));
    const shares = hirePricePaise != null ? splitPaise(hirePricePaise, added.length) : null;
    const trips = await this.assignOrders(tx, route, added, { vehicleId: route.vehicleId!, driverId: route.driverId! }, shares, user);
    // A fixed route hire grows by the added orders' hire, so taking an order off later shares the right total.
    if (route.hirePricePaise != null) await tx.route.update({ where: { id }, data: { hirePricePaise: { increment: sumPaise(trips.map((t) => t.hirePricePaise)) } } });
    return trips.map((t) => t.id);
  }

  /**
   * Puts new orders' stops on the route. Before it leaves, an order from the route's hub is loaded with the others at
   * the start (its pickup joins the pickups the route begins with) and dropped at the end, as a hub's van runs; any
   * other order, and every order added once the route is assigned, is picked up and dropped at the end.
   */
  async placeStops(tx: Tx, routeId: string, orderIds: string[], loadAtStart: Set<string>) {
    const current = await tx.routeStop.findMany({ where: { routeId }, orderBy: { seq: 'asc' }, select: { id: true, kind: true } });
    const leading = current.findIndex((s) => s.kind !== 'PICKUP');
    const cut = leading === -1 ? current.length : leading;
    type Placed = { id?: string; orderId?: string; kind?: StopKind };
    const order: Placed[] = [
      ...current.slice(0, cut),
      ...orderIds.filter((o) => loadAtStart.has(o)).map((orderId) => ({ orderId, kind: 'PICKUP' as const })),
      ...current.slice(cut),
      ...orderIds.flatMap((orderId): Placed[] => (loadAtStart.has(orderId) ? [{ orderId, kind: 'DROP' }] : [{ orderId, kind: 'PICKUP' }, { orderId, kind: 'DROP' }])),
    ];
    for (const [i, s] of order.entries()) {
      if (s.id) await tx.routeStop.updateMany({ where: { id: s.id, routeId }, data: { seq: i + 1 } });
      else await tx.routeStop.create({ data: { routeId, orderId: s.orderId!, kind: s.kind!, seq: i + 1 } });
    }
  }

  /** What a vehicle carries: its payload, its type's load space (litres, when the body size is known) and gross weight. */
  async capacityOf(tx: Tx, vehicleId: string): Promise<{ payloadKg: number; volumeL: number | null; gvwKg: number; vehicleType: string }> {
    const v = await tx.vehicle.findUniqueOrThrow({ where: { id: vehicleId }, select: { payloadKg: true, gvwKg: true, vehicleType: true } });
    const type = await tx.vehicleType.findUnique({ where: { code: v.vehicleType }, select: { bodyLengthMm: true, bodyWidthMm: true, bodyHeightMm: true } });
    return { payloadKg: v.payloadKg, volumeL: bodyVolumeL(type), gvwKg: v.gvwKg, vehicleType: v.vehicleType };
  }

  /** The most the route's vehicle would carry at once must be within its payload, and within its load space when known. */
  async checkLoad(tx: Tx, routeId: string, cap: { payloadKg: number; volumeL: number | null }) {
    const stops = await tx.routeStop.findMany({ where: { routeId }, orderBy: { seq: 'asc' }, select: { kind: true, orderId: true, order: { select: { weightKg: true, volumeL: true } } } });
    const peak = peakLoadKg(stops.map((s) => ({ kind: s.kind, orderId: s.orderId, weightKg: s.order.weightKg })));
    if (peak > cap.payloadKg) throw new DomainError('OVER_CAPACITY', `The route carries up to ${peak} kg at once; this vehicle takes ${cap.payloadKg} kg`, 422, { peakKg: peak, payloadKg: cap.payloadKg });
    const litres = peakLoad(stops, (s) => s.order.volumeL ?? 0);
    if (cap.volumeL != null && litres > cap.volumeL) throw new DomainError('OVER_VOLUME', `The route's goods take up to ${litres} litres at once; this vehicle holds ${cap.volumeL}`, 422, { peakVolumeL: litres, volumeL: cap.volumeL });
  }

  /** Gives each order a trip with the route's vehicle and driver; a refusal names the order. */
  private async assignOrders(
    tx: Tx, route: { id: string; hubId: string; startsAt: Date; endsAt: Date }, orders: [string, string][], crew: { vehicleId: string; driverId: string },
    shares: number[] | null, user: AuthUser, overrideReason?: string,
  ) {
    const trips: { id: string; hirePricePaise: number }[] = [];
    for (const [i, [orderId, orderNo]] of orders.entries()) {
      try {
        const { trip } = await this.sourcing.assign(
          orderId,
          { ...crew, hirePricePaise: shares?.[i], plannedEndAt: route.endsAt.toISOString(), overrideReason },
          user, tx, { earningRuleId: null }, { id: route.id, startsAt: route.startsAt, hubId: route.hubId },
        );
        trips.push(trip);
      } catch (err) {
        throw forOrder(orderNo, err);
      }
    }
    return trips;
  }

  /** Puts an order on the route: only an open, paid-for order that nothing else is finding a vehicle for. */
  async claimOrder(tx: Tx, route: { id: string; hubId: string }, orderId: string): Promise<{ orderNo: string; fromHub: boolean }> {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { dispatch: { select: { status: true } }, offers: { where: { status: { in: ['SENT', 'ACCEPTED'] } }, select: { id: true } } },
    });
    if (!order) throw notFound('Order');
    const refuse = (code: string, message: string) => new DomainError(code, `${order.orderNo}: ${message}`, 409);
    if (order.routeId === route.id) throw refuse('ALREADY_ON_ROUTE', 'already on this route');
    if (order.routeId) throw refuse('ORDER_ON_ROUTE', 'already on another route');
    // A delivery missed on this route and booked again goes on another route: this one keeps its failed stop (L36).
    if (await tx.routeStop.count({ where: { routeId: route.id, orderId } })) throw refuse('ORDER_FAILED_ON_ROUTE', 'its delivery was missed on this route; put it on another route');
    if (order.status !== 'OPEN') throw refuse('ORDER_NOT_OPEN', `the order is ${order.status}`);
    if (order.paymentStatus === 'AWAITING') throw refuse('AWAITING_PAYMENT', 'to be paid online first');
    if (order.hubId && order.hubId !== route.hubId) throw refuse('WRONG_HUB', 'it ships from another hub');
    if (order.dispatch && (order.dispatch.status === 'SEARCHING' || order.dispatch.status === 'OFFERED')) throw refuse('DISPATCH_RUNNING', 'a driver search is running for it; stop it first');
    if (order.offers.length) throw refuse('ORDER_OFFERED', 'it is offered to a supplier; withdraw the offer first');
    const claimed = await tx.order.updateMany({ where: { id: orderId, status: 'OPEN', routeId: null }, data: { routeId: route.id } });
    if (claimed.count !== 1) throw refuse('ORDER_NOT_OPEN', 'the order changed meanwhile');
    return { orderNo: order.orderNo, fromHub: loadsAtHub(order, route.hubId) };
  }

  /**
   * Takes an order off the route. On an assigned route its trip is cancelled (it must not have started), so the order
   * is open again and can go to a carrier or another route (PRD RTS-6).
   */
  async removeOrder(id: string, dto: RemoveOrderDto, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => this.removeOrderIn(tx, await this.lockedRoute(tx, id), dto.orderId, dto.note, user));
    return this.get(id, user);
  }

  /**
   * Takes an order off a route locked in this transaction (the order's lock taken after the route's). On an assigned
   * route its trip, not yet started, is cancelled, which opens the order again and shares a fixed hire out.
   */
  async removeOrderIn(tx: Tx, route: Awaited<ReturnType<RoutesService['lockedRoute']>>, orderId: string, note: string | undefined, user: AuthUser) {
    const id = route.id;
    if (route.status === 'CANCELLED') throw new DomainError('ROUTE_CANCELLED', 'The route is cancelled', 409);
    await lockOrder(tx, orderId);
    const stops = await tx.routeStop.count({ where: { routeId: id, orderId } });
    if (!stops) throw notFound('Order on this route');
    if (route.status === 'PLANNED') {
      await tx.routeStop.deleteMany({ where: { routeId: id, orderId } });
      await tx.order.updateMany({ where: { id: orderId, routeId: id }, data: { routeId: null } });
      return;
    }
    if (!note) throw new DomainError('NOTE_REQUIRED', 'Say why: taking the order off cancels its trip', 400);
    const trip = await tx.trip.findFirst({ where: { routeId: id, orderId, status: { not: 'CANCELLED' } } });
    if (!trip) throw notFound('Trip of the order');
    if (trip.status !== 'ASSIGNED') throw new DomainError('STOP_STARTED', `Trip ${trip.tripNo} has started; cancel or fail it from the trip instead`, 409);
    // Cancelling takes the order off the route and opens it again (TripsService.step).
    await this.trips.step(tx, trip, 'CANCELLED', user.id, { note: `Taken off route ${route.routeNo}: ${note}` });
  }

  /** Puts the stops in a new order (ids, first to last). Stops the driver has reached or finished stay put. */
  async reorder(id: string, dto: ReorderStopsDto, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      const route = await this.lockedRoute(tx, id);
      if (route.status === 'CANCELLED') throw new DomainError('ROUTE_CANCELLED', 'The route is cancelled', 409);
      const stops = await tx.routeStop.findMany({ where: { routeId: id }, orderBy: { seq: 'asc' }, select: { id: true, orderId: true, kind: true } });
      const trips = await tx.trip.findMany({ where: { routeId: id, status: { not: 'CANCELLED' } }, select: { orderId: true, status: true, returnToSender: true } });
      const tripOf = new Map(trips.map((t) => [t.orderId, t]));
      const current = stops.map((s) => ({ ...s, status: stopStatus(s.kind, tripOf.get(s.orderId) ?? null) }));
      const problem = stopOrderProblem(current, dto.stopIds);
      if (problem) throw new DomainError('BAD_STOP_ORDER', problem, 422);
      for (const [i, stopId] of dto.stopIds.entries()) {
        const moved = await tx.routeStop.updateMany({ where: { id: stopId, routeId: id }, data: { seq: i + 1 } });
        if (moved.count !== 1) throw new DomainError('STALE_ROUTE', 'The route changed meanwhile. Refresh and try again.', 409);
      }
      // A new order of stops can put more on board at once: it must still fit the route's vehicle.
      if (route.vehicleId) await this.checkLoad(tx, id, await this.capacityOf(tx, route.vehicleId));
    });
    return this.get(id, user);
  }

  /**
   * Gives the route to a vehicle and driver: every order on it gets its own trip with them, in one transaction, or
   * none does (PRD RTS-6). Each order passes the same checks as a single assignment (compliance, cash); the vehicle must carry the route's peak load, of any type.
   */
  async assign(id: string, dto: AssignRouteDto, user: AuthUser) {
    const tripIds = await this.prisma.$transaction(async (tx) => {
      const route = await this.lockedRoute(tx, id);
      if (route.status !== 'PLANNED') throw new DomainError('ROUTE_NOT_PLANNED', `The route is ${route.status}`, 409);
      const stops = await tx.routeStop.findMany({ where: { routeId: id }, orderBy: { seq: 'asc' }, select: { orderId: true, order: { select: { orderNo: true } } } });
      const orders = [...new Map(stops.map((s) => [s.orderId, s.order.orderNo])).entries()];
      if (orders.length === 0) throw new DomainError('ROUTE_EMPTY', 'Add orders to the route first', 409);
      if (dto.hirePricePaise != null && dto.hirePricePaise < orders.length) throw new DomainError('BAD_REQUEST', 'The hire must be at least one paisa per order', 400);
      const vehicle = await tx.vehicle.findUnique({ where: { id: dto.vehicleId }, select: { ownerId: true } });
      if (!vehicle) throw notFound('Vehicle');
      // Fleets fit the load to the vehicle, not each order's type to it (PRD RTS-4): any vehicle that carries the
      // route's heaviest and bulkiest moment will do; compliance still runs per order.
      await this.checkLoad(tx, id, await this.capacityOf(tx, dto.vehicleId));
      const claimed = await tx.route.updateMany({
        where: { id, status: 'PLANNED' },
        data: { status: 'ASSIGNED', vehicleId: dto.vehicleId, driverId: dto.driverId, supplierId: vehicle.ownerId, hirePricePaise: dto.hirePricePaise ?? null },
      });
      if (claimed.count !== 1) throw new DomainError('ROUTE_NOT_PLANNED', 'The route was assigned by someone else', 409);
      const shares = dto.hirePricePaise != null ? splitPaise(dto.hirePricePaise, orders.length) : null;
      const trips = await this.assignOrders(tx, route, orders, { vehicleId: dto.vehicleId, driverId: dto.driverId }, shares, user, dto.overrideReason);
      return trips.map((t) => t.id);
    }, { timeout: ASSIGN_TIMEOUT_MS });
    await this.notifyAssigned(id, tripIds);
    return this.get(id, user);
  }

  /** The pickup codes of orders not from a hub, and one message to the driver for the whole route. */
  private async notifyAssigned(id: string, tripIds: string[]) {
    for (const tripId of tripIds) await this.trips.sendPickupCode(tripId).catch(() => undefined);
    await this.trips.notifyRouteAssigned(id);
  }

  /** Cancels a route that has not started: its orders' trips are cancelled and the orders are open again. */
  async cancel(id: string, dto: CancelRouteDto, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      const route = await this.lockedRoute(tx, id);
      if (route.status === 'CANCELLED') throw new DomainError('ROUTE_CANCELLED', 'The route is already cancelled', 409);
      const trips = await tx.trip.findMany({ where: { routeId: id, status: { not: 'CANCELLED' } } });
      const started = trips.find((t) => t.status !== 'ASSIGNED');
      if (started) throw new DomainError('ROUTE_STARTED', `Trip ${started.tripNo} has started; the route can no longer be cancelled`, 409);
      const done = await tx.route.updateMany({ where: { id, status: route.status }, data: { status: 'CANCELLED', cancelNote: dto.note } });
      if (done.count !== 1) throw new DomainError('STALE_ROUTE', 'The route changed meanwhile. Refresh and try again.', 409);
      // Each trip's cancel opens its order and takes it off the route; a planned route's orders are let go here. A
      // cancelled route keeps no stops, whether it was planned or assigned (bug 235); its trips keep the route's id.
      for (const trip of trips) await this.trips.step(tx, trip, 'CANCELLED', user.id, { note: `Route ${route.routeNo} cancelled: ${dto.note}` });
      await tx.order.updateMany({ where: { routeId: id }, data: { routeId: null } });
      await tx.routeStop.deleteMany({ where: { routeId: id } });
    });
    return this.get(id, user);
  }

  async lockedRoute(tx: Tx, id: string) {
    await lockRoute(tx, id);
    const route = await tx.route.findUnique({ where: { id } });
    if (!route) throw notFound('Route');
    return route;
  }
}

@Controller()
export class RoutesController {
  constructor(private readonly routes: RoutesService) {}

  @Get('routes')
  @AnyUser()
  list(@Query() q: RouteQuery, @CurrentUser() user: AuthUser) {
    return this.routes.list(q, user);
  }

  @Get('routes/:id')
  @AnyUser()
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.routes.get(id, user);
  }

  @Get('routes/:id/candidates')
  @Roles(Role.ADMIN, Role.OPS)
  candidates(@Param('id', ParseUUIDPipe) id: string) {
    return this.routes.candidates(id);
  }

  @Get('routes/:id/vehicles')
  @Roles(Role.ADMIN, Role.OPS, Role.COMPLIANCE)
  vehicles(@Param('id', ParseUUIDPipe) id: string) {
    return this.routes.vehicles(id);
  }

  @Post('routes')
  @Roles(Role.ADMIN, Role.OPS)
  create(@Body() dto: CreateRouteDto, @CurrentUser() user: AuthUser) {
    return this.routes.create(dto, user);
  }

  @Post('routes/:id/orders')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  addOrders(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AddOrdersDto, @CurrentUser() user: AuthUser) {
    return this.routes.addOrders(id, dto, user);
  }

  @Post('routes/:id/remove-order')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  removeOrder(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RemoveOrderDto, @CurrentUser() user: AuthUser) {
    return this.routes.removeOrder(id, dto, user);
  }

  @Put('routes/:id/stops')
  @Roles(Role.ADMIN, Role.OPS)
  reorder(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReorderStopsDto, @CurrentUser() user: AuthUser) {
    return this.routes.reorder(id, dto, user);
  }

  /** As a single assignment: compliance officers may assign too, and only they and admins may override a block. */
  @Post('routes/:id/assign')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS, Role.COMPLIANCE)
  assign(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignRouteDto, @CurrentUser() user: AuthUser) {
    return this.routes.assign(id, dto, user);
  }

  @Post('routes/:id/cancel')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelRouteDto, @CurrentUser() user: AuthUser) {
    return this.routes.cancel(id, dto, user);
  }
}
