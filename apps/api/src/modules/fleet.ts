import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Prisma, Role, RouteCostKind } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { MAX_PAISE } from '../common/dto';
import { DomainError, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { costPerOrder, overlapping, shiftDates, shiftSpan, type Span } from '../domain/fleet';
import { localDate } from '../domain/slots';
import { ACTIVE_TRIP_STATUSES } from '../domain/trip-state';
import { lockRoute } from './route-hire';
import { SettingsService } from './settings';

type Tx = Prisma.TransactionClient;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Longest range the shift list and the cost report cover at once. */
const MAX_RANGE_DAYS = 92;
const DAY_MS = 86_400_000;

class EmploymentDto {
  @IsIn(['GIG', 'EMPLOYED']) employment: 'GIG' | 'EMPLOYED';
  /** The merchant (a customer) employing the driver; left out, the client's own staff. */
  @IsOptional() @IsUUID() employerId?: string;
  @IsOptional() @IsUUID() homeHubId?: string;
}

class OwnStoreDto {
  @IsBoolean() ownStore: boolean;
}

class AddShiftsDto {
  @IsUUID() driverId: string;
  @IsUUID() hubId: string;
  @Matches(DATE) from: string;
  @Matches(DATE) to: string;
  /** 0 Sunday to 6 Saturday; empty or left out, every day of the range. */
  @IsOptional() @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) weekdays?: number[];
  @IsString() @MaxLength(5) start: string;
  @IsString() @MaxLength(5) end: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

class ShiftQuery {
  @IsOptional() @IsUUID() hubId?: string;
  @IsOptional() @IsUUID() driverId?: string;
  @Matches(DATE) from: string;
  @Matches(DATE) to: string;
}

class RouteCostDto {
  @IsEnum(RouteCostKind) kind: RouteCostKind;
  /** Negative reverses a wrong entry, with a note. */
  @IsInt() @Min(-MAX_PAISE) @Max(MAX_PAISE) amountPaise: number;
  @ValidateIf((d: RouteCostDto) => d.amountPaise < 0 || d.note !== undefined) @IsString() @MinLength(2) @MaxLength(300) note?: string;
}

class CostReportQuery {
  @Matches(DATE) from: string;
  @Matches(DATE) to: string;
  @IsOptional() @IsUUID() hubId?: string;
}

const rangeProblem = (from: string, to: string): string | null => {
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
  if (!(days >= 1)) return 'The last day comes after the first';
  return days > MAX_RANGE_DAYS ? `Choose at most ${MAX_RANGE_DAYS} days` : null;
};

const SHIFT_SELECT = {
  id: true, startsAt: true, endsAt: true, note: true, cancelledAt: true,
  driver: { select: { id: true, name: true } }, hub: { select: { id: true, name: true, code: true } },
} as const;

/**
 * The own fleet (PRD FLT-1 to FLT-3; task L32): a driver's employment, their shifts at a hub, what running a route cost
 * and that cost per order and per merchant. Who may take which order and inside which shift is checked where every
 * assignment is made (SourcingService.assign); employed drivers are never offered jobs (DispatchService).
 */
@Injectable()
export class FleetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /** A driver's employment. Made a gig driver again, their shifts still to come are cancelled. */
  async setEmployment(id: string, dto: EmploymentDto) {
    const party = await this.prisma.party.findUnique({ where: { id }, select: { roles: true, parent: { select: { roles: true } } } });
    if (!party) throw notFound('Party');
    if (!party.roles.includes('DRIVER')) throw new DomainError('NOT_A_DRIVER', 'Employment is set on drivers', 422);
    // An agency's driver is the agency's to pay: marking them employed would leave the agency's vehicle unpaid (review of L32).
    if (dto.employment === 'EMPLOYED' && party.parent?.roles.includes('AGENCY')) {
      throw new DomainError('AGENCY_DRIVER', "This driver works for an agency, which is paid for their trips; set up the client's or merchant's own fleet as an owner and its drivers under it", 422);
    }
    const employed = dto.employment === 'EMPLOYED';
    if (!employed && (dto.employerId || dto.homeHubId)) throw new DomainError('BAD_REQUEST', 'A gig driver has no employer or home hub', 400);
    if (dto.employerId) {
      if (dto.employerId === id) throw new DomainError('BAD_EMPLOYER', 'A driver does not employ themselves', 422);
      const employer = await this.prisma.party.findUnique({ where: { id: dto.employerId }, select: { roles: true } });
      if (!employer?.roles.includes('CUSTOMER')) throw new DomainError('BAD_EMPLOYER', 'The employer is a merchant: a customer', 422);
    }
    if (dto.homeHubId) await this.hubFor(this.prisma, dto.homeHubId, dto.employerId ?? null);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
      const now = new Date();
      const current = await tx.party.findUniqueOrThrow({ where: { id }, select: { status: true, employment: true, employerId: true } });
      // The gig-worker law's notice cannot be skipped by making a driver employed for a while (review of L32).
      if (current.status === 'SUSPENDED') throw new DomainError('DRIVER_SUSPENDED', 'Reinstate the driver before changing how they are employed', 409);
      if (await tx.deactivation.count({ where: { partyId: id, status: 'IN_EFFECT' } })) {
        throw new DomainError('DEACTIVATION_IN_EFFECT', 'Withdraw the deactivation or decide the appeal before changing how the driver is employed', 409);
      }
      const changes = current.employment !== dto.employment || current.employerId !== (dto.employerId ?? null);
      if (changes) {
        const live = await tx.trip.findFirst({ where: { driverId: id, ownFleet: true, status: { in: [...ACTIVE_TRIP_STATUSES] } }, select: { tripNo: true } });
        if (live) throw new DomainError('HAS_LIVE_TRIPS', `The driver has trip ${live.tripNo} as an employed driver: finish it or take it off them first`, 409);
      }
      if (!employed) {
        await tx.driverShift.updateMany({ where: { driverId: id, cancelledAt: null, endsAt: { gt: now } }, data: { cancelledAt: now } });
      } else {
        // Jobs offered while a gig driver are withdrawn: an employed driver is given routes, never offered jobs.
        await tx.driverOffer.updateMany({ where: { driverId: id, status: 'OFFERED' }, data: { status: 'WITHDRAWN', respondedAt: now } });
        // A merchant's driver works at that merchant's hubs: shifts elsewhere still to come are cancelled.
        if (dto.employerId) await tx.driverShift.updateMany({ where: { driverId: id, cancelledAt: null, endsAt: { gt: now }, hub: { ownerId: { not: dto.employerId } } }, data: { cancelledAt: now } });
      }
      return tx.party.update({
        where: { id },
        data: { employment: dto.employment, employerId: dto.employerId ?? null, homeHubId: dto.homeHubId ?? null },
        select: { id: true, name: true, employment: true, employerId: true, homeHubId: true },
      });
    });
  }

  /** Marks a customer as the client's own store (PRD FLT-3): its deliveries raise no transport invoice. */
  async setOwnStore(id: string, dto: OwnStoreDto) {
    const party = await this.prisma.party.findUnique({ where: { id }, select: { roles: true } });
    if (!party) throw notFound('Party');
    if (!party.roles.includes('CUSTOMER')) throw new DomainError('NOT_A_CUSTOMER', 'Only a customer is a store', 422);
    return this.prisma.party.update({ where: { id }, data: { ownStore: dto.ownStore }, select: { id: true, name: true, ownStore: true } });
  }

  /** A hub an employed driver may work at: active, and their employer's when a merchant employs them. */
  private async hubFor(db: Tx | PrismaService, hubId: string, employerId: string | null) {
    const hub = await db.hub.findUnique({ where: { id: hubId }, select: { id: true, ownerId: true, active: true } });
    if (!hub) throw notFound('Hub');
    if (!hub.active) throw new DomainError('HUB_CLOSED', 'That hub is closed', 409);
    if (employerId && hub.ownerId !== employerId) throw new DomainError('NOT_THEIR_HUB', "A merchant's driver works at that merchant's hubs", 422);
    return hub;
  }

  async shifts(q: ShiftQuery) {
    const problem = rangeProblem(q.from, q.to);
    if (problem) throw new DomainError('BAD_RANGE', problem, 400);
    const items = await this.prisma.driverShift.findMany({
      where: {
        cancelledAt: null, startsAt: { gte: new Date(`${q.from}T00:00:00+05:30`), lt: new Date(Date.parse(`${q.to}T00:00:00+05:30`) + DAY_MS) },
        ...(q.hubId ? { hubId: q.hubId } : {}), ...(q.driverId ? { driverId: q.driverId } : {}),
      },
      select: SHIFT_SELECT,
      orderBy: [{ startsAt: 'asc' }, { driverId: 'asc' }],
      take: 2000,
    });
    return { items };
  }

  /** A driver's own shifts from today, for their phone. */
  async mine(user: AuthUser) {
    if (!user.partyId) return { items: [] };
    const today = new Date(`${localDate(new Date())}T00:00:00+05:30`);
    const items = await this.prisma.driverShift.findMany({ where: { driverId: user.partyId, cancelledAt: null, endsAt: { gt: today } }, select: SHIFT_SELECT, orderBy: { startsAt: 'asc' }, take: 60 });
    return { items };
  }

  /**
   * Adds an employed driver's shifts at a hub on the days of a range: every one or none. A day overlapping a shift they
   * have already is refused by its date. Under the driver's lock, which assignments take too.
   */
  async addShifts(dto: AddShiftsDto, user: AuthUser) {
    const dates = shiftDates(dto.from, dto.to, dto.weekdays ?? []);
    if (!dates.ok) throw new DomainError('BAD_REQUEST', dates.message, 400);
    if (dto.from < localDate(new Date())) throw new DomainError('BAD_REQUEST', 'Shifts are added for today or later', 400);
    const { routing } = await this.settings.get();
    const spans: (Span & { date: string })[] = [];
    for (const date of dates.dates) {
      const s = shiftSpan(date, dto.start, dto.end, routing.maxShiftMinutes);
      if (!s.ok) throw new DomainError('BAD_REQUEST', s.message, 400);
      spans.push({ ...s.span, date });
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${dto.driverId}))`;
      const driver = await tx.party.findUnique({ where: { id: dto.driverId }, select: { roles: true, status: true, employment: true, employerId: true } });
      if (!driver?.roles.includes('DRIVER')) throw notFound('Driver');
      if (driver.employment !== 'EMPLOYED') throw new DomainError('NOT_EMPLOYED', 'Shifts are for employed drivers; gig drivers go online when they choose', 422);
      if (driver.status !== 'ACTIVE') throw new DomainError('DRIVER_NOT_ACTIVE', `This driver is ${driver.status}`, 409);
      await this.hubFor(tx, dto.hubId, driver.employerId);
      const existing = await tx.driverShift.findMany({
        where: { driverId: dto.driverId, cancelledAt: null, startsAt: { lt: spans[spans.length - 1].endsAt }, endsAt: { gt: spans[0].startsAt } },
        select: { startsAt: true, endsAt: true },
      });
      for (const span of spans) {
        if (overlapping(existing, span)) throw new DomainError('SHIFT_OVERLAP', `The driver already has a shift on ${span.date} at that time`, 409, { date: span.date });
      }
      await tx.driverShift.createMany({ data: spans.map((s) => ({ driverId: dto.driverId, hubId: dto.hubId, startsAt: s.startsAt, endsAt: s.endsAt, note: dto.note ?? null, createdById: user.id })) });
      return { added: spans.length };
    });
  }

  /** Cancels a shift not yet over, unless the driver has a route or trip inside it: take that off first. */
  async cancelShift(id: string) {
    const shift = await this.prisma.driverShift.findUnique({ where: { id } });
    if (!shift) throw notFound('Shift');
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${shift.driverId}))`;
      if (shift.endsAt <= new Date()) throw new DomainError('SHIFT_OVER', 'That shift is over', 409);
      const inUse = await tx.trip.findFirst({
        where: { driverId: shift.driverId, ownFleet: true, status: { notIn: ['CANCELLED'] }, plannedStartAt: { lt: shift.endsAt }, plannedEndAt: { gt: shift.startsAt } },
        select: { tripNo: true },
      });
      if (inUse) throw new DomainError('SHIFT_IN_USE', `The driver has trip ${inUse.tripNo} in this shift: take it or its route off them first`, 409);
      const done = await tx.driverShift.updateMany({ where: { id, cancelledAt: null }, data: { cancelledAt: new Date() } });
      if (done.count !== 1) throw new DomainError('SHIFT_CANCELLED', 'That shift is already cancelled', 409);
      return { id, cancelled: true };
    });
  }

  /** How many employed drivers have a shift at the hub covering this window and no route in it yet (route planning, PRD FLT-2). */
  async onShift(hubId: string, span: Span): Promise<number> {
    const rows = await this.prisma.driverShift.findMany({
      where: {
        hubId, cancelledAt: null, startsAt: { lte: span.startsAt }, endsAt: { gte: span.endsAt },
        driver: { status: 'ACTIVE', employment: 'EMPLOYED', drivenRoutes: { none: { status: 'ASSIGNED', startsAt: { lt: span.endsAt }, endsAt: { gt: span.startsAt } } } },
      },
      select: { driverId: true },
      distinct: ['driverId'],
    });
    return rows.length;
  }

  // ---- what routes cost (FLT-3) ----

  /** Adds a cost to a route; the route's total never goes below nothing. */
  async addCost(routeId: string, dto: RouteCostDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await lockRoute(tx, routeId);
      const route = await tx.route.findUnique({ where: { id: routeId }, select: { id: true, status: true } });
      if (!route) throw notFound('Route');
      // Costs belong to routes that ran: a planned or cancelled route's would count in no merchant's cost (review of L32).
      if (route.status !== 'ASSIGNED') throw new DomainError('ROUTE_NOT_RUN', `Costs are added to a route given to a driver; this one is ${route.status}`, 409);
      if (dto.amountPaise === 0) throw new DomainError('BAD_REQUEST', 'Give an amount', 400);
      const { _sum } = await tx.routeCost.aggregate({ where: { routeId, kind: dto.kind }, _sum: { amountPaise: true } });
      if ((_sum.amountPaise ?? 0) + dto.amountPaise < 0) throw new DomainError('COST_BELOW_ZERO', `That takes the route's ${dto.kind.toLowerCase()} cost below nothing`, 422);
      return tx.routeCost.create({ data: { routeId, kind: dto.kind, amountPaise: dto.amountPaise, note: dto.note?.trim() ?? null, createdById: user.id } });
    });
  }

  /** A route's costs: its entries, its trips' hire, the total, and each order's share. */
  async routeCost(routeId: string) {
    const route = await this.prisma.route.findUnique({ where: { id: routeId }, select: { id: true, routeNo: true } });
    if (!route) throw notFound('Route');
    const [costs] = await this.costsOf([routeId]);
    const entries = await this.prisma.routeCost.findMany({ where: { routeId }, orderBy: { createdAt: 'asc' } });
    return { route, entries, ...costs };
  }

  /** Each route's entries plus its live trips' hire, shared over the orders those trips carry. */
  private async costsOf(routeIds: string[]) {
    const [entries, trips] = await Promise.all([
      this.prisma.routeCost.groupBy({ by: ['routeId'], where: { routeId: { in: routeIds } }, _sum: { amountPaise: true } }),
      this.prisma.trip.findMany({
        where: { routeId: { in: routeIds }, status: { not: 'CANCELLED' } },
        select: { routeId: true, hirePricePaise: true, order: { select: { id: true, orderNo: true, customerId: true, customer: { select: { name: true } } } } },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    return routeIds.map((id) => {
      const own = trips.filter((t) => t.routeId === id);
      const entriesPaise = entries.find((e) => e.routeId === id)?._sum.amountPaise ?? 0;
      const hirePaise = own.reduce((s, t) => s + t.hirePricePaise, 0);
      const totalPaise = entriesPaise + hirePaise;
      const shares = costPerOrder(totalPaise, own.map((t) => t.order.id));
      return {
        routeId: id, entriesPaise, hirePaise, totalPaise,
        perOrder: own.map((t) => ({ orderId: t.order.id, orderNo: t.order.orderNo, customerId: t.order.customerId, customer: t.order.customer.name, costPaise: shares.get(t.order.id) ?? 0 })),
      };
    });
  }

  /** What delivering cost per merchant and per route over a range of days (PRD FLT-3, for FLT-5's reports). */
  async costReport(q: CostReportQuery) {
    const problem = rangeProblem(q.from, q.to);
    if (problem) throw new DomainError('BAD_RANGE', problem, 400);
    const routes = await this.prisma.route.findMany({
      // A route cancelled once every order came off it still cost what was spent on it (review of L32).
      where: { date: { gte: q.from, lte: q.to }, OR: [{ status: { not: 'CANCELLED' } }, { costs: { some: {} } }], ...(q.hubId ? { hubId: q.hubId } : {}) },
      select: { id: true, routeNo: true, date: true, hub: { select: { id: true, name: true } } },
      orderBy: [{ date: 'asc' }, { routeNo: 'asc' }],
      take: 2000,
    });
    const costs = await this.costsOf(routes.map((r) => r.id));
    const merchants = new Map<string, { customerId: string; name: string; orders: number; costPaise: number }>();
    for (const c of costs) {
      for (const o of c.perOrder) {
        const m = merchants.get(o.customerId) ?? { customerId: o.customerId, name: o.customer, orders: 0, costPaise: 0 };
        merchants.set(o.customerId, { ...m, orders: m.orders + 1, costPaise: m.costPaise + o.costPaise });
      }
    }
    return {
      from: q.from, to: q.to,
      totalPaise: costs.reduce((s, c) => s + c.totalPaise, 0),
      // Routes whose orders were all taken off: their cost is in the total but in no merchant's.
      unallocatedPaise: costs.filter((c) => c.perOrder.length === 0).reduce((s, c) => s + c.totalPaise, 0),
      merchants: [...merchants.values()].map((m) => ({ ...m, perOrderPaise: Math.round(m.costPaise / m.orders) })).sort((a, b) => b.costPaise - a.costPaise),
      routes: routes.map((r, i) => ({ ...r, orders: costs[i].perOrder.length, totalPaise: costs[i].totalPaise })),
    };
  }
}

@Controller()
export class FleetController {
  constructor(private readonly fleet: FleetService) {}

  @Put('parties/:id/employment')
  @Roles(Role.ADMIN, Role.OPS, Role.SUPPLY)
  setEmployment(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EmploymentDto) {
    return this.fleet.setEmployment(id, dto);
  }

  @Put('parties/:id/own-store')
  @Roles(Role.ADMIN)
  setOwnStore(@Param('id', ParseUUIDPipe) id: string, @Body() dto: OwnStoreDto) {
    return this.fleet.setOwnStore(id, dto);
  }

  /** Staff only (the default). */
  @Get('shifts')
  shifts(@Query() q: ShiftQuery) {
    return this.fleet.shifts(q);
  }

  @Post('shifts')
  @Roles(Role.ADMIN, Role.OPS, Role.SUPPLY)
  addShifts(@Body() dto: AddShiftsDto, @CurrentUser() user: AuthUser) {
    return this.fleet.addShifts(dto, user);
  }

  @Post('shifts/:id/cancel')
  @Roles(Role.ADMIN, Role.OPS, Role.SUPPLY)
  cancelShift(@Param('id', ParseUUIDPipe) id: string) {
    return this.fleet.cancelShift(id);
  }

  @Get('me/shifts')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  mine(@CurrentUser() user: AuthUser) {
    return this.fleet.mine(user);
  }

  @Get('routes/:id/costs')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  routeCost(@Param('id', ParseUUIDPipe) id: string) {
    return this.fleet.routeCost(id);
  }

  @Post('routes/:id/costs')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  addCost(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RouteCostDto, @CurrentUser() user: AuthUser) {
    return this.fleet.addCost(id, dto, user);
  }

  @Get('reports/delivery-cost')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  costReport(@Query() q: CostReportQuery) {
    return this.fleet.costReport(q);
  }
}
