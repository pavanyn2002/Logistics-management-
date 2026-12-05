import { Body, Controller, Get, Header, HttpCode, Injectable, Post } from '@nestjs/common';
import { OrderChannel, OrderPaymentMode, Role } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, validate } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { MAX_PAISE } from '../common/dto';
import { DomainError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { orderIntakeRefusal } from '../domain/channels';
import { type SlotAsk, readSheet, rowFields, sheetTemplate } from '../domain/sheet';
import { localInstant, slotIdOf, timeOf, weekdayOf } from '../domain/slots';
import { OrderFieldsDto, OrdersService } from './orders';
import { SettingsService } from './settings';

/** About 500 rows of a full sheet; the JSON body limit is 256 KB. */
const MAX_SHEET_CHARS = 240_000;

class UploadDto {
  @IsUUID() customerId: string;
  @IsString() @MaxLength(MAX_SHEET_CHARS, { message: `The sheet is at most ${MAX_SHEET_CHARS / 1000} KB: split it` }) csv: string;
  /** Checks every row and creates nothing. */
  @IsOptional() @IsBoolean() dryRun?: boolean;
}

/** A row's order, checked by the same rules as the order form. */
class SheetOrderDto extends OrderFieldsDto {
  @IsUUID() customerId: string;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_PAISE) pricePaise?: number;
  @IsOptional() @IsIn([OrderPaymentMode.CREDIT, OrderPaymentMode.CASH]) paymentMode?: OrderPaymentMode;
}

export type RowStatus = 'CREATED' | 'READY' | 'EXISTS' | 'ERROR';
export interface RowResult { line: number; reference: string | null; status: RowStatus; orderNo?: string; errors?: string[] }

/**
 * Sheet upload of a day's orders (PRD CHN-7, STF-6; task L33): rows with a hub and slot, or a pickup and a time. Each
 * row is checked by the order form's rules and created on its own: a bad row is reported and the rest go ahead.
 * Uploading the sheet again creates only the rows not yet created (by reference, per customer).
 */
@Injectable()
export class OrderUploadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly settings: SettingsService,
  ) {}

  async upload(dto: UploadDto, user: AuthUser) {
    const refusal = orderIntakeRefusal(await this.settings.get(), OrderChannel.UPLOAD, 'INTERCITY_FTL');
    if (refusal?.code === 'CHANNEL_CLOSED') throw new DomainError(refusal.code, refusal.message, 403);
    const customer = await this.prisma.party.findUnique({ where: { id: dto.customerId }, select: { roles: true, status: true } });
    if (!customer?.roles.includes('CUSTOMER')) throw new DomainError('BAD_CUSTOMER', 'Customer not found');
    if (customer.status !== 'ACTIVE') throw new DomainError('CUSTOMER_INACTIVE', `Customer is ${customer.status}`);
    const sheet = readSheet(dto.csv);
    if (!sheet.ok) throw new DomainError('BAD_SHEET', sheet.message, 400);

    const seen = new Map<string, number>();
    const results: RowResult[] = [];
    for (const row of sheet.rows) {
      const read = rowFields(row.values);
      if (!read.ok) {
        results.push({ line: row.line, reference: read.reference, status: 'ERROR', errors: read.errors });
        continue;
      }
      const first = seen.get(read.reference);
      if (first) {
        results.push({ line: row.line, reference: read.reference, status: 'ERROR', errors: [`reference: already on line ${first} of this sheet`] });
        continue;
      }
      seen.set(read.reference, row.line);
      results.push(await this.row(row.line, read.reference, read.fields, read.slot, dto, user));
    }
    const count = (s: RowStatus) => results.filter((r) => r.status === s).length;
    return { dryRun: !!dto.dryRun, rows: results, created: count('CREATED'), ready: count('READY'), existing: count('EXISTS'), errors: count('ERROR') };
  }

  private async row(line: number, reference: string, fields: Record<string, unknown>, ask: SlotAsk | null, dto: UploadDto, user: AuthUser): Promise<RowResult> {
    const out = (status: RowStatus, extra: Partial<RowResult> = {}): RowResult => ({ line, reference, status, ...extra });
    const existing = await this.prisma.order.findFirst({ where: { customerId: dto.customerId, channel: OrderChannel.UPLOAD, externalRef: reference }, select: { orderNo: true } });
    if (existing) return out('EXISTS', { orderNo: existing.orderNo });

    const input: Record<string, unknown> = { ...fields, customerId: dto.customerId };
    if (ask) {
      const slot = await this.slotFor(dto.customerId, String(fields.hubCode), ask);
      if (typeof slot === 'string') return out('ERROR', { errors: [slot] });
      input.slotId = slot.slotId;
      input.reportingAt = slot.reportingAt;
    }
    const order = plainToInstance(SheetOrderDto, input);
    const problems = await validate(order, { whitelist: true, forbidNonWhitelisted: true });
    if (problems.length) return out('ERROR', { errors: problems.flatMap((p) => Object.values(p.constraints ?? {}).map((m) => `${p.property}: ${m}`)) });
    if (dto.dryRun) return out('READY');

    try {
      const created = await this.orders.create(order, {
        channel: OrderChannel.UPLOAD, createdById: user.id, externalRef: reference,
        // Two uploads of one sheet at once: the second waits here and finds the first one's order (READ COMMITTED).
        onCreate: async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`upload:${dto.customerId}:${reference}`}))`;
          const same = await tx.order.count({ where: { customerId: dto.customerId, channel: OrderChannel.UPLOAD, externalRef: reference } });
          if (same > 1) throw new DomainError('ALREADY_UPLOADED', 'This reference was uploaded meanwhile', 409);
        },
      });
      return out('CREATED', { orderNo: created.orderNo });
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      // The same row uploaded at once by someone else may have won (and taken the slot's last place): it exists then.
      const won = await this.prisma.order.findFirst({ where: { customerId: dto.customerId, channel: OrderChannel.UPLOAD, externalRef: reference }, select: { orderNo: true } });
      if (won) return out('EXISTS', { orderNo: won.orderNo });
      return out('ERROR', { errors: [err.message] });
    }
  }

  /** The slot of the customer's hub starting at that time on that day, or why there is none. */
  private async slotFor(customerId: string, hubCode: string, ask: SlotAsk): Promise<{ slotId: string; reportingAt: string } | string> {
    const hub = await this.prisma.hub.findUnique({ where: { ownerId_code: { ownerId: customerId, code: hubCode } }, select: { id: true } });
    if (!hub) return `hubCode: this customer has no hub "${hubCode}"`;
    let startsAt: Date;
    try {
      startsAt = localInstant(ask.date, ask.startMin);
    } catch {
      return `slotDate: ${ask.date} is not a date`;
    }
    // In force when the slot starts, as `slotOn` decides it (review of L33: matching midnight missed a template made or
    // replaced during the day).
    const template = await this.prisma.slotTemplate.findFirst({
      where: { hubId: hub.id, weekday: weekdayOf(ask.date), startMin: ask.startMin, validFrom: { lte: startsAt }, OR: [{ validTo: null }, { validTo: { gt: startsAt } }] },
      select: { id: true },
    });
    if (!template) return `slotStart: hub "${hubCode}" has no slot starting at ${timeOf(ask.startMin)} on ${ask.date}`;
    return { slotId: slotIdOf(template.id, ask.date), reportingAt: startsAt.toISOString() };
  }
}

@Controller('orders/upload')
@Roles(Role.ADMIN, Role.OPS)
export class OrderUploadController {
  constructor(private readonly uploads: OrderUploadService) {}

  @Post()
  @HttpCode(200)
  @RateLimit({ name: 'order-upload', limit: 60, windowSec: 3600, by: 'user' })
  upload(@Body() dto: UploadDto, @CurrentUser() user: AuthUser) {
    return this.uploads.upload(dto, user);
  }

  /** A blank sheet with every column, to fill in. */
  @Get('template.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="orders-template.csv"')
  template() {
    return sheetTemplate();
  }
}
