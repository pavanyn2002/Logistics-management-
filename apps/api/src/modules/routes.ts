import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Prisma, Role, RouteStatus } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AnyUser, AuthUser, CurrentUser, Roles, isStaff } from '../common/auth';
import { MAX_PAISE } from '../common/dto';
import { DomainError, notFound } from '../common/errors';
import { lockOrder } from '../common/order-lock';
import { PrismaService } from '../common/prisma.service';
import { financialYear, seriesNumber } from '../domain/eway';
import { localMinuteOfDay } from '../domain/fares';
import { splitPaise } from '../domain/money';
import { MAX_ROUTE_DAYS_AHEAD, MAX_ROUTE_ORDERS, StopKind, routeStatus, shiftOf, stopOrderProblem, stopStatus } from '../domain/routes';
import { localDate, localInstant, timeOf } from '../domain/slots';
import { CURRENT_SLOT, bookedSlotView } from './slots';
import { SourcingService } from './sourcing';
import { TripsService } from './trips';

type Tx = Prisma.TransactionClient;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
/** Serialises changes to one route (stops added, moved, removed; assigned; cancelled). */
const LOCK_ROUTE = 7201;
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
    id: true, orderNo: true, status: true, hubId: true, packages: true, reportingAt: true, expectedDeliveryAt: true, consigneePhone: true,
    pickupName: true, pickupAddress: true, pickupCity: true, pickupPincode: true, pickupLat: true, pickupLng: true,
    dropName: true, dropAddress: true, dropCity: true, dropPincode: true, dropLat: true, dropLng: true,
    slotBookings: CURRENT_SLOT,
  },
} satisfies Prisma.OrderDefaultArgs;

const ROUTE_INCLUDE = {
  hub: { select: { id: true, code: true, name: true, addressLine: true, lat: true, lng: true } },
  vehicle: { select: { id: true, regNo: true, vehicleType: true } },
  driver: { select: { id: true, name: true } },
  stops: { orderBy: { seq: 'asc' }, include: { order: ORDER_OF_STOP } },
  trips: { select: { id: true, tripNo: true, orderId: true, status: true, returnToSender: true } },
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
  if (kind === 'PICKUP') return { from: o.reportingAt, to: null };
  const slot = o.slotBookings[0];
  return slot ? { from: slot.startsAt, to: slot.endsAt } : { from: null, to: o.expectedDeliveryAt };
}

/** A route as staff, its driver and its supplier see it. No prices; the receiver's number for staff only. */
function routeView(r: LoadedRoute, staff: boolean) {
  const tripOf = new Map(r.trips.filter((t) => t.status !== 'CANCELLED').map((t) => [t.orderId, t]));
  const stops = r.stops.map((s) => {
    const trip = tripOf.get(s.orderId) ?? null;
    const slot = s.order.slotBookings[0];
    return {
      id: s.id, seq: s.seq, kind: s.kind, status: stopStatus(s.kind, trip), plannedAt: s.plannedAt,
      order: { id: s.order.id, orderNo: s.order.orderNo, status: s.order.status, parcels: s.order.packages, ...(staff ? { consigneePhone: s.order.consigneePhone } : {}) },
      trip: trip ? { id: trip.id, tripNo: trip.tripNo, status: trip.status } : null,
      place: placeOf(s.kind, s.order), window: windowOf(s.kind, s.order), slot: slot ? bookedSlotView(slot) : null,
    };
  });
  const endsNextDay = localDate(r.endsAt) !== r.date;
  return {
    id: r.id, routeNo: r.routeNo, date: r.date, from: timeOf(localMinuteOfDay(r.startsAt)), to: endsNextDay ? '24:00' : timeOf(localMinuteOfDay(r.endsAt)),
    startsAt: r.startsAt, endsAt: r.endsAt, status: routeStatus(r.status, stops), hub: r.hub, vehicle: r.vehicle, driver: r.driver,
    note: r.note, cancelNote: r.cancelNote, orders: new Set(r.stops.map((s) => s.orderId)).size, stops,
  };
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
  ) {}

  /** Drivers see the routes they drive, suppliers their vehicles' routes, staff all. */
  private scope(user: AuthUser): Prisma.RouteWhereInput {
    if (isStaff(user)) return {};
    if (!user.partyId) return { id: '-' };
    return user.role === Role.DRIVER ? { driverId: user.partyId } : { OR: [{ supplierId: user.partyId }, { driverId: user.partyId }] };
  }

  async create(dto: CreateRouteDto, user: AuthUser) {
    const shift = shiftOf(dto.from, dto.to);
    if (!shift.ok) throw new DomainError('BAD_REQUEST', shift.message, 400);
    let startsAt: Date;
    try {
      startsAt = localInstant(dto.date, shift.startMin);
    } catch {
      throw new DomainError('BAD_REQUEST', `${dto.date} is not a date`, 400);
    }
    const today = localDate(new Date());
    if (dto.date < today) throw new DomainError('BAD_REQUEST', 'A route is planned for today or a later day', 400);
    if (startsAt.getTime() - Date.now() > MAX_ROUTE_DAYS_AHEAD * 86_400_000) throw new DomainError('BAD_REQUEST', `A route is planned at most ${MAX_ROUTE_DAYS_AHEAD} days ahead`, 400);
    const hub = await this.prisma.hub.findUnique({ where: { id: dto.hubId } });
    if (!hub) throw notFound('Hub');
    if (!hub.active) throw new DomainError('HUB_CLOSED', `${hub.name} is closed`, 409);
    const route = await this.prisma.$transaction(async (tx) => {
      const fy = financialYear(new Date());
      const routeNo = seriesNumber('RUT', fy, await this.prisma.nextCounter(tx, `RUT/${fy}`));
      return tx.route.create({
        data: { routeNo, hubId: hub.id, date: dto.date, startsAt, endsAt: localInstant(dto.date, shift.endMin), note: dto.note?.trim() || null, createdById: user.id },
      });
    });
    return this.get(route.id, user);
  }

  async list(q: RouteQuery, user: AuthUser) {
    const routes = await this.prisma.route.findMany({
      where: { ...this.scope(user), ...(q.hubId ? { hubId: q.hubId } : {}), ...(q.date ? { date: q.date } : {}), ...(q.status ? { status: q.status } : {}) },
      include: ROUTE_INCLUDE,
      orderBy: [{ startsAt: 'desc' }, { routeNo: 'desc' }],
      take: 200,
    });
    const staff = isStaff(user);
    return { items: routes.map((r) => routeView(r, staff)) };
  }

  async get(id: string, user: AuthUser) {
    const route = await this.prisma.route.findFirst({ where: { id, ...this.scope(user) }, include: ROUTE_INCLUDE });
    if (!route) throw notFound('Route');
    return routeView(route, isStaff(user));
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
        id: true, orderNo: true, hubId: true, vehicleType: true, reportingAt: true, packages: true, dropName: true, dropCity: true, dropPincode: true,
        customer: { select: { id: true, name: true } }, slotBookings: CURRENT_SLOT,
      },
      orderBy: { reportingAt: 'asc' },
      take: 200,
    });
    return { items: orders.map(({ slotBookings, ...o }) => ({ ...o, fromHub: o.hubId === route.hubId, slot: slotBookings[0] ? bookedSlotView(slotBookings[0]) : null })) };
  }

  /** Adds open orders to a planned route: each a pickup then a drop at the end, in the order given (PRD RTS-1). */
  async addOrders(id: string, dto: AddOrdersDto, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      const route = await this.lockedRoute(tx, id);
      if (route.status !== 'PLANNED') throw new DomainError('ROUTE_NOT_PLANNED', 'Orders are added to a route before it is assigned', 409);
      const onRoute = new Set((await tx.routeStop.findMany({ where: { routeId: id }, select: { orderId: true } })).map((s) => s.orderId));
      if (onRoute.size + dto.orderIds.length > MAX_ROUTE_ORDERS) throw new DomainError('ROUTE_FULL', `A route carries at most ${MAX_ROUTE_ORDERS} orders`, 409);
      let seq = (await tx.routeStop.aggregate({ where: { routeId: id }, _max: { seq: true } }))._max.seq ?? 0;
      // Lock the orders in one fixed order, so two planners adding the same orders cannot deadlock (bug 234).
      for (const orderId of [...dto.orderIds].sort()) await lockOrder(tx, orderId);
      let vehicleType = (await tx.routeStop.findFirst({ where: { routeId: id }, select: { order: { select: { vehicleType: true } } } }))?.order.vehicleType ?? null;
      for (const orderId of dto.orderIds) {
        vehicleType = await this.claimOrder(tx, route, orderId, vehicleType);
        await tx.routeStop.createMany({ data: [{ routeId: id, orderId, kind: 'PICKUP', seq: ++seq }, { routeId: id, orderId, kind: 'DROP', seq: ++seq }] });
      }
    });
    return this.get(id, user);
  }

  /** Puts an order on the route: only an open, paid-for order that nothing else is finding a vehicle for. */
  /** Returns the route's vehicle type: every order on a route asks for the same one, which its vehicle must be (bug 238). */
  private async claimOrder(tx: Tx, route: { id: string; hubId: string }, orderId: string, vehicleType: string | null): Promise<string> {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { dispatch: { select: { status: true } }, offers: { where: { status: { in: ['SENT', 'ACCEPTED'] } }, select: { id: true } } },
    });
    if (!order) throw notFound('Order');
    const refuse = (code: string, message: string) => new DomainError(code, `${order.orderNo}: ${message}`, 409);
    if (order.routeId === route.id) throw refuse('ALREADY_ON_ROUTE', 'already on this route');
    if (order.routeId) throw refuse('ORDER_ON_ROUTE', 'already on another route');
    if (order.status !== 'OPEN') throw refuse('ORDER_NOT_OPEN', `the order is ${order.status}`);
    if (order.paymentStatus === 'AWAITING') throw refuse('AWAITING_PAYMENT', 'to be paid online first');
    if (order.hubId && order.hubId !== route.hubId) throw refuse('WRONG_HUB', 'it ships from another hub');
    if (order.dispatch && (order.dispatch.status === 'SEARCHING' || order.dispatch.status === 'OFFERED')) throw refuse('DISPATCH_RUNNING', 'a driver search is running for it; stop it first');
    if (order.offers.length) throw refuse('ORDER_OFFERED', 'it is offered to a supplier; withdraw the offer first');
    if (vehicleType && order.vehicleType !== vehicleType) throw refuse('MIXED_VEHICLE_TYPES', `it needs a ${order.vehicleType}; this route's orders need a ${vehicleType}`);
    const claimed = await tx.order.updateMany({ where: { id: orderId, status: 'OPEN', routeId: null }, data: { routeId: route.id } });
    if (claimed.count !== 1) throw refuse('ORDER_NOT_OPEN', 'the order changed meanwhile');
    return order.vehicleType;
  }

  /**
   * Takes an order off the route. On an assigned route its trip is cancelled (it must not have started), so the order
   * is open again and can go to a carrier or another route (PRD RTS-6).
   */
  async removeOrder(id: string, dto: RemoveOrderDto, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      const route = await this.lockedRoute(tx, id);
      if (route.status === 'CANCELLED') throw new DomainError('ROUTE_CANCELLED', 'The route is cancelled', 409);
      const stops = await tx.routeStop.count({ where: { routeId: id, orderId: dto.orderId } });
      if (!stops) throw notFound('Order on this route');
      if (route.status === 'PLANNED') {
        await tx.routeStop.deleteMany({ where: { routeId: id, orderId: dto.orderId } });
        await tx.order.updateMany({ where: { id: dto.orderId, routeId: id }, data: { routeId: null } });
        return;
      }
      if (!dto.note) throw new DomainError('NOTE_REQUIRED', 'Say why: taking the order off cancels its trip', 400);
      const trip = await tx.trip.findFirst({ where: { routeId: id, orderId: dto.orderId, status: { not: 'CANCELLED' } } });
      if (!trip) throw notFound('Trip of the order');
      if (trip.status !== 'ASSIGNED') throw new DomainError('STOP_STARTED', `Trip ${trip.tripNo} has started; cancel or fail it from the trip instead`, 409);
      // Cancelling takes the order off the route and opens it again (TripsService.step).
      await this.trips.step(tx, trip, 'CANCELLED', user.id, { note: `Taken off route ${route.routeNo}: ${dto.note}` });
    });
    return this.get(id, user);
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
    });
    return this.get(id, user);
  }

  /**
   * Gives the route to a vehicle and driver: every order on it gets its own trip with them, in one transaction, or
   * none does (PRD RTS-6). Each order passes the same checks as a single assignment (compliance, vehicle type, cash).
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
      const claimed = await tx.route.updateMany({ where: { id, status: 'PLANNED' }, data: { status: 'ASSIGNED', vehicleId: dto.vehicleId, driverId: dto.driverId, supplierId: vehicle.ownerId } });
      if (claimed.count !== 1) throw new DomainError('ROUTE_NOT_PLANNED', 'The route was assigned by someone else', 409);
      const shares = dto.hirePricePaise != null ? splitPaise(dto.hirePricePaise, orders.length) : null;
      const ids: string[] = [];
      for (const [i, [orderId, orderNo]] of orders.entries()) {
        try {
          const { trip } = await this.sourcing.assign(
            orderId,
            { vehicleId: dto.vehicleId, driverId: dto.driverId, hirePricePaise: shares?.[i], plannedEndAt: route.endsAt.toISOString(), overrideReason: dto.overrideReason },
            user, tx, { earningRuleId: null }, { id, startsAt: route.startsAt },
          );
          ids.push(trip.id);
        } catch (err) {
          throw forOrder(orderNo, err);
        }
      }
      return ids;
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

  private async lockedRoute(tx: Tx, id: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_ROUTE}::int, hashtext(${id}))`;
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
