import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { PaymentMode, Prisma, Role, TripStatus } from '@prisma/client';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser, Roles, isStaff } from '../common/auth';
import { MAX_PAISE } from '../common/dto';
import { DomainError, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { FinanceService, lockDriverCash } from './finance';
import { SettingsService } from './settings';

type Tx = Prisma.TransactionClient;

/**
 * Cash is taken from the customer once the goods are loaded (a trip can no longer be cancelled then, so the cash
 * cannot be stranded on a cancelled trip) and until the POD is verified.
 */
const COLLECTABLE: TripStatus[] = ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING', 'RETURNED', 'POD_SUBMITTED', 'POD_VERIFIED'];
const DEPOSIT_MODES: PaymentMode[] = ['CASH', 'BANK', 'UPI'];

class CollectCashDto {
  @IsInt() @Min(1) @Max(MAX_PAISE) amountPaise: number;
}

class DepositDto {
  @IsUUID() driverId: string;
  @IsInt() @Min(1) @Max(MAX_PAISE) amountPaise: number;
  @IsIn(DEPOSIT_MODES) mode: PaymentMode;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
}

/** Cash a driver still holds from cash orders (PRD PAY-1). */
export async function driverCashHeld(db: Tx | PrismaService, driverId: string): Promise<number> {
  const held = await db.cashCollection.aggregate({ where: { driverId }, _sum: { outstandingPaise: true } });
  return held._sum.outstandingPaise ?? 0;
}

/**
 * Cash orders (PRD PAY-1): the driver records the cash taken from the customer, owes it to the operator, and clears it
 * by a deposit or by having it taken off the trip's settlement (FinanceService.approveSettlement).
 */
@Injectable()
export class CashService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly finance: FinanceService,
    private readonly settings: SettingsService,
  ) {}

  private loadTrip(db: Tx | PrismaService, tripId: string) {
    return db.trip.findUnique({ where: { id: tripId }, include: { cashCollection: true, invoice: { select: { id: true } }, order: { include: { customer: true } } } });
  }

  /**
   * Only staff and the trip's driver (an owner-driver included) see what to collect: it is the customer's price, which
   * an agency is never shown. Anyone else is told the trip does not exist.
   */
  private canSee(trip: { driverId: string | null }, user: AuthUser) {
    return isStaff(user) || (!!user.partyId && trip.driverId === user.partyId);
  }

  /** What the driver is to collect on a cash order: the invoice as it would be raised now, tax included. */
  async tripCash(tripId: string, user: AuthUser) {
    const trip = await this.loadTrip(this.prisma, tripId);
    if (!trip || !this.canSee(trip, user)) throw notFound('Trip');
    if (trip.order.paymentMode !== 'CASH') return { paymentMode: trip.order.paymentMode, toCollectPaise: null, collection: null };
    const { gst } = await this.finance.invoiceFigures(this.prisma, trip);
    const c = trip.cashCollection;
    return { paymentMode: trip.order.paymentMode, toCollectPaise: gst.totalPaise, collection: c ? { amountPaise: c.amountPaise, collectedAt: c.collectedAt } : null };
  }

  async collect(tripId: string, dto: CollectCashDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
      const trip = await this.loadTrip(tx, tripId);
      // Only the person holding the cash, or staff, records it: an agency cannot record its driver's cash for them.
      if (!trip || !this.canSee(trip, user)) throw notFound('Trip');
      if (trip.order.paymentMode !== 'CASH') throw new DomainError('NOT_CASH_ORDER', 'This order is not paid in cash');
      // Carriers are never given cash orders; a carrier trip has no driver of ours to hold the cash.
      if (!trip.driverId) throw new DomainError('NOT_CASH_ORDER', 'This trip is run by a carrier');
      if (!COLLECTABLE.includes(trip.status)) throw new DomainError('TRIP_NOT_COLLECTABLE', `Cash cannot be recorded on a trip that is ${trip.status}`, 409);
      if (trip.cashCollection) throw new DomainError('ALREADY_COLLECTED', 'The cash for this trip is already recorded', 409);
      if (trip.invoice) throw new DomainError('INVOICE_ISSUED', 'The invoice is already raised; record the payment against it', 409);
      const { gst } = await this.finance.invoiceFigures(tx, trip);
      if (dto.amountPaise > gst.totalPaise) throw new DomainError('CASH_OVER_DUE', `The customer owes ${gst.totalPaise} paise; record no more than that`);

      const collection = await tx.cashCollection.create({
        data: {
          tripId, driverId: trip.driverId, supplierId: trip.supplierId, customerId: trip.order.customerId,
          amountPaise: dto.amountPaise, outstandingPaise: dto.amountPaise, recordedById: user.id,
        },
      });
      await this.finance.post(tx, tripId, `Cash collected on ${trip.tripNo}`, [
        { account: 'DRIVER_CASH', partyId: trip.driverId, debit: dto.amountPaise },
        { account: 'CUSTOMER_RECEIVABLE', partyId: trip.order.customerId, credit: dto.amountPaise },
      ]);
      // A draft settlement takes the cash off the payment straight away.
      await this.finance.refreshSettlement(tx, tripId);
      return { id: collection.id, amountPaise: collection.amountPaise, collectedAt: collection.collectedAt };
    });
  }

  /** Cash handed over by a driver, applied to their oldest collections first; never more than they hold. */
  async deposit(dto: DepositDto, user: AuthUser) {
    const driver = await this.prisma.party.findUnique({ where: { id: dto.driverId }, select: { roles: true, name: true } });
    if (!driver || !driver.roles.includes('DRIVER')) throw notFound('Driver');
    return this.prisma.$transaction(async (tx) => {
      await lockDriverCash(tx, dto.driverId);
      const held = await driverCashHeld(tx, dto.driverId);
      if (dto.amountPaise > held) throw new DomainError('DEPOSIT_EXCEEDS_HELD', `This driver holds ${held} paise in cash; deposit no more than that`);

      const deposit = await tx.cashDeposit.create({ data: { driverId: dto.driverId, amountPaise: dto.amountPaise, mode: dto.mode, reference: dto.reference, createdById: user.id } });
      let left = dto.amountPaise;
      const open = await tx.cashCollection.findMany({ where: { driverId: dto.driverId, outstandingPaise: { gt: 0 } }, orderBy: { collectedAt: 'asc' } });
      for (const c of open) {
        if (left === 0) break;
        const take = Math.min(left, c.outstandingPaise);
        await tx.cashCollection.update({ where: { id: c.id }, data: { outstandingPaise: { decrement: take } } });
        left -= take;
      }
      await this.finance.post(tx, null, `Cash deposit by ${driver.name}${dto.reference ? ` (${dto.reference})` : ''}`, [
        { account: dto.mode === 'CASH' ? 'CASH' : 'BANK', debit: dto.amountPaise },
        { account: 'DRIVER_CASH', partyId: dto.driverId, credit: dto.amountPaise },
      ]);
      // Draft settlements of trips whose cash was just deposited no longer take it off the payment.
      const drafts = await tx.settlement.findMany({ where: { status: 'DRAFT', trip: { cashCollection: { is: { driverId: dto.driverId } } } }, select: { tripId: true } });
      for (const d of drafts) await this.finance.refreshSettlement(tx, d.tripId);
      return deposit;
    });
  }

  async driverSummary(driverId: string) {
    const [driver, settings] = await Promise.all([
      this.prisma.party.findUnique({ where: { id: driverId }, select: { id: true, name: true, roles: true } }),
      this.settings.get(),
    ]);
    if (!driver || !driver.roles.includes('DRIVER')) throw notFound('Driver');
    const [heldPaise, collections, deposits] = await Promise.all([
      driverCashHeld(this.prisma, driverId),
      this.prisma.cashCollection.findMany({
        where: { driverId, outstandingPaise: { gt: 0 } },
        select: { id: true, amountPaise: true, outstandingPaise: true, collectedAt: true, trip: { select: { id: true, tripNo: true } } },
        orderBy: { collectedAt: 'asc' },
        take: 200,
      }),
      this.prisma.cashDeposit.findMany({ where: { driverId }, orderBy: { createdAt: 'desc' }, take: 20 }),
    ]);
    const limitPaise = settings.cash.driverCashLimitPaise;
    return { driver: { id: driver.id, name: driver.name }, heldPaise, limitPaise, atLimit: heldPaise >= limitPaise, collections, deposits };
  }

  async mine(user: AuthUser) {
    if (!user.partyId) throw forbidden();
    return this.driverSummary(user.partyId);
  }

  /** Drivers holding cash, most first. */
  async holders() {
    const rows = await this.prisma.cashCollection.groupBy({
      by: ['driverId'], where: { outstandingPaise: { gt: 0 } }, _sum: { outstandingPaise: true },
      orderBy: { _sum: { outstandingPaise: 'desc' } }, take: 500,
    });
    const names = await this.prisma.party.findMany({ where: { id: { in: rows.map((r) => r.driverId) } }, select: { id: true, name: true, phone: true } });
    const byId = new Map(names.map((p) => [p.id, p]));
    const { cash } = await this.settings.get();
    return rows.map((r) => {
      const heldPaise = r._sum.outstandingPaise ?? 0;
      return { driver: byId.get(r.driverId) ?? { id: r.driverId, name: null, phone: null }, heldPaise, atLimit: heldPaise >= cash.driverCashLimitPaise };
    });
  }
}

@Controller()
export class CashController {
  constructor(private readonly cash: CashService) {}

  /** Owner-drivers log in as suppliers; an agency's own login is refused inside (it is not the driver). */
  @Get('trips/:id/cash')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE, Role.DRIVER, Role.SUPPLIER)
  tripCash(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.cash.tripCash(id, user);
  }

  @Post('trips/:id/cash')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE, Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'cash-collect', limit: 30, windowSec: 600, by: 'user' })
  collect(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CollectCashDto, @CurrentUser() user: AuthUser) {
    return this.cash.collect(id, dto, user);
  }

  @Post('cash/deposits')
  @Roles(Role.ADMIN, Role.FINANCE)
  deposit(@Body() dto: DepositDto, @CurrentUser() user: AuthUser) {
    return this.cash.deposit(dto, user);
  }

  @Get('cash/drivers')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  holders() {
    return this.cash.holders();
  }

  @Get('cash/drivers/:id')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  driver(@Param('id', ParseUUIDPipe) id: string) {
    return this.cash.driverSummary(id);
  }

  /** A driver's own cash in hand; owner-drivers log in as suppliers. */
  @Get('cash/me')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  mine(@CurrentUser() user: AuthUser) {
    return this.cash.mine(user);
  }
}
