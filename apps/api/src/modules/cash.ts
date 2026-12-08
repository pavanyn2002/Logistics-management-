import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { rupeesText } from '../domain/money';
import { PaymentMode, Prisma, Role, TripStatus } from '@prisma/client';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Roles, isStaff } from '../common/auth';
import { MAX_PAISE } from '../common/dto';
import { DomainError, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AT_THE_DROP, DOOR_MODES, type DoorMode, allocate } from '../domain/cod';
import { assertUpiReferenceFree } from './cod';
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
  /** CASH (the default) or UPI paid to the operator's account at the drop, with the reference the payer's app shows. */
  @IsOptional() @IsIn(DOOR_MODES) mode?: DoorMode;
  @IsOptional() @Matches(/^[A-Za-z0-9]{6,35}$/, { message: 'reference is the UPI reference: 6 to 35 letters and digits' }) reference?: string;
}

class RefundFareDto {
  @IsOptional() @IsString() @MinLength(3) @MaxLength(300) reason?: string;
}

class DepositDto {
  @IsUUID() driverId: string;
  @IsInt() @Min(1) @Max(MAX_PAISE) amountPaise: number;
  @IsIn(DEPOSIT_MODES) mode: PaymentMode;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
}

/** Cash a driver still holds: fares from cash orders (PRD PAY-1) and the goods' value taken at drops (PRD BKG-13). */
export async function driverCashHeld(db: Tx | PrismaService, driverId: string): Promise<number> {
  const [fares, goods] = await Promise.all([
    db.cashCollection.aggregate({ where: { driverId }, _sum: { outstandingPaise: true } }),
    db.codCollection.aggregate({ where: { driverId }, _sum: { outstandingPaise: true } }),
  ]);
  return (fares._sum.outstandingPaise ?? 0) + (goods._sum.outstandingPaise ?? 0);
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
    return {
      paymentMode: trip.order.paymentMode, toCollectPaise: gst.totalPaise, atDrop: trip.order.fareAtDrop,
      collection: c ? { amountPaise: c.amountPaise, mode: c.mode, collectedAt: c.collectedAt } : null,
    };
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
      // The receiver pays at the drop (PRD BKG-14): not before the goods are there.
      if (trip.order.fareAtDrop && !(AT_THE_DROP as readonly string[]).includes(trip.status)) {
        throw new DomainError('NOT_AT_DROP', 'The receiver pays the fare at the drop: take it there, with the goods', 409);
      }
      const upi = dto.mode === 'UPI';
      if (upi && !dto.reference) throw new DomainError('REFERENCE_REQUIRED', "Enter the UPI reference shown on the payer's app", 400);
      if (trip.cashCollection) throw new DomainError('ALREADY_COLLECTED', 'The cash for this trip is already recorded', 409);
      if (trip.invoice) throw new DomainError('INVOICE_ISSUED', 'The invoice is already raised; record the payment against it', 409);
      const { gst } = await this.finance.invoiceFigures(tx, trip);
      if (dto.amountPaise > gst.totalPaise) throw new DomainError('CASH_OVER_DUE', `The customer owes ${rupeesText(gst.totalPaise)}; record no more than that`);
      // The receiver pays the whole fare before the goods are handed over: a part would leave the rest on the sender.
      if (trip.order.fareAtDrop && dto.amountPaise !== gst.totalPaise) {
        throw new DomainError('FARE_AMOUNT_MISMATCH', `Take the whole fare, ${rupeesText(gst.totalPaise)}, at the drop`, 422, { toCollectPaise: gst.totalPaise });
      }
      if (upi) await assertUpiReferenceFree(tx, dto.reference!);

      const collection = await tx.cashCollection.create({
        data: {
          tripId, driverId: trip.driverId, supplierId: trip.supplierId, customerId: trip.order.customerId,
          amountPaise: dto.amountPaise, outstandingPaise: upi ? 0 : dto.amountPaise, recordedById: user.id,
          mode: upi ? PaymentMode.UPI : PaymentMode.CASH, reference: upi ? dto.reference : null,
        },
      });
      // UPI goes to the operator's account: nothing stays with the driver.
      await this.finance.post(tx, tripId, `${upi ? 'UPI' : 'Cash'} collected on ${trip.tripNo}`, [
        upi ? { account: 'BANK', debit: dto.amountPaise } : { account: 'DRIVER_CASH', partyId: trip.driverId, debit: dto.amountPaise },
        { account: 'CUSTOMER_RECEIVABLE', partyId: trip.order.customerId, credit: dto.amountPaise },
      ]);
      // A draft settlement takes the cash off the payment straight away.
      await this.finance.refreshSettlement(tx, tripId);
      return { id: collection.id, amountPaise: collection.amountPaise, mode: collection.mode, collectedAt: collection.collectedAt };
    });
  }

  /**
   * Gives back a fare the receiver paid at the drop (review of L35), as `CodService.refund` does for the goods: before
   * the proof of delivery, cash the driver still holds in full, UPI by the office only. The order can then fail.
   */
  async refundFare(tripId: string, dto: RefundFareDto, user: AuthUser) {
    const staff = isStaff(user);
    if (staff && !dto.reason) throw new DomainError('REASON_REQUIRED', 'Say why the payment went back', 400);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
      const trip = await this.loadTrip(tx, tripId);
      if (!trip || !this.canSee(trip, user)) throw notFound('Trip');
      const c = trip.cashCollection;
      if (!c) throw new DomainError('NOT_COLLECTED', 'No fare was taken on this trip', 409);
      if (!trip.order.fareAtDrop) throw new DomainError('NOT_FARE_AT_DROP', 'Only a fare the receiver paid at the drop is given back here', 409);
      if (!(AT_THE_DROP as readonly string[]).includes(trip.status)) throw new DomainError('NOT_AT_DROP', 'A payment is given back at the drop, before the proof of delivery', 409);
      if (trip.invoice) throw new DomainError('INVOICE_ISSUED', 'The invoice is already raised', 409);
      if (c.mode === PaymentMode.UPI && !staff) throw new DomainError('UPI_REFUND_BY_OFFICE', 'A UPI payment is refunded by the office: call them', 403);
      if (c.mode === PaymentMode.CASH) {
        await lockDriverCash(tx, c.driverId);
        const fresh = await tx.cashCollection.findUniqueOrThrow({ where: { id: c.id }, select: { outstandingPaise: true } });
        if (fresh.outstandingPaise !== c.amountPaise) throw new DomainError('CASH_COUNTED_IN', 'This cash was already counted in: the office refunds it', 409);
      }
      await tx.cashCollection.delete({ where: { id: c.id } });
      await this.finance.post(tx, tripId, `Fare given back on ${trip.tripNo}`, [
        { account: 'CUSTOMER_RECEIVABLE', partyId: trip.order.customerId, debit: c.amountPaise },
        c.mode === PaymentMode.CASH ? { account: 'DRIVER_CASH', partyId: c.driverId, credit: c.amountPaise } : { account: 'BANK', credit: c.amountPaise },
      ]);
      await tx.tripEvent.create({ data: { tripId, type: 'FARE_REFUNDED', actorId: user.id, note: dto.reason ?? null, data: { amountPaise: c.amountPaise, mode: c.mode, reference: c.reference } } });
      await this.finance.refreshSettlement(tx, tripId);
      return { refunded: true, amountPaise: c.amountPaise, mode: c.mode };
    });
  }

  /** Cash handed over by a driver, applied to their oldest collections first; never more than they hold. */
  async deposit(dto: DepositDto, user: AuthUser) {
    const driver = await this.prisma.party.findUnique({ where: { id: dto.driverId }, select: { roles: true, name: true } });
    if (!driver || !driver.roles.includes('DRIVER')) throw notFound('Driver');
    return this.prisma.$transaction(async (tx) => {
      await lockDriverCash(tx, dto.driverId);
      const held = await driverCashHeld(tx, dto.driverId);
      if (dto.amountPaise > held) throw new DomainError('DEPOSIT_EXCEEDS_HELD', `This driver holds ${rupeesText(held)} in cash; deposit no more than that`);

      const deposit = await tx.cashDeposit.create({ data: { driverId: dto.driverId, amountPaise: dto.amountPaise, mode: dto.mode, reference: dto.reference, createdById: user.id } });
      // Fares and the goods' value are one pile of cash in the driver's hands: the deposit clears the oldest first.
      const [fares, goods] = await Promise.all([
        tx.cashCollection.findMany({ where: { driverId: dto.driverId, outstandingPaise: { gt: 0 } }, select: { id: true, outstandingPaise: true, collectedAt: true } }),
        tx.codCollection.findMany({ where: { driverId: dto.driverId, outstandingPaise: { gt: 0 } }, select: { id: true, outstandingPaise: true, collectedAt: true } }),
      ]);
      const open = [...fares.map((c) => ({ ...c, goods: false })), ...goods.map((c) => ({ ...c, goods: true }))].sort((a, b) => a.collectedAt.getTime() - b.collectedAt.getTime());
      const isGoods = new Map(open.map((c) => [c.id, c.goods]));
      for (const part of allocate(dto.amountPaise, open)) {
        const data = { outstandingPaise: { decrement: part.takePaise } };
        if (isGoods.get(part.id)) await tx.codCollection.update({ where: { id: part.id }, data });
        else await tx.cashCollection.update({ where: { id: part.id }, data });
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
    const open = { where: { driverId, outstandingPaise: { gt: 0 } }, orderBy: { collectedAt: 'asc' as const }, take: 200 };
    const select = { id: true, amountPaise: true, outstandingPaise: true, collectedAt: true, trip: { select: { id: true, tripNo: true } } };
    const [heldPaise, collections, goodsCollections, deposits] = await Promise.all([
      driverCashHeld(this.prisma, driverId),
      this.prisma.cashCollection.findMany({ ...open, select }),
      this.prisma.codCollection.findMany({ ...open, select }),
      this.prisma.cashDeposit.findMany({ where: { driverId }, orderBy: { createdAt: 'desc' }, take: 20 }),
    ]);
    const limitPaise = settings.cash.driverCashLimitPaise;
    // `collections` are fares; `goodsCollections` the goods' value taken for senders (cash on delivery).
    return { driver: { id: driver.id, name: driver.name }, heldPaise, limitPaise, atLimit: heldPaise >= limitPaise, collections, goodsCollections, deposits };
  }

  async mine(user: AuthUser) {
    if (!user.partyId) throw forbidden();
    return this.driverSummary(user.partyId);
  }

  /** Drivers holding cash, most first. */
  async holders() {
    const by = { by: ['driverId'] as ['driverId'], where: { outstandingPaise: { gt: 0 } }, _sum: { outstandingPaise: true } as const };
    const [fares, goods] = await Promise.all([this.prisma.cashCollection.groupBy(by), this.prisma.codCollection.groupBy(by)]);
    const held = new Map<string, number>();
    for (const r of [...fares, ...goods]) held.set(r.driverId, (held.get(r.driverId) ?? 0) + (r._sum.outstandingPaise ?? 0));
    const rows = [...held.entries()].sort((a, b) => b[1] - a[1]).slice(0, 500);
    const names = await this.prisma.party.findMany({ where: { id: { in: rows.map(([id]) => id) } }, select: { id: true, name: true, phone: true } });
    const byId = new Map(names.map((p) => [p.id, p]));
    const { cash } = await this.settings.get();
    return rows.map(([driverId, heldPaise]) => ({ driver: byId.get(driverId) ?? { id: driverId, name: null, phone: null }, heldPaise, atLimit: heldPaise >= cash.driverCashLimitPaise }));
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

  @Post('trips/:id/cash/refund')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE, Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'cash-refund', limit: 20, windowSec: 600, by: 'user' })
  refundFare(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RefundFareDto, @CurrentUser() user: AuthUser) {
    return this.cash.refundFare(id, dto, user);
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
