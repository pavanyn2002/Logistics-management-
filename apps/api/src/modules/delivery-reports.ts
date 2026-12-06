import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { Prisma, Role, TripStatus } from '@prisma/client';
import { IsOptional, IsUUID, Matches } from 'class-validator';
import { ApiClientPrincipal, CurrentClient, PlatformClient, Roles } from '../common/auth';
import { DomainError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { type DropOutcome, type ReportRoute, deliveryReport, reportRangeProblem } from '../domain/delivery-report';
import { costPerOrder } from '../domain/fleet';
import { sumPaise } from '../domain/money';
import { stopStatus } from '../domain/routes';
import { HUB_CODE, HUB_CODE_MESSAGE } from './hubs';
import { bookedSlotView } from './slots';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = 'a local date as YYYY-MM-DD';
/** The most routes one report reads; a report that reaches it says so (truncated) rather than run unbounded. */
const MAX_REPORT_ROUTES = 1000;

class RangeQuery {
  @Matches(DATE, { message: `from is ${DATE_MESSAGE}` }) from: string;
  @Matches(DATE, { message: `to is ${DATE_MESSAGE}` }) to: string;
}

class StaffReportQuery extends RangeQuery {
  @IsOptional() @IsUUID() hubId?: string;
  /** The merchant: every hub it owns. */
  @IsOptional() @IsUUID() ownerId?: string;
}

class PlatformReportQuery extends RangeQuery {
  @IsOptional() @Matches(HUB_CODE, { message: HUB_CODE_MESSAGE }) hubCode?: string;
}

/** The trip statuses that end a delivery attempt: delivered (unloaded, or the proof sent) or failed. */
const ATTEMPT_ENDS = ['UNLOADED', 'POD_SUBMITTED', 'HELD', 'RETURNING', 'RETURNED', 'REBOOKED'] satisfies TripStatus[];
const FAILS: readonly TripStatus[] = ['HELD', 'RETURNING', 'RETURNED', 'REBOOKED'];

const REPORT_ROUTE = {
  select: {
    id: true, hubId: true, date: true, startsAt: true,
    costs: { select: { amountPaise: true } },
    stops: {
      where: { kind: 'DROP' },
      select: {
        orderId: true,
        order: {
          select: {
            customerId: true, expectedDeliveryAt: true,
            // The slot the attempt ran in: an order booked again after a missed delivery has a newer one (review of L37).
            slotBookings: { where: { status: { in: ['CONFIRMED', 'RELEASED'] } }, select: { templateId: true, date: true, startsAt: true, endsAt: true, status: true } },
          },
        },
      },
    },
    trips: {
      // The route's trips; a cancelled one is an order that left the route, so neither a drop nor a cost of it.
      where: { status: { not: 'CANCELLED' } },
      select: {
        orderId: true, status: true, returnToSender: true, failReason: true, hirePricePaise: true,
        events: { where: { type: 'STATE_CHANGE', toStatus: { in: ATTEMPT_ENDS } }, orderBy: { createdAt: 'asc' }, select: { toStatus: true, createdAt: true } },
      },
    },
  },
} satisfies Prisma.RouteDefaultArgs;
type ReportRouteRow = Prisma.RouteGetPayload<typeof REPORT_ROUTE>;
type Booking = ReportRouteRow['stops'][number]['order']['slotBookings'][number];

/** The booking of the route's day, the confirmed one first; else the order's current booking. */
function slotOnDay(bookings: readonly Booking[], date: string): Booking | null {
  const confirmedFirst = [...bookings].sort((a, b) => (a.status === b.status ? 0 : a.status === 'CONFIRMED' ? -1 : 1));
  return confirmedFirst.find((b) => b.date === date) ?? confirmedFirst.find((b) => b.status === 'CONFIRMED') ?? null;
}

/**
 * When the attempt ended: a delivery at its last unloading (a drop held and sent out again is delivered at the second
 * try, review of L37), else when its proof was sent; a failure at its last failing status.
 */
function endedAt(outcome: DropOutcome, events: readonly { toStatus: TripStatus | null; createdAt: Date }[]): Date | null {
  const last = (pick: (s: TripStatus) => boolean) => [...events].reverse().find((e) => e.toStatus != null && pick(e.toStatus))?.createdAt ?? null;
  if (outcome === 'DONE') return last((s) => s === 'UNLOADED') ?? last((s) => s === 'POD_SUBMITTED');
  if (outcome === 'FAILED') return last((s) => FAILS.includes(s));
  return null;
}

/**
 * A route as the report reads it: each drop's outcome against its promise, and what the route cost. For one merchant
 * (`customerId`), only its own orders' drops and its share of the cost (an equal share per order on the route, as the
 * delivery cost report shares it): a route may carry other customers' orders.
 */
export function reportRoute(r: ReportRouteRow, customerId?: string): ReportRoute {
  const tripOf = new Map(r.trips.map((t) => [t.orderId, t]));
  const mine = (c: string) => customerId === undefined || c === customerId;
  const drops = r.stops.flatMap((s) => {
    const trip = tripOf.get(s.orderId);
    if (!trip || !mine(s.order.customerId)) return [];
    const status = stopStatus('DROP', trip);
    const outcome: DropOutcome = status === 'DONE' ? 'DONE' : status === 'FAILED' ? 'FAILED' : 'OPEN';
    const slot = slotOnDay(s.order.slotBookings, r.date);
    const view = slot ? bookedSlotView(slot) : null;
    return [{
      outcome, doneAt: endedAt(outcome, trip.events),
      dueBy: slot?.endsAt ?? s.order.expectedDeliveryAt, window: view ? `${view.from}-${view.to}` : null,
      failReason: outcome === 'FAILED' ? (trip.failReason ?? (trip.returnToSender ? 'RETURNED' : null)) : null,
    }];
  });
  const totalPaise = sumPaise(r.trips.map((t) => t.hirePricePaise)) + sumPaise(r.costs.map((c) => c.amountPaise));
  let costPaise = totalPaise;
  if (customerId !== undefined) {
    const customerOf = new Map(r.stops.map((s) => [s.orderId, s.order.customerId]));
    const shares = costPerOrder(Math.max(0, totalPaise), r.trips.map((t) => t.orderId));
    costPaise = sumPaise(r.trips.filter((t) => customerOf.get(t.orderId) === customerId).map((t) => shares.get(t.orderId) ?? 0));
  }
  return { hubId: r.hubId, date: r.date, startsAt: r.startsAt, costPaise, drops };
}

/** Whose report it is: hubs, one merchant's orders on them, and whether the cost figures are shown. */
export interface ReportScope {
  hubIds?: string[];
  customerId?: string;
  /** The operator's cost (supplier hire, wages) is shown to staff and to merchants delivering their own goods (FLT-3). */
  showCost: boolean;
}

/**
 * Merchant reports (PRD FLT-5): how a merchant's hubs delivered over a range of days. Staff see any hub or merchant;
 * a merchant's storefront sees only its own orders on its own hubs.
 */
@Injectable()
export class DeliveryReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async report(q: RangeQuery, scope: ReportScope) {
    const problem = reportRangeProblem(q.from, q.to);
    if (problem) throw new DomainError('BAD_RANGE', problem, 400);
    const rows = await this.prisma.route.findMany({
      where: {
        date: { gte: q.from, lte: q.to }, status: { not: 'CANCELLED' },
        ...(scope.hubIds ? { hubId: { in: scope.hubIds } } : {}),
        ...(scope.customerId ? { stops: { some: { kind: 'DROP', order: { customerId: scope.customerId } } } } : {}),
      },
      ...REPORT_ROUTE,
      orderBy: [{ date: 'desc' }, { startsAt: 'asc' }],
      take: MAX_REPORT_ROUTES + 1,
    });
    const truncated = rows.length > MAX_REPORT_ROUTES;
    const routes = rows.slice(0, MAX_REPORT_ROUTES).map((r) => reportRoute(r, scope.customerId));
    const hubIds = [...new Set(routes.map((r) => r.hubId))];
    const hubs = await this.prisma.hub.findMany({ where: { id: { in: hubIds } }, select: { id: true, code: true, name: true } });
    const hubOf = new Map(hubs.map((h) => [h.id, h]));
    const report = deliveryReport(routes);
    const cost = <T extends { costPaise: number; costPerDropPaise: number | null }>(f: T) =>
      scope.showCost ? f : { ...f, costPaise: null, costPerDropPaise: null };
    return {
      from: q.from, to: q.to, truncated, costShown: scope.showCost,
      rows: report.rows.map((row) => ({ ...cost(row), hub: hubOf.get(row.hubId) ?? null })),
      slots: report.slots, totals: cost(report.totals),
    };
  }

  /** The hubs a staff query names: one hub, a merchant's hubs (and only its orders on them), or all of them. */
  async staffScope(q: StaffReportQuery): Promise<ReportScope> {
    if (!q.hubId && !q.ownerId) return { showCost: true };
    const hubs = await this.prisma.hub.findMany({ where: { ...(q.hubId ? { id: q.hubId } : {}), ...(q.ownerId ? { ownerId: q.ownerId } : {}) }, select: { id: true } });
    return { hubIds: hubs.map((h) => h.id), customerId: q.ownerId, showCost: true };
  }

  /** A storefront's own orders on its own hubs, or on the one it names. */
  async clientScope(customerId: string, hubCode?: string): Promise<ReportScope> {
    const [hubs, customer] = await Promise.all([
      this.prisma.hub.findMany({ where: { ownerId: customerId, ...(hubCode ? { code: hubCode } : {}) }, select: { id: true } }),
      this.prisma.party.findUniqueOrThrow({ where: { id: customerId }, select: { ownStore: true } }),
    ]);
    if (hubCode && hubs.length === 0) throw new DomainError('HUB_NOT_FOUND', `No hub with the code "${hubCode}" for this customer`);
    return { hubIds: hubs.map((h) => h.id), customerId, showCost: customer.ownStore };
  }
}

@Controller()
export class DeliveryReportsController {
  constructor(private readonly reports: DeliveryReportsService) {}

  @Get('reports/deliveries')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  async staff(@Query() q: StaffReportQuery) {
    return this.reports.report(q, await this.reports.staffScope(q));
  }
}

/** The merchant's own delivery report, for its storefront or back office (PRD FLT-5). Scoped to the client's customer. */
@Controller('platform/reports')
@PlatformClient()
export class PlatformReportsController {
  constructor(private readonly reports: DeliveryReportsService) {}

  /** Counted by the platform's per-key limit, as every platform route is. */
  @Get('deliveries')
  async deliveries(@Query() q: PlatformReportQuery, @CurrentClient() client: ApiClientPrincipal) {
    return this.reports.report(q, await this.reports.clientScope(client.customerId, q.hubCode));
  }
}
