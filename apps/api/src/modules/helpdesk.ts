import { Body, Controller, Get, Inject, Injectable, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { rupeesText } from '../domain/money';
import type { Response } from 'express';
import { ClaimStatus, PaymentMode, Prisma, Role, TicketCategory, TicketChannel, TicketStatus, TripStatus } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { MAX_PAISE, PageQuery, paging } from '../common/dto';
import { DomainError, conflict, forbidden, notFound } from '../common/errors';
import { LOGO_KEY } from './branding';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { financialYear, seriesNumber } from '../domain/eway';
import {
  CLAIM_CATEGORIES, CUSTOMER_TICKET_CATEGORIES, DRIVER_TICKET_CATEGORIES, ORDER_CATEGORIES, canReopen, claimCap, claimDecisionProblem, claimOutcome, claimWindowOpen, overdueClock, ticketClocks,
} from '../domain/helpdesk';
import { bookingAccount } from './booking-account';
import { sendStoredFile } from './documents';
import { FinanceService } from './finance';
import { Notifier } from './notify';
import { PushService } from './push';
import { SettingsService } from './settings';
import { ENDED_TRIP_STATUSES } from '../domain/trip-state';

type Tx = Prisma.TransactionClient;
const STAFF_DESK: Role[] = [Role.ADMIN, Role.OPS, Role.FINANCE];
const MAX_FILES = 10;
/** ₹2 crore, the largest declared value (BKG-12); in paise it fits the database. */
const MAX_CLAIM_RUPEES = 20_000_000;
/** Trip statuses once the goods are on board: a damage or loss claim can be made from LOADED on. */
const CARRIED: TripStatus[] = ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING', 'RETURNED', 'POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED'];
const IST_OFFSET_MS = 330 * 60_000;
const rupees = rupeesText;

class NewTicketDto {
  @IsEnum(TicketCategory) category: TicketCategory;
  @IsOptional() @IsUUID() orderId?: string;
  @IsOptional() @IsString() @MaxLength(120) subject?: string;
  @IsString() @MinLength(10) @MaxLength(3000) description: string;
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_FILES) @IsUUID('4', { each: true }) fileIds?: string[];
  /** For a damage or loss claim: what the customer asks for, in rupees (SAF-6). */
  @IsOptional() @IsInt() @Min(1) @Max(MAX_CLAIM_RUPEES) claimedRupees?: number;
}

class StaffTicketDto extends NewTicketDto {
  @IsUUID() customerId: string;
  @IsIn(['PHONE', 'EMAIL']) channel: 'PHONE' | 'EMAIL';
}

class ReplyDto {
  @IsString() @MinLength(1) @MaxLength(3000) body: string;
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_FILES) @IsUUID('4', { each: true }) fileIds?: string[];
}

class StaffReplyDto extends ReplyDto {
  /** A note for staff only. */
  @IsOptional() @IsBoolean() internal?: boolean;
}

class ResolveDto {
  @IsString() @MinLength(5) @MaxLength(2000) resolution: string;
}

class AssignDto {
  @IsOptional() @IsUUID() userId?: string;
}

class DecideClaimDto {
  @IsInt() @Min(0) @Max(MAX_PAISE) approvedPaise: number;
  @IsString() @MinLength(5) @MaxLength(2000) note: string;
  /** Approve more than the liability cap (admin only). */
  @IsOptional() @IsBoolean() aboveCap?: boolean;
}

class SettleClaimDto {
  @IsIn(['BANK', 'UPI', 'CASH']) mode: 'BANK' | 'UPI' | 'CASH';
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
  /** Taken back from the supplier's settlement for the trip, when the loss was theirs. */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) recoverPaise?: number;
}

class TicketQuery extends PageQuery {
  @IsOptional() @IsEnum(TicketStatus) status?: TicketStatus;
  @IsOptional() @IsEnum(TicketCategory) category?: TicketCategory;
  @IsOptional() @IsIn(['ACK', 'RESOLVE', 'ANY']) overdue?: 'ACK' | 'RESOLVE' | 'ANY';
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsUUID() orderId?: string;
  @IsOptional() @IsIn(['true', 'false']) forDriver?: 'true' | 'false';
}

class MyTicketQuery extends PageQuery {
  @IsOptional() @IsEnum(TicketStatus) status?: TicketStatus;
}

const TICKET_INCLUDE = {
  order: { select: { id: true, orderNo: true, status: true } },
  claim: true,
} satisfies Prisma.TicketInclude;

/**
 * The customer help desk (PRD CTL-6, SAF-6): tickets per booking with the acknowledgement and resolution clocks, and
 * damage and loss claims against the liability cap, settled with a ledger posting.
 */
/** Whom a driver can reach: the named contact and the dispute committee, and the Board after them (ss.17, 18, 22). */
function driverContact(gig: { supportName: string; supportPhone: string; supportEmail: string; disputeCommittee: string; boardContact: string }) {
  return {
    support: gig.supportName ? { name: gig.supportName, phone: gig.supportPhone || null, email: gig.supportEmail || null } : null,
    disputeCommittee: gig.disputeCommittee || null, board: gig.boardContact || null,
  };
}

@Injectable()
export class HelpdeskService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly finance: FinanceService,
    private readonly notifier: Notifier,
    private readonly push: PushService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  // ---- opening a ticket ----

  async openByCustomer(user: AuthUser, dto: NewTicketDto) {
    if (!CUSTOMER_TICKET_CATEGORIES.includes(dto.category)) throw new DomainError('WRONG_CATEGORY', 'Choose what the complaint is about from the list', 422);
    const { party } = await bookingAccount(this.prisma, user.id);
    return this.open(party.id, dto, user, TicketChannel.APP);
  }

  /** A driver's grievance for the dispute committee (s.22): its action report is due within the gig
   * `disputeReportDays` setting (14 days by default, as the Act requires). */
  async openByDriver(user: AuthUser, dto: NewTicketDto) {
    if (!(DRIVER_TICKET_CATEGORIES as readonly string[]).includes(dto.category)) throw new DomainError('WRONG_CATEGORY', 'Choose what the grievance is about from the list', 422);
    if (dto.orderId || dto.claimedRupees) throw new DomainError('NOT_FOR_DRIVERS', 'A grievance names no booking or claim amount; describe it in the text', 422);
    if (!user.partyId) throw forbidden();
    return this.open(user.partyId, dto, user, TicketChannel.APP, true);
  }

  /** The party a login acts for at the desk: a customer's booking account, or the driver's own party. */
  private async partyOf(user: AuthUser): Promise<string> {
    if (user.role === Role.CUSTOMER) return (await bookingAccount(this.prisma, user.id)).party.id;
    if (!user.partyId) throw forbidden();
    return user.partyId;
  }

  async openByStaff(dto: StaffTicketDto, user: AuthUser) {
    const party = await this.prisma.party.findUnique({ where: { id: dto.customerId } });
    if (!party || !party.roles.includes('CUSTOMER')) throw notFound('Customer');
    return this.open(party.id, dto, user, dto.channel);
  }

  private async open(partyId: string, dto: NewTicketDto, user: AuthUser, channel: TicketChannel, forDriver = false) {
    const { helpdesk, bookingRules, gig } = await this.settings.get();
    const needsOrder = (ORDER_CATEGORIES as readonly string[]).includes(dto.category);
    if (needsOrder && !dto.orderId) throw new DomainError('ORDER_REQUIRED', 'Choose the booking this is about', 422);
    const order = dto.orderId
      ? await this.prisma.order.findFirst({ where: { id: dto.orderId, customerId: partyId }, include: { trips: { where: { status: { notIn: ENDED_TRIP_STATUSES } }, orderBy: { createdAt: 'desc' }, take: 1, include: { pod: true } } } })
      : null;
    if (dto.orderId && !order) throw notFound('Order');
    const isClaim = (CLAIM_CATEGORIES as readonly string[]).includes(dto.category);
    if (isClaim && !dto.claimedRupees) throw new DomainError('CLAIM_AMOUNT_REQUIRED', 'Say how much the damage or loss is worth', 422);
    if (!isClaim && dto.claimedRupees) throw new DomainError('NOT_A_CLAIM', 'Only a damage or loss ticket carries a claim amount', 422);
    if (isClaim && order) {
      const trip = order.trips[0];
      if (!trip || !CARRIED.includes(trip.status)) throw new DomainError('NOTHING_CARRIED', 'A claim is made once the goods have been picked up', 422);
      // The window runs from delivery (or the goods' return); goods still on the road or lost keep it open.
      const from = trip.pod?.submittedAt ?? (await this.statusAt(trip.id, 'UNLOADED')) ?? (await this.statusAt(trip.id, 'RETURNED'));
      if (from && !claimWindowOpen(from, new Date(), helpdesk.claimDays)) throw new DomainError('CLAIM_WINDOW_CLOSED', `Claims are made within ${helpdesk.claimDays} days of delivery`, 422);
    }
    const staffEntered = channel !== TicketChannel.APP;
    const files = await this.ownFiles(dto.fileIds ?? [], user, staffEntered ? { partyId, orderId: order?.id ?? null } : null);
    const now = new Date();
    const clocks = ticketClocks(now, forDriver ? { ...helpdesk, resolveDays: Math.min(helpdesk.resolveDays, gig.disputeReportDays) } : helpdesk);
    const subject = (dto.subject?.trim() || dto.description.trim().split('\n')[0]).slice(0, 120);
    const ticket = await this.prisma.$transaction(async (tx) => {
      // One open claim per booking, checked under a lock on the booking so a double submit cannot make two.
      if (isClaim && order) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'claim:' + order.id}))`;
        if (await tx.damageClaim.count({ where: { orderId: order.id, status: { not: 'REJECTED' } } })) throw conflict('CLAIM_EXISTS', 'There is already a claim on this booking; add to that ticket');
      }
      const fy = financialYear(now);
      const ticketNo = seriesNumber('TKT', fy, await this.prisma.nextCounter(tx, `TKT/${fy}`));
      const created = await tx.ticket.create({
        data: {
          ticketNo, partyId, orderId: order?.id ?? null, category: dto.category, channel, subject, createdById: user.id, forDriver, ...clocks,
          ...(staffEntered ? { status: TicketStatus.ACKNOWLEDGED, acknowledgedAt: now, acknowledgedById: user.id } : {}),
          messages: { create: { authorId: user.id, side: channel === TicketChannel.APP ? (forDriver ? 'DRIVER' : 'CUSTOMER') : 'STAFF', body: dto.description.trim(), fileIds: files } },
        },
      });
      if (isClaim && order) {
        await tx.damageClaim.create({
          data: {
            ticketId: created.id, orderId: order.id, claimedPaise: dto.claimedRupees! * 100, capPaise: claimCap(order, bookingRules.liabilityFreightMultiple),
            declaredValueRupees: order.declaredValueRupees, carrierRisk: order.carrierRisk,
          },
        });
      }
      return created;
    });
    await this.tellCustomer(partyId, 'TICKET_RECEIVED', { ticketNo: ticket.ticketNo, hours: String(helpdesk.ackHours), days: String(helpdesk.resolveDays) }, ticket.id);
    return this.view(ticket.id, staffEntered);
  }

  /** When the trip first reached a status, from its events. */
  private async statusAt(tripId: string, status: TripStatus): Promise<Date | null> {
    const e = await this.prisma.tripEvent.findFirst({ where: { tripId, toStatus: status }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
    return e?.createdAt ?? null;
  }

  /**
   * Files attached to a ticket. A customer or driver attaches their own uploads; staff attach their own, the ticket
   * customer's, or files on the booking's trips, never an unrelated file.
   */
  private async ownFiles(ids: string[], user: AuthUser, staffScope: { partyId: string; orderId: string | null } | null = null) {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    let allowed: Prisma.StoredFileWhereInput = { uploadedById: user.id };
    if (staffScope) {
      const logins = await this.prisma.user.findMany({ where: { partyId: staffScope.partyId }, select: { id: true } });
      const trips = staffScope.orderId ? await this.prisma.trip.findMany({ where: { orderId: staffScope.orderId }, select: { id: true } }) : [];
      allowed = { OR: [{ uploadedById: { in: [user.id, ...logins.map((l) => l.id)] } }, ...(trips.length ? [{ tripId: { in: trips.map((t) => t.id) } }] : [])] };
    }
    const found = await this.prisma.storedFile.count({ where: { AND: [{ id: { in: unique } }, allowed] } });
    if (found !== unique.length) throw new DomainError('BAD_FILE', 'Attach only files you uploaded or files on this booking', 422);
    // The logo is public; a ticket's files are not, so one file is never both.
    const logo = await this.prisma.setting.findUnique({ where: { key: LOGO_KEY } });
    const logoId = (logo?.value as { fileId?: string | null } | null)?.fileId;
    if (logoId && unique.includes(logoId)) throw conflict('FILE_IN_USE', 'That file is the booking app logo; attach a copy uploaded on its own');
    return unique;
  }

  // ---- reading ----

  private async view(id: string, staff: boolean) {
    const t = await this.prisma.ticket.findUniqueOrThrow({
      where: { id },
      include: { ...TICKET_INCLUDE, messages: { where: staff ? {} : { internal: false }, orderBy: { createdAt: 'asc' } } },
    });
    const overdue = overdueClock(t, new Date());
    const claim = t.claim && {
      status: t.claim.status, claimedPaise: t.claim.claimedPaise, capPaise: t.claim.capPaise, declaredValueRupees: t.claim.declaredValueRupees, carrierRisk: t.claim.carrierRisk,
      approvedPaise: t.claim.approvedPaise, decisionNote: t.claim.decisionNote, decidedAt: t.claim.decidedAt, settledAt: t.claim.settledAt, paidMode: t.claim.paidMode,
      // Who decided it: the desk does not offer paying to that person (maker-checker, refused in `settleClaim` too).
      ...(staff ? { recoveredPaise: t.claim.recoveredPaise, paidReference: t.claim.paidReference, decidedById: t.claim.decidedById } : {}),
    };
    return {
      id: t.id, ticketNo: t.ticketNo, category: t.category, channel: t.channel, subject: t.subject, status: t.status, order: t.order,
      ackDueAt: t.ackDueAt, resolveDueAt: t.resolveDueAt, acknowledgedAt: t.acknowledgedAt, resolvedAt: t.resolvedAt, resolution: t.resolution, closedAt: t.closedAt,
      createdAt: t.createdAt, overdue, claim, forDriver: t.forDriver,
      ...(staff ? { partyId: t.partyId, assignedToId: t.assignedToId, reopenedCount: t.reopenedCount } : {}),
      messages: t.messages.map((m) => ({ id: m.id, side: m.side, body: m.body, fileIds: m.fileIds, at: m.createdAt, ...(staff ? { internal: m.internal, authorId: m.authorId } : {}) })),
    };
  }

  private async customerTicket(user: AuthUser, id: string) {
    const partyId = await this.partyOf(user);
    const t = await this.prisma.ticket.findFirst({ where: { id, partyId, forDriver: user.role !== Role.CUSTOMER } });
    if (!t) throw notFound('Ticket');
    return t;
  }

  async mine(user: AuthUser, q: MyTicketQuery) {
    const forDriver = user.role !== Role.CUSTOMER;
    const where: Prisma.TicketWhereInput = { partyId: await this.partyOf(user), forDriver, ...(q.status ? { status: q.status } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.ticket.findMany({ where, include: TICKET_INCLUDE, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.ticket.count({ where }),
    ]);
    const { gig } = await this.settings.get();
    if (forDriver) {
      return {
        items: rows.map((t) => ({ id: t.id, ticketNo: t.ticketNo, category: t.category, subject: t.subject, status: t.status, createdAt: t.createdAt, resolveDueAt: t.resolveDueAt })),
        total,
        // The named contact and committee, and the Board if the committee's answer does not settle it (ss.17, 18, 22).
        contact: driverContact(gig),
      };
    }
    return {
      items: rows.map((t) => ({ id: t.id, ticketNo: t.ticketNo, category: t.category, subject: t.subject, status: t.status, order: t.order, createdAt: t.createdAt, resolveDueAt: t.resolveDueAt, claimStatus: t.claim?.status ?? null })),
      total,
      grievanceOfficer: await this.grievanceOfficer(),
    };
  }

  /** A file on the customer's own ticket, from a message they can see (not a staff note). */
  async myFile(user: AuthUser, id: string, fileId: string, res: Response) {
    await this.customerTicket(user, id);
    const shown = await this.prisma.ticketMessage.count({ where: { ticketId: id, internal: false, fileIds: { has: fileId } } });
    const file = shown ? await this.prisma.storedFile.findUnique({ where: { id: fileId } }) : null;
    if (!file) throw notFound('File');
    sendStoredFile(res, file, this.config.storageDir);
  }

  async mineOne(user: AuthUser, id: string) {
    await this.customerTicket(user, id);
    // A driver's grievance goes to the dispute committee, then the Board; a customer's to the grievance officer.
    if (user.role !== Role.CUSTOMER) return { ...(await this.view(id, false)), contact: driverContact((await this.settings.get()).gig) };
    return { ...(await this.view(id, false)), grievanceOfficer: await this.grievanceOfficer() };
  }

  /** Where to go if the desk does not resolve it (Consumer Protection (E-Commerce) Rules 2020, r.4(4)). */
  private async grievanceOfficer() {
    const { company } = await this.settings.get();
    return company.grievanceOfficerName ? { name: company.grievanceOfficerName, phone: company.grievanceOfficerPhone || null, email: company.grievanceOfficerEmail || null } : null;
  }

  async list(q: TicketQuery) {
    const now = new Date();
    const overdue: Prisma.TicketWhereInput =
      q.overdue === 'ACK' ? { status: 'OPEN', ackDueAt: { lt: now } }
      : q.overdue === 'RESOLVE' ? { status: { in: ['OPEN', 'ACKNOWLEDGED'] }, resolveDueAt: { lt: now } }
      : q.overdue === 'ANY' ? { OR: [{ status: 'OPEN', ackDueAt: { lt: now } }, { status: { in: ['OPEN', 'ACKNOWLEDGED'] }, resolveDueAt: { lt: now } }] }
      : {};
    const where: Prisma.TicketWhereInput = {
      AND: [overdue, q.status ? { status: q.status } : {}],
      ...(q.category ? { category: q.category } : {}),
      ...(q.customerId ? { partyId: q.customerId } : {}), ...(q.orderId ? { orderId: q.orderId } : {}),
      ...(q.forDriver ? { forDriver: q.forDriver === 'true' } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.ticket.findMany({ where, include: { ...TICKET_INCLUDE, party: { select: { id: true, name: true } } }, orderBy: [{ resolveDueAt: 'asc' }, { id: 'asc' }], ...paging(q) }),
      this.prisma.ticket.count({ where }),
    ]);
    return {
      items: rows.map((t) => ({
        id: t.id, ticketNo: t.ticketNo, category: t.category, channel: t.channel, subject: t.subject, status: t.status, customer: t.party, order: t.order,
        ackDueAt: t.ackDueAt, resolveDueAt: t.resolveDueAt, assignedToId: t.assignedToId, overdue: overdueClock(t, now), claimStatus: t.claim?.status ?? null, createdAt: t.createdAt, forDriver: t.forDriver,
      })),
      total,
    };
  }

  async staffOne(id: string) {
    if (!(await this.prisma.ticket.count({ where: { id } }))) throw notFound('Ticket');
    return this.view(id, true);
  }

  // ---- conversation ----

  async customerReply(user: AuthUser, id: string, dto: ReplyDto) {
    const t = await this.customerTicket(user, id);
    if (t.status === 'CLOSED') throw conflict('TICKET_CLOSED', 'This ticket is closed. Open a new one.');
    if (t.status === 'RESOLVED') throw conflict('TICKET_RESOLVED', 'This ticket is resolved. Reopen it to add more.');
    const files = await this.ownFiles(dto.fileIds ?? [], user);
    await this.prisma.ticketMessage.create({ data: { ticketId: id, authorId: user.id, side: user.role === Role.CUSTOMER ? 'CUSTOMER' : 'DRIVER', body: dto.body.trim(), fileIds: files } });
    return this.view(id, false);
  }

  /** A staff reply acknowledges an open ticket; an internal note does not, and the customer never sees it. */
  async staffReply(id: string, dto: StaffReplyDto, user: AuthUser) {
    const scope = await this.prisma.ticket.findUnique({ where: { id }, select: { partyId: true, orderId: true } });
    if (!scope) throw notFound('Ticket');
    const files = await this.ownFiles(dto.fileIds ?? [], user, scope);
    const t = await this.prisma.$transaction(async (tx) => {
      const t = await this.lock(tx, id);
      if (t.status === 'CLOSED') throw conflict('TICKET_CLOSED', 'This ticket is closed');
      await tx.ticketMessage.create({ data: { ticketId: id, authorId: user.id, side: 'STAFF', body: dto.body.trim(), fileIds: files, internal: !!dto.internal } });
      if (!dto.internal && t.status === 'OPEN') await this.markAcknowledged(tx, id, user.id);
      return t;
    });
    if (!dto.internal) await this.tellCustomer(t.partyId, 'TICKET_REPLY', { ticketNo: t.ticketNo }, id);
    return this.view(id, true);
  }

  async acknowledge(id: string, user: AuthUser) {
    const t = await this.prisma.$transaction(async (tx) => {
      const t = await this.lock(tx, id);
      if (t.status !== 'OPEN') return null;
      await this.markAcknowledged(tx, id, user.id);
      return t;
    });
    if (t) await this.tellCustomer(t.partyId, 'TICKET_ACKNOWLEDGED', { ticketNo: t.ticketNo }, id);
    return this.view(id, true);
  }

  private markAcknowledged(tx: Tx, id: string, userId: string) {
    return tx.ticket.update({ where: { id }, data: { status: 'ACKNOWLEDGED', acknowledgedAt: new Date(), acknowledgedById: userId, assignedToId: undefined } });
  }

  async assign(id: string, dto: AssignDto, user: AuthUser) {
    const to = dto.userId ?? user.id;
    const staff = await this.prisma.user.findUnique({ where: { id: to }, select: { role: true, active: true } });
    if (!staff?.active || !STAFF_DESK.includes(staff.role)) throw new DomainError('NOT_STAFF', 'Assign the ticket to an active admin, operations or finance login', 422);
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, id);
      await tx.ticket.update({ where: { id }, data: { assignedToId: to } });
    });
    return this.view(id, true);
  }

  /** Resolves the ticket with what was done. A claim must be decided first. */
  async resolve(id: string, dto: ResolveDto, user: AuthUser) {
    const t = await this.prisma.$transaction(async (tx) => {
      const t = await this.lock(tx, id);
      if (t.status === 'RESOLVED' || t.status === 'CLOSED') throw conflict('TICKET_RESOLVED', 'This ticket is already resolved');
      const claim = await tx.damageClaim.findUnique({ where: { ticketId: id } });
      if (claim && claim.status === 'SUBMITTED') throw conflict('CLAIM_UNDECIDED', 'Decide the claim before resolving the ticket');
      const now = new Date();
      await tx.ticket.update({ where: { id }, data: { status: 'RESOLVED', resolvedAt: now, resolution: dto.resolution.trim(), acknowledgedAt: t.acknowledgedAt ?? now, acknowledgedById: t.acknowledgedById ?? user.id } });
      await tx.ticketMessage.create({ data: { ticketId: id, authorId: user.id, side: 'STAFF', body: dto.resolution.trim(), fileIds: [] } });
      return t;
    });
    await this.tellCustomer(t.partyId, 'TICKET_RESOLVED', { ticketNo: t.ticketNo }, id);
    return this.view(id, true);
  }

  /** The customer is not satisfied: the ticket opens again, for `reopenDays` after it was resolved. */
  async reopen(user: AuthUser, id: string, dto: ReplyDto) {
    const { helpdesk } = await this.settings.get();
    await this.customerTicket(user, id);
    const files = await this.ownFiles(dto.fileIds ?? [], user);
    await this.prisma.$transaction(async (tx) => {
      const t = await this.lock(tx, id);
      if (t.status !== 'RESOLVED') throw conflict('NOT_RESOLVED', 'Only a resolved ticket can be reopened');
      if (!canReopen(t.resolvedAt, new Date(), helpdesk.reopenDays)) throw conflict('REOPEN_CLOSED', `A ticket can be reopened within ${helpdesk.reopenDays} days of being resolved. Open a new one.`);
      await tx.ticket.update({ where: { id }, data: { status: 'ACKNOWLEDGED', resolvedAt: null, resolution: null, reopenedCount: { increment: 1 } } });
      await tx.ticketMessage.create({ data: { ticketId: id, authorId: user.id, side: user.role === Role.CUSTOMER ? 'CUSTOMER' : 'DRIVER', body: dto.body.trim(), fileIds: files } });
    });
    return this.view(id, false);
  }

  /** The customer confirms it is sorted, which closes it. */
  async close(user: AuthUser, id: string) {
    await this.customerTicket(user, id);
    await this.prisma.$transaction(async (tx) => {
      const t = await this.lock(tx, id);
      if (t.status === 'CLOSED') return;
      if (t.status !== 'RESOLVED') throw conflict('NOT_RESOLVED', 'Only a resolved ticket can be closed');
      await tx.ticket.update({ where: { id }, data: { status: 'CLOSED', closedAt: new Date() } });
    });
    return this.view(id, false);
  }

  private async lock(tx: Tx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM "Ticket" WHERE "id" = ${id} FOR UPDATE`;
    const t = await tx.ticket.findUnique({ where: { id } });
    if (!t) throw notFound('Ticket');
    return t;
  }

  // ---- claims (SAF-6) ----

  async decideClaim(id: string, dto: DecideClaimDto, user: AuthUser) {
    if (dto.aboveCap && user.role !== Role.ADMIN) throw new DomainError('ADMIN_ONLY', 'Only an admin approves more than the liability cap', 403);
    const t = await this.prisma.$transaction(async (tx) => {
      const t = await this.lock(tx, id);
      const claim = await tx.damageClaim.findUnique({ where: { ticketId: id } });
      if (!claim) throw notFound('Claim');
      if (claim.status !== 'SUBMITTED') throw conflict('CLAIM_DECIDED', 'This claim has already been decided');
      const problem = claimDecisionProblem({ claimedPaise: claim.claimedPaise, approvedPaise: dto.approvedPaise, capPaise: claim.capPaise, aboveCap: !!dto.aboveCap });
      if (problem) throw new DomainError('BAD_DECISION', problem, 422, { capPaise: claim.capPaise, claimedPaise: claim.claimedPaise });
      const status: ClaimStatus = claimOutcome(claim.claimedPaise, dto.approvedPaise);
      await tx.damageClaim.update({ where: { ticketId: id }, data: { status, approvedPaise: dto.approvedPaise, decisionNote: dto.note.trim(), decidedById: user.id, decidedAt: new Date() } });
      if (t.status === 'OPEN') await this.markAcknowledged(tx, id, user.id);
      await tx.ticketMessage.create({ data: { ticketId: id, authorId: user.id, side: 'STAFF', body: `Claim ${status === 'REJECTED' ? 'rejected' : `approved for ${rupees(dto.approvedPaise)}`}: ${dto.note.trim()}`, fileIds: [] } });
      return t;
    });
    await this.tellCustomer(t.partyId, 'TICKET_REPLY', { ticketNo: t.ticketNo }, id);
    return this.view(id, true);
  }

  /**
   * Pays an approved claim: the payment is posted to the ledger (claims expense against the bank), and what is taken
   * back from the supplier becomes a deduction on their settlement for the trip.
   */
  async settleClaim(id: string, dto: SettleClaimDto, user: AuthUser) {
    const t = await this.prisma.$transaction(async (tx) => {
      const t = await this.lock(tx, id);
      const claim = await tx.damageClaim.findUnique({ where: { ticketId: id } });
      if (!claim) throw notFound('Claim');
      if (claim.status !== 'APPROVED' && claim.status !== 'PART_APPROVED') throw conflict('CLAIM_NOT_APPROVED', claim.status === 'SETTLED' ? 'This claim is already paid' : 'Only an approved claim is paid');
      if (claim.decidedById === user.id) throw new DomainError('MAKER_CHECKER', 'A claim must be paid by someone other than the person who approved it', 403);
      const amount = claim.approvedPaise!;
      if (dto.mode === 'CASH') await this.cashCapCheck(tx, t.partyId, amount);
      const recover = dto.recoverPaise ?? 0;
      if (recover > amount) throw new DomainError('BAD_RECOVERY', 'Cannot take back more from the supplier than the claim pays', 422);
      const trip = await tx.trip.findFirst({ where: { orderId: claim.orderId, status: { notIn: ENDED_TRIP_STATUSES } }, orderBy: { createdAt: 'desc' }, include: { settlement: true } });
      if (recover > 0) {
        if (!trip) throw new DomainError('NO_TRIP', 'There is no trip to recover from', 422);
        await this.recoverFromSupplier(tx, trip, recover, t.ticketNo, user);
      }
      const account = dto.mode === 'CASH' ? 'CASH' : 'BANK';
      await this.finance.post(tx, trip?.id ?? null, `Damage claim ${t.ticketNo} paid`, [
        { account: 'CLAIMS_EXPENSE', partyId: t.partyId, debit: amount },
        { account, credit: amount },
      ]);
      await tx.damageClaim.update({ where: { ticketId: id }, data: { status: 'SETTLED', recoveredPaise: recover, paidMode: dto.mode as PaymentMode, paidReference: dto.reference ?? null, settledById: user.id, settledAt: new Date() } });
      await tx.ticketMessage.create({ data: { ticketId: id, authorId: user.id, side: 'STAFF', body: `Claim paid: ${rupees(amount)} by ${dto.mode.toLowerCase()}${dto.reference ? ` (${dto.reference})` : ''}.`, fileIds: [] } });
      return t;
    });
    await this.tellCustomer(t.partyId, 'TICKET_REPLY', { ticketNo: t.ticketNo }, id);
    return this.view(id, true);
  }

  /** Cash paid to one customer for claims in a day stays within the install's cash cap (PAY-1). */
  private async cashCapCheck(tx: Tx, partyId: string, amount: number) {
    const { cash } = await this.settings.get();
    const now = Date.now();
    const dayStart = new Date(Math.floor((now + IST_OFFSET_MS) / 86_400_000) * 86_400_000 - IST_OFFSET_MS);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'claim-cash:' + partyId}))`;
    const paid = await tx.damageClaim.aggregate({ where: { paidMode: 'CASH', settledAt: { gte: dayStart }, ticket: { partyId } }, _sum: { approvedPaise: true } });
    if ((paid._sum.approvedPaise ?? 0) + amount > cash.dailyCapPaise) {
      throw new DomainError('CASH_CAP', `Cash paid to this customer today would exceed the daily cap of ${rupeesText(cash.dailyCapPaise)}. Pay by bank or UPI.`);
    }
  }

  /**
   * Takes part of a claim back from the trip's supplier: a deduction on their draft settlement, up to what that
   * settlement can absorb; once the settlement is approved or the trip closed, a receivable from the supplier.
   */
  private async recoverFromSupplier(tx: Tx, trip: Prisma.TripGetPayload<{ include: { settlement: true } }>, recover: number, ticketNo: string, user: AuthUser) {
    const locked = trip.status === 'CLOSED' || (trip.settlement !== null && trip.settlement.status !== 'DRAFT');
    if (locked) {
      await this.finance.post(tx, trip.id, `Damage claim ${ticketNo}: recoverable from the supplier`, [
        { account: 'SUPPLIER_RECOVERABLE', partyId: trip.supplierId, debit: recover },
        { account: 'CLAIMS_EXPENSE', credit: recover },
      ]);
      return;
    }
    const charges = await tx.tripCharge.findMany({ where: { tripId: trip.id, side: 'SUPPLIER' }, select: { effect: true, amountPaise: true } });
    const sum = (effect: string) => charges.filter((c) => c.effect === effect).reduce((a, c) => a + c.amountPaise, 0);
    const maxPaise = Math.max(0, trip.hirePricePaise + sum('ADD') - sum('DEDUCT'));
    if (recover > maxPaise) throw new DomainError('BAD_RECOVERY', 'The supplier\'s settlement for this trip cannot absorb that much', 422, { maxPaise });
    await this.finance.addChargeIn(tx, trip.id, { side: 'SUPPLIER', effect: 'DEDUCT', kind: 'DAMAGE_RECOVERY', amountPaise: recover, note: `Damage claim ${ticketNo}` }, user);
  }

  /**
   * A certificate of facts for the customer's own insurer (SAF-6): the booking, the trip, what the receiver noted at
   * delivery, the photos on record, the declared value and liability, and the decision so far.
   */
  async certificate(id: string, user: AuthUser | null) {
    const t = await this.prisma.ticket.findUnique({ where: { id }, include: { claim: true, party: { select: { name: true, gstin: true } } } });
    if (!t || !t.claim) throw notFound('Claim');
    if (user) {
      const { party } = await bookingAccount(this.prisma, user.id);
      if (party.id !== t.partyId) throw notFound('Claim');
    }
    const order = await this.prisma.order.findUniqueOrThrow({
      where: { id: t.claim.orderId },
      include: { trips: { where: { status: { notIn: ENDED_TRIP_STATUSES } }, orderBy: { createdAt: 'desc' }, take: 1, include: { pod: true, vehicle: { select: { regNo: true } } } } },
    });
    const trip = order.trips[0] ?? null;
    const photos = trip ? await this.prisma.storedFile.count({ where: { tripId: trip.id, mime: { startsWith: 'image/' } } }) : 0;
    const sent = await this.prisma.ticketMessage.findMany({ where: { ticketId: id, internal: false, side: 'CUSTOMER' }, select: { fileIds: true } });
    const sentIds = [...new Set(sent.flatMap((m) => m.fileIds))];
    const customerPhotos = sentIds.length ? await this.prisma.storedFile.count({ where: { id: { in: sentIds }, mime: { startsWith: 'image/' } } }) : 0;
    const [loadedAt, unloadedAt] = trip ? await Promise.all([this.statusAt(trip.id, 'LOADED'), this.statusAt(trip.id, 'UNLOADED')]) : [null, null];
    const { company } = await this.settings.get();
    return {
      issuedAt: new Date(), issuedBy: { name: company.legalName || company.name, address: company.address, gstin: company.gstin || null },
      ticketNo: t.ticketNo, customer: t.party.name, category: t.category,
      order: { orderNo: order.orderNo, bookedAt: order.createdAt, from: `${order.pickupName}, ${order.pickupAddress}, ${order.pickupCity}`, to: `${order.dropName}, ${order.dropAddress}, ${order.dropCity}`, material: order.material, weightKg: order.weightKg, packages: order.packages, freightPaise: order.pricePaise },
      trip: trip && {
        tripNo: trip.tripNo, lrNumber: trip.lrNumber, vehicleRegNo: trip.vehicle?.regNo ?? null, status: trip.status, loadedAt, unloadedAt,
        delivery: trip.pod && { receiverName: trip.pod.receiverName, at: trip.pod.submittedAt, codeConfirmed: trip.pod.otpVerified, remarks: trip.pod.remarks, shortageNote: trip.pod.shortageNote, verifiedAt: trip.pod.verifiedAt },
        photosOnRecord: photos,
      },
      liability: { declaredValueRupees: t.claim.declaredValueRupees, carrierRisk: t.claim.carrierRisk, capPaise: t.claim.capPaise },
      customerPhotos,
      claim: { claimedPaise: t.claim.claimedPaise, status: t.claim.status, approvedPaise: t.claim.approvedPaise, decision: t.claim.decisionNote, decidedAt: t.claim.decidedAt, paidAt: t.claim.settledAt },
    };
  }

  private async tellCustomer(partyId: string, kind: 'TICKET_RECEIVED' | 'TICKET_ACKNOWLEDGED' | 'TICKET_REPLY' | 'TICKET_RESOLVED', params: Record<string, string>, ticketId: string) {
    try {
      const party = await this.prisma.party.findUniqueOrThrow({ where: { id: partyId }, select: { phone: true } });
      if (party.phone) await this.notifier.send(kind, party.phone, params, { type: 'TICKET', id: ticketId });
      const ticket = await this.prisma.ticket.findUnique({ where: { id: ticketId }, select: { forDriver: true } });
      this.push.later(await this.push.loginsOf(partyId, ticket?.forDriver ? [Role.DRIVER, Role.SUPPLIER] : [Role.CUSTOMER]), kind, params, null);
    } catch {
      /* best effort: the ticket is saved either way and the app shows it */
    }
  }
}

@Controller()
export class HelpdeskController {
  constructor(private readonly desk: HelpdeskService) {}

  // customers

  @Post('booking/tickets')
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'ticket-open', limit: 10, windowSec: 86_400, by: 'user' })
  open(@CurrentUser() user: AuthUser, @Body() dto: NewTicketDto) {
    return this.desk.openByCustomer(user, dto);
  }

  @Get('booking/tickets')
  @Roles(Role.CUSTOMER)
  mine(@CurrentUser() user: AuthUser, @Query() q: MyTicketQuery) {
    return this.desk.mine(user, q);
  }

  @Get('booking/tickets/:id')
  @Roles(Role.CUSTOMER)
  mineOne(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.desk.mineOne(user, id);
  }

  @Post('booking/tickets/:id/messages')
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'ticket-reply', limit: 30, windowSec: 3600, by: 'user' })
  reply(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReplyDto) {
    return this.desk.customerReply(user, id, dto);
  }

  @Post('booking/tickets/:id/reopen')
  @Roles(Role.CUSTOMER)
  reopen(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReplyDto) {
    return this.desk.reopen(user, id, dto);
  }

  @Post('booking/tickets/:id/close')
  @Roles(Role.CUSTOMER)
  close(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.desk.close(user, id);
  }

  @Get('booking/tickets/:id/files/:fileId')
  @Roles(Role.CUSTOMER)
  myFile(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string, @Res() res: Response) {
    return this.desk.myFile(user, id, fileId, res);
  }

  @Get('booking/tickets/:id/certificate')
  @Roles(Role.CUSTOMER)
  myCertificate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.desk.certificate(id, user);
  }

  // drivers: grievances for the dispute committee (GIG-2)

  @Post('partner/tickets')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'ticket-open', limit: 10, windowSec: 86_400, by: 'user' })
  openGrievance(@CurrentUser() user: AuthUser, @Body() dto: NewTicketDto) {
    return this.desk.openByDriver(user, dto);
  }

  @Get('partner/tickets')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  grievances(@CurrentUser() user: AuthUser, @Query() q: MyTicketQuery) {
    return this.desk.mine(user, q);
  }

  @Get('partner/tickets/:id')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  grievance(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.desk.mineOne(user, id);
  }

  @Post('partner/tickets/:id/messages')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'ticket-reply', limit: 30, windowSec: 3600, by: 'user' })
  grievanceReply(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReplyDto) {
    return this.desk.customerReply(user, id, dto);
  }

  @Post('partner/tickets/:id/reopen')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  grievanceReopen(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReplyDto) {
    return this.desk.reopen(user, id, dto);
  }

  @Post('partner/tickets/:id/close')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  grievanceClose(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.desk.close(user, id);
  }

  // staff

  @Get('tickets')
  @Roles(...STAFF_DESK)
  list(@Query() q: TicketQuery) {
    return this.desk.list(q);
  }

  @Post('tickets')
  @Roles(...STAFF_DESK)
  openForCustomer(@Body() dto: StaffTicketDto, @CurrentUser() user: AuthUser) {
    return this.desk.openByStaff(dto, user);
  }

  @Get('tickets/:id')
  @Roles(...STAFF_DESK)
  one(@Param('id', ParseUUIDPipe) id: string) {
    return this.desk.staffOne(id);
  }

  @Post('tickets/:id/acknowledge')
  @Roles(...STAFF_DESK)
  acknowledge(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.desk.acknowledge(id, user);
  }

  @Post('tickets/:id/messages')
  @Roles(...STAFF_DESK)
  staffReply(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StaffReplyDto, @CurrentUser() user: AuthUser) {
    return this.desk.staffReply(id, dto, user);
  }

  @Post('tickets/:id/assign')
  @Roles(...STAFF_DESK)
  assign(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignDto, @CurrentUser() user: AuthUser) {
    return this.desk.assign(id, dto, user);
  }

  @Post('tickets/:id/resolve')
  @Roles(...STAFF_DESK)
  resolve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolveDto, @CurrentUser() user: AuthUser) {
    return this.desk.resolve(id, dto, user);
  }

  @Post('tickets/:id/claim/decide')
  @Roles(Role.ADMIN, Role.FINANCE)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideClaimDto, @CurrentUser() user: AuthUser) {
    return this.desk.decideClaim(id, dto, user);
  }

  @Post('tickets/:id/claim/settle')
  @Roles(Role.ADMIN, Role.FINANCE)
  settle(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SettleClaimDto, @CurrentUser() user: AuthUser) {
    return this.desk.settleClaim(id, dto, user);
  }

  @Get('tickets/:id/claim/certificate')
  @Roles(...STAFF_DESK)
  certificate(@Param('id', ParseUUIDPipe) id: string) {
    return this.desk.certificate(id, null);
  }
}
