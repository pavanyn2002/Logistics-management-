import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { rupeesText } from '../domain/money';
import { Order, Prisma, Role, ServiceType, Trip, TripStatus } from '@prisma/client';
import { IsIn, IsLatitude, IsLongitude, IsOptional, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';
import { AnyUser, AuthUser, CurrentUser, Public, Roles, isStaff } from '../common/auth';
import { normalisePhone } from '../common/dto';
import { DomainError, conflict, notFound } from '../common/errors';
import { lockOrder } from '../common/order-lock';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { RealtimeService } from '../common/realtime.service';
import { FareLine, driverEarning } from '../domain/fares';
import { LANGUAGES, Language, isLanguage } from '../domain/languages';
import { BOOKING_EXTRA_LINES, fareOnlyPaise } from '../domain/booking-rules';
import { FAIL_REASONS, FailReasonCode, failNeedsWait, failReasonProblem, returnChargePaise, supplierReturnPaise } from '../domain/safeguards';
import { PINCODE } from '../domain/service-area';
import { MessageSide, PRESETS, PRESET_TEXTS, SIDE_NAMES, canSend, driverAudience, messagingOpen } from '../domain/trip-messages';
import { actorFor, ENDED_TRIP_STATUSES } from '../domain/trip-state';
import { bookingAccount } from './booking-account';
import { CitiesService } from './cities';
import { FaresService } from './fares';
import { FinanceService } from './finance';
import { Notifier } from './notify';
import { PushService } from './push';
import { ReceiverService } from './receiver';
import { SettingsService } from './settings';
import { TripsService } from './trips';

/** Messages of one trip's thread shown at once: the latest. */
const THREAD_LIMIT = 200;

/** What each failure reason means, for the trip's history when the driver adds no note. */
const FAIL_TEXT: Record<FailReasonCode, string> = {
  RECEIVER_ABSENT: 'Receiver not available',
  PREMISES_CLOSED: 'The place was closed',
  REFUSED: 'The receiver refused the goods',
  WRONG_ADDRESS: 'Wrong or incomplete address',
  NO_ACCESS: 'The vehicle could not reach the place',
  OTHER: 'Delivery failed',
};

// ---------- DTOs ----------

class FailedDeliveryDto {
  /** RETURN takes the goods back to the pickup; HOLD keeps them for another attempt. */
  @IsIn(['RETURN', 'HOLD']) action: 'RETURN' | 'HOLD';
  /** Why the delivery failed (RTS-2); the receiver not being there when left out. */
  @IsOptional() @IsIn([...FAIL_REASONS]) reason?: FailReasonCode;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(500) note?: string;
}

class MessageDto {
  @IsString() @MaxLength(40) preset: string;
}

class LangQuery {
  @IsOptional() @IsIn([...LANGUAGES]) lang?: string;
}

class DropChangeDto {
  @IsString() @MinLength(2) @MaxLength(160) dropName: string;
  @IsString() @MinLength(2) @MaxLength(300) dropAddress: string;
  @IsOptional() @Matches(PINCODE, { message: 'dropPincode must be a six-digit PIN code' }) dropPincode?: string;
  @IsOptional() @IsLatitude() dropLat?: number;
  @IsOptional() @IsLongitude() dropLng?: number;
  /** The new receiver's mobile, when the receiver changes too. */
  @IsOptional() @IsString() @Length(10, 15) consigneePhone?: string;
}

class AcceptDropChangeDto {
  /** Staff accepting for the customer say how the customer agreed (a call, an email). */
  @IsOptional() @IsString() @MinLength(2) @MaxLength(300) note?: string;
}

// ---------- rules ----------

const SAME_CITY: ServiceType[] = [ServiceType.CITY_ON_DEMAND, ServiceType.CITY_SCHEDULED];
/** A drop can change until the vehicle reaches the old one. */
const DROP_CHANGEABLE: TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT'];
const rupees = rupeesText;

interface NewDrop {
  dropName: string;
  dropAddress: string;
  dropPincode: string | null;
  dropLat: number | null;
  dropLng: number | null;
  consigneePhone: string | null;
}

/**
 * Trip safeguards that are more than a check on a status change (PRD TRP-13 to TRP-15; task L21): preset messages
 * between the driver and the customer or consignee, failed delivery with hold or return, and changing the drop.
 */
@Injectable()
export class TripSafeguardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trips: TripsService,
    private readonly finance: FinanceService,
    private readonly fares: FaresService,
    private readonly cities: CitiesService,
    private readonly notifier: Notifier,
    private readonly push: PushService,
    private readonly realtime: RealtimeService,
    private readonly settings: SettingsService,
    private readonly receiver: ReceiverService,
  ) {}

  // ---- failed delivery (TRP-14) ----

  /**
   * The receiver was not there. A driver reports it after the waiting time at the drop; staff may report it at any
   * time with a reason, and send held goods back. Returning goods carry the fare rule's return charge (to the customer,
   * with the driver's share of it), and the customer is told either way.
   */
  async deliveryFailed(id: string, dto: FailedDeliveryDto, user: AuthUser) {
    const actor = actorFor(user.role);
    const trip = await this.trips.load(id, user);
    const staff = actor === 'OPS';
    // The same report sent again (the phone lost the answer and the driver tapped once more) is taken as made: the
    // trip is already where the report put it, by this person, for this reason.
    if (!staff && trip.status === (dto.action === 'RETURN' ? 'RETURNING' : 'HELD') && trip.failReason === (dto.reason ?? 'RECEIVER_ABSENT')) {
      const last = await this.prisma.tripEvent.findFirst({ where: { tripId: id, type: 'DELIVERY_FAILED' }, orderBy: { createdAt: 'desc' }, select: { actorId: true } });
      if (last?.actorId === user.id) return { trip, returnCharge: null };
    }
    if (!staff && trip.status !== 'AT_DROP') throw new DomainError('NOT_AT_DROP', 'A failed delivery is reported at the drop', 409);
    if (staff && trip.status !== 'AT_DROP' && !(trip.status === 'HELD' && dto.action === 'RETURN')) {
      throw new DomainError('NOT_AT_DROP', 'A failed delivery is reported at the drop; held goods can then be returned', 409);
    }
    if (staff && !dto.note) throw new DomainError('REASON_REQUIRED', 'Say what happened at the drop', 400);
    // Staff sending held goods back keep the reason the driver gave unless they give one (review of L31).
    const reason: FailReasonCode = dto.reason ?? (trip.status === 'HELD' ? trip.failReason : null) ?? 'RECEIVER_ABSENT';
    const problem = failReasonProblem(reason, dto.note);
    if (problem) throw new DomainError('REASON_REQUIRED', problem, 400);
    const { safeguards } = await this.settings.get();
    const arrived = await this.prisma.tripEvent.findFirst({ where: { tripId: id, toStatus: 'AT_DROP' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    const waitedMin = arrived ? Math.floor((Date.now() - arrived.createdAt.getTime()) / 60_000) : 0;
    // A refusal, a wrong address or a place the vehicle cannot reach is known at once (RTS-2).
    if (!staff && failNeedsWait(reason) && waitedMin < safeguards.failedDeliveryWaitMin) {
      throw new DomainError('WAIT_NOT_OVER', `Wait ${safeguards.failedDeliveryWaitMin - waitedMin} more minute(s) for the receiver, and try calling them through the app`, 409, {
        minutesLeft: safeguards.failedDeliveryWaitMin - waitedMin,
      });
    }
    const to: TripStatus = dto.action === 'RETURN' ? 'RETURNING' : 'HELD';
    // The status change and the return charge commit together.
    const returnCharge = await this.prisma.$transaction(async (tx) => {
      // Money taken at the door goes back before the goods do (review of L35): the trip row lock orders this against a
      // payment being recorded at the same moment.
      await tx.$executeRaw`SELECT 1 FROM "Trip" WHERE "id" = ${id} FOR UPDATE`;
      const [goods, fare] = await Promise.all([
        tx.codCollection.findUnique({ where: { tripId: id }, select: { id: true } }),
        tx.cashCollection.findFirst({ where: { tripId: id, trip: { order: { fareAtDrop: true } } }, select: { id: true } }),
      ]);
      if (goods || fare) {
        throw new DomainError('DOOR_PAYMENT_TAKEN', 'The receiver paid at the door: give the payment back and record that before reporting the failed delivery', 409);
      }
      await this.trips.move(tx, trip, to, user.id, { note: dto.note ?? FAIL_TEXT[reason] }, { failReason: reason, ...(to === 'RETURNING' ? { returnToSender: true } : {}) });
      await tx.tripEvent.create({ data: { tripId: id, type: 'DELIVERY_FAILED', actorId: user.id, note: dto.note ?? null, data: { action: dto.action, reason, waitedMin, from: trip.status } } });
      // The parcels are back on the vehicle: a later attempt scans them off again (review of L31).
      await tx.parcel.updateMany({ where: { orderId: trip.orderId, droppedAt: { not: null } }, data: { droppedAt: null, droppedById: null } });
      return to === 'RETURNING' ? this.chargeReturn(tx, trip, user) : null;
    });
    await this.tellCustomerOfFailure(trip, to, returnCharge?.customerPaise ?? 0);
    // The receiver may choose another slot by the link (RTS-9, L36).
    if (to === 'HELD') await this.receiver.missedDelivery(id);
    return { trip: await this.prisma.trip.findUnique({ where: { id } }), returnCharge };
  }

  /**
   * The return charge from the order's fare rule, once per trip, in the failed delivery's transaction; null when the
   * order has none to apply. A side whose invoice or settlement is already fixed is left for staff, with an alert, so
   * the goods can still go back. Returns what was added.
   */
  private async chargeReturn(tx: Prisma.TransactionClient, trip: Trip, user: AuthUser): Promise<{ customerPaise: number; supplierPaise: number } | null> {
    const order = await tx.order.findUniqueOrThrow({ where: { id: trip.orderId }, select: { pricePaise: true, fareRuleId: true } });
    if (!order.fareRuleId) return null;
    const rule = await tx.fareRule.findUnique({ where: { id: order.fareRuleId }, select: { returnChargeBps: true } });
    const customerPaise = returnChargePaise(order.pricePaise, rule?.returnChargeBps ?? 0);
    if (customerPaise <= 0) return null;
    const supplierPaise = supplierReturnPaise(customerPaise, trip.hirePricePaise, trip.customerPricePaise);
    const note = `Return to the pickup after a failed delivery (${(rule!.returnChargeBps / 100).toFixed(2)}% of the fare)`;
    const add = async (side: 'CUSTOMER' | 'SUPPLIER', amountPaise: number): Promise<number> => {
      if (amountPaise <= 0) return 0;
      try {
        await this.finance.addChargeIn(tx, trip.id, { side, effect: 'ADD', kind: 'RETURN', amountPaise, note }, user, { once: true });
        return amountPaise;
      } catch (err) {
        if (!(err instanceof DomainError) || !['INVOICE_ISSUED', 'SETTLEMENT_LOCKED'].includes(err.code)) throw err;
        await tx.alert.createMany({
          data: [{ type: 'RETURN_CHARGE_NOT_ADDED', severity: 'MEDIUM', subjectType: 'TRIP', subjectId: trip.id, message: `${trip.tripNo}: the ${side.toLowerCase()} return charge was not added (${err.code}); add it by hand`, dedupeKey: `return-charge:${trip.id}:${side}` }],
          skipDuplicates: true,
        });
        return 0;
      }
    };
    return { customerPaise: await add('CUSTOMER', customerPaise), supplierPaise: await add('SUPPLIER', supplierPaise) };
  }

  private async tellCustomerOfFailure(trip: Trip, to: TripStatus, chargePaise: number) {
    try {
      const order = await this.prisma.order.findUniqueOrThrow({ where: { id: trip.orderId }, select: { orderNo: true, pickupName: true, customerId: true, customer: { select: { phone: true } } } });
      const kind = to === 'RETURNING' ? 'DELIVERY_RETURNING' : 'DELIVERY_HELD';
      const params = { orderNo: order.orderNo, pickupName: order.pickupName, charge: chargePaise ? rupees(chargePaise) : '' };
      if (order.customer.phone) await this.notifier.send(kind, order.customer.phone, params, { type: 'TRIP', id: trip.id });
      this.push.later(await this.push.loginsOf(order.customerId, [Role.CUSTOMER]), kind, params, null);
    } catch {
      /* the notifier logs its own failures; the trip has moved either way */
    }
  }

  // ---- preset messages (TRP-13) ----

  /** The language a login reads in: its own, its account's, else the install's default. */
  private async readerLanguage(userId: string | null, asked?: string): Promise<Language> {
    if (asked && isLanguage(asked)) return asked;
    const user = userId ? await this.prisma.user.findUnique({ where: { id: userId }, select: { language: true, party: { select: { preferredLanguage: true } } } }) : null;
    const found = user?.language ?? user?.party?.preferredLanguage;
    if (found && isLanguage(found)) return found;
    const fallback = (await this.settings.get()).messaging.defaultLanguage;
    return isLanguage(fallback) ? fallback : 'en';
  }

  private async thread(tripId: string, side: MessageSide, lang: Language, userId: string | null) {
    // The latest messages, oldest first: cutting from the start of a long thread would hide every new message.
    const rows = (await this.prisma.tripMessage.findMany({ where: { tripId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: THREAD_LIMIT })).reverse();
    return {
      presets: PRESETS[side].map((code) => ({ code, text: PRESET_TEXTS[lang][code] })),
      items: rows.map((m) => ({
        id: m.id, side: m.side, preset: m.preset, at: m.createdAt,
        from: SIDE_NAMES[lang][m.side as MessageSide] ?? m.side,
        text: Object.hasOwn(PRESET_TEXTS[lang], m.preset) ? PRESET_TEXTS[lang][m.preset as keyof (typeof PRESET_TEXTS)['en']] : m.preset,
        mine: m.side === side && (side === 'CONSIGNEE' || m.userId === userId),
      })),
    };
  }

  /** Staff and the trip's driver or supplier read the thread. */
  async driverThread(id: string, q: LangQuery, user: AuthUser) {
    await this.trips.load(id, user);
    return this.thread(id, 'DRIVER', await this.readerLanguage(user.id, q.lang), user.id);
  }

  async customerThread(orderId: string, q: LangQuery, user: AuthUser) {
    const trip = await this.customerTrip(orderId, user);
    return this.thread(trip.id, 'CUSTOMER', await this.readerLanguage(user.id, q.lang), user.id);
  }

  async consigneeThread(token: string, q: LangQuery) {
    const trip = await this.trackedTrip(token);
    return this.thread(trip.id, 'CONSIGNEE', await this.readerLanguage(null, q.lang), null);
  }

  async driverSend(id: string, dto: MessageDto, user: AuthUser) {
    const trip = await this.trips.load(id, user);
    return this.send(trip, 'DRIVER', dto.preset, user.id);
  }

  async customerSend(orderId: string, dto: MessageDto, user: AuthUser) {
    return this.send(await this.customerTrip(orderId, user), 'CUSTOMER', dto.preset, user.id);
  }

  async consigneeSend(token: string, dto: MessageDto) {
    return this.send(await this.trackedTrip(token), 'CONSIGNEE', dto.preset, null);
  }

  /** The customer's own order's current trip. */
  private async customerTrip(orderId: string, user: AuthUser): Promise<Trip> {
    const { party } = await bookingAccount(this.prisma, user.id);
    const trip = await this.prisma.trip.findFirst({ where: { orderId, order: { customerId: party.id }, status: { notIn: ENDED_TRIP_STATUSES } }, orderBy: { createdAt: 'desc' } });
    if (!trip) throw notFound('Trip');
    return trip;
  }

  /** The trip behind a live tracking link (the consignee has no login). */
  private async trackedTrip(token: string): Promise<Trip> {
    const trip = await this.prisma.trip.findUnique({ where: { trackingToken: token } });
    if (!trip || (trip.trackingExpiresAt && trip.trackingExpiresAt < new Date())) throw notFound('Tracking link');
    return trip;
  }

  /**
   * Saves a preset and passes it on: a driver's message to the sender (before loading) or the consignee (after), by
   * SMS, and to the customer's app; a customer's or consignee's message to the driver's app. Each person gets it in
   * their own language; nobody's number is shown to anyone.
   */
  private async send(trip: Trip, side: MessageSide, preset: string, userId: string | null) {
    if (!canSend(side, preset)) throw new DomainError('UNKNOWN_PRESET', 'Pick one of the preset messages', 400, { presets: PRESETS[side] });
    if (!messagingOpen(side, trip.status)) throw new DomainError('TRIP_NOT_LIVE', 'Messages are open while the trip is live', 409);
    const message = await this.prisma.tripMessage.create({ data: { tripId: trip.id, side, preset, userId } });
    const order = await this.prisma.order.findUniqueOrThrow({ where: { id: trip.orderId }, select: { customerId: true, consigneePhone: true, customer: { select: { phone: true } } } });
    const params = { side, preset, tripNo: trip.tripNo };
    const related = { type: 'TRIP', id: trip.id };
    try {
      if (side === 'DRIVER') {
        const audience = driverAudience(trip.status, !!order.consigneePhone);
        const phone = audience === 'CONSIGNEE' ? order.consigneePhone : order.customer.phone;
        if (phone) await this.notifier.send('TRIP_MESSAGE', phone, params, related);
        this.push.later(await this.push.loginsOf(order.customerId, [Role.CUSTOMER]), 'TRIP_MESSAGE', params, null);
      } else if (trip.driverId) {
        this.push.later(await this.push.loginsOf(trip.driverId, [Role.DRIVER, Role.SUPPLIER]), 'TRIP_MESSAGE', params, `/driver/trips/${trip.id}`);
      }
      await this.realtime.publish([`trip:${trip.id}`, `party:${order.customerId}`], 'trip-message', { tripId: trip.id, side, preset });
    } catch {
      /* delivery is best effort: the message is in the thread either way */
    }
    return { id: message.id, side, preset, at: message.createdAt };
  }

  // ---- drop change (TRP-15) ----

  /**
   * Prices a new drop for a same-city order, until the vehicle reaches the old drop. Nothing changes until the price
   * is accepted; a newer proposal replaces an older one.
   */
  async proposeDropChange(orderId: string, dto: DropChangeDto, user: AuthUser) {
    const order = await this.ownOrder(orderId, user);
    if (!SAME_CITY.includes(order.serviceType) || !order.cityId) throw new DomainError('SAME_CITY_ONLY', 'The drop can be changed in the app for same-city orders; call us for an intercity order', 422);
    // A new price would need a second payment or a part refund: not in this release (task L16).
    if (order.paymentMode === 'ONLINE') throw new DomainError('PREPAID_DROP_LOCKED', 'A booking paid online cannot change its drop in the app; call us', 422);
    const trip = await this.changeableTrip(order);
    const drop: NewDrop = {
      dropName: dto.dropName.trim(), dropAddress: dto.dropAddress.trim(), dropPincode: dto.dropPincode ?? null,
      dropLat: dto.dropLat ?? null, dropLng: dto.dropLng ?? null, consigneePhone: null,
    };
    if ((drop.dropLat == null) !== (drop.dropLng == null)) throw new DomainError('BAD_LOCATION', 'Give both coordinates of the new drop, or neither', 400);
    // The arrival check measures against the drop's coordinates (PRD TRP-12): a drop that had them keeps them.
    if (order.dropLat != null && drop.dropLat == null) throw new DomainError('DROP_LOCATION_REQUIRED', 'Pick the new drop on the map', 422);
    if (dto.consigneePhone) {
      drop.consigneePhone = normalisePhone(dto.consigneePhone);
      if (!drop.consigneePhone) throw new DomainError('BAD_PHONE', 'The receiver phone is not a valid mobile number', 400);
    }
    const pickup = { pincode: order.pickupPincode, lat: order.pickupLat, lng: order.pickupLng };
    const served = await this.cities.resolveTrip(pickup, { pincode: drop.dropPincode, lat: drop.dropLat, lng: drop.dropLng });
    if (!served.ok) throw new DomainError(served.code, served.message);
    if (served.city.id !== order.cityId) throw new DomainError('OTHER_CITY', 'The new drop is in another city', 422);
    const vehicle = await this.prisma.vehicleType.findUniqueOrThrow({ where: { code: order.vehicleType } });
    const outcome = await this.fares.price({
      channel: order.channel, customerId: order.customerId, serviceType: order.serviceType, vehicle, cityId: order.cityId,
      pickupCity: served.city.name, dropCity: served.city.name, pickup, drop: { pincode: drop.dropPincode, lat: drop.dropLat, lng: drop.dropLng },
      weightKg: order.weightKg, helpers: order.helpers, distanceKm: null, at: order.reportingAt > new Date() ? order.reportingAt : new Date(),
    });
    if (!outcome.ok) throw new DomainError(outcome.code, outcome.code === 'NO_RATE' ? 'There is no price for the new drop; call us' : 'The new drop needs a location to be priced', 422);
    const priced = outcome.priced;
    // The booking's own lines (carrier's risk, an earlier cancellation's fee or credit) stay on the new price (PRD FARE-5,
    // BKG-12); the driver's earning is worked out on the fare alone. A credit never takes the price below zero.
    const kept = ((order.fareLines as unknown as FareLine[] | null) ?? []).filter((l) => BOOKING_EXTRA_LINES.includes(l.code));
    // A credit larger than the new fare uses only what the fare allows; the rest goes back on the account at acceptance.
    const keptSum = kept.reduce((sum, l) => sum + l.amountPaise, 0);
    const clipped = Math.max(0, -(priced.totalPaise + keptSum));
    const newLines = [...priced.lines, ...kept.map((l) => (clipped && l.code === 'CANCELLATION_CREDIT' ? { ...l, amountPaise: l.amountPaise + clipped } : l))];
    const newPricePaise = priced.totalPaise + keptSum + clipped;
    const distanceKm = priced.distanceM != null ? Math.max(1, Math.round(priced.distanceM / 1000)) : order.distanceKm;
    let newHire = trip?.hirePricePaise ?? null;
    if (trip?.earningRuleId) {
      const rule = await this.prisma.earningRule.findUnique({ where: { id: trip.earningRuleId } });
      newHire = (rule && driverEarning(rule, priced.totalPaise, distanceKm)) ?? trip.hirePricePaise;
    }
    const { safeguards } = await this.settings.get();
    const change = await this.prisma.$transaction(async (tx) => {
      await tx.dropChange.updateMany({ where: { orderId, status: 'PROPOSED' }, data: { status: 'SUPERSEDED' } });
      return tx.dropChange.create({
        data: {
          orderId, tripId: trip?.id ?? null, drop: drop as unknown as Prisma.InputJsonValue, oldPricePaise: order.pricePaise, newPricePaise,
          lines: newLines as unknown as Prisma.InputJsonValue, fareRuleId: priced.fareRuleId, distanceKm,
          oldHirePaise: trip?.hirePricePaise ?? null, newHirePaise: newHire, requestedById: user.id,
          expiresAt: new Date(Date.now() + safeguards.dropChangeMinutes * 60_000),
        },
      });
    });
    return this.changeView(change, user);
  }

  /** The customer accepts the new price, or staff do on their word (with a note); the order, trip and driver follow. */
  async acceptDropChange(orderId: string, changeId: string, dto: AcceptDropChangeDto, user: AuthUser) {
    const order = await this.ownOrder(orderId, user);
    if (isStaff(user) && !dto.note) throw new DomainError('REASON_REQUIRED', 'Say how the customer agreed to the new price', 400);
    const change = await this.prisma.dropChange.findFirst({ where: { id: changeId, orderId } });
    if (!change) throw notFound('Drop change');
    if (change.status !== 'PROPOSED') throw conflict('DROP_CHANGE_CLOSED', 'This drop change was replaced or already accepted');
    if (change.expiresAt <= new Date()) throw new DomainError('DROP_CHANGE_EXPIRED', 'The new price has expired; ask for it again', 409);
    const trip = await this.changeableTrip(order);
    if ((trip?.id ?? null) !== change.tripId) throw conflict('DROP_CHANGE_STALE', 'The trip changed since this price was given; ask for it again');
    const drop = change.drop as unknown as NewDrop;
    const { bookingRules } = await this.settings.get();
    const creditOf = (lines: unknown) => ((lines as FareLine[] | null) ?? []).filter((l) => l.code === 'CANCELLATION_CREDIT').reduce((sum, l) => sum - l.amountPaise, 0);
    // Credit the new price could not use (see proposeDropChange) goes back on the account.
    const unused = creditOf(order.fareLines) - creditOf(change.lines);
    // The liability cap follows the new fare, unless carrier's risk fixed it at the declared value.
    const capPaise = order.carrierRisk ? order.liabilityCapPaise : order.liabilityCapPaise == null ? null : fareOnlyPaise(change.newPricePaise, change.lines) * bookingRules.liabilityFreightMultiple;
    await this.prisma.$transaction(async (tx) => {
      // Taken with the dispatch lock, so a driver accepting an offer at the old fare cannot land in between.
      await lockOrder(tx, orderId);
      const current = await tx.trip.findFirst({ where: { orderId, status: { notIn: ENDED_TRIP_STATUSES } }, orderBy: { createdAt: 'desc' }, select: { id: true } });
      if ((current?.id ?? null) !== change.tripId) throw conflict('DROP_CHANGE_STALE', 'The trip changed since this price was given; ask for it again');
      const claimed = await tx.dropChange.updateMany({ where: { id: changeId, status: 'PROPOSED' }, data: { status: 'ACCEPTED', acceptedById: user.id, acceptedAt: new Date(), acceptedNote: dto.note ?? null } });
      if (claimed.count !== 1) throw conflict('DROP_CHANGE_CLOSED', 'This drop change was replaced or already accepted');
      await tx.order.update({
        where: { id: orderId },
        data: {
          dropName: drop.dropName, dropAddress: drop.dropAddress, dropPincode: drop.dropPincode, dropLat: drop.dropLat, dropLng: drop.dropLng,
          ...(drop.consigneePhone ? { consigneePhone: drop.consigneePhone } : {}),
          pricePaise: change.newPricePaise, fareLines: change.lines as Prisma.InputJsonValue, fareRuleId: change.fareRuleId, distanceKm: change.distanceKm, liabilityCapPaise: capPaise,
        },
      });
      if (unused > 0) {
        await tx.accountAdjustment.create({ data: { partyId: order.customerId, kind: 'CANCELLATION_CREDIT', amountPaise: unused, orderId, stage: 'CARRIED', note: 'Credit the new drop\'s price could not use', createdById: user.id } });
      }
      if (!trip) {
        // Offers out to drivers carry the old fare's earning: withdraw them, and the search offers the new one.
        const withdrawn = await tx.driverOffer.updateMany({ where: { orderId, status: 'OFFERED' }, data: { status: 'WITHDRAWN', note: 'DROP_CHANGED', respondedAt: new Date() } });
        if (withdrawn.count) await tx.dispatch.updateMany({ where: { orderId, status: 'OFFERED' }, data: { status: 'SEARCHING', nextRunAt: new Date() } });
      }
      if (trip) {
        // Read again under the update: a trip that reached the drop meanwhile keeps its old drop.
        const moved = await tx.trip.updateMany({
          where: { id: trip.id, status: { in: DROP_CHANGEABLE } },
          data: { customerPricePaise: change.newPricePaise },
        });
        if (moved.count !== 1) throw conflict('DROP_CHANGE_STALE', 'The vehicle has reached the drop; the drop can no longer change');
        // The earning rule's new hire price replaces only the one the change was priced on: a hire price staff set by
        // hand since then stays.
        if (change.newHirePaise != null && change.oldHirePaise != null && change.newHirePaise !== change.oldHirePaise) {
          await tx.trip.updateMany({ where: { id: trip.id, hirePricePaise: change.oldHirePaise }, data: { hirePricePaise: change.newHirePaise } });
        }
        await tx.tripEvent.create({
          data: {
            tripId: trip.id, type: 'DROP_CHANGED', actorId: user.id, note: `Drop changed to ${drop.dropName}, ${drop.dropAddress}${dto.note ? ` (${dto.note})` : ''}`,
            data: { from: { dropName: order.dropName, dropAddress: order.dropAddress, pricePaise: order.pricePaise }, to: { dropName: drop.dropName, dropAddress: drop.dropAddress, pricePaise: change.newPricePaise } },
          },
        });
      }
    });
    if (trip) await this.tellDriverOfDrop(trip, drop);
    return this.changeView(await this.prisma.dropChange.findUniqueOrThrow({ where: { id: changeId } }), user);
  }

  async listDropChanges(orderId: string) {
    if (!(await this.prisma.order.count({ where: { id: orderId } }))) throw notFound('Order');
    return this.prisma.dropChange.findMany({ where: { orderId }, orderBy: { createdAt: 'desc' }, take: 50 });
  }

  private async tellDriverOfDrop(trip: Trip, drop: NewDrop) {
    try {
      const full = await this.prisma.trip.findUniqueOrThrow({ where: { id: trip.id }, include: { driver: { select: { phone: true } } } });
      const params = { tripNo: trip.tripNo, dropName: drop.dropName, dropAddress: drop.dropAddress };
      if (full.driver?.phone) await this.notifier.send('DROP_CHANGED', full.driver.phone, params, { type: 'TRIP', id: trip.id });
      if (trip.driverId) this.push.later(await this.push.loginsOf(trip.driverId, [Role.DRIVER, Role.SUPPLIER]), 'DROP_CHANGED', params, `/driver/trips/${trip.id}`);
      await this.realtime.publish([`trip:${trip.id}`], 'drop-changed', { tripId: trip.id });
    } catch {
      /* the notifier logs its own failures */
    }
  }

  /** Staff reach any order; a customer only their own account's. */
  private async ownOrder(orderId: string, user: AuthUser): Promise<Order> {
    const customerId = isStaff(user) ? undefined : (await bookingAccount(this.prisma, user.id)).party.id;
    const order = await this.prisma.order.findFirst({ where: { id: orderId, ...(customerId ? { customerId } : {}) } });
    if (!order) throw notFound('Order');
    return order;
  }

  /** The order's live trip, if any, when its drop may still change; refuses otherwise. */
  private async changeableTrip(order: Order): Promise<Trip | null> {
    if (!['OPEN', 'ASSIGNED', 'IN_PROGRESS'].includes(order.status)) throw new DomainError('DROP_LOCKED', `The order is ${order.status}`, 409);
    const trip = await this.prisma.trip.findFirst({ where: { orderId: order.id, status: { notIn: ENDED_TRIP_STATUSES } }, orderBy: { createdAt: 'desc' }, include: { carrierBooking: { select: { id: true } }, cashCollection: { select: { id: true } } } });
    if (!trip) return null;
    if (trip.carrierBooking || !trip.driverId) throw new DomainError('CARRIER_TRIP', 'This order is with a carrier; call us to change the drop', 409);
    if (!DROP_CHANGEABLE.includes(trip.status)) throw new DomainError('DROP_LOCKED', 'The vehicle has reached the drop; the drop can no longer change', 409);
    // The fare is already paid in cash at the old price; a new price needs staff to settle the difference by hand.
    if (trip.cashCollection) throw new DomainError('CASH_COLLECTED', 'The fare has been paid in cash; call us to change the drop', 409);
    const { carrierBooking: _carrier, cashCollection: _cash, ...plain } = trip;
    void _carrier;
    void _cash;
    return plain;
  }

  /** What the customer sees of a drop change; staff also see the driver's pay before and after. */
  private changeView(c: { id: string; status: string; drop: Prisma.JsonValue; oldPricePaise: number; newPricePaise: number; lines: Prisma.JsonValue; distanceKm: number | null; expiresAt: Date; acceptedAt: Date | null; oldHirePaise: number | null; newHirePaise: number | null }, user: AuthUser) {
    return {
      id: c.id, status: c.status, drop: c.drop, oldPricePaise: c.oldPricePaise, newPricePaise: c.newPricePaise, differencePaise: c.newPricePaise - c.oldPricePaise,
      lines: c.lines, distanceKm: c.distanceKm, expiresAt: c.expiresAt, acceptedAt: c.acceptedAt,
      ...(isStaff(user) ? { oldHirePaise: c.oldHirePaise, newHirePaise: c.newHirePaise } : {}),
    };
  }
}

@Controller()
export class TripSafeguardsController {
  constructor(private readonly safeguards: TripSafeguardsService) {}

  @Post('trips/:id/delivery-failed')
  @Roles(Role.ADMIN, Role.OPS, Role.DRIVER, Role.SUPPLIER)
  deliveryFailed(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FailedDeliveryDto, @CurrentUser() user: AuthUser) {
    return this.safeguards.deliveryFailed(id, dto, user);
  }

  @Get('trips/:id/messages')
  @AnyUser()
  driverThread(@Param('id', ParseUUIDPipe) id: string, @Query() q: LangQuery, @CurrentUser() user: AuthUser) {
    return this.safeguards.driverThread(id, q, user);
  }

  @Post('trips/:id/messages')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'trip-message', limit: 20, windowSec: 600, by: 'user' })
  driverSend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MessageDto, @CurrentUser() user: AuthUser) {
    return this.safeguards.driverSend(id, dto, user);
  }

  @Get('booking/orders/:id/messages')
  @Roles(Role.CUSTOMER)
  customerThread(@Param('id', ParseUUIDPipe) id: string, @Query() q: LangQuery, @CurrentUser() user: AuthUser) {
    return this.safeguards.customerThread(id, q, user);
  }

  @Post('booking/orders/:id/messages')
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'trip-message', limit: 20, windowSec: 600, by: 'user' })
  customerSend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MessageDto, @CurrentUser() user: AuthUser) {
    return this.safeguards.customerSend(id, dto, user);
  }

  @Public()
  @Get('public/track/:token/messages')
  @RateLimit({ name: 'public-track', limit: 30, windowSec: 60 })
  consigneeThread(@Param('token') token: string, @Query() q: LangQuery) {
    return this.safeguards.consigneeThread(token, q);
  }

  @Public()
  @Post('public/track/:token/messages')
  @RateLimit({ name: 'public-message', limit: 10, windowSec: 600 })
  consigneeSend(@Param('token') token: string, @Body() dto: MessageDto) {
    return this.safeguards.consigneeSend(token, dto);
  }

  @Post('orders/:id/drop-change')
  @Roles(Role.ADMIN, Role.OPS)
  staffPropose(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DropChangeDto, @CurrentUser() user: AuthUser) {
    return this.safeguards.proposeDropChange(id, dto, user);
  }

  @Get('orders/:id/drop-changes')
  @Roles(Role.ADMIN, Role.OPS)
  list(@Param('id', ParseUUIDPipe) id: string) {
    return this.safeguards.listDropChanges(id);
  }

  @Post('orders/:id/drop-change/:changeId/accept')
  @Roles(Role.ADMIN, Role.OPS)
  staffAccept(@Param('id', ParseUUIDPipe) id: string, @Param('changeId', ParseUUIDPipe) changeId: string, @Body() dto: AcceptDropChangeDto, @CurrentUser() user: AuthUser) {
    return this.safeguards.acceptDropChange(id, changeId, dto, user);
  }

  @Post('booking/orders/:id/drop-change')
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'drop-change', limit: 20, windowSec: 600, by: 'user' })
  customerPropose(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DropChangeDto, @CurrentUser() user: AuthUser) {
    return this.safeguards.proposeDropChange(id, dto, user);
  }

  @Post('booking/orders/:id/drop-change/:changeId/accept')
  @Roles(Role.CUSTOMER)
  customerAccept(@Param('id', ParseUUIDPipe) id: string, @Param('changeId', ParseUUIDPipe) changeId: string, @CurrentUser() user: AuthUser) {
    return this.safeguards.acceptDropChange(id, changeId, {}, user);
  }
}
