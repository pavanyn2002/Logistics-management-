import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import { rupeesText } from '../domain/money';
import { CodNetting, PaymentMode, Prisma, RemittanceStatus, Role } from '@prisma/client';
import type { Response } from 'express';
import { IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ApiClientPrincipal, AuthUser, CurrentClient, CurrentUser, PlatformClient, Roles, isStaff } from '../common/auth';
import { MAX_PAISE } from '../common/dto';
import { DomainError, notFound } from '../common/errors';
import { capList, cutAt, markCut } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AT_THE_DROP, DOOR_MODES, type DoorMode, allocate, cashUp, nettingOn, pickNetting, remittanceCsv } from '../domain/cod';
import { routeStatus, stopStatus } from '../domain/routes';
import { financialYear, seriesNumber } from '../domain/eway';
import { FinanceService, invoicesDuePaise, lockDriverCash } from './finance';
import { SettingsService } from './settings';

type Tx = Prisma.TransactionClient;

/**
 * Refuses a UPI reference already recorded for another payment, fare or goods (review of L35): one reference stands for
 * one payment, so a driver cannot pass off cash kept back as a UPI payment by reusing a reference. The unique indexes
 * catch a race on one table; this check covers the other.
 */
export async function assertUpiReferenceFree(tx: Tx, reference: string) {
  const [cod, fare] = await Promise.all([
    tx.codCollection.findUnique({ where: { reference }, select: { id: true } }),
    tx.cashCollection.findUnique({ where: { reference }, select: { id: true } }),
  ]);
  if (cod || fare) throw new DomainError('UPI_REFERENCE_USED', 'This UPI reference is already recorded for another payment: check the reference on the payer\'s app', 409);
}

/** Collections finance can pay on to the merchant: cash counted in at the hub, or UPI found on the bank statement. */
const READY = { remittanceId: null, outstandingPaise: 0, OR: [{ mode: PaymentMode.CASH }, { upiConfirmedAt: { not: null } }] } satisfies Prisma.CodCollectionWhereInput;

/** A UPI reference as apps show it: letters and digits, 6 to 35 of them. */
const UPI_REF = /^[A-Za-z0-9]{6,35}$/;

class CollectCodDto {
  /** The amount the driver took: it must be the order's COD amount, so a mistyped or stale screen is caught. */
  @IsInt() @Min(1) @Max(MAX_PAISE) amountPaise: number;
  @IsIn(DOOR_MODES) mode: DoorMode;
  @IsOptional() @Matches(UPI_REF, { message: 'reference is the UPI reference: 6 to 35 letters and digits' }) reference?: string;
}

class RefundDto {
  /** Why the money went back (the receiver refused the goods after paying, a wrong amount was taken). Staff must say. */
  @IsOptional() @IsString() @MinLength(3) @MaxLength(300) reason?: string;
}

class RejectUpiDto {
  @IsString() @MinLength(3) @MaxLength(300) reason: string;
}

class CashUpDto {
  @IsInt() @Min(0) @Max(MAX_PAISE) countedPaise: number;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

class DraftRemittanceDto {
  @IsUUID() customerId: string;
}

class CodNettingDto {
  @IsEnum(CodNetting) netting: CodNetting;
}

/** A statement with hundreds of lines and invoices is still made or paid in one transaction. */
const STATEMENT_TIMEOUT_MS = 30_000;
/** How many open invoices a statement looks at to take off (oldest first). */
/** Rows shown at once on the COD screen: UPI payments to check, and statements. */
const UPI_LIST_LIMIT = 500;
const REMITTANCE_LIST_LIMIT = 200;
const NETTING_READ = 500;

class PayRemittanceDto {
  /** Required unless the statement's invoices took the whole COD (task L44). */
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9-]{6,40}$/, { message: 'reference is the bank transfer reference (UTR): 6 to 40 letters, digits or dashes' }) reference?: string;
}

class RemittanceQuery {
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsEnum(RemittanceStatus) status?: RemittanceStatus;
}

const REMITTANCE_SELECT = {
  id: true, remittanceNo: true, customerId: true, status: true, totalPaise: true, codPaise: true, nettedPaise: true, reference: true, createdAt: true, paidAt: true,
  customer: { select: { id: true, name: true } },
} satisfies Prisma.CodRemittanceSelect;

const LINE_SELECT = {
  id: true, amountPaise: true, mode: true, reference: true, collectedAt: true,
  order: { select: { id: true, orderNo: true, externalRef: true } },
} satisfies Prisma.CodCollectionSelect;

const NETTED_SELECT = { id: true, invoiceNo: true, issuedAt: true, nettedPaise: true, trip: { select: { tripNo: true } } } satisfies Prisma.InvoiceSelect;

/**
 * Cash on delivery (PRD BKG-13, FLT-4; task L35): the driver takes the goods' value at the drop, the route's cash is
 * counted at the hub, and what the operator holds for a merchant is paid on to them with a remittance statement.
 *
 * Ledger: a collection is DRIVER_CASH (cash) or BANK (UPI) against COD_PAYABLE for the merchant; the cash-up is CASH
 * against DRIVER_CASH; a paid remittance is COD_PAYABLE against BANK, and (task L44) against CUSTOMER_RECEIVABLE for each
 * of the merchant's invoices it pays out of the COD.
 */
@Injectable()
export class CodService {
  constructor(private readonly prisma: PrismaService, private readonly finance: FinanceService, private readonly settings: SettingsService) {}

  /** Only staff and the trip's driver see a trip's COD; anyone else is told the trip does not exist. */
  private canSee(trip: { driverId: string | null }, user: AuthUser) {
    return isStaff(user) || (!!user.partyId && trip.driverId === user.partyId);
  }

  /** What the driver is to take at the drop for the sender, and whether it is taken. */
  async ofTrip(tripId: string, user: AuthUser) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { driverId: true, returnToSender: true, order: { select: { codPaise: true } }, codCollection: { select: { amountPaise: true, mode: true, collectedAt: true } } } });
    if (!trip || !this.canSee(trip, user)) throw notFound('Trip');
    const due = trip.returnToSender ? 0 : trip.order.codPaise;
    return { codPaise: due, collection: trip.codCollection };
  }

  async collect(tripId: string, dto: CollectCodDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
      const trip = await tx.trip.findUnique({
        where: { id: tripId },
        select: { id: true, tripNo: true, status: true, driverId: true, returnToSender: true, orderId: true, order: { select: { codPaise: true, customerId: true, orderNo: true } } },
      });
      if (!trip || !this.canSee(trip, user)) throw notFound('Trip');
      if (trip.order.codPaise === 0 || trip.returnToSender) throw new DomainError('NOT_COD_ORDER', 'Nothing is to be collected for the goods on this trip');
      if (!trip.driverId) throw new DomainError('NOT_COD_ORDER', 'This trip is run by a carrier');
      if (!(AT_THE_DROP as readonly string[]).includes(trip.status)) throw new DomainError('NOT_AT_DROP', 'Take the payment at the drop, with the goods', 409);
      if (await tx.codCollection.findUnique({ where: { orderId: trip.orderId }, select: { id: true } })) {
        throw new DomainError('ALREADY_COLLECTED', 'The payment for these goods is already recorded', 409);
      }
      if (dto.amountPaise !== trip.order.codPaise) {
        throw new DomainError('COD_AMOUNT_MISMATCH', `Collect exactly ${rupeesText(trip.order.codPaise)} for these goods; a part payment is not taken`, 422, { codPaise: trip.order.codPaise });
      }
      if (dto.mode === 'UPI' && !dto.reference) throw new DomainError('REFERENCE_REQUIRED', 'Enter the UPI reference shown on the receiver\'s app', 400);
      const cash = dto.mode === 'CASH';
      if (!cash) await assertUpiReferenceFree(tx, dto.reference!);
      const c = await tx.codCollection.create({
        data: {
          orderId: trip.orderId, tripId, driverId: trip.driverId, customerId: trip.order.customerId, amountPaise: dto.amountPaise,
          mode: cash ? PaymentMode.CASH : PaymentMode.UPI, reference: cash ? null : dto.reference, outstandingPaise: cash ? dto.amountPaise : 0, recordedById: user.id,
        },
      });
      await this.finance.post(tx, tripId, `Cash on delivery taken on ${trip.tripNo} for ${trip.order.orderNo}`, [
        cash ? { account: 'DRIVER_CASH', partyId: trip.driverId, debit: dto.amountPaise } : { account: 'BANK', debit: dto.amountPaise },
        { account: 'COD_PAYABLE', partyId: trip.order.customerId, credit: dto.amountPaise },
      ]);
      return { id: c.id, amountPaise: c.amountPaise, mode: c.mode, collectedAt: c.collectedAt };
    });
  }

  /**
   * Gives back the goods' payment at the door (review of L35): the receiver refused the goods after paying, or the
   * wrong order was paid for. Only before the proof of delivery, while the trip is at the drop. The driver hands back
   * cash they still hold in full; a UPI payment is refunded by the operator, so only staff record it. The ledger entry
   * is reversed and the order can then fail or be paid again.
   */
  async refund(tripId: string, dto: RefundDto, user: AuthUser) {
    const staff = isStaff(user);
    if (staff && !dto.reason) throw new DomainError('REASON_REQUIRED', 'Say why the payment went back', 400);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
      const trip = await tx.trip.findUnique({ where: { id: tripId }, select: { id: true, tripNo: true, status: true, driverId: true, order: { select: { orderNo: true } }, codCollection: true } });
      if (!trip || !this.canSee(trip, user)) throw notFound('Trip');
      const c = trip.codCollection;
      if (!c) throw new DomainError('NOT_COLLECTED', 'Nothing was taken for the goods on this trip', 409);
      if (!(AT_THE_DROP as readonly string[]).includes(trip.status)) throw new DomainError('NOT_AT_DROP', 'A payment is given back at the drop, before the proof of delivery', 409);
      if (c.remittanceId) throw new DomainError('ON_REMITTANCE', 'This payment is on a statement to the merchant', 409);
      if (c.mode === PaymentMode.UPI && !staff) throw new DomainError('UPI_REFUND_BY_OFFICE', 'A UPI payment is refunded by the office: call them', 403);
      if (c.mode === PaymentMode.CASH) {
        await lockDriverCash(tx, c.driverId);
        const fresh = await tx.codCollection.findUniqueOrThrow({ where: { id: c.id }, select: { outstandingPaise: true } });
        if (fresh.outstandingPaise !== c.amountPaise) throw new DomainError('CASH_COUNTED_IN', 'This cash was already counted in at the hub: the office refunds it', 409);
      }
      const gone = await tx.codCollection.deleteMany({ where: { id: c.id, remittanceId: null } });
      if (gone.count !== 1) throw new DomainError('ON_REMITTANCE', 'This payment is on a statement to the merchant', 409);
      await this.finance.post(tx, tripId, `Cash on delivery given back on ${trip.tripNo} for ${trip.order.orderNo}`, [
        { account: 'COD_PAYABLE', partyId: c.customerId, debit: c.amountPaise },
        c.mode === PaymentMode.CASH ? { account: 'DRIVER_CASH', partyId: c.driverId, credit: c.amountPaise } : { account: 'BANK', credit: c.amountPaise },
      ]);
      await tx.tripEvent.create({
        data: { tripId, type: 'COD_REFUNDED', actorId: user.id, note: dto.reason ?? null, data: { amountPaise: c.amountPaise, mode: c.mode, reference: c.reference } },
      });
      return { refunded: true, amountPaise: c.amountPaise, mode: c.mode };
    });
  }

  // ---- the route's cash at the hub ----

  /** The cash the route's drops took (goods and fares) that its driver still holds, oldest first. */
  private async routeCash(db: Tx | PrismaService, routeId: string, driverId: string) {
    const [cod, fares] = await Promise.all([
      db.codCollection.findMany({ where: { driverId, outstandingPaise: { gt: 0 }, trip: { routeId } }, select: { id: true, outstandingPaise: true, collectedAt: true, trip: { select: { tripNo: true } } } }),
      db.cashCollection.findMany({ where: { driverId, outstandingPaise: { gt: 0 }, trip: { routeId } }, select: { id: true, outstandingPaise: true, collectedAt: true, tripId: true, trip: { select: { tripNo: true } } } }),
    ]);
    const lines = [
      ...cod.map((c) => ({ kind: 'COD' as const, id: c.id, outstandingPaise: c.outstandingPaise, collectedAt: c.collectedAt, tripNo: c.trip.tripNo, tripId: null })),
      ...fares.map((c) => ({ kind: 'FARE' as const, id: c.id, outstandingPaise: c.outstandingPaise, collectedAt: c.collectedAt, tripNo: c.trip.tripNo, tripId: c.tripId })),
    ].sort((a, b) => a.collectedAt.getTime() - b.collectedAt.getTime());
    return { lines, expectedPaise: lines.reduce((s, l) => s + l.outstandingPaise, 0) };
  }

  private async route(id: string) {
    const route = await this.prisma.route.findUnique({ where: { id }, select: { id: true, routeNo: true, driverId: true, status: true, driver: { select: { name: true } } } });
    if (!route) throw notFound('Route');
    return route;
  }

  /**
   * The route's cash is counted in once, when the driver is back: every drop delivered or failed (review of L35). A count
   * part way through would leave later drops' cash to a deposit.
   */
  private async assertRouteFinished(tx: Tx, routeId: string, stored: Parameters<typeof routeStatus>[0]) {
    const [stops, trips] = await Promise.all([
      tx.routeStop.findMany({ where: { routeId }, select: { kind: true, orderId: true } }),
      tx.trip.findMany({ where: { routeId, status: { not: 'CANCELLED' } }, select: { orderId: true, status: true, returnToSender: true } }),
    ]);
    const tripOf = new Map(trips.map((t) => [t.orderId, t]));
    const status = routeStatus(stored, stops.map((s) => ({ kind: s.kind, status: stopStatus(s.kind, tripOf.get(s.orderId) ?? null) })));
    if (status !== 'COMPLETED') throw new DomainError('ROUTE_NOT_FINISHED', 'Count the route\'s cash in when the driver is back: some drops are still to be made', 409);
  }

  async routeCashView(routeId: string) {
    const route = await this.route(routeId);
    const done = await this.prisma.cashDeposit.findUnique({ where: { routeId }, select: { id: true, amountPaise: true, expectedPaise: true, shortPaise: true, note: true, createdAt: true } });
    const open = route.driverId ? await this.routeCash(this.prisma, routeId, route.driverId) : { lines: [], expectedPaise: 0 };
    return { route: { id: route.id, routeNo: route.routeNo, driver: route.driverId ? { id: route.driverId, name: route.driver?.name ?? null } : null }, ...open, cashUp: done };
  }

  async cashUp(routeId: string, dto: CashUpDto, user: AuthUser) {
    const route = await this.route(routeId);
    if (!route.driverId) throw new DomainError('NO_DRIVER', 'The route has no driver to take cash from', 409);
    const driverId = route.driverId;
    return this.prisma.$transaction(async (tx) => {
      await lockDriverCash(tx, driverId);
      await this.assertRouteFinished(tx, routeId, route.status);
      if (await tx.cashDeposit.findUnique({ where: { routeId }, select: { id: true } })) throw new DomainError('ALREADY_CASHED_UP', 'This route\'s cash is already counted: take any more as a deposit', 409);
      const { lines, expectedPaise } = await this.routeCash(tx, routeId, driverId);
      if (expectedPaise === 0) throw new DomainError('NOTHING_TO_CASH_UP', 'The driver holds no cash from this route', 409);
      const counted = cashUp(expectedPaise, dto.countedPaise);
      if (!counted.ok) throw new DomainError('COUNT_OVER_EXPECTED', counted.error, 422);

      const deposit = await tx.cashDeposit.create({
        data: { driverId, amountPaise: dto.countedPaise, mode: PaymentMode.CASH, routeId, expectedPaise, shortPaise: counted.shortPaise, note: dto.note, createdById: user.id },
      });
      const byId = new Map(lines.map((l) => [l.id, l]));
      for (const part of allocate(dto.countedPaise, lines)) {
        const line = byId.get(part.id)!;
        const where = { id: part.id, outstandingPaise: { gte: part.takePaise } };
        const data = { outstandingPaise: { decrement: part.takePaise } };
        const done = line.kind === 'COD' ? await tx.codCollection.updateMany({ where, data }) : await tx.cashCollection.updateMany({ where, data });
        if (done.count !== 1) throw new DomainError('CASH_CHANGED', 'The driver\'s cash changed while it was counted: count again', 409);
      }
      await this.finance.post(tx, null, `Cash-up of route ${route.routeNo}${counted.shortPaise ? ` (short ${rupeesText(counted.shortPaise)}, left with the driver)` : ''}`, [
        { account: 'CASH', debit: dto.countedPaise },
        { account: 'DRIVER_CASH', partyId: driverId, credit: dto.countedPaise },
      ]);
      // Fares counted in no longer come off the drivers' draft settlements.
      for (const tripId of new Set(lines.filter((l) => l.kind === 'FARE').map((l) => l.tripId!))) await this.finance.refreshSettlement(tx, tripId);
      return { id: deposit.id, expectedPaise, countedPaise: dto.countedPaise, shortPaise: counted.shortPaise };
    });
  }

  // ---- remittances to merchants ----

  /** Per merchant: what the operator holds and can pay on now, and what is still in drivers' hands. */
  async due() {
    const [ready, pending, unconfirmed] = await Promise.all([
      this.prisma.codCollection.groupBy({ by: ['customerId'], where: READY, _sum: { amountPaise: true }, _count: { _all: true } }),
      this.prisma.codCollection.groupBy({ by: ['customerId'], where: { remittanceId: null, outstandingPaise: { gt: 0 } }, _sum: { amountPaise: true } }),
      this.prisma.codCollection.groupBy({ by: ['customerId'], where: { remittanceId: null, mode: PaymentMode.UPI, upiConfirmedAt: null }, _sum: { amountPaise: true } }),
    ]);
    const ids = [...new Set([...ready, ...pending, ...unconfirmed].map((r) => r.customerId))];
    const upiBy = new Map(unconfirmed.map((p) => [p.customerId, p._sum.amountPaise ?? 0]));
    const names = new Map((await this.prisma.party.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
    const pendingBy = new Map(pending.map((p) => [p.customerId, p._sum.amountPaise ?? 0]));
    const readyBy = new Map(ready.map((r) => [r.customerId, r]));
    return ids
      .map((id) => ({
        customer: { id, name: names.get(id) ?? null },
        readyPaise: readyBy.get(id)?._sum.amountPaise ?? 0,
        readyCount: readyBy.get(id)?._count._all ?? 0,
        withDriversPaise: pendingBy.get(id) ?? 0,
        upiToConfirmPaise: upiBy.get(id) ?? 0,
      }))
      .sort((a, b) => b.readyPaise - a.readyPaise);
  }

  /**
   * Drafts a statement of every collection held for the merchant and not yet on one (cash counted in, or UPI). With
   * netting on for the merchant (task L44), its unpaid delivery invoices are taken off, oldest first, whole ones that fit.
   */
  async draft(dto: DraftRemittanceDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'cod-remit:' + dto.customerId}))`;
      const lines = await tx.codCollection.findMany({ where: { ...READY, customerId: dto.customerId }, select: { id: true, amountPaise: true } });
      if (lines.length === 0) throw new DomainError('NOTHING_TO_REMIT', 'Nothing collected for this merchant is ready to pay on: cash must be counted in at the hub, and UPI found on the bank statement, first', 409);
      const codPaise = lines.reduce((s, l) => s + l.amountPaise, 0);
      const netted = await this.invoicesToNet(tx, dto.customerId, codPaise);
      const fy = financialYear(new Date());
      const remittanceNo = seriesNumber('COD', fy, await this.prisma.nextCounter(tx, `COD/${fy}`));
      const r = await tx.codRemittance.create({
        data: { remittanceNo, customerId: dto.customerId, codPaise, nettedPaise: netted.nettedPaise, totalPaise: codPaise - netted.nettedPaise, createdById: user.id },
        select: REMITTANCE_SELECT,
      });
      const taken = await tx.codCollection.updateMany({ where: { ...READY, id: { in: lines.map((l) => l.id) } }, data: { remittanceId: r.id } });
      if (taken.count !== lines.length) throw new DomainError('REMITTANCE_CHANGED', 'The collections changed while the statement was made: try again', 409);
      // Each invoice is held for the statement unless it was paid or put on another meanwhile.
      for (const inv of netted.picked) {
        const held = await tx.invoice.updateMany({ where: { id: inv.id, status: 'ISSUED', remittanceId: null }, data: { remittanceId: r.id, nettedPaise: inv.duePaise } });
        if (held.count !== 1) throw new DomainError('REMITTANCE_CHANGED', 'An invoice changed while the statement was made: try again', 409);
      }
      return r;
    }, { timeout: STATEMENT_TIMEOUT_MS });
  }

  /** The merchant's open invoices a statement of `codPaise` pays, when netting is on for it (task L44). */
  private async invoicesToNet(tx: Tx, customerId: string, codPaise: number) {
    const [customer, { cash }] = await Promise.all([
      tx.party.findUniqueOrThrow({ where: { id: customerId }, select: { codNetting: true } }),
      this.settings.get(),
    ]);
    if (!nettingOn(customer.codNetting, cash.codNetFreight)) return { picked: [], nettedPaise: 0 };
    const open = await tx.invoice.findMany({
      where: { customerId, status: 'ISSUED', remittanceId: null }, select: { id: true, tripId: true, totalPaise: true },
      orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }], take: NETTING_READ,
    });
    const due = await invoicesDuePaise(tx, open);
    return pickNetting(codPaise, open.map((inv) => ({ id: inv.id, duePaise: due.get(inv.id) ?? 0 })));
  }

  /** A merchant's choice about COD netting (task L44): follow the setting, always, or never. */
  async setNetting(customerId: string, dto: CodNettingDto) {
    const found = await this.prisma.party.findUnique({ where: { id: customerId }, select: { roles: true } });
    if (!found) throw notFound('Customer');
    if (!found.roles.includes('CUSTOMER')) throw new DomainError('NOT_A_CUSTOMER', 'Only a customer has COD statements', 409);
    return this.prisma.party.update({ where: { id: customerId }, data: { codNetting: dto.netting }, select: { id: true, name: true, codNetting: true } });
  }

  // ---- UPI taken at the door, checked against the bank statement ----

  /** UPI payments taken at drops and not yet found on the bank statement, oldest first. */
  async upiToConfirm() {
    const rows = await this.prisma.codCollection.findMany({
      where: { mode: PaymentMode.UPI, upiConfirmedAt: null, remittanceId: null },
      select: { id: true, amountPaise: true, reference: true, collectedAt: true, order: { select: { orderNo: true } }, trip: { select: { tripNo: true } }, customerId: true, driverId: true },
      orderBy: [{ collectedAt: 'asc' }, { id: 'asc' }], take: UPI_LIST_LIMIT + 1,
    });
    return capList(rows, UPI_LIST_LIMIT);
  }

  async confirmUpi(id: string, user: AuthUser) {
    const done = await this.prisma.codCollection.updateMany({ where: { id, mode: PaymentMode.UPI, upiConfirmedAt: null }, data: { upiConfirmedAt: new Date(), upiConfirmedById: user.id } });
    if (done.count !== 1) {
      if (!(await this.prisma.codCollection.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Collection');
      throw new DomainError('NOT_UPI_TO_CONFIRM', 'This payment is not a UPI payment waiting to be checked', 409);
    }
    return { id, confirmed: true };
  }

  /**
   * No such UPI payment reached the bank: the driver took the money some other way, so it becomes cash the driver owes,
   * counted in the driver cash limit and cleared by a deposit (review of L35).
   */
  async rejectUpi(id: string, dto: RejectUpiDto) {
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.codCollection.findUnique({ where: { id }, select: { id: true, driverId: true, amountPaise: true, tripId: true, reference: true, trip: { select: { tripNo: true } } } });
      if (!c) throw notFound('Collection');
      await lockDriverCash(tx, c.driverId);
      const done = await tx.codCollection.updateMany({
        where: { id, mode: PaymentMode.UPI, upiConfirmedAt: null, remittanceId: null },
        data: { mode: PaymentMode.CASH, outstandingPaise: c.amountPaise, upiRejectedAt: new Date(), upiRejectNote: dto.reason },
      });
      if (done.count !== 1) throw new DomainError('NOT_UPI_TO_CONFIRM', 'This payment is not a UPI payment waiting to be checked', 409);
      await this.finance.post(tx, c.tripId, `UPI ${c.reference} on ${c.trip.tripNo} not received: owed by the driver`, [
        { account: 'DRIVER_CASH', partyId: c.driverId, debit: c.amountPaise },
        { account: 'BANK', credit: c.amountPaise },
      ]);
      return { id, rejected: true, owedByDriverPaise: c.amountPaise };
    });
  }

  async pay(id: string, dto: PayRemittanceDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.codRemittance.findUnique({
        where: { id }, select: { id: true, remittanceNo: true, customerId: true, totalPaise: true, status: true, invoices: { select: { id: true, tripId: true, invoiceNo: true, totalPaise: true, nettedPaise: true } } },
      });
      if (!r) throw notFound('Remittance');
      // Nothing left to transfer when the invoices took the whole COD: then no bank reference (review of L44).
      if (r.totalPaise > 0 && !dto.reference) throw new DomainError('REFERENCE_REQUIRED', 'Enter the bank transfer reference (UTR) of the payment to the merchant', 400);
      const reference = r.totalPaise > 0 ? dto.reference : null;
      const done = await tx.codRemittance.updateMany({ where: { id, status: RemittanceStatus.DRAFT }, data: { status: RemittanceStatus.PAID, reference, paidAt: new Date(), paidById: user.id } });
      if (done.count !== 1) throw new DomainError('REMITTANCE_NOT_DRAFT', `This statement is ${r.status.toLowerCase()}: only a draft is paid`, 409);
      // What each invoice still owes is checked again: a refund of an online payment since the draft would change it.
      const due = await invoicesDuePaise(tx, r.invoices);
      const changed = r.invoices.find((inv) => due.get(inv.id) !== inv.nettedPaise);
      if (changed) throw new DomainError('REMITTANCE_CHANGED', `What is owed on ${changed.invoiceNo} changed since the statement was drafted: withdraw it and draft it again`, 409);
      await this.finance.post(tx, null, `COD remittance ${r.remittanceNo}${reference ? ` (${reference})` : ', settled by invoices'}`, [
        { account: 'COD_PAYABLE', partyId: r.customerId, debit: r.totalPaise },
        { account: 'BANK', credit: r.totalPaise },
      ]);
      // The merchant's invoices paid out of its COD (task L44): each is received on its own trip, from what was held.
      for (const inv of r.invoices) {
        await this.finance.post(tx, inv.tripId, `${inv.invoiceNo} paid out of COD on ${r.remittanceNo}`, [
          { account: 'COD_PAYABLE', partyId: r.customerId, debit: inv.nettedPaise ?? 0 },
          { account: 'CUSTOMER_RECEIVABLE', partyId: r.customerId, credit: inv.nettedPaise ?? 0 },
        ]);
      }
      const paid = await tx.invoice.updateMany({ where: { remittanceId: id, status: 'ISSUED' }, data: { status: 'PAID', paidAt: new Date() } });
      if (paid.count !== r.invoices.length) throw new DomainError('REMITTANCE_CHANGED', `An invoice on ${r.remittanceNo} is no longer open: withdraw it and draft it again`, 409);
      return tx.codRemittance.findUniqueOrThrow({ where: { id }, select: REMITTANCE_SELECT });
    }, { timeout: STATEMENT_TIMEOUT_MS });
  }

  /** Withdraws a draft: its collections go back to wait for the next statement. */
  async cancel(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const done = await tx.codRemittance.updateMany({ where: { id, status: RemittanceStatus.DRAFT }, data: { status: RemittanceStatus.CANCELLED } });
      if (done.count !== 1) {
        if (!(await tx.codRemittance.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Remittance');
        throw new DomainError('REMITTANCE_NOT_DRAFT', 'Only a draft statement is withdrawn', 409);
      }
      await tx.codCollection.updateMany({ where: { remittanceId: id }, data: { remittanceId: null } });
      await tx.invoice.updateMany({ where: { remittanceId: id }, data: { remittanceId: null, nettedPaise: null } });
      return { id, status: RemittanceStatus.CANCELLED };
    });
  }

  /** The latest statements; an answer cut at the limit says so (X-List-Cut). */
  async list(q: RemittanceQuery, customerId?: string) {
    const rows = await this.prisma.codRemittance.findMany({
      where: { customerId: customerId ?? q.customerId, status: q.status },
      select: REMITTANCE_SELECT, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: REMITTANCE_LIST_LIMIT + 1,
    });
    return capList(rows, REMITTANCE_LIST_LIMIT);
  }

  /** A statement with its lines; `customerId` scopes it to one merchant (the platform's view). */
  async get(id: string, customerId?: string) {
    const r = await this.prisma.codRemittance.findUnique({
      where: { id },
      select: { ...REMITTANCE_SELECT, collections: { select: LINE_SELECT, orderBy: { collectedAt: 'asc' } }, invoices: { select: NETTED_SELECT, orderBy: { issuedAt: 'asc' } } },
    });
    if (!r || (customerId && r.customerId !== customerId)) throw notFound('Remittance');
    // A withdrawn draft lists nothing: its collections went back.
    return r;
  }

  async csv(id: string, res: Response, customerId?: string) {
    const r = await this.get(id, customerId);
    const lines = r.collections.map((c) => ({ orderNo: c.order.orderNo, externalRef: c.order.externalRef, collectedAt: c.collectedAt, mode: c.mode as DoorMode, amountPaise: c.amountPaise }));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${r.remittanceNo.replace(/\//g, '-')}.csv"`);
    return remittanceCsv(lines, r.invoices.map((i) => ({ invoiceNo: i.invoiceNo, issuedAt: i.issuedAt, nettedPaise: i.nettedPaise ?? 0 })));
  }
}

@Controller()
export class CodController {
  constructor(private readonly cod: CodService) {}

  /** Owner-drivers log in as suppliers; an agency's own login is refused inside (it is not the driver). */
  @Get('trips/:id/cod')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE, Role.DRIVER, Role.SUPPLIER)
  ofTrip(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.cod.ofTrip(id, user);
  }

  @Post('trips/:id/cod')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE, Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'cod-collect', limit: 60, windowSec: 600, by: 'user' })
  collect(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CollectCodDto, @CurrentUser() user: AuthUser) {
    return this.cod.collect(id, dto, user);
  }

  @Post('trips/:id/cod/refund')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE, Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'cod-refund', limit: 20, windowSec: 600, by: 'user' })
  refund(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RefundDto, @CurrentUser() user: AuthUser) {
    return this.cod.refund(id, dto, user);
  }

  @Get('routes/:id/cash')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  routeCash(@Param('id', ParseUUIDPipe) id: string) {
    return this.cod.routeCashView(id);
  }

  @Post('routes/:id/cash-up')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  cashUp(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CashUpDto, @CurrentUser() user: AuthUser) {
    return this.cod.cashUp(id, dto, user);
  }

  @Get('cod/due')
  @Roles(Role.ADMIN, Role.FINANCE)
  due() {
    return this.cod.due();
  }

  @Get('cod/upi')
  @Roles(Role.ADMIN, Role.FINANCE)
  upiToConfirm() {
    return this.cod.upiToConfirm();
  }

  @Post('cod/upi/:id/confirm')
  @Roles(Role.ADMIN, Role.FINANCE)
  confirmUpi(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.cod.confirmUpi(id, user);
  }

  @Post('cod/upi/:id/reject')
  @Roles(Role.ADMIN, Role.FINANCE)
  rejectUpi(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectUpiDto) {
    return this.cod.rejectUpi(id, dto);
  }

  @Get('cod/remittances')
  @Roles(Role.ADMIN, Role.FINANCE)
  list(@Query() q: RemittanceQuery) {
    return this.cod.list(q);
  }

  /** Whether a merchant's unpaid delivery invoices come off its COD statements (task L44). */
  @Put('parties/:id/cod-netting')
  @Roles(Role.ADMIN, Role.FINANCE)
  setNetting(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CodNettingDto) {
    return this.cod.setNetting(id, dto);
  }

  @Post('cod/remittances')
  @Roles(Role.ADMIN, Role.FINANCE)
  draft(@Body() dto: DraftRemittanceDto, @CurrentUser() user: AuthUser) {
    return this.cod.draft(dto, user);
  }

  @Get('cod/remittances/:id')
  @Roles(Role.ADMIN, Role.FINANCE)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.cod.get(id);
  }

  @Get('cod/remittances/:id/csv')
  @Roles(Role.ADMIN, Role.FINANCE)
  csv(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    return this.cod.csv(id, res);
  }

  @Post('cod/remittances/:id/pay')
  @Roles(Role.ADMIN, Role.FINANCE)
  pay(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PayRemittanceDto, @CurrentUser() user: AuthUser) {
    return this.cod.pay(id, dto, user);
  }

  @Post('cod/remittances/:id/cancel')
  @Roles(Role.ADMIN, Role.FINANCE)
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.cod.cancel(id);
  }
}

/** A store's own COD statements, through the storefront API (PRD FLT-4). */
@Controller('platform/cod/remittances')
@PlatformClient()
export class PlatformCodController {
  constructor(private readonly cod: CodService) {}

  @Get()
  async list(@CurrentClient() client: ApiClientPrincipal) {
    const items = await this.cod.list({}, client.customerId);
    // The latest statements; more than the limit says so (X-List-Cut).
    const limit = cutAt(items);
    return limit === null ? { items } : markCut({ items }, limit);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentClient() client: ApiClientPrincipal) {
    return this.cod.get(id, client.customerId);
  }

  @Get(':id/csv')
  csv(@Param('id', ParseUUIDPipe) id: string, @CurrentClient() client: ApiClientPrincipal, @Res({ passthrough: true }) res: Response) {
    return this.cod.csv(id, res, client.customerId);
  }
}
