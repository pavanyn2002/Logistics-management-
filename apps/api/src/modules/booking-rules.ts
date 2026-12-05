import { Body, Controller, Get, Inject, Injectable, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import * as path from 'path';
import { Order, OrderChannel, Prisma, Role, Trip } from '@prisma/client';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Public, Roles, isStaff } from '../common/auth';
import { DomainError, conflict, notFound } from '../common/errors';
import { lockOrder } from '../common/order-lock';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import {
  CancellationStage, DUPLICATE_RADIUS_M, RESTRICTED_GOODS_VERSION, cancellationFee, cancellationStage, liability, restrictedGoodsList, restrictedGoodsWord, settleAdjustments,
} from '../domain/booking-rules';
import type { FareLine } from '../domain/fares';
import { haversineKm } from '../domain/eway';
import { LANGUAGES, Language, isLanguage } from '../domain/languages';
import { actorFor, ENDED_TRIP_STATUSES } from '../domain/trip-state';
import { bookingAccount } from './booking-account';
import { FinanceService } from './finance';
import { closeOpenOrder } from './order-close';
import { PaymentsService } from './payments';
import { PushService } from './push';
import { SettingsService } from './settings';
import { TripsService } from './trips';

type Tx = Prisma.TransactionClient;

/** Trip statuses a customer may cancel from in the app; after loading they call. */
const CANCELLABLE_TRIP = ['ASSIGNED', 'AT_PICKUP'];
export { BOOKING_EXTRA_LINES } from '../domain/booking-rules';
/** A "customer asked" cancel by staff charges the stage's fee only if the trip was cancelled this recently. */
const STAFF_FEE_WINDOW_MIN = 30;
/** Where a driver may add a charge they paid for the customer (FARE-8). */
const PASS_THROUGH_STATUSES = ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED'];
const PASS_THROUGH_KINDS = ['PARKING', 'TOLL', 'OTHER_PAID'] as const;

export interface CancelInput {
  /** The fee the customer was shown and agreed to; must match when there is one (PRD BKG-6). */
  feePaise?: number;
}

export class StaffCancelDto {
  /** The customer asked for it (by phone): the fee applies. Otherwise the operator cancelled and the customer is credited. */
  @IsOptional() @IsBoolean() customerAsked?: boolean;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(300) reason?: string;
}

class PassThroughDto {
  @IsIn(PASS_THROUGH_KINDS) kind: (typeof PASS_THROUGH_KINDS)[number];
  @IsInt() @Min(1) @Max(10_000_00) amountPaise: number;
  /** The receipt photo, uploaded to the trip first. */
  @IsUUID() fileId: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

class LangQuery {
  @IsOptional() @IsIn([...LANGUAGES]) lang?: string;
}

export interface BookingExtras {
  declaredValuePaise: number | null;
  carrierRisk: boolean;
  /** The price the customer was shown; the booking is refused if it came out different. */
  expectedPricePaise?: number;
}

const rupees = (paise: number) => `Rs ${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/**
 * Booking rules for the customer app (PRD FARE-5, FARE-8, BKG-6, BKG-9 to BKG-12): the terms shown before booking,
 * cancellation fees and the matching credits, the duplicate guard, restricted goods, liability, and charges the driver
 * pays for the customer.
 */
@Injectable()
export class BookingRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
    private readonly finance: FinanceService,
    private readonly push: PushService,
    private readonly payments: PaymentsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** What a customer sees before booking (BKG-10, BKG-11, BKG-12, FARE-5), without signing in. */
  async terms(q: LangQuery) {
    const lang: Language = isLanguage(q.lang) ? q.lang : 'en';
    const { company, bookingRules: r } = await this.settings.get();
    return {
      business: {
        name: company.name, legalName: company.legalName || company.name, address: company.address, gstin: company.gstin || null,
        customerCare: { phone: company.carePhone || null, email: company.careEmail || null },
        grievanceOfficer: company.grievanceOfficerName ? { name: company.grievanceOfficerName, phone: company.grievanceOfficerPhone || null, email: company.grievanceOfficerEmail || null } : null,
      },
      cancellation: {
        freeUntil: 'ASSIGNED', graceMinutes: r.cancelGraceMinutes, afterAssignedPaise: r.cancelFeeAssignedPaise, afterArrivedPaise: r.cancelFeeArrivedPaise,
        // The same amounts come back to the customer when the operator cancels (Consumer Protection (E-Commerce) Rules 2020, r.4(8)).
        operatorCancelCredit: true,
      },
      liability: { freightMultiple: r.liabilityFreightMultiple, carrierRiskOffered: r.riskRateBps > 0, carrierRiskRateBps: r.riskRateBps },
      restrictedGoods: { version: RESTRICTED_GOODS_VERSION, items: restrictedGoodsList(lang), extraWords: r.restrictedWords },
    };
  }

  /** Refuses a booking whose goods are on the restricted list, or that accepted an older list (BKG-11). */
  async checkGoods(material: string, acceptedVersion: string) {
    if (acceptedVersion !== RESTRICTED_GOODS_VERSION) {
      throw new DomainError('GOODS_TERMS_OUTDATED', 'The list of goods we do not carry has changed: read it again and accept it', 422, { version: RESTRICTED_GOODS_VERSION });
    }
    const word = restrictedGoodsWord(material, (await this.settings.get()).bookingRules.restrictedWords);
    if (word) throw new DomainError('RESTRICTED_GOODS', `We cannot carry "${word}". See the list of goods we do not carry.`, 422, { word });
  }

  /** A live booking by the same account for the same trip, made within the window (BKG-9); null if none. */
  async duplicateOf(customerId: string, ends: { pickupPincode: string | null; dropPincode: string | null; pickupLat: number | null; pickupLng: number | null; dropLat: number | null; dropLng: number | null }) {
    const { bookingRules } = await this.settings.get();
    const since = new Date(Date.now() - bookingRules.duplicateWindowHours * 3_600_000);
    const live = await this.prisma.order.findMany({
      where: { customerId, status: { in: ['OPEN', 'ASSIGNED', 'IN_PROGRESS'] }, createdAt: { gte: since } },
      select: { id: true, orderNo: true, pickupPincode: true, dropPincode: true, pickupLat: true, pickupLng: true, dropLat: true, dropLng: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const near = (a: [number | null, number | null], b: [number | null, number | null]) =>
      a[0] != null && a[1] != null && b[0] != null && b[1] != null && haversineKm(a[0], a[1], b[0], b[1]) * 1000 <= DUPLICATE_RADIUS_M;
    const sameEnd = (pin: string | null, otherPin: string | null, at: [number | null, number | null], otherAt: [number | null, number | null]) =>
      at[0] != null && otherAt[0] != null ? near(at, otherAt) : !!pin && pin === otherPin;
    return (
      live.find(
        (o) =>
          sameEnd(ends.pickupPincode, o.pickupPincode, [ends.pickupLat, ends.pickupLng], [o.pickupLat, o.pickupLng]) &&
          sameEnd(ends.dropPincode, o.dropPincode, [ends.dropLat, ends.dropLng], [o.dropLat, o.dropLng]),
      ) ?? null
    );
  }

  /**
   * In the new booking's transaction: fixes the liability cap, adds the carrier's risk charge if the customer chose it,
   * and settles earlier cancellation fees and credits on this booking.
   */
  async atBooking(tx: Tx, order: Order, extras: BookingExtras, userId: string) {
    const { bookingRules } = await this.settings.get();
    const lines: FareLine[] = [...((order.fareLines as unknown as FareLine[] | null) ?? [])];
    let price = order.pricePaise;
    const owed = liability(order.pricePaise, extras.declaredValuePaise, extras.carrierRisk, bookingRules);
    if (owed.riskChargePaise > 0) {
      lines.push({ code: 'CARRIER_RISK', label: `Carrier's risk on the declared value of ${rupees(extras.declaredValuePaise!)}`, amountPaise: owed.riskChargePaise });
      price += owed.riskChargePaise;
    }
    const open = await tx.accountAdjustment.findMany({ where: { partyId: order.customerId, appliedOrderId: null }, orderBy: { createdAt: 'asc' } });
    if (open.length) {
      const now = new Date();
      // Claimed together: a second booking at the same moment cannot settle the same entries again.
      const claimed = await tx.accountAdjustment.updateMany({ where: { id: { in: open.map((a) => a.id) }, appliedOrderId: null }, data: { appliedOrderId: order.id, appliedAt: now } });
      if (claimed.count !== open.length) throw conflict('TRY_AGAIN', 'Another booking is being made on this account. Try again.');
      const settled = settleAdjustments(open, price);
      if (settled.linePaise > 0) lines.push({ code: 'CANCELLATION_FEE', label: 'Fee for an earlier cancelled booking', amountPaise: settled.linePaise });
      if (settled.linePaise < 0) lines.push({ code: 'CANCELLATION_CREDIT', label: 'Credit for a booking we cancelled', amountPaise: settled.linePaise });
      price += settled.linePaise;
      if (settled.carriedCreditPaise > 0) {
        await tx.accountAdjustment.create({
          data: { partyId: order.customerId, kind: 'CANCELLATION_CREDIT', amountPaise: settled.carriedCreditPaise, orderId: order.id, stage: 'CARRIED', note: 'Credit left after this booking', createdById: userId },
        });
      }
    }
    if (extras.expectedPricePaise != null && extras.expectedPricePaise !== price) {
      throw new DomainError('PRICE_CHANGED', `The price is now ${rupees(price)}. Check it and book again.`, 409, { pricePaise: price });
    }
    return tx.order.update({
      where: { id: order.id },
      data: { pricePaise: price, fareLines: lines as unknown as Prisma.InputJsonValue, liabilityCapPaise: owed.capPaise, carrierRisk: owed.capPaise > order.pricePaise * bookingRules.liabilityFreightMultiple },
    });
  }

  /** What the booking will add to the fare: carrier's risk and the earlier cancellations it settles (shown on the quote). */
  async bookingPrice(partyId: string, farePaise: number, riskChargePaise: number) {
    const open = await this.prisma.accountAdjustment.findMany({ where: { partyId, appliedOrderId: null }, select: { kind: true, amountPaise: true } });
    const settled = settleAdjustments(open, farePaise + riskChargePaise);
    return { earlierCancellationsPaise: settled.linePaise, pricePaise: farePaise + riskChargePaise + settled.linePaise };
  }

  /** The account's balance from cancellations not yet settled: positive is owed by the customer, negative is credit. */
  async balance(partyId: string) {
    const open = await this.prisma.accountAdjustment.findMany({ where: { partyId, appliedOrderId: null }, select: { kind: true, amountPaise: true } });
    return open.reduce((sum, a) => sum + (a.kind === 'CANCELLATION_FEE' ? a.amountPaise : -a.amountPaise), 0);
  }

  /** A customer's cancellation fees and credits for staff (FARE-5): what is still owed or due, and what was settled where. */
  async staffAccount(partyId: string) {
    if (!(await this.prisma.party.count({ where: { id: partyId } }))) throw notFound('Party');
    const [balancePaise, rows] = await Promise.all([
      this.balance(partyId),
      this.prisma.accountAdjustment.findMany({
        where: { partyId },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { order: { select: { id: true, orderNo: true } }, appliedOrder: { select: { id: true, orderNo: true } } },
      }),
    ]);
    return {
      balancePaise,
      items: rows.map((a) => ({
        id: a.id, kind: a.kind, amountPaise: a.amountPaise, stage: a.stage, note: a.note, order: a.order, appliedOrder: a.appliedOrder, appliedAt: a.appliedAt, createdAt: a.createdAt,
      })),
    };
  }

  // ---- cancellation (FARE-5, BKG-6) ----

  private async liveTrip(db: Tx | PrismaService, orderId: string) {
    return db.trip.findFirst({ where: { orderId, status: { notIn: ENDED_TRIP_STATUSES } }, orderBy: { createdAt: 'desc' }, include: { carrierBooking: { select: { id: true } } } });
  }

  private stageOf(order: Pick<Order, 'status'>, trip: (Trip & { carrierBooking: { id: string } | null }) | null, grace: number): CancellationStage | 'CARRIER' {
    if (order.status === 'CANCELLED') return 'FREE';
    if (!['OPEN', 'ASSIGNED'].includes(order.status)) return 'LOCKED';
    if (trip?.carrierBooking) return 'CARRIER';
    return cancellationStage(trip?.status ?? null, trip?.createdAt ?? null, new Date(), grace);
  }

  async customerOrder(user: AuthUser, id: string) {
    const { party } = await bookingAccount(this.prisma, user.id);
    const order = await this.prisma.order.findFirst({ where: { id, customerId: party.id } });
    if (!order) throw notFound('Order');
    return order;
  }

  /** What cancelling now would cost, shown before the customer confirms (BKG-6). */
  async cancellationQuote(user: AuthUser, id: string) {
    const order = await this.customerOrder(user, id);
    const { bookingRules } = await this.settings.get();
    const stage = this.stageOf(order, await this.liveTrip(this.prisma, id), bookingRules.cancelGraceMinutes);
    const cancellable = order.status !== 'CANCELLED' && order.channel === OrderChannel.BOOKING && (stage === 'FREE' || stage === 'ASSIGNED' || stage === 'ARRIVED');
    return { cancellable, stage, feePaise: stage === 'CARRIER' ? 0 : cancellationFee(stage, bookingRules) };
  }

  /**
   * The customer cancels: free until a vehicle is assigned (and for the grace minutes after), then the stage's fee,
   * which they must have been shown (`feePaise`). The fee is settled on their next booking.
   */
  async cancelByCustomer(user: AuthUser, id: string, dto: CancelInput) {
    const order = await this.customerOrder(user, id);
    if (order.status === 'CANCELLED') return { orderId: id, status: 'CANCELLED', feePaise: 0 };
    if (order.channel !== OrderChannel.BOOKING) throw conflict('NOT_CANCELLABLE', 'This order was not booked in the app. Call us to cancel it.');
    const { bookingRules } = await this.settings.get();
    const result = await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, id);
      const now = await tx.order.findUniqueOrThrow({ where: { id } });
      if (now.status === 'CANCELLED') return { feePaise: 0, stage: 'FREE' as const, trip: null, refunds: [] as string[] };
      const trip = await this.liveTrip(tx, id);
      const stage = this.stageOf(now, trip, bookingRules.cancelGraceMinutes);
      if (stage === 'CARRIER') throw conflict('NOT_CANCELLABLE', 'A courier partner has this booking. Call us to cancel it.');
      if (stage === 'LOCKED') throw conflict('NOT_CANCELLABLE', 'The goods are already loaded. Call us about this booking.');
      const feePaise = cancellationFee(stage, bookingRules);
      if (feePaise > 0 && dto.feePaise !== feePaise) {
        throw new DomainError('FEE_NOT_CONFIRMED', `Cancelling now costs ${rupees(feePaise)}. Confirm the fee to cancel.`, 409, { feePaise, stage });
      }
      if (trip && CANCELLABLE_TRIP.includes(trip.status)) await this.trips.step(tx, trip, 'CANCELLED', user.id, { note: 'Cancelled by the customer' });
      await closeOpenOrder(tx, id, user.id);
      if (feePaise > 0) {
        await tx.accountAdjustment.create({ data: { partyId: now.customerId, kind: 'CANCELLATION_FEE', amountPaise: feePaise, orderId: id, stage, note: 'Cancelled by the customer', createdById: user.id } });
      }
      // Paid online: refunded in full, recorded with the cancellation; a fee is carried to the next booking like a
      // cash booking's (task L16).
      const refunds = await this.payments.recordCancelledRefunds(tx, id, user.id);
      return { feePaise, stage, trip, refunds };
    });
    if (result.trip?.driverId) await this.tellDriver(result.trip);
    await this.payments.sendRefunds(result.refunds);
    return { orderId: id, status: 'CANCELLED', feePaise: result.feePaise, stage: result.stage };
  }

  /**
   * Staff cancel an order. For an app booking whose vehicle was already on its way (the trip was cancelled first), the
   * operator's cancellation credits the customer the stage's fee (r.4(8)); if the customer asked for it, the fee
   * applies instead.
   */
  async cancelByStaff(id: string, dto: StaffCancelDto, user: AuthUser) {
    const { bookingRules } = await this.settings.get();
    let refunds: string[] = [];
    const out = await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, id);
      const order = await tx.order.findUnique({ where: { id } });
      if (!order) throw notFound('Order');
      await closeOpenOrder(tx, id, user.id, 'Only an open order with no vehicle assigned can be cancelled. Cancel the trip first.');
      refunds = await this.payments.recordCancelledRefunds(tx, id, user.id);
      if (order.channel !== OrderChannel.BOOKING) return null;
      const last = await tx.trip.findFirst({ where: { orderId: id, status: 'CANCELLED' }, orderBy: { createdAt: 'desc' }, include: { events: { where: { type: 'STATE_CHANGE' }, select: { toStatus: true, createdAt: true } } } });
      if (!last) return null;
      const reached = last.events.some((e) => e.toStatus === 'AT_PICKUP') ? 'AT_PICKUP' : 'ASSIGNED';
      const cancelledAt = last.events.find((e) => e.toStatus === 'CANCELLED')?.createdAt ?? new Date();
      // A fee only for a trip cancelled as part of this call: a vehicle the operator withdrew earlier is not the customer's doing.
      if (dto.customerAsked && Date.now() - cancelledAt.getTime() > STAFF_FEE_WINDOW_MIN * 60_000) return null;
      const stage = cancellationStage(reached, last.createdAt, cancelledAt, bookingRules.cancelGraceMinutes);
      const amountPaise = cancellationFee(stage, bookingRules);
      if (amountPaise <= 0) return null;
      const kind = dto.customerAsked ? 'CANCELLATION_FEE' : 'CANCELLATION_CREDIT';
      await tx.accountAdjustment.create({
        data: { partyId: order.customerId, kind, amountPaise, orderId: id, stage, note: dto.reason ?? (dto.customerAsked ? 'Cancelled by staff at the customer\'s request' : 'Cancelled by the operator'), createdById: user.id },
      });
      return { kind, amountPaise, stage };
    });
    await this.payments.sendRefunds(refunds);
    return out;
  }

  private async tellDriver(trip: Trip) {
    try {
      this.push.later(await this.push.loginsOf(trip.driverId!, [Role.DRIVER, Role.SUPPLIER]), 'TRIP_CANCELLED', { tripNo: trip.tripNo }, '/driver');
    } catch {
      /* best effort: the trip shows as cancelled in the app either way */
    }
  }

  // ---- charges the driver paid for the customer (FARE-8) ----

  async addPassThrough(tripId: string, dto: PassThroughDto, user: AuthUser) {
    const trip = await this.trips.load(tripId, user);
    if (!PASS_THROUGH_STATUSES.includes(trip.status)) throw new DomainError('TRIP_NOT_ACTIVE', 'Charges are added between arriving at the pickup and unloading', 409);
    const file = await this.prisma.storedFile.findUnique({ where: { id: dto.fileId } });
    if (!file || file.tripId !== trip.id || !file.mime.startsWith('image/')) throw new DomainError('RECEIPT_REQUIRED', 'Upload a photo of the receipt to this trip first', 422);
    const { bookingRules } = await this.settings.get();
    const staff = isStaff(user);
    const order = await this.prisma.order.findUniqueOrThrow({ where: { id: trip.orderId }, select: { channel: true } });
    // A contract or marketplace customer's charges follow their own terms: the office adds them.
    if (!staff && order.channel !== OrderChannel.BOOKING) throw new DomainError('OFFICE_ADDS_CHARGES', 'Charges on this order are added by the office. Call them.', 422);
    if (!staff && dto.amountPaise > bookingRules.passThroughMaxPaise) {
      throw new DomainError('OVER_LIMIT', `Charges over ${rupees(bookingRules.passThroughMaxPaise)} are added by the office. Call them.`, 422, { maxPaise: bookingRules.passThroughMaxPaise });
    }
    const note = `${dto.kind === 'PARKING' ? 'Parking' : dto.kind === 'TOLL' ? 'Toll' : 'Paid for you'} by the driver${dto.note ? `: ${dto.note}` : ''}`;
    // The customer pays it with the fare, and the driver gets it back in their settlement.
    return this.prisma.$transaction(async (tx) => {
      // Under the trip's lock, so a retried submit cannot add the same receipt twice.
      await tx.$executeRaw`SELECT 1 FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
      if (await tx.tripCharge.count({ where: { tripId, fileId: dto.fileId } })) throw conflict('RECEIPT_USED', 'This receipt is already on a charge');
      // The customer has paid in cash: a charge now would leave a balance the driver cannot collect.
      if (await tx.cashCollection.count({ where: { tripId } })) throw conflict('CASH_COLLECTED', 'The fare is already collected. Call the office to add this charge.');
      await this.finance.addChargeIn(tx, tripId, { side: 'CUSTOMER', effect: 'ADD', kind: dto.kind, amountPaise: dto.amountPaise, note, fileId: dto.fileId }, user);
      await this.finance.addChargeIn(tx, tripId, { side: 'SUPPLIER', effect: 'ADD', kind: dto.kind, amountPaise: dto.amountPaise, note, fileId: dto.fileId }, user);
      await tx.tripEvent.create({ data: { tripId, type: 'PASS_THROUGH', actorId: user.id, note: `${note} (${rupees(dto.amountPaise)})`, data: { kind: dto.kind, amountPaise: dto.amountPaise, fileId: dto.fileId, by: actorFor(user.role) } } });
      return { kind: dto.kind, amountPaise: dto.amountPaise, note, fileId: dto.fileId };
    });
  }

  /** The charges on a booking the customer pays with the fare, receipts marked (FARE-8). */
  async customerCharges(orderId: string) {
    const trip = await this.liveTrip(this.prisma, orderId);
    if (!trip) return [];
    const rows = await this.prisma.tripCharge.findMany({ where: { tripId: trip.id, side: 'CUSTOMER', effect: 'ADD' }, orderBy: { createdAt: 'asc' }, select: { id: true, kind: true, amountPaise: true, note: true, fileId: true, createdAt: true } });
    return rows.map((r) => ({ id: r.id, kind: r.kind, amountPaise: r.amountPaise, note: r.note, hasReceipt: !!r.fileId, at: r.createdAt }));
  }

  /** The receipt behind a charge on the customer's own booking. */
  async customerReceipt(user: AuthUser, orderId: string, chargeId: string) {
    await this.customerOrder(user, orderId);
    const charge = await this.prisma.tripCharge.findFirst({ where: { id: chargeId, side: 'CUSTOMER', trip: { orderId } }, select: { fileId: true } });
    if (!charge?.fileId) throw notFound('Receipt');
    const file = await this.prisma.storedFile.findUniqueOrThrow({ where: { id: charge.fileId } });
    return { id: file.id, mime: file.mime, absolutePath: path.resolve(this.config.storageDir, file.path) };
  }
}

@Controller()
export class BookingRulesController {
  constructor(private readonly rules: BookingRulesService) {}

  @Public()
  @Get('public/booking-terms')
  @RateLimit({ name: 'public-terms', limit: 60, windowSec: 60 })
  terms(@Query() q: LangQuery) {
    return this.rules.terms(q);
  }

  @Get('parties/:id/booking-account')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  staffAccount(@Param('id', ParseUUIDPipe) id: string) {
    return this.rules.staffAccount(id);
  }

  @Get('booking/orders/:id/cancellation')
  @Roles(Role.CUSTOMER)
  cancellation(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rules.cancellationQuote(user, id);
  }

  @Get('booking/orders/:id/charges')
  @Roles(Role.CUSTOMER)
  async charges(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.rules.customerOrder(user, id);
    return this.rules.customerCharges(id);
  }

  @Get('booking/orders/:id/charges/:chargeId/receipt')
  @Roles(Role.CUSTOMER)
  async receipt(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('chargeId', ParseUUIDPipe) chargeId: string, @Res() res: Response) {
    const file = await this.rules.customerReceipt(user, id, chargeId);
    res.setHeader('Content-Type', file.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename="${file.id}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(file.absolutePath);
  }

  @Post('trips/:id/pass-through')
  @Roles(Role.ADMIN, Role.OPS, Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'pass-through', limit: 20, windowSec: 3600, by: 'user' })
  passThrough(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PassThroughDto, @CurrentUser() user: AuthUser) {
    return this.rules.addPassThrough(id, dto, user);
  }
}
