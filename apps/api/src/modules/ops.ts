import { Body, Controller, Get, HttpStatus, Injectable, Logger, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AlertStatus, Prisma, Role, RuleSeverity } from '@prisma/client';
import { IsBoolean, IsEnum, IsObject, IsOptional, IsUUID } from 'class-validator';
import type { Response } from 'express';
import { AuthUser, CurrentUser, Public, Roles } from '../common/auth';
import { PageQuery, paging } from '../common/dto';
import { DomainError, notFound } from '../common/errors';
import { capList } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { SkipRateLimit } from '../common/rate-limit';
import { APP_COMMIT, APP_VERSION } from '../common/version';
import { RedisService } from '../common/redis.service';
import { CHECKS } from '../domain/compliance';
import { indiaMonthStart } from '../domain/eway';
import { ACTIVE_TRIP_STATUSES, ON_ROAD_STATUSES, ENDED_TRIP_STATUSES } from '../domain/trip-state';
import { ApprovalsService, answer } from './approvals';
import { Notifier } from './notify';
import { SettingsService } from './settings';

/** Trips dispatched on an override, listed at once. */
const OVERRIDE_LIMIT = 200;

// ---------- compliance rules ----------

class UpdateRuleDto {
  @IsOptional() @IsEnum(RuleSeverity) severity?: RuleSeverity;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsObject() params?: Record<string, unknown>;
}
class ChecksQuery {
  @IsOptional() @IsUUID() tripId?: string;
  @IsOptional() @IsUUID() orderId?: string;
}

@Controller('compliance')
export class ComplianceController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
  ) {}

  @Get('rules')
  rules() {
    return this.prisma.complianceRule.findMany({ orderBy: { code: 'asc' } });
  }

  @Get('checks-available')
  available() {
    return Object.keys(CHECKS);
  }

  @Patch('rules/:code')
  @Roles(Role.ADMIN, Role.COMPLIANCE)
  async updateRule(@Param('code') code: string, @Body() dto: UpdateRuleDto, @CurrentUser() user: AuthUser) {
    // Loosening a legal check waits for a second person when the approvals settings say so (task L45).
    if (!(await this.prisma.complianceRule.findUnique({ where: { code }, select: { code: true } }))) throw notFound('Compliance rule');
    const what = [dto.active === undefined ? null : dto.active ? 'turn on' : 'turn off', dto.severity ? `severity ${dto.severity}` : null, dto.params ? `parameters ${JSON.stringify(dto.params).slice(0, 200)}` : null].filter(Boolean);
    return answer(await this.approvals.submit({ kind: 'COMPLIANCE_RULE', targetId: code, summary: `Compliance rule ${code}: ${what.join(', ') || 'no change'}`, payload: { ...dto } as Prisma.InputJsonObject }, user));
  }

  @Get('checks')
  checks(@Query() q: ChecksQuery) {
    if (!q.tripId && !q.orderId) throw new DomainError('FILTER_REQUIRED', 'Give tripId or orderId', 400);
    return this.prisma.complianceCheck.findMany({ where: { ...(q.tripId ? { tripId: q.tripId } : {}), ...(q.orderId ? { orderId: q.orderId } : {}) }, orderBy: { createdAt: 'desc' }, take: 500 });
  }

  @Get('overrides')
  @Roles(Role.ADMIN, Role.COMPLIANCE)
  async overrides() {
    // Newest first; an answer cut at the limit says so (X-List-Cut).
    const rows = await this.prisma.trip.findMany({
      where: { complianceOverride: { not: Prisma.AnyNull } },
      select: { id: true, tripNo: true, status: true, complianceOverride: true, createdAt: true, vehicle: { select: { regNo: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: OVERRIDE_LIMIT + 1,
    });
    return capList(rows, OVERRIDE_LIMIT);
  }
}

// ---------- alerts ----------

@Injectable()
export class AlertsService {
  private readonly logger = new Logger('Alerts');
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly notifier: Notifier,
  ) {}

  private async raise(a: { type: string; severity: string; subjectType: string; subjectId: string; message: string; dedupeKey: string }) {
    // The unique key makes repeated scans idempotent.
    const res = await this.prisma.alert.createMany({ data: [a], skipDuplicates: true });
    return res.count;
  }

  /** Scans for things a person needs to act on. Safe to run as often as you like. */
  async scan(now = new Date()): Promise<number> {
    const s = await this.settings.get();
    let raised = 0;

    const maxDays = Math.max(...s.alerts.documentExpiryDays, 0);
    const docs = await this.prisma.document.findMany({
      where: { expiresOn: { lte: new Date(now.getTime() + maxDays * 86_400_000) }, status: { not: 'REJECTED' } },
      include: { party: { select: { name: true, status: true, phone: true } }, vehicle: { select: { regNo: true, status: true, owner: { select: { phone: true } } } } },
      take: 5000,
    });
    const thresholds = [...s.alerts.documentExpiryDays].sort((a, b) => a - b);
    for (const d of docs) {
      const subjectStatus = d.vehicle?.status ?? d.party?.status;
      if (subjectStatus === 'SUSPENDED') continue;
      const daysLeft = Math.ceil((d.expiresOn!.getTime() - now.getTime()) / 86_400_000);
      const bucket = daysLeft <= 0 ? 0 : thresholds.find((t) => daysLeft <= t);
      if (bucket === undefined) continue;
      const who = d.vehicle ? `vehicle ${d.vehicle.regNo}` : (d.party?.name ?? 'party');
      // To the person, in their language: the vehicle number or their name, and the document's code (named per language).
      const subject = d.vehicle?.regNo ?? d.party?.name ?? '';
      const message = daysLeft <= 0 ? `${d.type} of ${who} has expired` : `${d.type} of ${who} expires in ${daysLeft} day(s)`;
      const related = { type: 'DOCUMENT', id: d.id };
      const isNew = await this.raise({
        type: 'DOCUMENT_EXPIRY', severity: daysLeft <= 7 ? 'HIGH' : 'MEDIUM', subjectType: d.vehicleId ? 'VEHICLE' : 'PARTY', subjectId: d.vehicleId ?? d.partyId ?? '',
        message, dedupeKey: `doc:${d.id}:${bucket}`,
      });
      raised += isNew;
      // Tell the person who can renew it, once per reminder step.
      const phone = d.vehicle?.owner.phone ?? d.party?.phone;
      if (isNew && phone && s.notifications.expiryReminders) {
        if (daysLeft <= 0) await this.notifier.send('DOCUMENT_EXPIRED', phone, { document: d.type, subject }, related);
        else await this.notifier.send('DOCUMENT_EXPIRING', phone, { document: d.type, subject, days: String(daysLeft) }, related);
      }
    }

    const ewayTrips = await this.prisma.trip.findMany({
      where: { status: { in: ON_ROAD_STATUSES }, ewayValidUntil: { lte: new Date(now.getTime() + s.eway.expiryAlertHours * 3_600_000) } },
      select: { id: true, tripNo: true, ewayValidUntil: true },
    });
    for (const t of ewayTrips) {
      const expired = t.ewayValidUntil! < now;
      raised += await this.raise({
        type: 'EWAY_EXPIRY', severity: 'HIGH', subjectType: 'TRIP', subjectId: t.id,
        message: expired ? `E-way bill for ${t.tripNo} has expired while goods are in transit` : `E-way bill for ${t.tripNo} expires at ${t.ewayValidUntil!.toISOString()}`,
        dedupeKey: `eway:${t.id}:${t.ewayValidUntil!.getTime()}:${expired ? 'expired' : 'soon'}`,
      });
    }

    const staleBefore = new Date(now.getTime() - s.alerts.staleTrackingMinutes * 60_000);
    const stale = await this.prisma.trip.findMany({
      where: { status: 'IN_TRANSIT', OR: [{ lastLocationAt: null, updatedAt: { lt: staleBefore } }, { lastLocationAt: { lt: staleBefore } }] },
      select: { id: true, tripNo: true },
    });
    const hourBucket = Math.floor(now.getTime() / (6 * 3_600_000));
    for (const t of stale) {
      raised += await this.raise({ type: 'TRACKING_STALE', severity: 'MEDIUM', subjectType: 'TRIP', subjectId: t.id, message: `No location received for ${t.tripNo} in the last ${s.alerts.staleTrackingMinutes} minutes`, dedupeKey: `stale:${t.id}:${hourBucket}` });
    }

    const late = await this.prisma.trip.findMany({ where: { status: { in: ACTIVE_TRIP_STATUSES }, plannedEndAt: { lt: now } }, select: { id: true, tripNo: true } });
    for (const t of late) {
      raised += await this.raise({ type: 'DELIVERY_LATE', severity: 'HIGH', subjectType: 'TRIP', subjectId: t.id, message: `${t.tripNo} has passed its planned delivery time`, dedupeKey: `late:${t.id}` });
    }

    // Customer complaints past the acknowledgement or resolution clock (PRD CTL-6).
    const unanswered = await this.prisma.ticket.findMany({ where: { status: 'OPEN', ackDueAt: { lt: now } }, select: { id: true, ticketNo: true }, take: 1000 });
    for (const t of unanswered) {
      raised += await this.raise({ type: 'TICKET_ACK_OVERDUE', severity: 'HIGH', subjectType: 'TICKET', subjectId: t.id, message: `Complaint ${t.ticketNo} has not been acknowledged in time`, dedupeKey: `ticket-ack:${t.id}` });
    }
    const unresolved = await this.prisma.ticket.findMany({ where: { status: { in: ['OPEN', 'ACKNOWLEDGED'] }, resolveDueAt: { lt: now } }, select: { id: true, ticketNo: true, reopenedCount: true }, take: 1000 });
    for (const t of unresolved) {
      raised += await this.raise({ type: 'TICKET_RESOLVE_OVERDUE', severity: 'HIGH', subjectType: 'TICKET', subjectId: t.id, message: `Complaint ${t.ticketNo} has passed its resolution date`, dedupeKey: `ticket-resolve:${t.id}:${t.reopenedCount}` });
    }

    // Platform drivers paid later than the payout period after delivery (PRD GIG-2; Karnataka gig-worker Act 2025, s.15).
    const payoutCutoff = new Date(now.getTime() - s.gig.payoutDays * 86_400_000);
    const unpaid = await this.prisma.trip.findMany({
      where: {
        status: { in: ['POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED'] }, ownFleet: false, supplier: { roles: { has: 'DRIVER' } }, pod: { submittedAt: { lt: payoutCutoff } },
        OR: [{ settlement: { is: null } }, { settlement: { status: { not: 'PAID' } } }],
      },
      select: { id: true, tripNo: true },
      take: 1000,
    });
    for (const t of unpaid) {
      raised += await this.raise({ type: 'PAYOUT_LATE', severity: 'HIGH', subjectType: 'TRIP', subjectId: t.id, message: `The driver of ${t.tripNo} has not been paid within ${s.gig.payoutDays} days of delivery`, dedupeKey: `payout-late:${t.id}` });
    }
    return raised;
  }

  @Cron('*/10 * * * *')
  async scheduled() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      const n = await this.scan();
      if (n) this.logger.log(`Raised ${n} new alert(s)`);
    } catch (err) {
      this.logger.error(`Alert scan failed: ${(err as Error).message}`);
    }
  }

  /** Housekeeping: expired OTPs, refresh tokens and unbooked quotes are of no further use. */
  @Cron('17 3 * * *')
  async cleanup() {
    if (process.env.NODE_ENV === 'test') return;
    const cutoff = new Date(Date.now() - 2 * 86_400_000);
    await this.prisma.otpChallenge.deleteMany({ where: { expiresAt: { lt: cutoff } } });
    await this.prisma.refreshToken.deleteMany({ where: { expiresAt: { lt: cutoff } } });
    // Quotes nobody booked; a booked quote stays with its order.
    await this.prisma.quote.deleteMany({ where: { orderId: null, expiresAt: { lt: cutoff } } });
  }
}

class AlertQuery extends PageQuery {
  @IsOptional() @IsEnum(AlertStatus) status?: AlertStatus;
}

@Controller('alerts')
export class AlertsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: AlertsService,
  ) {}

  @Get()
  async list(@Query() q: AlertQuery) {
    const where = q.status ? { status: q.status } : {};
    const [items, total] = await Promise.all([
      this.prisma.alert.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.alert.count({ where }),
    ]);
    return { items, total };
  }

  @Post('scan')
  @Roles(Role.ADMIN, Role.OPS, Role.COMPLIANCE)
  async scan() {
    return { raised: await this.alerts.scan() };
  }

  @Post(':id/ack')
  ack(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.prisma.alert.update({ where: { id }, data: { status: 'ACKNOWLEDGED', ackById: user.id, ackAt: new Date() } });
  }

  @Post(':id/resolve')
  resolve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.prisma.alert.update({ where: { id }, data: { status: 'RESOLVED', ackById: user.id, ackAt: new Date() } });
  }
}

// ---------- dashboard, audit, health ----------

@Controller()
export class ReportsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Get('reports/dashboard')
  async dashboard() {
    const now = new Date();
    // The month as the business counts it: from the 1st at midnight India time, not UTC.
    const monthStart = indiaMonthStart(now);
    const [tripsByStatus, openOrders, openAlerts, expiringDocs, pendingVerification, monthTrips, receivable, payable, overrides] = await Promise.all([
      this.prisma.trip.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.order.count({ where: { status: 'OPEN' } }),
      this.prisma.alert.count({ where: { status: 'OPEN' } }),
      this.prisma.document.count({ where: { expiresOn: { lte: new Date(now.getTime() + 30 * 86_400_000) }, status: { not: 'REJECTED' } } }),
      this.prisma.document.count({ where: { status: 'UNVERIFIED' } }),
      this.prisma.trip.aggregate({ where: { createdAt: { gte: monthStart }, status: { notIn: ENDED_TRIP_STATUSES } }, _sum: { customerPricePaise: true, hirePricePaise: true }, _count: { _all: true } }),
      this.prisma.invoice.aggregate({ where: { status: 'ISSUED' }, _sum: { totalPaise: true } }),
      this.prisma.settlement.aggregate({ where: { status: { in: ['DRAFT', 'APPROVED'] }, netPayablePaise: { gt: 0 } }, _sum: { netPayablePaise: true } }),
      this.prisma.trip.count({ where: { createdAt: { gte: monthStart }, complianceOverride: { not: Prisma.AnyNull } } }),
    ]);
    const revenue = monthTrips._sum.customerPricePaise ?? 0;
    const hire = monthTrips._sum.hirePricePaise ?? 0;
    return {
      tripsByStatus: Object.fromEntries(tripsByStatus.map((r) => [r.status, r._count._all])),
      openOrders, openAlerts, expiringDocs, pendingVerification,
      month: { trips: monthTrips._count._all, revenuePaise: revenue, hirePaise: hire, marginPaise: revenue - hire, complianceOverrides: overrides },
      receivablePaise: receivable._sum.totalPaise ?? 0,
      payablePaise: payable._sum.netPayablePaise ?? 0,
    };
  }

  @Get('audit-logs')
  @Roles(Role.ADMIN, Role.COMPLIANCE)
  async audit(@Query() q: PageQuery) {
    const [items, total] = await Promise.all([this.prisma.auditLog.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }), this.prisma.auditLog.count()]);
    // Who it was by name (a login, or a platform's API client), so the log does not show an id for a person.
    const actorIds = [...new Set(items.map((i) => i.actorId).filter((id): id is string => !!id))];
    const [users, clients] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }),
      this.prisma.apiClient.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }),
    ]);
    const names = new Map([...clients, ...users].map((a) => [a.id, a.name]));
    return { items: items.map((i) => ({ ...i, actorName: (i.actorId && names.get(i.actorId)) || null })), total };
  }

  @Public()
  @SkipRateLimit()
  @Get('health')
  async health(@Res() res: Response) {
    const [db, redis] = await Promise.all([
      this.prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
      this.redis.ping(),
    ]);
    // Redis being down degrades rate limiting to per-process counters but does not stop the service.
    // The release lets an upgrade wait for the new version to answer (PRD INS-2); a release number is not a secret.
    res.status(db ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE).json({ status: db ? (redis ? 'ok' : 'degraded') : 'down', db, redis, version: APP_VERSION, commit: APP_COMMIT });
  }
}
