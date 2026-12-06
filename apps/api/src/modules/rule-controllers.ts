import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { EarningKind, Role } from '@prisma/client';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { ApprovalsService, answer } from './approvals';
import { CreateEarningRuleDto, CreateFareRuleDto, EarningRuleQuery, EndRuleDto, FareRuleQuery, FaresService } from './fares';

/**
 * The fare and earning rule endpoints (PRD FARE-1, FARE-4). Kept apart from FaresService, which ApprovalsService uses to
 * apply an approved rule, so the two modules do not import each other (task L45).
 */

const RULE_WRITERS = [Role.ADMIN, Role.FINANCE];

const paise = (p: number | undefined | null) => `Rs ${((p ?? 0) / 100).toFixed(2)}`;
const day = (iso: string) => iso.slice(0, 10);

/** Rules are added and ended through ApprovalsService: a second person approves when the approvals settings say so (task L45). */
@Controller('fare-rules')
export class FareRulesController {
  constructor(
    private readonly fares: FaresService,
    private readonly approvals: ApprovalsService,
  ) {}

  @Post()
  @Roles(...RULE_WRITERS)
  async create(@Body() dto: CreateFareRuleDto, @CurrentUser() user: AuthUser) {
    const city = await this.fares.cityName(dto.cityId);
    const summary = `New fare rule for ${city}: ${dto.vehicleType}, ${dto.serviceType}, base ${paise(dto.baseFarePaise)}, ${paise(dto.perKmPaise)} a km, minimum ${paise(dto.minFarePaise)}, from ${day(dto.validFrom)}`;
    return answer(await this.approvals.submit({ kind: 'FARE_RULE_ADD', targetId: null, summary, payload: { ...dto } }, user));
  }

  @Get()
  list(@Query() q: FareRuleQuery) {
    return this.fares.listFareRules(q);
  }

  @Post(':id/end')
  @HttpCode(200)
  @Roles(...RULE_WRITERS)
  async end(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EndRuleDto, @CurrentUser() user: AuthUser) {
    const summary = `End fare rule ${await this.fares.ruleLabel('fareRule', id)} ${dto.validTo ? `on ${day(dto.validTo)}` : 'now'}`;
    return answer(await this.approvals.submit({ kind: 'FARE_RULE_END', targetId: id, summary, payload: { ...dto } }, user));
  }
}

@Controller('earning-rules')
export class EarningRulesController {
  constructor(
    private readonly fares: FaresService,
    private readonly approvals: ApprovalsService,
  ) {}

  @Post()
  @Roles(...RULE_WRITERS)
  async create(@Body() dto: CreateEarningRuleDto, @CurrentUser() user: AuthUser) {
    const how = dto.kind === EarningKind.SHARE ? `${(dto.shareBps ?? 0) / 100}% of the fare` : `${paise(dto.fixedPaise)} plus ${paise(dto.perKmPaise)} a km`;
    const summary = `New driver earning rule: ${dto.vehicleType}, ${how}, from ${day(dto.validFrom)}`;
    return answer(await this.approvals.submit({ kind: 'EARNING_RULE_ADD', targetId: null, summary, payload: { ...dto } }, user));
  }

  @Get()
  @Roles(Role.ADMIN, Role.FINANCE, Role.OPS)
  list(@Query() q: EarningRuleQuery) {
    return this.fares.listEarningRules(q);
  }

  @Post(':id/end')
  @HttpCode(200)
  @Roles(...RULE_WRITERS)
  async end(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EndRuleDto, @CurrentUser() user: AuthUser) {
    const summary = `End driver earning rule ${await this.fares.ruleLabel('earningRule', id)} ${dto.validTo ? `on ${day(dto.validTo)}` : 'now'}`;
    return answer(await this.approvals.submit({ kind: 'EARNING_RULE_END', targetId: id, summary, payload: { ...dto } }, user));
  }
}
