import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ChargeEffect, ChargeSide, Order, Party, PaymentMode, Prisma, Role, TripStatus } from '@prisma/client';
import { IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { AuthUser, CurrentUser, Roles, isStaff } from '../common/auth';
import { MAX_PAISE, PageQuery, paging } from '../common/dto';
import { DomainError, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { financialYear, financialYearBounds, seriesNumber } from '../domain/eway';
import { deductionNeedsNote } from '../domain/gig';
import { transportInvoiceDue } from '../domain/fleet';
import { TdsReason, computeSettlement, rupeesText } from '../domain/money';
import { refundDue, refundedSoFar } from '../domain/payments';
import type { AppSettings } from '../domain/settings';
import { invoiceTaxFor } from '../domain/tax';
import { SettingsService } from './settings';
import { TripsService } from './trips';

/**
 * What the customer paid online for an order and has not had back (PRD PAY-2). It counts against the invoice like cash
 * the driver collected: a refund still with the aggregator is already taken off, so it is never asked for twice.
 */
export async function onlineReceivedPaise(tx: Prisma.TransactionClient, orderId: string): Promise<number> {
  const paid = await tx.payment.findMany({ where: { orderId, status: 'PAID' }, select: { amountPaise: true, refunds: { select: { amountPaise: true, status: true } } } });
  return paid.reduce((sum, p) => sum + refundDue(p.amountPaise, refundedSoFar(p.refunds)), 0);
}

/**
 * What is still owed on an issued invoice: its total less the cash the driver took for it and what was paid online
 * (task L44 shares this with the invoice receipt).
 */
export async function invoiceDuePaise(tx: Prisma.TransactionClient, inv: { id: string; tripId: string; totalPaise: number }): Promise<number> {
  return (await invoicesDuePaise(tx, [inv])).get(inv.id) ?? 0;
}

/** What is still owed on each of several invoices, in three queries whatever their number (review of L44). */
export async function invoicesDuePaise(tx: Prisma.TransactionClient, invs: readonly { id: string; tripId: string; totalPaise: number }[]): Promise<Map<string, number>> {
  const tripIds = invs.map((i) => i.tripId);
  const [cash, trips] = await Promise.all([
    tx.cashCollection.findMany({ where: { tripId: { in: tripIds } }, select: { tripId: true, amountPaise: true } }),
    tx.trip.findMany({ where: { id: { in: tripIds } }, select: { id: true, orderId: true } }),
  ]);
  const payments = await tx.payment.findMany({
    where: { orderId: { in: trips.map((t) => t.orderId) }, status: 'PAID' }, select: { orderId: true, amountPaise: true, refunds: { select: { amountPaise: true, status: true } } },
  });
  const online = new Map<string, number>();
  for (const p of payments) online.set(p.orderId, (online.get(p.orderId) ?? 0) + refundDue(p.amountPaise, refundedSoFar(p.refunds)));
  const cashBy = new Map(cash.map((c) => [c.tripId, c.amountPaise]));
  const orderBy = new Map(trips.map((t) => [t.id, t.orderId]));
  return new Map(invs.map((i) => [i.id, Math.max(0, i.totalPaise - (cashBy.get(i.tripId) ?? 0) - (online.get(orderBy.get(i.tripId) ?? '') ?? 0))]));
}

type Tx = Prisma.TransactionClient;
type ChargeInput = (ChargeDto | (Omit<ChargeDto, 'kind'> & { kind: string })) & { fileId?: string };

/** Kinds staff may add by hand. WAITING is not one: it comes from the order's fare rule, once (FaresService). */
const CHARGE_KINDS = ['DETENTION', 'LOADING', 'UNLOADING', 'EXPENSE_CLAIM', 'SHORTAGE', 'DAMAGE', 'LATE_DELIVERY', 'TOLL', 'OTHER'];
/** Settlements whose TDS is fixed: they count towards the payee's year. */
const TDS_FIXED = ['APPROVED', 'PAID'] as const;
const ADVANCE_OPEN: TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING', 'RETURNED', 'POD_SUBMITTED', 'POD_VERIFIED'];
const IST_OFFSET_MS = 5.5 * 3_600_000;

class AdvanceDto {
  @IsInt() @Min(1) @Max(MAX_PAISE) amountPaise: number;
  @IsEnum(PaymentMode) mode: PaymentMode;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
}
class ChargeDto {
  @IsEnum(ChargeSide) side: ChargeSide;
  @IsEnum(ChargeEffect) effect: ChargeEffect;
  @IsIn(CHARGE_KINDS) kind: string;
  @IsInt() @Min(1) @Max(MAX_PAISE) amountPaise: number;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
class PaidDto {
  @IsString() @MinLength(3) @MaxLength(120) reference: string;
}
class LedgerQuery extends PageQuery {
  @IsOptional() @IsUUID() partyId?: string;
  @IsOptional() @IsUUID() tripId?: string;
  @IsOptional() @IsString() @MaxLength(80) account?: string;
}

/** Serialises everything that changes what one driver holds in cash: deposits and settlement netting. */
export async function lockDriverCash(tx: Tx, driverId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'driver-cash:' + driverId}))`;
}

/** The section a deduction (or its absence) falls under, printed on the settlement statement (PRD TAX-2). */
export function tdsSection(reason: TdsReason, s: AppSettings['tds']): string | null {
  switch (reason) {
    case 'NIL':
      return null;
    case 'DECLARATION':
      return s.declarationSection;
    case 'NO_PAN':
      return `${s.section} read with ${s.noPanSection}`;
    default:
      return s.section;
  }
}

interface Line {
  account: string;
  partyId?: string | null;
  debit?: number;
  credit?: number;
}

@Injectable()
export class FinanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
  ) {}

  /** Double-entry posting. Refuses anything that does not balance. */
  async post(tx: Tx, tripId: string | null, memo: string, lines: Line[]) {
    const live = lines.filter((l) => (l.debit ?? 0) !== 0 || (l.credit ?? 0) !== 0);
    const debit = live.reduce((s, l) => s + (l.debit ?? 0), 0);
    const credit = live.reduce((s, l) => s + (l.credit ?? 0), 0);
    if (debit !== credit) throw new Error(`Unbalanced ledger posting "${memo}": debit ${debit} != credit ${credit}`);
    if (live.some((l) => (l.debit ?? 0) < 0 || (l.credit ?? 0) < 0)) throw new Error(`Negative ledger amount in "${memo}"`);
    if (live.length === 0) return;
    const txnId = randomUUID();
    await tx.ledgerEntry.createMany({
      data: live.map((l) => ({ txnId, tripId, memo, account: l.account, partyId: l.partyId ?? null, debitPaise: l.debit ?? 0, creditPaise: l.credit ?? 0 })),
    });
  }

  private async staffTrip(id: string) {
    const trip = await this.prisma.trip.findUnique({ where: { id } });
    if (!trip) throw notFound('Trip');
    return trip;
  }

  async addAdvance(tripId: string, dto: AdvanceDto, user: AuthUser) {
    const settings = await this.settings.get();
    return this.prisma.$transaction(async (tx) => {
      // Lock the trip row so two advances cannot both pass the limit checks.
      await tx.$executeRaw`SELECT 1 FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
      const trip = await tx.trip.findUnique({ where: { id: tripId }, include: { settlement: true } });
      if (!trip) throw notFound('Trip');
      if (!ADVANCE_OPEN.includes(trip.status)) throw new DomainError('TRIP_CLOSED', `Advances cannot be paid on a trip that is ${trip.status}`, 409);
      if (trip.settlement && trip.settlement.status !== 'DRAFT') throw new DomainError('SETTLEMENT_LOCKED', 'The settlement is already approved', 409);

      const paid = await tx.advance.aggregate({ where: { tripId }, _sum: { amountPaise: true } });
      const already = paid._sum.amountPaise ?? 0;
      if (already + dto.amountPaise > trip.hirePricePaise) {
        throw new DomainError('ADVANCE_EXCEEDS_HIRE', `Advances would total more than the hire price. Remaining headroom: ${rupeesText(trip.hirePricePaise - already)}`);
      }
      if (dto.mode === 'CASH') {
        const now = Date.now();
        const dayStart = new Date(Math.floor((now + IST_OFFSET_MS) / 86_400_000) * 86_400_000 - IST_OFFSET_MS);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'cash:' + trip.supplierId}))`;
        const cash = await tx.advance.aggregate({ where: { payeeId: trip.supplierId, mode: 'CASH', paidAt: { gte: dayStart } }, _sum: { amountPaise: true } });
        if ((cash._sum.amountPaise ?? 0) + dto.amountPaise > settings.cash.dailyCapPaise) {
          throw new DomainError('CASH_CAP', `Cash paid to this supplier today would exceed the daily cap of ${rupeesText(settings.cash.dailyCapPaise)}. Pay by bank or UPI.`);
        }
      }
      const advance = await tx.advance.create({ data: { tripId, payeeId: trip.supplierId, amountPaise: dto.amountPaise, mode: dto.mode, reference: dto.reference, createdById: user.id } });
      await this.post(tx, tripId, `Advance ${dto.mode} for ${trip.tripNo}`, [
        { account: 'ADVANCE_TO_SUPPLIER', partyId: trip.supplierId, debit: dto.amountPaise },
        { account: dto.mode === 'CASH' ? 'CASH' : 'BANK', credit: dto.amountPaise },
      ]);
      if (trip.settlement) await this.recompute(tx, tripId, trip.settlement.createdById);
      return advance;
    });
  }

  /** `once`: refuse a second charge of the same kind and side on the trip (checked under the trip lock). */
  async addCharge(tripId: string, dto: ChargeInput, user: AuthUser, opts: { once?: boolean } = {}) {
    return this.prisma.$transaction((tx) => this.addChargeIn(tx, tripId, dto, user, opts));
  }

  /** The same, inside the caller's transaction (a failed delivery adds its return charge with the status change). */
  async addChargeIn(tx: Tx, tripId: string, dto: ChargeInput, user: AuthUser, opts: { once?: boolean } = {}) {
    if (dto.side === 'CUSTOMER' && dto.effect !== 'ADD') throw new DomainError('BAD_CHARGE', 'Customer charges can only be added; issue a credit separately', 400);
    if (dto.side === 'SUPPLIER' && dto.effect === 'DEDUCT' && deductionNeedsNote(dto.kind, dto.note)) {
      throw new DomainError('REASON_REQUIRED', 'Say why this is deducted; the driver sees it on their statement', 422);
    }
    await tx.$executeRaw`SELECT 1 FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
    const trip = await tx.trip.findUnique({ where: { id: tripId }, include: { settlement: true, invoice: true } });
    if (!trip) throw notFound('Trip');
    if (trip.status === 'CANCELLED' || trip.status === 'CLOSED') throw new DomainError('TRIP_CLOSED', `Trip is ${trip.status}`, 409);
    if (dto.side === 'SUPPLIER' && trip.settlement && trip.settlement.status !== 'DRAFT') throw new DomainError('SETTLEMENT_LOCKED', 'The settlement is already approved', 409);
    if (dto.side === 'CUSTOMER' && trip.invoice) throw new DomainError('INVOICE_ISSUED', 'The invoice is already issued', 409);
    if (opts.once && (await tx.tripCharge.count({ where: { tripId, side: dto.side, kind: dto.kind } })) > 0) {
      throw new DomainError('ALREADY_CHARGED', `A ${dto.kind.toLowerCase()} charge is already on this trip`, 409);
    }
    const charge = await tx.tripCharge.create({ data: { tripId, ...dto, createdById: user.id } });
    if (dto.side === 'SUPPLIER' && trip.settlement) await this.recompute(tx, tripId, trip.settlement.createdById);
    return charge;
  }

  /**
   * The payee's financial year so far, from settlements whose TDS is already fixed (PRD TAX-2): their total, and the
   * amounts left untaxed under the thresholds that a later payment has not yet caught up.
   */
  private async tdsHistory(tx: Tx, supplierId: string, at: Date) {
    const { start, end } = financialYearBounds(at);
    const where: Prisma.SettlementWhereInput = { supplierId, status: { in: [...TDS_FIXED] }, approvedAt: { gte: start, lt: end } };
    const [all, untaxed] = await Promise.all([
      tx.settlement.aggregate({ where, _sum: { grossPaise: true, tdsCatchUpPaise: true } }),
      tx.settlement.aggregate({ where: { ...where, tdsReason: 'BELOW_THRESHOLD' }, _sum: { grossPaise: true } }),
    ]);
    return { priorGrossPaise: all._sum.grossPaise ?? 0, pendingUntaxedPaise: (untaxed._sum.grossPaise ?? 0) - (all._sum.tdsCatchUpPaise ?? 0) };
  }

  private async recompute(tx: Tx, tripId: string, createdById: string) {
    const settings = await this.settings.get();
    const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId }, include: { supplier: true } });
    const now = new Date();
    const [charges, adv, cash] = await Promise.all([
      tx.tripCharge.findMany({ where: { tripId, side: 'SUPPLIER' } }),
      tx.advance.aggregate({ where: { tripId }, _sum: { amountPaise: true } }),
      tx.cashCollection.findUnique({ where: { tripId }, select: { outstandingPaise: true } }),
    ]);
    const sum = (effect: ChargeEffect) => charges.filter((c) => c.effect === effect).reduce((s, c) => s + c.amountPaise, 0);
    const r = computeSettlement({
      hirePaise: trip.hirePricePaise, additionsPaise: sum('ADD'), deductionsPaise: sum('DEDUCT'), advancesPaise: adv._sum.amountPaise ?? 0,
      tds: {
        category: trip.supplier.tdsCategory, exempt: trip.supplier.tdsExempt, declarationValidUntil: trip.supplier.tdsDeclarationValidUntil,
        hasPan: !!trip.supplier.pan, rates: settings.tds, asOf: now,
        thresholds: { perPaymentPaise: settings.tds.perPaymentThresholdPaise, annualPaise: settings.tds.annualThresholdPaise },
        history: await this.tdsHistory(tx, trip.supplierId, now),
      },
      cashHeldPaise: cash?.outstandingPaise ?? 0,
    });
    const data = {
      hirePaise: r.hirePaise, additionsPaise: r.additionsPaise, deductionsPaise: r.deductionsPaise, advancesPaise: r.advancesPaise,
      grossPaise: r.grossPaise, tdsRateBps: r.tdsRateBps, tdsPaise: r.tdsPaise, tdsTaxedPaise: r.tdsTaxedPaise, tdsCatchUpPaise: r.tdsCatchUpPaise,
      tdsReason: r.tdsReason, tdsSection: tdsSection(r.tdsReason, settings.tds), cashNettedPaise: r.cashNettedPaise, netPayablePaise: r.netPayablePaise,
    };
    return tx.settlement.upsert({ where: { tripId }, create: { tripId, supplierId: trip.supplierId, createdById, ...data }, update: data });
  }

  /** Works a draft settlement out again after something it depends on changed (cash collected or deposited). */
  async refreshSettlement(tx: Tx, tripId: string) {
    const s = await tx.settlement.findUnique({ where: { tripId }, select: { status: true, createdById: true } });
    if (s?.status === 'DRAFT') await this.recompute(tx, tripId, s.createdById);
  }

  async buildSettlement(tripId: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
      const trip = await tx.trip.findUnique({ where: { id: tripId }, include: { settlement: true } });
      if (!trip) throw notFound('Trip');
      // A failed attempt booked again in another slot (REBOOKED) is paid too, as carriers are paid per attempt: its
      // failure record (reason, time, place) is the proof of the attempt (task L42).
      if (trip.status !== 'POD_VERIFIED' && trip.status !== 'REBOOKED') throw new DomainError('POD_NOT_VERIFIED', 'A settlement can be prepared once the POD is verified', 409);
      if (trip.status === 'REBOOKED' && trip.hirePricePaise === 0 && !trip.settlement) {
        throw new DomainError('NO_HIRE_ON_ATTEMPT', "This attempt's hire was shared over the route's other trips; it is paid with them", 409);
      }
      if (trip.settlement && trip.settlement.status !== 'DRAFT') throw new DomainError('SETTLEMENT_LOCKED', 'The settlement is already approved', 409);
      return this.recompute(tx, tripId, trip.settlement?.createdById ?? user.id);
    });
  }

  /**
   * Approval fixes the TDS: it is worked out again here, under a lock on the payee, against the year's approved
   * settlements, so two approvals at once cannot both stay under a threshold that together they cross. The driver's
   * cash from the trip is netted under the driver's cash lock, so a deposit at the same moment cannot count it twice.
   */
  async approveSettlement(id: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.settlement.findUnique({ where: { id }, select: { tripId: true, supplierId: true, createdById: true, trip: { select: { driverId: true } } } });
      if (!found) throw notFound('Settlement');
      if (found.createdById === user.id) throw new DomainError('MAKER_CHECKER', 'A settlement must be approved by someone other than the person who prepared it', 403);
      await tx.$executeRaw`SELECT 1 FROM "Trip" WHERE "id" = ${found.tripId} FOR UPDATE`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'tds:' + found.supplierId}))`;
      if (found.trip.driverId) await lockDriverCash(tx, found.trip.driverId);
      const current = await tx.settlement.findUniqueOrThrow({ where: { id }, select: { status: true } });
      if (current.status !== 'DRAFT') throw new DomainError('NOT_DRAFT', `Settlement is ${current.status}`, 409);
      await this.recompute(tx, found.tripId, found.createdById);
      const claimed = await tx.settlement.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'APPROVED', approvedById: user.id, approvedAt: new Date() } });
      if (claimed.count !== 1) throw new DomainError('NOT_DRAFT', 'Settlement is no longer a draft', 409);
      const s = await tx.settlement.findUniqueOrThrow({ where: { id }, include: { trip: true } });
      const gross = s.grossPaise;
      await this.post(tx, s.tripId, `Settlement for ${s.trip.tripNo}`, [
        { account: 'HIRE_COST', debit: gross },
        { account: 'TDS_PAYABLE', partyId: s.supplierId, credit: s.tdsPaise },
        { account: 'ADVANCE_TO_SUPPLIER', partyId: s.supplierId, credit: s.advancesPaise },
        { account: 'DRIVER_CASH', partyId: s.trip.driverId, credit: s.cashNettedPaise },
        s.netPayablePaise >= 0
          ? { account: 'SUPPLIER_PAYABLE', partyId: s.supplierId, credit: s.netPayablePaise }
          : { account: 'SUPPLIER_RECOVERABLE', partyId: s.supplierId, debit: -s.netPayablePaise },
      ]);
      if (s.cashNettedPaise > 0) {
        const taken = await tx.cashCollection.updateMany({
          where: { tripId: s.tripId, outstandingPaise: { gte: s.cashNettedPaise } },
          data: { outstandingPaise: { decrement: s.cashNettedPaise } },
        });
        if (taken.count !== 1) throw new Error(`Cash netted on ${s.trip.tripNo} is no longer held`);
      }
      return tx.settlement.findUnique({ where: { id } });
    });
  }

  /**
   * What the customer's invoice for the trip comes to, or would if raised now: the price, customer charges (waiting,
   * tolls) and GST under the order's tax mode. A cash order's driver collects this.
   */
  async invoiceFigures(db: Tx | PrismaService, trip: { id: string; customerPricePaise: number; order: { taxMode: Order['taxMode']; pickupState: string; customer: Pick<Party, 'gstMode' | 'stateCode' | 'gstin'> } }) {
    const settings = await this.settings.get();
    const charges = await db.tripCharge.aggregate({ where: { tripId: trip.id, side: 'CUSTOMER', effect: 'ADD' }, _sum: { amountPaise: true } });
    const chargesPaise = charges._sum.amountPaise ?? 0;
    const taxablePaise = trip.customerPricePaise + chargesPaise;
    return { chargesPaise, taxablePaise, gst: invoiceTaxFor(settings, trip.order.customer, trip.order.taxMode, taxablePaise, trip.order.pickupState) };
  }

  async paySettlement(id: string, dto: PaidDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.settlement.findUnique({ where: { id }, include: { trip: { include: { invoice: true } } } });
      if (!s) throw notFound('Settlement');
      const claimed = await tx.settlement.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'PAID', paidAt: new Date(), paymentReference: dto.reference } });
      if (claimed.count !== 1) throw new DomainError('NOT_APPROVED', `Settlement is ${s.status}; it must be approved first`, 409);
      if (s.netPayablePaise > 0) {
        await this.post(tx, s.tripId, `Balance paid for ${s.trip.tripNo} (${dto.reference})`, [
          { account: 'SUPPLIER_PAYABLE', partyId: s.supplierId, debit: s.netPayablePaise },
          { account: 'BANK', credit: s.netPayablePaise },
        ]);
      }
      // A failed attempt stays REBOOKED, an ended trip the order's next attempt never mistakes for its live one (task L42).
      if (s.trip.status === 'REBOOKED') return tx.settlement.findUnique({ where: { id } });
      await this.trips.move(tx, s.trip, 'SETTLED', user.id, { note: `Settled, ref ${dto.reference}` });
      // Invoiced already, or no transport invoice to raise (PRD FLT-3): nothing is left open on the trip.
      if (s.trip.invoice || !(await this.invoiceDue(tx, s.tripId))) await this.trips.move(tx, { id: s.tripId, status: 'SETTLED' }, 'CLOSED', user.id, {}, { trackingExpiresAt: new Date() });
      return tx.settlement.findUnique({ where: { id } });
    });
  }

  /** Whether the trip's delivery is billed with a transport invoice (PRD FLT-3; src/domain/fleet.ts). */
  async invoiceDue(tx: Tx, tripId: string): Promise<boolean> {
    const t = await tx.trip.findUniqueOrThrow({
      where: { id: tripId },
      select: { ownFleet: true, ownFleetEmployerId: true, order: { select: { customerId: true, ownGoods: true } } },
    });
    return transportInvoiceDue({ customerId: t.order.customerId, ownGoods: t.order.ownGoods, ownFleet: t.ownFleet, ownFleetEmployerId: t.ownFleetEmployerId });
  }

  async createInvoice(tripId: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
      const trip = await tx.trip.findUnique({ where: { id: tripId }, include: { invoice: true, cashCollection: true, order: { include: { customer: true } } } });
      if (!trip) throw notFound('Trip');
      if (trip.invoice) throw new DomainError('INVOICE_EXISTS', `Invoice ${trip.invoice.invoiceNo} already exists for this trip`, 409);
      if (trip.status !== 'POD_VERIFIED' && trip.status !== 'SETTLED') throw new DomainError('POD_NOT_VERIFIED', 'An invoice can be raised once the POD is verified', 409);
      if (!(await this.invoiceDue(tx, tripId))) {
        throw new DomainError('NO_TRANSPORT_INVOICE', "This is the merchant's own goods carried by its own fleet: the delivery is part of the store's sale and raises no transport invoice", 409);
      }
      const customer = trip.order.customer;
      // The order's tax mode, fixed when it was created (PRD TAX-1), decides the GST.
      const { chargesPaise, taxablePaise, gst } = await this.invoiceFigures(tx, trip);
      const fy = financialYear(new Date());
      const invoiceNo = seriesNumber('INV', fy, await this.prisma.nextCounter(tx, `INV/${fy}`));
      // Cash the driver collected (PRD PAY-1) and what was paid online (PAY-2) were received against this invoice already.
      const online = await onlineReceivedPaise(tx, trip.orderId);
      const received = (trip.cashCollection?.amountPaise ?? 0) + online;
      const paidAlready = received >= gst.totalPaise;
      if (online > 0 && received > gst.totalPaise) {
        // Paid online more than the invoice (the price was lowered after paying): the rest is the customer's.
        await tx.alert.createMany({
          data: [{ type: 'ORDER_OVERPAID', severity: 'HIGH', subjectType: 'ORDER', subjectId: trip.orderId, dedupeKey: `ORDER_OVERPAID:${trip.orderId}`, message: `Paid ${rupeesText(received - gst.totalPaise)} more than invoice ${invoiceNo}; refund the difference from the order's online payment.` }],
          skipDuplicates: true,
        });
      }
      const invoice = await tx.invoice.create({
        data: {
          invoiceNo, tripId, customerId: customer.id, freightPaise: trip.customerPricePaise, chargesPaise, taxablePaise,
          taxMode: trip.order.taxMode, gstMode: gst.gstMode, gstRateBps: gst.rateBps, cgstPaise: gst.cgstPaise, sgstPaise: gst.sgstPaise, igstPaise: gst.igstPaise, totalPaise: gst.totalPaise, createdById: user.id,
          ...(paidAlready ? { status: 'PAID' as const, paidAt: new Date() } : {}),
        },
      });
      await this.post(tx, tripId, `Invoice ${invoiceNo}`, [
        { account: 'CUSTOMER_RECEIVABLE', partyId: customer.id, debit: gst.totalPaise },
        { account: 'FREIGHT_REVENUE', credit: taxablePaise },
        { account: 'GST_OUTPUT', credit: gst.totalPaise - taxablePaise },
      ]);
      if (trip.status === 'SETTLED') await this.trips.move(tx, trip, 'CLOSED', user.id, { note: `Invoiced ${invoiceNo}` }, { trackingExpiresAt: new Date() });
      return invoice;
    });
  }

  async payInvoice(id: string, dto: PaidDto) {
    return this.prisma.$transaction(async (tx) => {
      const inv = await tx.invoice.findUnique({ where: { id } });
      if (!inv) throw notFound('Invoice');
      // An invoice on a COD statement is paid by that statement (task L44), not received again here.
      const claimed = await tx.invoice.updateMany({ where: { id, status: 'ISSUED', remittanceId: null }, data: { status: 'PAID', paidAt: new Date() } });
      if (claimed.count !== 1) {
        if (inv.status === 'ISSUED' && inv.remittanceId) throw new DomainError('ON_REMITTANCE', 'This invoice is being paid out of the merchant\'s COD on a statement', 409);
        throw new DomainError('NOT_ISSUED', `Invoice is ${inv.status}`, 409);
      }
      // Part paid in cash to the driver or online: only the rest comes in now.
      const due = await invoiceDuePaise(tx, inv);
      await this.post(tx, inv.tripId, `Receipt for ${inv.invoiceNo} (${dto.reference})`, [
        { account: 'BANK', debit: due },
        { account: 'CUSTOMER_RECEIVABLE', partyId: inv.customerId, credit: due },
      ]);
      return tx.invoice.findUnique({ where: { id } });
    });
  }

  async pnl(tripId: string) {
    const trip = await this.staffTrip(tripId);
    const charges = await this.prisma.tripCharge.findMany({ where: { tripId } });
    const sum = (side: ChargeSide, effect: ChargeEffect) => charges.filter((c) => c.side === side && c.effect === effect).reduce((s, c) => s + c.amountPaise, 0);
    const revenuePaise = trip.customerPricePaise + sum('CUSTOMER', 'ADD');
    const costPaise = Math.max(0, trip.hirePricePaise + sum('SUPPLIER', 'ADD') - sum('SUPPLIER', 'DEDUCT'));
    const marginPaise = revenuePaise - costPaise;
    return { tripNo: trip.tripNo, revenuePaise, costPaise, marginPaise, marginPct: revenuePaise ? Math.round((marginPaise * 10000) / revenuePaise) / 100 : 0 };
  }

  async listSettlements(q: PageQuery, user: AuthUser) {
    if (!isStaff(user) && !user.partyId) throw forbidden();
    const where = isStaff(user) ? {} : { supplierId: user.partyId! };
    const [items, total] = await Promise.all([
      this.prisma.settlement.findMany({ where, include: { trip: { select: { tripNo: true, lrNumber: true } }, supplier: { select: { name: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.settlement.count({ where }),
    ]);
    return { items, total };
  }

  async listInvoices(q: PageQuery) {
    const [items, total] = await Promise.all([
      this.prisma.invoice.findMany({ include: { trip: { select: { tripNo: true, lrNumber: true } }, customer: { select: { name: true, gstin: true } } }, orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.invoice.count(),
    ]);
    return { items, total };
  }

  async ledger(q: LedgerQuery) {
    const where: Prisma.LedgerEntryWhereInput = { ...(q.partyId ? { partyId: q.partyId } : {}), ...(q.tripId ? { tripId: q.tripId } : {}), ...(q.account ? { account: q.account } : {}) };
    const [items, total] = await Promise.all([
      this.prisma.ledgerEntry.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.ledgerEntry.count({ where }),
    ]);
    return { items, total };
  }

  async trialBalance() {
    const rows = await this.prisma.ledgerEntry.groupBy({ by: ['account'], _sum: { debitPaise: true, creditPaise: true }, orderBy: { account: 'asc' } });
    const accounts = rows.map((r) => ({ account: r.account, debitPaise: r._sum.debitPaise ?? 0, creditPaise: r._sum.creditPaise ?? 0, balancePaise: (r._sum.debitPaise ?? 0) - (r._sum.creditPaise ?? 0) }));
    const totalDebit = accounts.reduce((s, a) => s + a.debitPaise, 0);
    const totalCredit = accounts.reduce((s, a) => s + a.creditPaise, 0);
    return { accounts, totalDebitPaise: totalDebit, totalCreditPaise: totalCredit, balanced: totalDebit === totalCredit };
  }
}

@Controller()
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Post('trips/:id/advances')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  addAdvance(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AdvanceDto, @CurrentUser() user: AuthUser) {
    return this.finance.addAdvance(id, dto, user);
  }

  @Post('trips/:id/charges')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  addCharge(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ChargeDto, @CurrentUser() user: AuthUser) {
    return this.finance.addCharge(id, dto, user);
  }

  @Post('trips/:id/settlement')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  buildSettlement(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.finance.buildSettlement(id, user);
  }

  @Post('settlements/:id/approve')
  @Roles(Role.ADMIN, Role.FINANCE)
  approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.finance.approveSettlement(id, user);
  }

  @Post('settlements/:id/pay')
  @Roles(Role.ADMIN, Role.FINANCE)
  pay(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PaidDto, @CurrentUser() user: AuthUser) {
    return this.finance.paySettlement(id, dto, user);
  }

  @Get('settlements')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE, Role.COMPLIANCE, Role.SUPPLY, Role.SUPPLIER)
  settlements(@Query() q: PageQuery, @CurrentUser() user: AuthUser) {
    return this.finance.listSettlements(q, user);
  }

  @Post('trips/:id/invoice')
  @Roles(Role.ADMIN, Role.FINANCE)
  createInvoice(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.finance.createInvoice(id, user);
  }

  @Post('invoices/:id/pay')
  @Roles(Role.ADMIN, Role.FINANCE)
  payInvoice(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PaidDto) {
    return this.finance.payInvoice(id, dto);
  }

  @Get('invoices')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  invoices(@Query() q: PageQuery) {
    return this.finance.listInvoices(q);
  }

  @Get('trips/:id/pnl')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  pnl(@Param('id', ParseUUIDPipe) id: string) {
    return this.finance.pnl(id);
  }

  @Get('ledger')
  @Roles(Role.ADMIN, Role.FINANCE)
  ledger(@Query() q: LedgerQuery) {
    return this.finance.ledger(q);
  }

  @Get('ledger/trial-balance')
  @Roles(Role.ADMIN, Role.FINANCE)
  trialBalance() {
    return this.finance.trialBalance();
  }
}
