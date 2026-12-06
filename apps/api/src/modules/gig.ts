import { Body, Controller, Get, Injectable, Logger, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DeactivationStatus, Prisma, Role } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import type { Response } from 'express';
import { AuthUser, CurrentUser, Public, Roles } from '../common/auth';
import { PageQuery, paging } from '../common/dto';
import { DomainError, conflict, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import {
  DEACTIVATION_GROUNDS, DEACTIVATION_GROUND_CODES, DeactivationGround, automatedDecisions, csvCell, deactivationEffectiveAt, deductionLine,
  payoutLate, termsEffectiveProblem, termsInForce,
} from '../domain/gig';
import { LANGUAGES, Language, isLanguage } from '../domain/languages';
import { Notifier } from './notify';
import { PartiesService } from './parties';
import { PushService } from './push';
import { SettingsService } from './settings';

const DAY = 86_400_000;
const GIG_STAFF = [Role.ADMIN, Role.COMPLIANCE];
const PARTNER = [Role.DRIVER, Role.SUPPLIER];
/** Trip statuses once the goods are delivered: a payout falls due from the delivery. */
const DELIVERED = ['POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED'] as const;
const MAX_REPORT_DAYS = 366;
const MAX_REPORT_ROWS = 20_000;

class TermsTextDto {
  @IsString() @MinLength(50) @MaxLength(20_000) en: string;
  @IsString() @MinLength(50) @MaxLength(20_000) hi: string;
  @IsString() @MinLength(50) @MaxLength(20_000) kn: string;
}

class PublishTermsDto {
  @Matches(/^v[0-9]{1,3}(\.[0-9]{1,3})?$/, { message: 'version is like v2 or v2.1' }) version: string;
  @ValidateNested() @Type(() => TermsTextDto) text: TermsTextDto;
  @IsString() @MinLength(5) @MaxLength(500) changeSummary: string;
  @IsDateString() effectiveFrom: string;
}

class AcceptTermsDto {
  @IsString() @MaxLength(20) version: string;
  @IsIn([...LANGUAGES]) language: Language;
}

class LangQuery {
  @IsOptional() @IsString() @MaxLength(5) lang?: string;
}

class DeactivateDto {
  @IsIn(DEACTIVATION_GROUND_CODES) ground: DeactivationGround;
  /** The written reasons the driver receives (s.14): what happened, when, and what it was checked against. */
  @IsString() @MinLength(20) @MaxLength(3000) reasons: string;
}

class AppealDto {
  @IsString() @MinLength(10) @MaxLength(3000) text: string;
}

class DecideAppealDto {
  @IsBoolean() reverse: boolean;
  @IsString() @MinLength(10) @MaxLength(2000) note: string;
}

class WithdrawDto {
  @IsString() @MinLength(5) @MaxLength(1000) note: string;
}

class DeactivationQuery extends PageQuery {
  @IsOptional() @IsIn(['NOTICE', 'IN_EFFECT', 'WITHDRAWN', 'REVERSED']) status?: DeactivationStatus;
  @IsOptional() @IsUUID() partyId?: string;
  @IsOptional() @IsIn(['true', 'false']) appealPending?: 'true' | 'false';
}

class ReportQuery {
  @IsDateString() from: string;
  @IsDateString() to: string;
  @IsOptional() @IsIn(['json', 'csv']) format?: 'json' | 'csv';
}

const langOf = (q: LangQuery, fallback: Language = 'en'): Language => (isLanguage(q.lang) ? q.lang : fallback);

/**
 * Duties to platform drivers (PRD GIG-2; Karnataka Platform-based Gig Workers Act 2025): versioned terms with notice
 * and each driver's acceptance (s.12), the explanation of automated decisions (s.13), deactivation on listed grounds
 * with notice, written reasons and an appeal (s.14), payouts within the week with every deduction explained (s.15),
 * a named contact and the dispute committee (ss.17, 18, 22; the tickets are in the help desk), and the transaction
 * report for the State (s.21).
 */
@Injectable()
export class GigService {
  private readonly logger = new Logger('Gig');
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly parties: PartiesService,
    private readonly push: PushService,
    private readonly notifier: Notifier,
  ) {}

  // ---- terms (s.12) ----

  async publishTerms(dto: PublishTermsDto, user: AuthUser) {
    const now = new Date();
    const effectiveFrom = new Date(dto.effectiveFrom);
    const isFirst = (await this.prisma.driverTerms.count()) === 0;
    const { gig } = await this.settings.get();
    const problem = termsEffectiveProblem(now, effectiveFrom, isFirst, gig.termsNoticeDays);
    if (problem) throw new DomainError('NOTICE_TOO_SHORT', problem, 422);
    if (await this.prisma.driverTerms.count({ where: { effectiveFrom: { gte: effectiveFrom } } })) {
      throw conflict('TERMS_ORDER', 'A version starting on or after that date is already published');
    }
    const terms = await this.prisma.driverTerms.create({
      data: { version: dto.version, text: { en: dto.text.en, hi: dto.text.hi, kn: dto.text.kn }, changeSummary: dto.changeSummary.trim(), effectiveFrom, createdById: user.id },
    });
    // Every active driver is told now, so the notice runs from today.
    const drivers = await this.prisma.user.findMany({ where: { role: { in: PARTNER }, active: true }, select: { id: true } });
    this.push.later(drivers.map((d) => d.id), 'TERMS_CHANGED', { version: terms.version, date: effectiveFrom.toISOString().slice(0, 10) }, '/driver');
    return terms;
  }

  async termsList() {
    const versions = await this.prisma.driverTerms.findMany({ orderBy: { effectiveFrom: 'desc' } });
    const counts = await this.prisma.consent.groupBy({ by: ['textVersion'], where: { purpose: 'DRIVER_TERMS', withdrawnAt: null }, _count: { _all: true } });
    const accepted = new Map(counts.map((c) => [c.textVersion, c._count._all]));
    return versions.map((v) => ({ ...v, acceptedBy: accepted.get(v.version) ?? 0 }));
  }

  private partyOf(user: AuthUser) {
    if (!user.partyId) throw forbidden();
    return user.partyId;
  }

  /** The terms in force and the next version, in the driver's language, and which they have accepted. */
  async myTerms(user: AuthUser, q: LangQuery) {
    const partyId = this.partyOf(user);
    const lang = langOf(q);
    const { current, upcoming } = termsInForce(await this.prisma.driverTerms.findMany(), new Date());
    const consents = await this.prisma.consent.findMany({ where: { partyId, purpose: 'DRIVER_TERMS', withdrawnAt: null }, select: { textVersion: true, givenAt: true } });
    const accepted = new Set(consents.map((c) => c.textVersion));
    const show = (t: typeof current) => t && { version: t.version, effectiveFrom: t.effectiveFrom, changeSummary: t.changeSummary, text: (t.text as Record<Language, string>)[lang], accepted: accepted.has(t.version) };
    return { current: show(current), upcoming: show(upcoming), acceptedVersions: consents };
  }

  async acceptTerms(user: AuthUser, dto: AcceptTermsDto) {
    const partyId = this.partyOf(user);
    const { current, upcoming } = termsInForce(await this.prisma.driverTerms.findMany(), new Date());
    if (dto.version !== current?.version && dto.version !== upcoming?.version) throw new DomainError('UNKNOWN_TERMS', 'Accept the terms in force or the next version', 422);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'terms-accept:' + partyId}))`;
      const existing = await tx.consent.findFirst({ where: { partyId, purpose: 'DRIVER_TERMS', textVersion: dto.version, withdrawnAt: null } });
      if (!existing) await tx.consent.create({ data: { partyId, purpose: 'DRIVER_TERMS', textVersion: dto.version, language: dto.language, capturedById: user.id } });
    });
    return this.myTerms(user, { lang: dto.language });
  }

  // ---- automated decisions (s.13) and the named contact (ss.17, 18) ----

  async explainer(q: LangQuery) {
    const lang = langOf(q);
    const s = await this.settings.get();
    const now = new Date();
    const rules = await this.prisma.earningRule.findMany({ where: { validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gt: now } }] }, orderBy: { validFrom: 'desc' } });
    const latest = new Map<string, (typeof rules)[number]>();
    for (const r of rules) if (!latest.has(r.vehicleType)) latest.set(r.vehicleType, r);
    const facts = {
      radiusStepsKm: s.dispatch.radiusStepsM.map((m) => m / 1000),
      offerTimeoutSec: s.dispatch.offerTimeoutSec,
      payoutDays: s.gig.payoutDays,
      earnings: [...latest.values()].sort((a, b) => a.vehicleType.localeCompare(b.vehicleType))
        .map((r) => ({ vehicleType: r.vehicleType, kind: r.kind, shareBps: r.shareBps, fixedPaise: r.fixedPaise, perKmPaise: r.perKmPaise })),
    };
    return { language: lang, ...automatedDecisions(facts, lang), contact: this.contact(s.gig) };
  }

  private contact(g: { supportName: string; supportPhone: string; supportEmail: string; disputeCommittee: string; boardContact: string }) {
    return {
      support: g.supportName ? { name: g.supportName, phone: g.supportPhone || null, email: g.supportEmail || null } : null,
      disputeCommittee: g.disputeCommittee || null,
      // Where to go if the committee's answer does not settle it (s.22).
      board: g.boardContact || null,
    };
  }

  // ---- deactivation (s.14) ----

  async deactivate(partyId: string, dto: DeactivateDto, user: AuthUser) {
    const party = await this.prisma.party.findUnique({ where: { id: partyId } });
    if (!party) throw notFound('Party');
    if (!party.roles.includes('DRIVER')) throw new DomainError('NOT_A_DRIVER', 'Deactivation notices are for drivers; set other parties\' status directly', 422);
    // Reinstating sets the driver active again, so only an active driver is deactivated (an applicant is refused instead).
    if (party.status !== 'ACTIVE') throw conflict('DRIVER_NOT_ACTIVE', `Only an active driver is deactivated; this one is ${party.erasedAt ? 'erased' : party.status}`);
    const { gig } = await this.settings.get();
    const now = new Date();
    const immediate = DEACTIVATION_GROUNDS[dto.ground].immediate;
    const d = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'deactivation:' + partyId}))`;
      if (await tx.deactivation.count({ where: { partyId, status: { in: ['NOTICE', 'IN_EFFECT'] } } })) throw conflict('DEACTIVATION_OPEN', 'This driver already has a notice or a deactivation in effect');
      return tx.deactivation.create({
        data: {
          partyId, ground: dto.ground, reasons: dto.reasons.trim(), immediate, noticeAt: now, effectiveAt: deactivationEffectiveAt(dto.ground, now, gig.noticeDays),
          status: immediate ? 'IN_EFFECT' : 'NOTICE', appliedAt: immediate ? now : null, createdById: user.id,
        },
      });
    });
    if (immediate) await this.syncStatus(partyId);
    await this.tell(partyId, 'DEACTIVATION_NOTICE', { date: d.effectiveAt.toISOString().slice(0, 10), contact: gig.supportPhone });
    return d;
  }

  async list(q: DeactivationQuery) {
    const where: Prisma.DeactivationWhereInput = {
      ...(q.status ? { status: q.status } : {}), ...(q.partyId ? { partyId: q.partyId } : {}),
      ...(q.appealPending === 'true' ? { appealAt: { not: null }, appealDecidedAt: null } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.deactivation.findMany({ where, include: { party: { select: { id: true, name: true, status: true } } }, orderBy: { noticeAt: 'desc' }, ...paging(q) }),
      this.prisma.deactivation.count({ where }),
    ]);
    return { items, total };
  }

  async mine(user: AuthUser, q: LangQuery) {
    const partyId = this.partyOf(user);
    const lang = langOf(q);
    const rows = await this.prisma.deactivation.findMany({ where: { partyId }, orderBy: { noticeAt: 'desc' } });
    const { gig } = await this.settings.get();
    return {
      items: rows.map((d) => ({
        id: d.id, ground: d.ground, groundText: DEACTIVATION_GROUNDS[d.ground as DeactivationGround]?.text[lang] ?? d.ground, reasons: d.reasons, status: d.status,
        noticeAt: d.noticeAt, effectiveAt: d.effectiveAt, immediate: d.immediate, appealText: d.appealText, appealAt: d.appealAt,
        appealDecision: d.appealDecision, appealNote: d.appealNote, appealDecidedAt: d.appealDecidedAt, canAppeal: (d.status === 'NOTICE' || d.status === 'IN_EFFECT') && !d.appealAt,
      })),
      contact: this.contact(gig),
    };
  }

  async appeal(user: AuthUser, id: string, dto: AppealDto) {
    const partyId = this.partyOf(user);
    await this.prisma.$transaction(async (tx) => {
      const d = await this.lock(tx, id);
      if (d.partyId !== partyId) throw notFound('Deactivation');
      if (d.status !== 'NOTICE' && d.status !== 'IN_EFFECT') throw conflict('NOT_OPEN', 'This notice is no longer open');
      if (d.appealAt) throw conflict('APPEAL_MADE', 'You have already appealed; the decision will be sent to you');
      await tx.deactivation.update({ where: { id }, data: { appealText: dto.text.trim(), appealAt: new Date() } });
    });
    return this.mine(user, {});
  }

  /** An appeal the driver made by phone, in writing or in person, written down by staff (a suspended driver cannot sign in). */
  async recordAppeal(id: string, dto: AppealDto, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      const d = await this.lock(tx, id);
      if (d.status !== 'NOTICE' && d.status !== 'IN_EFFECT') throw conflict('NOT_OPEN', 'This notice is no longer open');
      if (d.appealAt) throw conflict('APPEAL_MADE', 'The driver has already appealed');
      await tx.deactivation.update({ where: { id }, data: { appealText: dto.text.trim(), appealAt: new Date(), appealCapturedById: user.id } });
    });
    return this.prisma.deactivation.findUniqueOrThrow({ where: { id } });
  }

  /** Someone other than the person who issued the notice decides the appeal (natural justice). */
  async decideAppeal(id: string, dto: DecideAppealDto, user: AuthUser) {
    const d = await this.prisma.$transaction(async (tx) => {
      const d = await this.lock(tx, id);
      if (d.status !== 'NOTICE' && d.status !== 'IN_EFFECT') throw conflict('NOT_OPEN', 'This notice is no longer open');
      if (!d.appealAt) throw conflict('NO_APPEAL', 'The driver has not appealed');
      if (d.appealDecidedAt) throw conflict('APPEAL_DECIDED', 'The appeal has already been decided');
      if (d.createdById === user.id) throw conflict('SAME_PERSON', 'The appeal is decided by someone other than the person who issued the notice');
      const now = new Date();
      await tx.deactivation.update({
        where: { id },
        data: {
          appealDecision: dto.reverse ? 'REVERSED' : 'UPHELD', appealNote: dto.note.trim(), appealDecidedById: user.id, appealDecidedAt: now,
          ...(dto.reverse ? { status: 'REVERSED', closedAt: now, closedById: user.id } : {}),
        },
      });
      return d;
    });
    if (dto.reverse) await this.syncStatus(d.partyId);
    await this.tell(d.partyId, 'APPEAL_DECIDED', {});
    if (!dto.reverse) await this.applyDue();
    return this.prisma.deactivation.findUniqueOrThrow({ where: { id } });
  }

  async withdraw(id: string, dto: WithdrawDto, user: AuthUser) {
    const d = await this.prisma.$transaction(async (tx) => {
      const d = await this.lock(tx, id);
      if (d.status !== 'NOTICE' && d.status !== 'IN_EFFECT') throw conflict('NOT_OPEN', 'This notice is no longer open');
      await tx.deactivation.update({ where: { id }, data: { status: 'WITHDRAWN', closedAt: new Date(), closedById: user.id, closedNote: dto.note.trim() } });
      return d;
    });
    await this.syncStatus(d.partyId);
    return this.prisma.deactivation.findUniqueOrThrow({ where: { id } });
  }

  /** Applies the notices whose date has come and whose appeal, if any, is decided. Safe to run as often as you like. */
  async applyDue(now = new Date()): Promise<number> {
    // An appeal waiting for a decision holds the notice, checked again in the update so an appeal made meanwhile wins.
    const due: Prisma.DeactivationWhereInput = { status: 'NOTICE', effectiveAt: { lte: now }, OR: [{ appealAt: null }, { appealDecidedAt: { not: null } }] };
    const rows = await this.prisma.deactivation.findMany({ where: due, orderBy: { effectiveAt: 'asc' }, take: 500 });
    let applied = 0;
    for (const d of rows) {
      const done = await this.prisma.deactivation.updateMany({ where: { ...due, id: d.id }, data: { status: 'IN_EFFECT', appliedAt: now } });
      if (done.count !== 1) continue;
      await this.syncStatus(d.partyId);
      applied++;
    }
    // A status change that failed after its deactivation changed is put right here (syncing is safe to repeat).
    const drift = await this.prisma.deactivation.findMany({
      where: {
        OR: [
          { status: 'IN_EFFECT', party: { status: { not: 'SUSPENDED' }, erasedAt: null } },
          { status: { in: ['WITHDRAWN', 'REVERSED'] }, closedAt: { gte: new Date(now.getTime() - DAY) }, party: { status: 'SUSPENDED', erasedAt: null } },
        ],
      },
      select: { partyId: true },
      take: 500,
    });
    for (const partyId of new Set(drift.map((d) => d.partyId))) await this.syncStatus(partyId);
    return applied;
  }

  /**
   * Sets the driver's status from their deactivations: suspended while one is in effect, active again when none is.
   * Under a lock per driver, reading the records as they are now, so two changes at once cannot leave it wrong. An
   * erased driver is left alone, and only a suspended one is reinstated.
   */
  private async syncStatus(partyId: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'deactivation-status:' + partyId}))`;
      const party = await tx.party.findUnique({ where: { id: partyId }, select: { status: true, erasedAt: true } });
      if (!party || party.erasedAt) return;
      const inEffect = await tx.deactivation.count({ where: { partyId, status: 'IN_EFFECT' } });
      if (inEffect && party.status !== 'SUSPENDED') await this.parties.setStatus(partyId, 'SUSPENDED');
      if (!inEffect && party.status === 'SUSPENDED') await this.parties.setStatus(partyId, 'ACTIVE');
    }, { timeout: 30_000 });
  }

  @Cron('*/10 * * * *')
  async scheduled() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      const n = await this.applyDue();
      if (n) this.logger.log(`Applied ${n} deactivation notice(s)`);
    } catch (err) {
      this.logger.error(`Deactivation run failed: ${(err as Error).message}`);
    }
  }

  private async lock(tx: Prisma.TransactionClient, id: string) {
    await tx.$executeRaw`SELECT 1 FROM "Deactivation" WHERE "id" = ${id} FOR UPDATE`;
    const d = await tx.deactivation.findUnique({ where: { id } });
    if (!d) throw notFound('Deactivation');
    return d;
  }

  // ---- payouts (s.15) ----

  /** The driver's payouts: each trip's due date, and every addition and deduction with its reason. */
  async myPayouts(user: AuthUser) {
    const partyId = this.partyOf(user);
    const { gig } = await this.settings.get();
    const now = new Date();
    const trips = await this.prisma.trip.findMany({
      where: { supplierId: partyId, status: { in: [...DELIVERED] } },
      include: { pod: { select: { submittedAt: true } }, settlement: true, charges: { where: { side: 'SUPPLIER' }, orderBy: { createdAt: 'asc' } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return {
      payoutDays: gig.payoutDays,
      items: trips.map((t) => {
        const deliveredAt = t.pod?.submittedAt ?? t.updatedAt;
        const s = t.settlement;
        return {
          tripNo: t.tripNo, deliveredAt, dueBy: new Date(deliveredAt.getTime() + gig.payoutDays * DAY),
          late: payoutLate(deliveredAt, s?.paidAt ?? null, now, gig.payoutDays),
          hirePaise: s?.hirePaise ?? t.hirePricePaise,
          additions: t.charges.filter((c) => c.effect === 'ADD').map(deductionLine),
          deductions: t.charges.filter((c) => c.effect === 'DEDUCT').map(deductionLine),
          tdsPaise: s?.tdsPaise ?? null, tdsSection: s?.tdsSection ?? null, advancesPaise: s?.advancesPaise ?? null, cashNettedPaise: s?.cashNettedPaise ?? null,
          netPayablePaise: s?.netPayablePaise ?? null, status: s?.status ?? 'NOT_STARTED', paidAt: s?.paidAt ?? null, paymentReference: s?.paymentReference ?? null,
        };
      }),
    };
  }

  // ---- State transaction report (s.21) ----

  async transactions(q: ReportQuery) {
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (!(to > from) || to.getTime() - from.getTime() > MAX_REPORT_DAYS * DAY) throw new DomainError('BAD_RANGE', `Choose a range of up to ${MAX_REPORT_DAYS} days, ending after it starts`, 400);
    const rows = await this.prisma.settlement.findMany({
      // Platform work only: a trip driven by an employed driver is not a gig transaction (PRD FLT-1).
      where: { status: 'PAID', paidAt: { gte: from, lt: to }, supplier: { roles: { has: 'DRIVER' } }, trip: { ownFleet: false } },
      include: {
        supplier: { select: { id: true, name: true, eshramUan: true, stateWorkerId: true } },
        trip: { select: { tripNo: true, pod: { select: { submittedAt: true } }, order: { select: { vehicleType: true, pickupState: true } } } },
      },
      orderBy: { paidAt: 'asc' },
      take: MAX_REPORT_ROWS + 1,
    });
    if (rows.length > MAX_REPORT_ROWS) throw new DomainError('REPORT_TOO_LARGE', `More than ${MAX_REPORT_ROWS} payouts in the range; choose a shorter one`, 422);
    const items = rows.map((s) => ({
      paidAt: s.paidAt, workerId: s.supplier.id, workerName: s.supplier.name, eshramUan: s.supplier.eshramUan, stateWorkerId: s.supplier.stateWorkerId,
      tripNo: s.trip.tripNo, vehicleType: s.trip.order.vehicleType, state: s.trip.order.pickupState, deliveredAt: s.trip.pod?.submittedAt ?? null,
      grossPaise: s.grossPaise, deductionsPaise: s.deductionsPaise, tdsPaise: s.tdsPaise, netPayablePaise: s.netPayablePaise, paymentReference: s.paymentReference,
    }));
    const byWorker = new Map<string, { workerId: string; workerName: string; eshramUan: string | null; stateWorkerId: string | null; payouts: number; grossPaise: number; netPayablePaise: number }>();
    for (const i of items) {
      const w = byWorker.get(i.workerId) ?? { workerId: i.workerId, workerName: i.workerName, eshramUan: i.eshramUan, stateWorkerId: i.stateWorkerId, payouts: 0, grossPaise: 0, netPayablePaise: 0 };
      byWorker.set(i.workerId, { ...w, payouts: w.payouts + 1, grossPaise: w.grossPaise + i.grossPaise, netPayablePaise: w.netPayablePaise + i.netPayablePaise });
    }
    return { from, to, items, workers: [...byWorker.values()], missingIds: [...byWorker.values()].filter((w) => !w.eshramUan || !w.stateWorkerId).length };
  }

  transactionsCsv(report: Awaited<ReturnType<GigService['transactions']>>): string {
    const head = ['paidAt', 'workerId', 'workerName', 'eshramUan', 'stateWorkerId', 'tripNo', 'vehicleType', 'state', 'deliveredAt', 'grossPaise', 'deductionsPaise', 'tdsPaise', 'netPayablePaise', 'paymentReference'] as const;
    const lines = report.items.map((i) => head.map((k) => csvCell(i[k])).join(','));
    return [head.join(','), ...lines].join('\r\n') + '\r\n';
  }

  private async tell(partyId: string, kind: 'DEACTIVATION_NOTICE' | 'APPEAL_DECIDED', params: Record<string, string>) {
    try {
      const party = await this.prisma.party.findUniqueOrThrow({ where: { id: partyId }, select: { phone: true } });
      if (party.phone) await this.notifier.send(kind, party.phone, params, { type: 'PARTY', id: partyId });
      this.push.later(await this.push.loginsOf(partyId, PARTNER), kind, params, '/driver');
    } catch {
      /* best effort: the notice is recorded and the app shows it */
    }
  }
}

@Controller()
export class GigController {
  constructor(private readonly gig: GigService) {}

  @Public()
  @Get('public/partner-explainer')
  @RateLimit({ name: 'public-explainer', limit: 60, windowSec: 60 })
  explainer(@Query() q: LangQuery) {
    return this.gig.explainer(q);
  }

  // drivers

  @Get('partner/terms')
  @Roles(...PARTNER)
  myTerms(@CurrentUser() user: AuthUser, @Query() q: LangQuery) {
    return this.gig.myTerms(user, q);
  }

  @Post('partner/terms/accept')
  @Roles(...PARTNER)
  accept(@CurrentUser() user: AuthUser, @Body() dto: AcceptTermsDto) {
    return this.gig.acceptTerms(user, dto);
  }

  @Get('partner/deactivations')
  @Roles(...PARTNER)
  mine(@CurrentUser() user: AuthUser, @Query() q: LangQuery) {
    return this.gig.mine(user, q);
  }

  @Post('partner/deactivations/:id/appeal')
  @Roles(...PARTNER)
  appeal(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AppealDto) {
    return this.gig.appeal(user, id, dto);
  }

  @Get('partner/payouts')
  @Roles(...PARTNER)
  payouts(@CurrentUser() user: AuthUser) {
    return this.gig.myPayouts(user);
  }

  // staff

  @Get('driver-terms')
  @Roles(...GIG_STAFF)
  terms() {
    return this.gig.termsList();
  }

  @Post('driver-terms')
  @Roles(Role.ADMIN)
  publish(@Body() dto: PublishTermsDto, @CurrentUser() user: AuthUser) {
    return this.gig.publishTerms(dto, user);
  }

  @Post('parties/:id/deactivations')
  @Roles(...GIG_STAFF)
  deactivate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DeactivateDto, @CurrentUser() user: AuthUser) {
    return this.gig.deactivate(id, dto, user);
  }

  @Get('deactivations')
  @Roles(...GIG_STAFF, Role.OPS)
  list(@Query() q: DeactivationQuery) {
    return this.gig.list(q);
  }

  @Post('deactivations/run')
  @Roles(Role.ADMIN)
  async run() {
    return { applied: await this.gig.applyDue() };
  }

  @Post('deactivations/:id/appeal')
  @Roles(...GIG_STAFF)
  recordAppeal(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AppealDto, @CurrentUser() user: AuthUser) {
    return this.gig.recordAppeal(id, dto, user);
  }

  @Post('deactivations/:id/appeal-decision')
  @Roles(...GIG_STAFF)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideAppealDto, @CurrentUser() user: AuthUser) {
    return this.gig.decideAppeal(id, dto, user);
  }

  @Post('deactivations/:id/withdraw')
  @Roles(...GIG_STAFF)
  withdraw(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WithdrawDto, @CurrentUser() user: AuthUser) {
    return this.gig.withdraw(id, dto, user);
  }

  @Get('gig/transactions')
  @Roles(Role.ADMIN, Role.FINANCE, Role.COMPLIANCE)
  async transactions(@Query() q: ReportQuery, @Res({ passthrough: true }) res: Response) {
    const report = await this.gig.transactions(q);
    if (q.format !== 'csv') return report;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="platform-worker-transactions-${q.from.slice(0, 10)}-${q.to.slice(0, 10)}.csv"`);
    return this.gig.transactionsCsv(report);
  }
}
