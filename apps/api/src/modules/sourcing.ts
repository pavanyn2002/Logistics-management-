import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { rupeesText } from '../domain/money';
import { OfferStatus, Order, Prisma, Role } from '@prisma/client';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Roles, isStaff } from '../common/auth';
import { randomToken } from '../common/crypto';
import { MAX_PAISE } from '../common/dto';
import { DomainError, forbidden, notFound } from '../common/errors';
import { capList, cutAt, markCut } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { CheckResult, ComplianceContext, evaluateRules, gatePasses } from '../domain/compliance';
import { ewayRequired, financialYear, seriesNumber } from '../domain/eway';
import { covering, crewProblem } from '../domain/fleet';
import { newPickupCode } from '../domain/safeguards';
import { ACTIVE_TRIP_STATUSES } from '../domain/trip-state';
import { driverCashHeld } from './cash';
import { takesCash } from '../domain/cod';
import { FaresService } from './fares';
import { SettingsService } from './settings';
import { TripsService } from './trips';

type Tx = Prisma.TransactionClient;

/** A vehicle or driver is "busy" from assignment until the POD is handed over. */
/** Free vehicles checked and listed for one order. */
const ELIGIBLE_LIMIT = 200;
const BUSY = [...ACTIVE_TRIP_STATUSES];
const DRIVER_ONLY_CHECKS = new Set(['LICENCE_CLASS', 'HAZMAT_ENDORSEMENT']);

export interface RouteAssignment {
  id: string;
  startsAt: Date;
  /** The route's hub: an employed driver takes it only in a shift there (PRD FLT-2). */
  hubId?: string;
}
/** Leaves out a route's own trips (a null routeId must be kept explicitly: `not` alone drops it in SQL). */
const notOn = (route?: RouteAssignment): Prisma.TripWhereInput => (route ? { OR: [{ routeId: null }, { routeId: { not: route.id } }] } : {});

/**
 * Trips that keep a vehicle or driver from work between `start` and `end` (PRD RTS-6). A trip under way always holds
 * them, until its proof is handed over. A route's trip not yet started holds them only in its route's shift, or once
 * any of the route's stops has started (the van is out on that route): a driver with tomorrow's route is free today, as
 * fleets plan drivers by shift. A single trip not yet started holds them from assignment for other single trips, as
 * before; set against a route (`route` given) it holds them in its planned time only, so a morning route and an
 * evening trip can share a driver either way round.
 */
export function busyIn(start: Date, end: Date, route?: RouteAssignment): Prisma.TripWhereInput {
  const overlaps = { startsAt: { lt: end }, endsAt: { gt: start } };
  const single: Prisma.TripWhereInput = route ? { routeId: null, plannedStartAt: { lt: end }, plannedEndAt: { gt: start } } : { routeId: null };
  return {
    status: { in: BUSY },
    AND: [
      notOn(route),
      { OR: [{ status: { not: 'ASSIGNED' } }, single, { route: overlaps }, { route: { trips: { some: { status: { notIn: ['ASSIGNED', 'CANCELLED'] } } } } }] },
    ],
  };
}

export class AssignDto {
  @IsUUID() vehicleId: string;
  @IsUUID() driverId: string;
  /** Leave empty to pay the driver earning rule for the vehicle type (PRD FARE-4). */
  @IsOptional() @IsInt() @Min(1) @Max(MAX_PAISE) hirePricePaise?: number;
  @IsOptional() @IsDateString() plannedEndAt?: string;
  /** Only compliance officers and admins may dispatch despite a failed blocking check, and must say why. */
  @IsOptional() @IsString() @MinLength(10) @MaxLength(500) overrideReason?: string;
}
class CheckDto {
  @IsUUID() vehicleId: string;
  @IsUUID() driverId: string;
  @IsOptional() @IsDateString() plannedEndAt?: string;
}
class CreateOfferDto {
  @IsUUID() supplierId: string;
  @IsInt() @Min(1) @Max(MAX_PAISE) pricePaise: number;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
class RespondOfferDto {
  @IsBoolean() accept: boolean;
  @IsOptional() @IsUUID() vehicleId?: string;
  @IsOptional() @IsUUID() driverId?: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
class ConfirmOfferDto {
  @IsOptional() @IsDateString() plannedEndAt?: string;
  @IsOptional() @IsString() @MinLength(10) @MaxLength(500) overrideReason?: string;
}
class OfferQuery {
  @IsOptional() @IsUUID() orderId?: string;
  @IsOptional() @IsEnum(OfferStatus) status?: OfferStatus;
}

@Injectable()
export class SourcingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
    private readonly fares: FaresService,
  ) {}

  plannedEnd(order: Order, override?: string): Date {
    if (override) return new Date(override);
    if (order.expectedDeliveryAt) return order.expectedDeliveryAt;
    // Without a promise date, assume roughly 400 km a day plus a day for loading and unloading.
    const days = 1 + Math.ceil((order.distanceKm ?? 400) / 400);
    return new Date(order.reportingAt.getTime() + days * 86_400_000);
  }

  async evaluate(db: Tx | PrismaService, order: Order, vehicleId: string, driverId: string, tripEnd: Date): Promise<CheckResult[]> {
    const [vehicle, driver, rules] = await Promise.all([
      db.vehicle.findUnique({ where: { id: vehicleId }, include: { documents: true } }),
      db.party.findUnique({ where: { id: driverId }, include: { documents: true } }),
      db.complianceRule.findMany(),
    ]);
    if (!vehicle) throw notFound('Vehicle');
    if (!driver || !driver.roles.includes('DRIVER')) throw new DomainError('BAD_DRIVER', 'Driver not found');
    const ctx: ComplianceContext = {
      vehicle, driver, vehicleDocs: vehicle.documents, driverDocs: driver.documents,
      order: { weightKg: order.weightKg, isHazmat: order.isHazmat, isOdc: order.isOdc, pickupState: order.pickupState, dropState: order.dropState },
      tripEnd,
    };
    return evaluateRules(rules, ctx);
  }

  /** Vehicles of the right type that are free, with the problems that would stop each one being dispatched. */
  async eligible(orderId: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) throw notFound('Order');
    const tripEnd = this.plannedEnd(order);
    const [found, rules] = await Promise.all([
      this.prisma.vehicle.findMany({
        where: { vehicleType: order.vehicleType, status: 'ACTIVE', trips: { none: busyIn(order.reportingAt, tripEnd) } },
        include: { documents: true, owner: { select: { id: true, name: true, phone: true, roles: true, status: true } } },
        // Stable order, least recently used first, so the same vehicles are not always offered work.
        orderBy: [{ updatedAt: 'asc' }, { regNo: 'asc' }],
        take: ELIGIBLE_LIMIT + 1,
      }),
      this.prisma.complianceRule.findMany(),
    ]);
    const vehicles = capList(found, ELIGIBLE_LIMIT);
    const vehicleRules = rules.filter((r) => !DRIVER_ONLY_CHECKS.has(r.check) && r.check !== 'SUBJECTS_ACTIVE' && (r.params as { subject?: string })?.subject !== 'DRIVER');
    const ownerIds = [...new Set(vehicles.map((v) => v.ownerId))];
    const drivers = await this.prisma.party.findMany({
      where: {
        roles: { has: 'DRIVER' }, status: 'ACTIVE',
        OR: [{ id: { in: ownerIds } }, { parentId: { in: ownerIds } }],
        driverTrips: { none: busyIn(order.reportingAt, tripEnd) },
      },
      select: { id: true, name: true, phone: true, parentId: true },
    });
    const items = vehicles.map((v) => {
      const results = evaluateRules(vehicleRules, {
        vehicle: v, driver: { status: 'ACTIVE' }, vehicleDocs: v.documents, driverDocs: [],
        order: { weightKg: order.weightKg, isHazmat: order.isHazmat, isOdc: order.isOdc, pickupState: order.pickupState, dropState: order.dropState },
        tripEnd,
      });
      const { documents, ...vehicle } = v;
      void documents;
      return {
        vehicle,
        drivers: drivers.filter((d) => d.id === v.ownerId || d.parentId === v.ownerId),
        issues: results.filter((r) => !r.passed),
        dispatchable: gatePasses(results),
      };
    });
    // More free vehicles than the limit: the answer says it was cut (X-List-Cut), so the screen does not look complete.
    return cutAt(vehicles) === null ? items : markCut(items, ELIGIBLE_LIMIT);
  }

  async check(orderId: string, dto: CheckDto) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) throw notFound('Order');
    const results = await this.evaluate(this.prisma, order, dto.vehicleId, dto.driverId, this.plannedEnd(order, dto.plannedEndAt));
    return { passes: gatePasses(results), results };
  }

  /** The compliance gate. Creates the trip only if every blocking rule passes or an authorised person overrides. */
  /** `from` is for callers that priced the hire from an earning rule themselves (auto-dispatch offers). */
  /** `route` is for the routes module assigning a route's orders (PRD RTS-6): its own trips do not make the driver busy. */
  async assign(orderId: string, dto: AssignDto, user: AuthUser, tx?: Tx, from?: { earningRuleId: string | null }, route?: RouteAssignment) {
    const settings = await this.settings.get();
    const run = async (db: Tx) => {
      const order = await db.order.findUnique({ where: { id: orderId } });
      if (!order) throw notFound('Order');
      if (order.status !== 'OPEN') throw new DomainError('ORDER_NOT_OPEN', `Order is ${order.status}`, 409);
      if (order.paymentStatus === 'AWAITING') throw new DomainError('AWAITING_PAYMENT', 'This booking is to be paid online first; it can be assigned once paid', 409);
      if (order.routeId && order.routeId !== route?.id) throw new DomainError('ORDER_ON_ROUTE', 'This order is a stop of a route: take it off the route first', 409);

      // Serialise competing assignments of the same vehicle or driver.
      for (const key of [dto.vehicleId, dto.driverId].sort()) {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
      }
      const plannedEndAt = this.plannedEnd(order, dto.plannedEndAt);
      if (plannedEndAt <= order.reportingAt) throw new DomainError('BAD_DATES', 'Planned end must be after the reporting time', 400);
      const busy = busyIn(route?.startsAt ?? order.reportingAt, plannedEndAt, route);
      const [vehicle, vehicleBusy, driverBusy, driver] = await Promise.all([
        db.vehicle.findUnique({ where: { id: dto.vehicleId } }),
        db.trip.findFirst({ where: { vehicleId: dto.vehicleId, ...busy }, select: { tripNo: true } }),
        db.trip.findFirst({ where: { driverId: dto.driverId, ...busy }, select: { tripNo: true } }),
        db.party.findUnique({ where: { id: dto.driverId }, select: { employment: true, employerId: true } }),
      ]);
      if (!vehicle) throw notFound('Vehicle');
      // An employed driver (PRD FLT-1): their employer's orders only, no hire, and only inside a shift (at the route's hub).
      const ownFleet = driver?.employment === 'EMPLOYED';
      if (driver) {
        const problem = crewProblem(driver, order, dto.hirePricePaise);
        if (problem) throw new DomainError(problem.code, problem.message, 422);
      }
      if (ownFleet) {
        const span = { startsAt: route?.startsAt ?? order.reportingAt, endsAt: plannedEndAt };
        const shifts = await db.driverShift.findMany({
          where: { driverId: dto.driverId, cancelledAt: null, startsAt: { lte: span.startsAt }, endsAt: { gte: span.endsAt }, ...(route?.hubId ? { hubId: route.hubId } : {}) },
          select: { startsAt: true, endsAt: true },
        });
        if (!covering(shifts, span)) throw new DomainError('NOT_ON_SHIFT', route?.hubId ? 'This driver has no shift at the hub covering the whole route' : 'This driver has no shift covering the whole trip', 422);
      }
      // A route's vehicle is chosen by the load it carries (checked by the routes module), not by each order's type.
      if (!route && vehicle.vehicleType !== order.vehicleType) throw new DomainError('WRONG_VEHICLE_TYPE', `Order needs ${order.vehicleType}; this vehicle is ${vehicle.vehicleType}`);
      if (vehicleBusy) throw new DomainError('VEHICLE_BUSY', `Vehicle is already on trip ${vehicleBusy.tripNo}`, 409);
      if (driverBusy) throw new DomainError('DRIVER_BUSY', `Driver is already on trip ${driverBusy.tripNo}`, 409);
      if (takesCash(order)) {
        // A driver holding too much of the operator's cash takes no more cash orders until they deposit (PRD PAY-1).
        const held = await driverCashHeld(db, dto.driverId);
        const limit = settings.cash.driverCashLimitPaise;
        if (held >= limit) throw new DomainError('CASH_LIMIT', `This driver holds ${rupeesText(held)} in cash, at or over the limit of ${rupeesText(limit)}; take a deposit before giving them a cash order`);
      }

      const results = await this.evaluate(db, order, dto.vehicleId, dto.driverId, plannedEndAt);
      const passes = gatePasses(results);
      let override: Prisma.InputJsonValue | undefined;
      if (!passes) {
        const failed = results.filter((r) => !r.passed && r.severity === 'BLOCK');
        if (!dto.overrideReason) throw new DomainError('COMPLIANCE_BLOCKED', 'This vehicle and driver cannot be dispatched', 422, failed);
        if (user.role !== Role.ADMIN && user.role !== Role.COMPLIANCE) throw forbidden('Only a compliance officer or admin can override a compliance block');
        override = { byId: user.id, byName: user.name, reason: dto.overrideReason, at: new Date().toISOString(), failedRules: failed.map((f) => f.ruleCode) };
      }

      const hire = ownFleet
        ? { hirePricePaise: 0, earningRuleId: null }
        : dto.hirePricePaise != null ? { hirePricePaise: dto.hirePricePaise, earningRuleId: from?.earningRuleId ?? null } : await this.fares.hireFromEarningRule(order);

      // Also guarded on the route: an order a planner put on a route meanwhile is not assigned singly (bug 233).
      const claimed = await db.order.updateMany({ where: { id: orderId, status: 'OPEN', routeId: route?.id ?? null }, data: { status: 'ASSIGNED' } });
      if (claimed.count !== 1) throw new DomainError('ORDER_NOT_OPEN', 'Order was assigned by someone else', 409);

      const fy = financialYear(new Date());
      const tripNo = seriesNumber('TRP', fy, await this.prisma.nextCounter(db, `TRP/${fy}`));
      const trip = await db.trip.create({
        data: {
          tripNo, orderId, vehicleId: dto.vehicleId, driverId: dto.driverId, supplierId: vehicle.ownerId,
          customerPricePaise: order.pricePaise, hirePricePaise: hire.hirePricePaise, earningRuleId: hire.earningRuleId, ownFleet, ownFleetEmployerId: ownFleet ? (driver?.employerId ?? null) : null,
          plannedStartAt: route?.startsAt ?? order.reportingAt, plannedEndAt, trackingToken: randomToken(24), routeId: route?.id ?? null,
          ewayRequired: ewayRequired(order.declaredValueRupees, settings.eway.thresholdRupees),
          complianceOverride: override, createdById: user.id,
          events: { create: { type: 'STATE_CHANGE', toStatus: 'ASSIGNED', actorId: user.id, note: override ? `Compliance override: ${dto.overrideReason}` : null } },
          // The sender's handover code (PRD TRP-11), sent to them once the assignment is saved. Not on a route's orders
          // from a hub: the hub's own staff load the van there.
          ...(!(route && order.hubId) && (order.serviceType === 'INTERCITY_FTL' ? settings.safeguards.pickupCodeIntercity : settings.safeguards.pickupCodeCity) ? { pickupCode: { create: { code: newPickupCode() } } } : {}),
        },
      });
      await this.trips.recordTripEvent(db, trip.id, 'trip.assigned');
      await db.complianceCheck.createMany({
        data: results.map((r) => ({ orderId, tripId: trip.id, vehicleId: dto.vehicleId, driverId: dto.driverId, ruleCode: r.ruleCode, passed: r.passed, severity: r.severity, message: r.message })),
      });
      return { trip, compliance: { passes, overridden: !!override, results } };
    };
    if (tx) return run(tx); // the caller notifies once its own transaction has committed
    const result = await this.prisma.$transaction(run, { timeout: 15_000 });
    await this.trips.notifyMilestone(result.trip.id, 'ASSIGNED');
    return result;
  }

  // ---- offers to agencies and owners ----

  async createOffer(orderId: string, dto: CreateOfferDto, user: AuthUser) {
    const [order, supplier] = await Promise.all([
      this.prisma.order.findUnique({ where: { id: orderId } }),
      this.prisma.party.findUnique({ where: { id: dto.supplierId } }),
    ]);
    if (!order) throw notFound('Order');
    if (order.status !== 'OPEN') throw new DomainError('ORDER_NOT_OPEN', `Order is ${order.status}`, 409);
    if (order.paymentStatus === 'AWAITING') throw new DomainError('AWAITING_PAYMENT', 'This booking is to be paid online first; it can be offered once paid', 409);
    if (order.routeId) throw new DomainError('ORDER_ON_ROUTE', 'This order is a stop of a route: take it off the route first', 409);
    if (!supplier || supplier.status !== 'ACTIVE' || !supplier.roles.some((r) => r === 'AGENCY' || r === 'OWNER')) {
      throw new DomainError('BAD_SUPPLIER', 'Supplier must be an active agency or owner');
    }
    const open = await this.prisma.offer.findFirst({ where: { orderId, supplierId: dto.supplierId, status: { in: ['SENT', 'ACCEPTED'] } } });
    if (open) throw new DomainError('OFFER_EXISTS', 'This supplier already has an open offer for the order', 409);
    return this.prisma.offer.create({ data: { orderId, supplierId: dto.supplierId, pricePaise: dto.pricePaise, note: dto.note, createdById: user.id } });
  }

  async listOffers(q: OfferQuery, user: AuthUser) {
    const where: Prisma.OfferWhereInput = {
      ...(q.orderId ? { orderId: q.orderId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(isStaff(user) ? {} : { supplierId: user.partyId ?? '-' }),
    };
    return this.prisma.offer.findMany({
      where,
      include: {
        order: { select: { id: true, orderNo: true, pickupCity: true, dropCity: true, material: true, weightKg: true, vehicleType: true, reportingAt: true } },
        supplier: { select: { id: true, name: true } },
        vehicle: { select: { id: true, regNo: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async respond(offerId: string, dto: RespondOfferDto, user: AuthUser) {
    const offer = await this.prisma.offer.findUnique({ where: { id: offerId } });
    if (!offer) throw notFound('Offer');
    if (!isStaff(user) && offer.supplierId !== user.partyId) throw forbidden();
    if (offer.status !== 'SENT') throw new DomainError('OFFER_CLOSED', `Offer is ${offer.status}`, 409);
    if (!dto.accept) {
      return this.prisma.offer.update({ where: { id: offerId }, data: { status: 'DECLINED', note: dto.note ?? offer.note, respondedAt: new Date() } });
    }
    if (!dto.vehicleId || !dto.driverId) throw new DomainError('VEHICLE_AND_DRIVER_REQUIRED', 'Name the vehicle and driver when accepting', 400);
    const [vehicle, driver] = await Promise.all([
      this.prisma.vehicle.findUnique({ where: { id: dto.vehicleId } }),
      this.prisma.party.findUnique({ where: { id: dto.driverId } }),
    ]);
    if (!vehicle || vehicle.ownerId !== offer.supplierId) throw new DomainError('NOT_YOUR_VEHICLE', 'Vehicle does not belong to this supplier');
    if (!driver || !driver.roles.includes('DRIVER') || (driver.id !== offer.supplierId && driver.parentId !== offer.supplierId)) {
      throw new DomainError('NOT_YOUR_DRIVER', 'Driver does not belong to this supplier');
    }
    return this.prisma.offer.update({
      where: { id: offerId },
      data: { status: 'ACCEPTED', vehicleId: dto.vehicleId, driverId: dto.driverId, note: dto.note ?? offer.note, respondedAt: new Date() },
    });
  }

  async confirm(offerId: string, dto: ConfirmOfferDto, user: AuthUser) {
    const confirmed = await this.prisma.$transaction(async (tx) => {
      const offer = await tx.offer.findUnique({ where: { id: offerId } });
      if (!offer) throw notFound('Offer');
      if (offer.status !== 'ACCEPTED' || !offer.vehicleId || !offer.driverId) throw new DomainError('OFFER_NOT_ACCEPTED', 'The supplier has not accepted this offer', 409);
      const result = await this.assign(
        offer.orderId,
        { vehicleId: offer.vehicleId, driverId: offer.driverId, hirePricePaise: offer.pricePaise, plannedEndAt: dto.plannedEndAt, overrideReason: dto.overrideReason },
        user, tx,
      );
      await tx.offer.update({ where: { id: offerId }, data: { status: 'CONFIRMED' } });
      await tx.offer.updateMany({ where: { orderId: offer.orderId, id: { not: offerId }, status: { in: ['SENT', 'ACCEPTED'] } }, data: { status: 'WITHDRAWN' } });
      return result;
    }, { timeout: 15_000 });
    await this.trips.notifyMilestone(confirmed.trip.id, 'ASSIGNED');
    return confirmed;
  }

  async withdraw(offerId: string) {
    const done = await this.prisma.offer.updateMany({ where: { id: offerId, status: { in: ['SENT', 'ACCEPTED'] } }, data: { status: 'WITHDRAWN' } });
    if (done.count !== 1) throw new DomainError('OFFER_CLOSED', 'Offer is already closed', 409);
    return { ok: true };
  }

  async fleet(user: AuthUser) {
    if (!user.partyId) throw forbidden();
    const [vehicles, drivers] = await Promise.all([
      this.prisma.vehicle.findMany({ where: { ownerId: user.partyId }, orderBy: { regNo: 'asc' } }),
      this.prisma.party.findMany({
        where: { roles: { has: 'DRIVER' }, OR: [{ id: user.partyId }, { parentId: user.partyId }] },
        select: { id: true, name: true, phone: true, status: true },
      }),
    ]);
    return { vehicles, drivers };
  }
}

@Controller()
export class SourcingController {
  constructor(private readonly sourcing: SourcingService) {}

  @Get('orders/:id/eligible-vehicles')
  eligible(@Param('id', ParseUUIDPipe) id: string) {
    return this.sourcing.eligible(id);
  }

  @Post('orders/:id/compliance-check')
  check(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CheckDto) {
    return this.sourcing.check(id, dto);
  }

  @Post('orders/:id/assign')
  @Roles(Role.ADMIN, Role.OPS, Role.COMPLIANCE)
  assign(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignDto, @CurrentUser() user: AuthUser) {
    return this.sourcing.assign(id, dto, user);
  }

  @Post('orders/:id/offers')
  @Roles(Role.ADMIN, Role.OPS)
  createOffer(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateOfferDto, @CurrentUser() user: AuthUser) {
    return this.sourcing.createOffer(id, dto, user);
  }

  @Get('offers')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE, Role.COMPLIANCE, Role.SUPPLY, Role.SUPPLIER)
  listOffers(@Query() q: OfferQuery, @CurrentUser() user: AuthUser) {
    return this.sourcing.listOffers(q, user);
  }

  @Post('offers/:id/respond')
  @Roles(Role.ADMIN, Role.OPS, Role.SUPPLIER)
  respond(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RespondOfferDto, @CurrentUser() user: AuthUser) {
    return this.sourcing.respond(id, dto, user);
  }

  @Post('offers/:id/confirm')
  @Roles(Role.ADMIN, Role.OPS, Role.COMPLIANCE)
  confirm(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ConfirmOfferDto, @CurrentUser() user: AuthUser) {
    return this.sourcing.confirm(id, dto, user);
  }

  @Post('offers/:id/withdraw')
  @Roles(Role.ADMIN, Role.OPS)
  withdraw(@Param('id', ParseUUIDPipe) id: string) {
    return this.sourcing.withdraw(id);
  }

  @Get('supplier/fleet')
  @Roles(Role.SUPPLIER)
  fleet(@CurrentUser() user: AuthUser) {
    return this.sourcing.fleet(user);
  }
}
