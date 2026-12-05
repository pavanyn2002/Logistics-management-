import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Role } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { DomainError, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { BENGALURU_PACK, EntryRuleRef, entryRuleProblem } from '../domain/entry';
import { localDate } from '../domain/slots';
import { Geometry } from '../domain/zones';

/** Advisory lock class for a city's entry rules (routes 7201, slots 7101-7102). */
const LOCK_CITY_RULES = 7301;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
const minuteOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

class CreateEntryRuleDto {
  @IsString() @MinLength(3) @MaxLength(120) name: string;
  /** A zone of the city; empty binds the whole city. */
  @IsOptional() @IsUUID() zoneId?: string;
  /** Goods vehicles of at least this gross weight; empty binds every goods vehicle. */
  @IsOptional() @IsInt() @Min(1) @Max(100_000) minGvwKg?: number;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(7) @IsInt({ each: true }) weekdays: number[];
  @Matches(TIME, { message: 'from is a time as HH:MM' }) from: string;
  @Matches(TIME, { message: 'to is a time as HH:MM (24:00 for midnight)' }) to: string;
  @Matches(DATE, { message: 'validFrom is a date as YYYY-MM-DD' }) validFrom: string;
  @IsOptional() @Matches(DATE, { message: 'validTo is a date as YYYY-MM-DD' }) validTo?: string;
  @IsOptional() @IsString() @MaxLength(300) source?: string;
  /** Not yet confirmed (from news or a draft); shown as "verify" until it is. */
  @IsOptional() @IsBoolean() verify?: boolean;
}

class EndEntryRuleDto {
  /** The first day the rule no longer applies. */
  @Matches(DATE, { message: 'validTo is a date as YYYY-MM-DD' }) validTo: string;
}

const RULE_SELECT = {
  id: true, cityId: true, name: true, zoneId: true, minGvwKg: true, weekdays: true, fromMinute: true, toMinute: true, source: true, verify: true,
  validFrom: true, validTo: true, createdAt: true, zone: { select: { id: true, name: true, kind: true, geometry: true, pincodes: true, active: true } },
} as const;

/**
 * A city's goods-vehicle entry rules (PRD CTY-1): the rule pack route planning keeps vehicles out by, and routes are
 * checked against. Staff read them; admins and compliance change them. Rules are never edited, only ended.
 */
@Injectable()
export class EntryRulesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(cityId: string) {
    if (!(await this.prisma.city.findUnique({ where: { id: cityId }, select: { id: true } }))) throw notFound('City');
    const rows = await this.prisma.entryRule.findMany({ where: { cityId }, select: RULE_SELECT, orderBy: [{ validFrom: 'desc' }, { fromMinute: 'asc' }] });
    return { items: rows.map(({ zone, ...r }) => ({ ...r, zone: zone ? { id: zone.id, name: zone.name } : null })) };
  }

  async create(cityId: string, dto: CreateEntryRuleDto, user: AuthUser) {
    if (!(await this.prisma.city.findUnique({ where: { id: cityId }, select: { id: true } }))) throw notFound('City');
    const input = { name: dto.name.trim(), minGvwKg: dto.minGvwKg ?? null, weekdays: [...dto.weekdays].sort(), fromMinute: minuteOf(dto.from), toMinute: minuteOf(dto.to), validFrom: dto.validFrom, validTo: dto.validTo ?? null };
    const problem = entryRuleProblem(input);
    if (problem) throw new DomainError('BAD_RULE', problem, 422);
    if (dto.zoneId) {
      const zone = await this.prisma.zone.findUnique({ where: { id: dto.zoneId }, select: { cityId: true } });
      if (!zone || zone.cityId !== cityId) throw new DomainError('WRONG_ZONE', 'The zone is not one of this city\'s', 422);
    }
    return this.prisma.entryRule.create({
      data: { ...input, cityId, zoneId: dto.zoneId ?? null, source: dto.source?.trim() || null, verify: dto.verify ?? true, createdById: user.id },
      select: RULE_SELECT,
    });
  }

  /** Ends a rule from a date; a rule is never changed in place, so past plans can still be explained. */
  async end(id: string, dto: EndEntryRuleDto) {
    const rule = await this.prisma.entryRule.findUnique({ where: { id } });
    if (!rule) throw notFound('Entry rule');
    if (dto.validTo <= rule.validFrom) throw new DomainError('BAD_RULE', 'validTo must be after the rule started', 422);
    if (rule.validTo && rule.validTo <= dto.validTo) throw new DomainError('ALREADY_ENDED', `The rule already ends on ${rule.validTo}`, 409);
    return this.prisma.entryRule.update({ where: { id }, data: { validTo: dto.validTo }, select: RULE_SELECT });
  }

  /** Adds Bengaluru's published heavy-vehicle ban to a city, each rule marked "verify"; rules already in force are kept. */
  async addBengaluruPack(cityId: string, user: AuthUser) {
    if (!(await this.prisma.city.findUnique({ where: { id: cityId }, select: { id: true } }))) throw notFound('City');
    const today = localDate(new Date());
    // One pack at a time per city, so a double click adds it once (review of L30b).
    const added = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_CITY_RULES}::int, hashtext(${cityId}))`;
      const existing = await tx.entryRule.findMany({ where: { cityId, OR: [{ validTo: null }, { validTo: { gt: today } }] }, select: { name: true } });
      const have = new Set(existing.map((r) => r.name));
      const missing = BENGALURU_PACK.filter((r) => !have.has(r.name));
      if (missing.length) {
        await tx.entryRule.createMany({
          data: missing.map((r) => ({ cityId, name: r.name, minGvwKg: r.minGvwKg ?? null, weekdays: r.weekdays, fromMinute: r.fromMinute, toMinute: r.toMinute, validFrom: r.validFrom, source: r.source, verify: true, createdById: user.id })),
        });
      }
      return missing.length;
    });
    return { added, ...(await this.list(cityId)) };
  }

  /** The rules of the city a hub is in, as the planner reads them (zones that are switched off bind nothing). */
  async forCity(cityId: string | null): Promise<EntryRuleRef[]> {
    if (!cityId) return [];
    const rows = await this.prisma.entryRule.findMany({ where: { cityId }, select: RULE_SELECT });
    return rows
      .filter((r) => !r.zone || r.zone.active)
      .map((r) => ({
        id: r.id, name: r.name, minGvwKg: r.minGvwKg, weekdays: r.weekdays, fromMinute: r.fromMinute, toMinute: r.toMinute, validFrom: r.validFrom, validTo: r.validTo, verify: r.verify,
        zone: r.zone ? { id: r.zone.id, kind: r.zone.kind, geometry: (r.zone.geometry as Geometry | null) ?? null, pincodes: r.zone.pincodes } : null,
      }));
  }
}

@Controller()
export class EntryRulesController {
  constructor(private readonly rules: EntryRulesService) {}

  /** Staff only (no role opens it to drivers or suppliers). */
  @Get('cities/:id/entry-rules')
  list(@Param('id', ParseUUIDPipe) id: string) {
    return this.rules.list(id);
  }

  @Post('cities/:id/entry-rules')
  @Roles(Role.ADMIN, Role.COMPLIANCE)
  create(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateEntryRuleDto, @CurrentUser() user: AuthUser) {
    return this.rules.create(id, dto, user);
  }

  @Post('cities/:id/entry-rules/bengaluru-pack')
  @Roles(Role.ADMIN, Role.COMPLIANCE)
  addPack(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.rules.addBengaluruPack(id, user);
  }

  @Post('entry-rules/:id/end')
  @Roles(Role.ADMIN, Role.COMPLIANCE)
  end(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EndEntryRuleDto) {
    return this.rules.end(id, dto);
  }
}
