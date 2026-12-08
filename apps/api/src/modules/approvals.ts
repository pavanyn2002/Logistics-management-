import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ChangeKind, ChangeStatus, Prisma, RateBasis, Role, RuleSeverity } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth';
import { DomainError, conflict, forbidden, notFound } from '../common/errors';
import { capList } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { DecisionProblem, decisionProblem, needsApproval } from '../domain/approvals';
import { FaresService } from './fares';
import { SettingsService } from './settings';
import { NewUser, UserEdit, createUser, updateUser } from './user-access';

type Tx = Prisma.TransactionClient;

/**
 * Maker-checker (task L45): bank details, rate cards and named settings change only when a second person approves.
 * Callers describe a change and `submit` it; it is applied at once when no approval is needed, else kept as a pending
 * ChangeRequest until another user with an approver role approves (applied then, in the same transaction) or rejects it.
 */

/** What staff see of a request: never the encrypted account number. */
export const CHANGE_SELECT = {
  id: true, kind: true, status: true, targetId: true, summary: true, payload: true, createdAt: true, decidedAt: true, note: true, resultId: true,
  requestedBy: { select: { id: true, name: true, role: true } },
  decidedBy: { select: { id: true, name: true, role: true } },
} satisfies Prisma.ChangeRequestSelect;
export type ChangeView = Prisma.ChangeRequestGetPayload<{ select: typeof CHANGE_SELECT }>;

export interface Change {
  kind: ChangeKind;
  targetId: string | null;
  summary: string;
  payload: Prisma.InputJsonObject;
  /** Kept out of every answer and cleared once decided: a new bank account number (encrypted) or a new password's hash. */
  secretEnc?: string | null;
}

export type Submitted<T = unknown> = { applied: T } | { pending: ChangeView };

/** The body answered for a change: what it made, or the request waiting for a second person. */
export const answer = <T>(s: Submitted<T>): T | { pendingApproval: true; changeRequest: ChangeView } =>
  'pending' in s ? { pendingApproval: true, changeRequest: s.pending } : s.applied;

const DECISION_ERRORS: Record<DecisionProblem, () => DomainError> = {
  NOT_AN_APPROVER: () => new DomainError('NOT_AN_APPROVER', 'Your role cannot approve changes (Settings → approvals)', 403),
  SELF_APPROVAL: () => new DomainError('SELF_APPROVAL', 'Someone other than the person who asked must decide this change', 403),
  NOT_PENDING: () => conflict('NOT_PENDING', 'This change has already been decided or withdrawn'),
};

const idOf = (result: unknown): string | null =>
  result && typeof result === 'object' && 'id' in result && typeof (result as { id: unknown }).id === 'string' ? (result as { id: string }).id : null;

type RulePayload = Record<string, unknown> & { validFrom: string; validTo?: string };

/** Changes shown on the approvals screen at once. */
const LIST_LIMIT = 200;

@Injectable()
export class ApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly fares: FaresService,
  ) {}

  /**
   * Applies a change, or keeps it for a second person. `db` runs it inside the caller's transaction. With nobody else
   * able to approve (one admin and no finance user, say), it is applied at once and recorded as such.
   */
  async submit(change: Change, user: AuthUser, db?: Tx): Promise<Submitted> {
    const { approvals } = await this.settings.get();
    const settingKey = change.kind === 'SETTING' ? (change.targetId ?? undefined) : undefined;
    const out = await this.run(db, async (tx): Promise<Submitted> => {
      if (!needsApproval(approvals, change.kind, settingKey)) return { applied: await this.apply(tx, change, user.id) };
      // One bank change waits per party: a later one replaces it (two at once are serialised).
      if (change.kind === 'PARTY_BANK' && change.targetId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'change:bank:' + change.targetId}))`;
        await tx.changeRequest.updateMany({
          where: { kind: 'PARTY_BANK', targetId: change.targetId, status: 'PENDING' },
          data: { status: 'WITHDRAWN', secretEnc: null, note: 'Replaced by a later change', decidedAt: new Date() },
        });
      }
      const base = { kind: change.kind, targetId: change.targetId, summary: change.summary, payload: change.payload, requestedById: user.id };
      // The change is tried and rolled back, so the person asking hears at once what the approver would be refused.
      await tx.$executeRawUnsafe('SAVEPOINT change_check');
      await this.apply(tx, change, user.id);
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT change_check');
      const others = await tx.user.count({ where: { active: true, role: { in: approvals.approverRoles as Role[] }, id: { not: user.id } } });
      if (others === 0) {
        const applied = await this.apply(tx, change, user.id);
        await tx.changeRequest.create({
          data: { ...base, status: 'APPROVED', decidedById: user.id, decidedAt: new Date(), note: 'No other approver: applied at once', resultId: idOf(applied) },
        });
        return { applied };
      }
      return { pending: await tx.changeRequest.create({ data: { ...base, secretEnc: change.secretEnc ?? null }, select: CHANGE_SELECT }) };
    });
    if (change.kind === 'SETTING') this.settings.clearCache();
    return out;
  }

  private run<T>(db: Tx | undefined, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return db ? fn(db) : this.prisma.$transaction(fn);
  }

  /** Makes the change; the rules of each kind are checked again here, as things may have moved since it was asked. */
  private async apply(tx: Tx, c: Change, makerId: string): Promise<unknown> {
    const p = c.payload as Record<string, unknown>;
    const target = c.targetId ?? '';
    switch (c.kind) {
      case 'PARTY_BANK': {
        const party = await tx.party.findUnique({ where: { id: target }, select: { erasedAt: true } });
        if (!party) throw notFound('Party');
        if (party.erasedAt) throw conflict('ERASED', 'This record was erased');
        return tx.party.update({
          where: { id: target },
          data: {
            ...('bankIfsc' in p ? { bankIfsc: p.bankIfsc as string } : {}),
            ...('upiId' in p ? { upiId: p.upiId as string } : {}),
            ...(c.secretEnc ? { bankAccountEnc: c.secretEnc, bankAccountLast4: p.bankAccountLast4 as string } : {}),
            bankVerified: false,
          },
          select: { id: true },
        });
      }
      case 'LANE_RATE_ADD': {
        const customer = await tx.party.findUnique({ where: { id: p.customerId as string }, select: { id: true } });
        if (!customer) throw notFound('Customer');
        return tx.laneRate.create({
          data: {
            customerId: p.customerId as string, originCity: p.originCity as string, destCity: p.destCity as string, vehicleType: p.vehicleType as string,
            basis: p.basis as RateBasis, ratePaise: p.ratePaise as number, validFrom: new Date(p.validFrom as string), validTo: p.validTo ? new Date(p.validTo as string) : null,
          },
        });
      }
      case 'LANE_RATE_REMOVE': {
        const gone = await tx.laneRate.deleteMany({ where: { id: target } });
        if (gone.count !== 1) throw notFound('Lane rate');
        return { id: target, ok: true };
      }
      case 'FARE_RULE_ADD':
        return this.fares.createFareRule(p as never, makerId, tx);
      case 'EARNING_RULE_ADD':
        return this.fares.createEarningRule(p as never, makerId, tx);
      case 'FARE_RULE_END':
        return this.fares.endRule('fareRule', target, p as RulePayload, tx);
      case 'EARNING_RULE_END':
        return this.fares.endRule('earningRule', target, p as RulePayload, tx);
      case 'SETTING':
        await this.settings.write(target, p.value as Record<string, unknown>, makerId, tx);
        return { key: target };
      case 'USER_ACCESS': {
        if (p.op === 'create') {
          if (!c.secretEnc) throw new DomainError('PASSWORD_GONE', 'The new password is no longer held: ask again', 409);
          return createUser(tx, p as unknown as NewUser, c.secretEnc);
        }
        return updateUser(tx, target, p as UserEdit, c.secretEnc ?? null);
      }
      case 'COMPLIANCE_RULE': {
        const rule = await tx.complianceRule.findUnique({ where: { code: target }, select: { code: true } });
        if (!rule) throw notFound('Compliance rule');
        return tx.complianceRule.update({
          where: { code: target },
          data: { severity: p.severity as RuleSeverity | undefined, active: p.active as boolean | undefined, params: p.params as Prisma.InputJsonValue | undefined },
        });
      }
    }
  }

  /** The latest changes; an answer cut at the limit says so (X-List-Cut). */
  async list(q: ChangeQuery) {
    const rows = await this.prisma.changeRequest.findMany({
      where: { status: q.status, kind: q.kind, targetId: q.targetId },
      select: CHANGE_SELECT, orderBy: { createdAt: 'desc' }, take: LIST_LIMIT + 1,
    });
    return capList(rows, LIST_LIMIT);
  }

  async pendingCount() {
    return { pending: await this.prisma.changeRequest.count({ where: { status: 'PENDING' } }) };
  }

  /** Approves and applies a change in one transaction; two approvers at once: one wins. */
  async approve(id: string, user: AuthUser, dto: DecideDto) {
    const { approvals } = await this.settings.get();
    const out = await this.prisma.$transaction(async (tx) => {
      const cr = await tx.changeRequest.findUnique({ where: { id } });
      if (!cr) throw notFound('Change request');
      const problem = decisionProblem(user, cr, approvals.approverRoles);
      if (problem) throw DECISION_ERRORS[problem]();
      const claimed = await tx.changeRequest.updateMany({
        where: { id, status: 'PENDING', requestedById: { not: user.id } },
        data: { status: 'APPROVED', decidedById: user.id, decidedAt: new Date(), note: dto.note?.trim() || null, secretEnc: null },
      });
      if (claimed.count !== 1) throw DECISION_ERRORS.NOT_PENDING();
      const applied = await this.apply(tx, { kind: cr.kind, targetId: cr.targetId, summary: cr.summary, payload: cr.payload as Prisma.InputJsonObject, secretEnc: cr.secretEnc }, cr.requestedById);
      return tx.changeRequest.update({ where: { id }, data: { resultId: idOf(applied) }, select: CHANGE_SELECT });
    });
    if (out.kind === 'SETTING') this.settings.clearCache();
    return out;
  }

  /** Refuses a change, with the reason the person who asked will read. */
  async reject(id: string, user: AuthUser, dto: DecideDto) {
    if (!dto.note?.trim()) throw new DomainError('REASON_REQUIRED', 'Say why the change is refused', 400);
    const { approvals } = await this.settings.get();
    const cr = await this.prisma.changeRequest.findUnique({ where: { id }, select: { status: true, requestedById: true } });
    if (!cr) throw notFound('Change request');
    const problem = decisionProblem(user, cr, approvals.approverRoles);
    if (problem) throw DECISION_ERRORS[problem]();
    return this.close(id, { status: 'REJECTED', decidedById: user.id, note: dto.note.trim() });
  }

  /** The person who asked (or an admin) takes a pending change back. */
  async withdraw(id: string, user: AuthUser) {
    const cr = await this.prisma.changeRequest.findUnique({ where: { id }, select: { requestedById: true } });
    if (!cr) throw notFound('Change request');
    if (cr.requestedById !== user.id && user.role !== Role.ADMIN) throw forbidden('Only the person who asked, or an admin, withdraws a change');
    return this.close(id, { status: 'WITHDRAWN', decidedById: user.id, note: null });
  }

  private async close(id: string, d: { status: ChangeStatus; decidedById: string; note: string | null }) {
    const done = await this.prisma.changeRequest.updateMany({ where: { id, status: 'PENDING' }, data: { ...d, decidedAt: new Date(), secretEnc: null } });
    if (done.count !== 1) throw DECISION_ERRORS.NOT_PENDING();
    return this.prisma.changeRequest.findUniqueOrThrow({ where: { id }, select: CHANGE_SELECT });
  }
}

class ChangeQuery {
  @IsOptional() @IsEnum(ChangeStatus) status?: ChangeStatus;
  @IsOptional() @IsEnum(ChangeKind) kind?: ChangeKind;
  @IsOptional() @IsString() @MaxLength(80) targetId?: string;
}

class DecideDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(300) note?: string;
}

/** Staff only (the default): anyone who can make a change sees the list; the service decides who may decide. */
@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  list(@Query() q: ChangeQuery) {
    return this.approvals.list(q);
  }

  @Get('count')
  count() {
    return this.approvals.pendingCount();
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideDto, @CurrentUser() user: AuthUser) {
    return this.approvals.approve(id, user, dto);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideDto, @CurrentUser() user: AuthUser) {
    return this.approvals.reject(id, user, dto);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  withdraw(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.approvals.withdraw(id, user);
  }
}
