import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Patch, Post, Query, UnauthorizedException } from '@nestjs/common';
import { OrderChannel, OrderPaymentMode, OrderStatus, Prisma, Role, ServiceType, User } from '@prisma/client';
import { IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Public, Roles } from '../common/auth';
import { PageQuery, normalisePhone, paging } from '../common/dto';
import { DomainError, conflict, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { bookingAccount } from './booking-account';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { orderIntakeRefusal, taxModeFor } from '../domain/channels';
import { consentProblem } from '../domain/consent-texts';
import { LANGUAGES, Language } from '../domain/languages';
import { PINCODE } from '../domain/service-area';
import { liability } from '../domain/booking-rules';
import { invoiceTaxFor } from '../domain/tax';
import { AuthService, OtpService } from './auth';
import { CitiesService } from './cities';
import { FaresService, quoteView } from './fares';
import { BookingRulesService } from './booking-rules';
import { PaymentsService } from './payments';
import { FinanceService, onlineReceivedPaise } from './finance';
import { Notifier } from './notify';
import { OrdersService } from './orders';
import { SettingsService } from './settings';
import { ENDED_TRIP_STATUSES } from '../domain/trip-state';

/** Booking sign-in codes are kept apart from driver and supplier login codes (same purpose, own reference). */
const BOOKING_OTP_REF = 'booking';
const OTP_PER_IP = Number(process.env.RATE_LIMIT_OTP_PER_IP ?? 30);

// ---------- DTOs ----------

class BookingOtpRequestDto {
  @IsString() @Length(10, 15) phone: string;
  /** The language the app is in: the code is sent in it. */
  @IsOptional() @IsIn([...LANGUAGES]) language?: Language;
}

class BookingOtpVerifyDto {
  @IsString() @Length(10, 15) phone: string;
  @IsString() @Length(6, 6) code: string;
  /** For a new account: the name to show on bookings and receipts. */
  @IsOptional() @IsString() @MinLength(2) @MaxLength(160) name?: string;
  /** For a new account: the version of the terms and privacy notice the person accepted in the app. */
  @IsOptional() @IsString() @MinLength(1) @MaxLength(20) termsVersion?: string;
  /** The language the app was in when the terms were shown; messages to the account go in it. */
  @IsOptional() @IsIn([...LANGUAGES]) language?: string;
}

class UpdateMeDto {
  @IsString() @MinLength(2) @MaxLength(160) name: string;
}

class CatalogueQuery {
  @IsEnum(ServiceType) serviceType: ServiceType;
}

class BookingQuoteDto {
  /** Same-city service types only. */
  @IsEnum(ServiceType) serviceType: ServiceType;
  /** Both ends from the map: fares are worked out from the coordinates, never from a distance the app sends. */
  @IsLatitude() pickupLat: number;
  @IsLongitude() pickupLng: number;
  @IsLatitude() dropLat: number;
  @IsLongitude() dropLng: number;
  @IsOptional() @Matches(PINCODE, { message: 'pickupPincode must be a six-digit PIN code' }) pickupPincode?: string;
  @IsOptional() @Matches(PINCODE, { message: 'dropPincode must be a six-digit PIN code' }) dropPincode?: string;
  @IsInt() @Min(1) @Max(80000) weightKg: number;
  @IsOptional() @IsString() @MaxLength(40) vehicleType?: string;
  /** At most `fares.maxHelpers` (checked when priced); 20 is only the field's sanity cap. */
  @IsOptional() @IsInt() @Min(0) @Max(20) helpers?: number;
  /** When the vehicle should arrive; defaults to now. */
  @IsOptional() @IsDateString() pickupAt?: string;
  /** The goods' value, to see the liability cap and the carrier's risk charge (PRD BKG-12). */
  @IsOptional() @IsInt() @Min(0) @Max(20_000_000) declaredValueRupees?: number;
  @IsOptional() @IsBoolean() carrierRisk?: boolean;
}

/** The trip comes from the quote; the order adds who and where exactly. */
class BookingOrderDto {
  @IsUUID() quoteId: string;
  @IsString() @MinLength(2) @MaxLength(160) pickupName: string;
  @IsString() @MinLength(2) @MaxLength(300) pickupAddress: string;
  @IsString() @MinLength(2) @MaxLength(160) dropName: string;
  @IsString() @MinLength(2) @MaxLength(300) dropAddress: string;
  /** Who receives the goods; they get the delivery code. */
  @IsOptional() @IsString() @Length(10, 15) consigneePhone?: string;
  @IsString() @MinLength(2) @MaxLength(160) material: string;
  @IsOptional() @IsInt() @Min(1) @Max(100000) packages?: number;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  /** The version of the list of goods the operator does not carry, which the customer accepted (PRD BKG-11). */
  @IsString() @MaxLength(20) goodsAccepted: string;
  /** The goods' value (PRD BKG-12). */
  @IsOptional() @IsInt() @Min(0) @Max(20_000_000) declaredValueRupees?: number;
  /** Carrier's risk for a value above the standard cap, at the risk rate; never chosen for the customer. */
  @IsOptional() @IsBoolean() carrierRisk?: boolean;
  /** Book even though a booking for the same trip is still live (PRD BKG-9). */
  @IsOptional() @IsBoolean() confirmDuplicate?: boolean;
  /** The price the customer was shown (the quote's `bookingPricePaise`); the booking is refused if it changed. */
  @IsOptional() @IsInt() @Min(0) expectedPricePaise?: number;
  /** Cash to the driver (the default), or online before a vehicle is looked for when the quote offered it (task L16). */
  @IsOptional() @IsIn(['CASH', 'ONLINE']) paymentMode?: 'CASH' | 'ONLINE';
  /** The receiver pays the fare at the drop, in cash or by UPI, instead of the customer at the pickup (PRD BKG-14). */
  @IsOptional() @IsBoolean() receiverPays?: boolean;
}

class CancelBookingDto {
  /** The fee the customer was shown and agreed to; must match when there is one (PRD BKG-6). */
  @IsOptional() @IsInt() @Min(0) feePaise?: number;
}

class BookingOrderQuery extends PageQuery {
  @IsOptional() @IsEnum(OrderStatus) status?: OrderStatus;
}

class LinkBookingUserDto {
  @IsString() @Length(10, 15) phone: string;
  @IsString() @MinLength(2) @MaxLength(160) name: string;
}

// ---------- what a customer is shown ----------

const BOOKING_ORDER_SELECT = {
  id: true, orderNo: true, status: true, channel: true, serviceType: true, vehicleType: true, paymentMode: true, fareAtDrop: true, paymentStatus: true, payBy: true,
  pricePaise: true, fareLines: true, helpers: true, taxMode: true,
  pickupName: true, pickupAddress: true, pickupPincode: true, pickupLat: true, pickupLng: true,
  dropName: true, dropAddress: true, dropPincode: true, dropLat: true, dropLng: true, consigneePhone: true,
  material: true, weightKg: true, packages: true, notes: true, reportingAt: true, createdAt: true, updatedAt: true,
  declaredValueRupees: true, carrierRisk: true, liabilityCapPaise: true,
  trips: {
    select: {
      tripNo: true, status: true, trackingToken: true, trackingExpiresAt: true, pickupCode: { select: { code: true } },
      vehicle: { select: { regNo: true } }, driver: { select: { name: true } }, carrierBooking: { select: { courierName: true, courierVehicle: true } },
    },
    orderBy: { createdAt: 'desc' as const },
    take: 1,
  },
} satisfies Prisma.OrderSelect;

type BookingOrderRow = Prisma.OrderGetPayload<{ select: typeof BOOKING_ORDER_SELECT }>;

/** The customer's own order. Hire price, supplier, driver phone and internal fields are never in it. */
function toBookingOrder(o: BookingOrderRow, publicBaseUrl: string, now = new Date()) {
  const { trips, taxMode: _taxMode, ...order } = o;
  const t = trips[0];
  const trackingLive = t && t.status !== 'CANCELLED' && (!t.trackingExpiresAt || t.trackingExpiresAt > now);
  return {
    ...order,
    trip: t
      ? {
          tripNo: t.tripNo, status: t.status, vehicleRegNo: t.vehicle?.regNo ?? t.carrierBooking?.courierVehicle ?? null, driverName: t.driver?.name ?? t.carrierBooking?.courierName ?? null,
          trackingUrl: trackingLive && publicBaseUrl ? `${publicBaseUrl}/track/${t.trackingToken}` : null,
          // The sender gives this to the driver at loading (L21); shown until the goods are loaded.
          pickupCode: t.pickupCode && (t.status === 'ASSIGNED' || t.status === 'AT_PICKUP') ? t.pickupCode.code : null,
        }
      : null,
  };
}

const publicCustomer = (u: Pick<User, 'id' | 'name' | 'phone' | 'active' | 'createdAt'>) => ({ id: u.id, name: u.name, phone: u.phone, active: u.active, createdAt: u.createdAt });

// ---------- services ----------

/**
 * The customer booking app (PRD BKG-1, BKG-2, BKG-5, BKG-6): mobile OTP sign-in, quotes, cash bookings, history,
 * cancellation and receipts. Every query is scoped to the signed-in customer's account (user.partyId).
 */
@Injectable()
export class BookingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly auth: AuthService,
    private readonly notifier: Notifier,
    private readonly settings: SettingsService,
    private readonly cities: CitiesService,
    private readonly fares: FaresService,
    private readonly orders: OrdersService,
    private readonly finance: FinanceService,
    private readonly rules: BookingRulesService,
    private readonly payments: PaymentsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private invalid() {
    return new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Incorrect login details' });
  }

  private async openChannel(serviceType?: ServiceType) {
    const settings = await this.settings.get();
    if (!settings.channels.bookingEnabled) throw new DomainError('CHANNEL_CLOSED', 'Booking is not open', 403);
    if (serviceType) {
      const refusal = orderIntakeRefusal(settings, OrderChannel.BOOKING, serviceType);
      if (refusal) throw new DomainError(refusal.code, refusal.message, refusal.code === 'CHANNEL_CLOSED' ? 403 : 422);
      if (serviceType === ServiceType.INTERCITY_FTL) throw new DomainError('SAME_CITY_ONLY', 'The booking app books trips within a city');
    }
    return settings;
  }

  async requestOtp(rawPhone: string, language?: Language) {
    await this.openChannel();
    const phone = normalisePhone(rawPhone);
    if (!phone) throw new DomainError('BAD_PHONE', 'Enter a valid 10-digit mobile number', 400);
    const user = await this.prisma.user.findUnique({ where: { phone } });
    // The answer is the same whatever the number is, so numbers cannot be probed; the owner of a partner number is
    // told by SMS why no code came.
    if (user && user.role !== Role.CUSTOMER) {
      if (user.active) await this.notifier.send('PARTNER_NUMBER', phone, {}, undefined, language);
      return { sent: true };
    }
    if (user && !user.active) return { sent: true };
    const devCode = await this.otp.issue(phone, 'LOGIN', BOOKING_OTP_REF, 'BOOKING_CODE', {}, language);
    return { sent: true, ...(devCode ? { devCode } : {}) };
  }

  /** Signs a customer in; a new number becomes an individual customer account (PRD BKG-1). */
  async verifyOtp(dto: BookingOtpVerifyDto) {
    await this.openChannel();
    const phone = normalisePhone(dto.phone);
    if (!phone) throw this.invalid();
    const user = await this.prisma.user.findUnique({ where: { phone } });
    if (user && (user.role !== Role.CUSTOMER || !user.active)) throw this.invalid();
    // Only someone holding a valid code learns that the number is new: a wrong code gets 401 either way. The code is
    // then left usable, so the app can ask for the terms and send it again.
    if (!user && !dto.termsVersion) {
      if (!(await this.otp.verify(phone, 'LOGIN', BOOKING_OTP_REF, dto.code, { consume: false }))) throw this.invalid();
      throw new DomainError('TERMS_REQUIRED', 'A new account must accept the terms: send termsVersion', 400);
    }
    // An app showing old terms: the person must see and accept the current ones. The code stays usable, as above.
    const termsProblem = user ? null : consentProblem('BOOKING_TERMS', dto.termsVersion!);
    if (termsProblem) {
      if (!(await this.otp.verify(phone, 'LOGIN', BOOKING_OTP_REF, dto.code, { consume: false }))) throw this.invalid();
      throw new DomainError('UNKNOWN_CONSENT_TEXT', termsProblem);
    }
    if (!(await this.otp.verify(phone, 'LOGIN', BOOKING_OTP_REF, dto.code))) throw this.invalid();
    if (user) return this.auth.issueTokens(user);

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const name = dto.name?.trim() || 'Customer';
        // An individual is not GST-registered: no reverse charge, and each order's place of supply is its pickup state.
        const party = await tx.party.create({
          data: { kind: 'PERSON', roles: ['CUSTOMER'], name, phone, status: 'ACTIVE', gstMode: 'FORWARD', preferredLanguage: dto.language ?? null },
        });
        await tx.consent.create({ data: { partyId: party.id, purpose: 'BOOKING_TERMS', textVersion: dto.termsVersion!, language: dto.language ?? 'en' } });
        return tx.user.create({ data: { phone, name, role: Role.CUSTOMER, partyId: party.id, language: dto.language ?? null } });
      });
      return this.auth.issueTokens(created);
    } catch (err) {
      // Two sign-ups for one number raced (the code check passes once, but staff may have linked it meanwhile).
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw this.invalid();
      throw err;
    }
  }

  /**
   * The customer account of the login as it is now: a login staff removed or deactivated stops at once, and one moved
   * to a company account sees that account, without waiting for its access token to run out.
   */
  private async account(user: AuthUser) {
    return (await bookingAccount(this.prisma, user.id)).party;
  }

  async me(user: AuthUser) {
    const party = await this.account(user);
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    // Fees owed (positive) or credit (negative) from cancellations, settled on the next booking (PRD FARE-5).
    const balancePaise = await this.rules.balance(party.id);
    return { id: row.id, name: row.name, phone: row.phone, language: row.language, account: { id: party.id, name: party.name, kind: party.kind, status: party.status, balancePaise } };
  }

  /** The person's own name; an individual's account takes it too, a company account keeps its own. */
  async updateMe(user: AuthUser, dto: UpdateMeDto) {
    const party = await this.account(user);
    const name = dto.name.trim();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { name } });
      if (party.kind === 'PERSON') await tx.party.update({ where: { id: party.id }, data: { name } });
    });
    return this.me(user);
  }

  /** Vehicle types offered for the service type, smallest first, with their public photo. */
  async catalogue(q: CatalogueQuery) {
    const types = await this.prisma.vehicleType.findMany({
      where: { active: true, serviceTypes: { has: q.serviceType } },
      select: { code: true, name: true, payloadKg: true, bodyLengthMm: true, bodyWidthMm: true, bodyHeightMm: true, photoFileId: true },
      orderBy: [{ sortOrder: 'asc' }, { payloadKg: 'asc' }],
    });
    return types.map(({ photoFileId, ...t }) => ({ ...t, photoPath: photoFileId ? `/vehicle-types/${t.code}/photo` : null }));
  }

  /** A stored quote on the booking channel's pricing, with the GST the customer will pay on it. */
  async quote(user: AuthUser, dto: BookingQuoteDto) {
    const settings = await this.openChannel(dto.serviceType);
    const party = await this.account(user);
    if (party.status !== 'ACTIVE') throw new DomainError('CUSTOMER_INACTIVE', 'This account cannot book', 403);
    const pickup = { pincode: dto.pickupPincode, lat: dto.pickupLat, lng: dto.pickupLng };
    const drop = { pincode: dto.dropPincode, lat: dto.dropLat, lng: dto.dropLng };
    const served = await this.cities.resolveTrip(pickup, drop);
    if (!served.ok) throw new DomainError('NOT_SERVICEABLE', served.message);
    const city = served.city;
    const { quote, vehicle, priced } = await this.fares.quote(
      {
        channel: OrderChannel.BOOKING, customerId: party.id, serviceType: dto.serviceType, cityId: city.id, pickupCity: city.name, dropCity: city.name,
        pickup, drop, weightKg: dto.weightKg, helpers: dto.helpers ?? 0, distanceKm: null, at: dto.pickupAt ? new Date(dto.pickupAt) : new Date(),
      },
      dto.vehicleType,
      null,
    );
    const declaredValuePaise = dto.declaredValueRupees != null ? dto.declaredValueRupees * 100 : null;
    const owed = liability(quote.totalPaise, declaredValuePaise, !!dto.carrierRisk, settings.bookingRules);
    // The whole price before booking (BKG-10): the fare, carrier's risk if chosen, and earlier cancellations it settles.
    const booking = await this.rules.bookingPrice(party.id, quote.totalPaise, owed.riskChargePaise);
    const tax = invoiceTaxFor(settings, party, taxModeFor(settings, dto.serviceType, !!party.gstin), booking.pricePaise, city.stateCode);
    return {
      ...quoteView(quote, vehicle, priced), city: city.name, paymentMode: OrderPaymentMode.CASH,
      // How this booking can be paid: cash to the driver, and online when a payment gateway is switched on (task L16).
      paymentModes: (await this.payments.onlineAvailable()) ? ['CASH', 'ONLINE'] : ['CASH'],
      bookingPricePaise: booking.pricePaise, earlierCancellationsPaise: booking.earlierCancellationsPaise,
      taxPaise: tax.totalPaise - booking.pricePaise, totalPayablePaise: tax.totalPaise,
      // What the carrier answers for, and what carrier's risk on a higher declared value would add (PRD BKG-12).
      liability: { capPaise: owed.capPaise, riskChargePaise: owed.riskChargePaise, standardCapPaise: quote.totalPaise * settings.bookingRules.liabilityFreightMultiple },
    };
  }

  /**
   * Who pays, checked before anything else is asked (review of L39): the receiver pays in cash or UPI, never online; must
   * be reachable (the driver calls them before handing over); and is never asked for the customer's own earlier
   * cancellation fees, which ride on the booking's price (a credit may still lower it).
   */
  private async payerCheck(partyId: string, dto: BookingOrderDto) {
    if (!dto.receiverPays) return;
    if (dto.paymentMode === 'ONLINE') throw new DomainError('FARE_AT_DROP_IS_CASH', 'The receiver pays the driver at the drop: choose cash, not online', 400);
    if (!dto.consigneePhone) throw new DomainError('RECEIVER_PHONE_NEEDED', "Give the receiver's mobile number: they pay at the drop", 400);
    if ((await this.rules.balance(partyId)) > 0) {
      throw new DomainError('RECEIVER_PAYS_FEES_OWED', 'You owe fees from earlier cancellations: pay this booking yourself. The receiver can pay the next one.', 409);
    }
  }

  /** Books on a quote: the trip is the quote's, so it cannot differ from what was priced. Paid in cash to the driver. */
  async createOrder(user: AuthUser, dto: BookingOrderDto) {
    const party = await this.account(user);
    const quote = await this.prisma.quote.findFirst({ where: { id: dto.quoteId, customerId: party.id, channel: OrderChannel.BOOKING } });
    if (!quote || !quote.cityId) throw notFound('Quote');
    await this.openChannel(quote.serviceType);
    const city = await this.prisma.city.findUniqueOrThrow({ where: { id: quote.cityId } });
    const t = quote.terms as { pickupPincode: string | null; dropPincode: string | null; pickupLat: number | null; pickupLng: number | null; dropLat: number | null; dropLng: number | null; weightKg: number; helpers: number; distanceKm: number | null };
    // A retry on a booked quote says so, rather than looking like a second booking for the same trip.
    if (quote.orderId) throw conflict('QUOTE_USED', 'That quote has already been booked; ask for a new one');
    await this.rules.checkGoods(dto.material, dto.goodsAccepted);
    await this.payerCheck(party.id, dto);
    if (!dto.confirmDuplicate) {
      const same = await this.rules.duplicateOf(party.id, t);
      if (same) throw new DomainError('POSSIBLE_DUPLICATE', `You already have booking ${same.orderNo} for this trip. Book again only if you need a second vehicle.`, 409, { orderId: same.id, orderNo: same.orderNo });
    }
    const extras = { declaredValuePaise: dto.declaredValueRupees != null ? dto.declaredValueRupees * 100 : null, carrierRisk: !!dto.carrierRisk, expectedPricePaise: dto.expectedPricePaise };
    const online = dto.paymentMode === 'ONLINE';
    if (online && !(await this.payments.onlineAvailable())) throw conflict('ONLINE_PAYMENT_OFF', 'Paying online is not available just now; choose cash to the driver');
    const { payments: paySettings } = await this.settings.get();
    const order = await this.orders.create(
      {
        customerId: party.id, quoteId: quote.id, paymentMode: online ? OrderPaymentMode.ONLINE : OrderPaymentMode.CASH, serviceType: quote.serviceType, vehicleType: quote.vehicleType,
        pickupName: dto.pickupName, pickupAddress: dto.pickupAddress, pickupCity: city.name, pickupState: city.stateCode,
        pickupPincode: t.pickupPincode ?? undefined, pickupLat: t.pickupLat ?? undefined, pickupLng: t.pickupLng ?? undefined,
        dropName: dto.dropName, dropAddress: dto.dropAddress, dropCity: city.name, dropState: city.stateCode,
        dropPincode: t.dropPincode ?? undefined, dropLat: t.dropLat ?? undefined, dropLng: t.dropLng ?? undefined,
        consigneePhone: dto.consigneePhone, material: dto.material, weightKg: t.weightKg, packages: dto.packages, helpers: t.helpers,
        distanceKm: t.distanceKm ?? undefined, reportingAt: quote.pickupAt.toISOString(), notes: dto.notes, declaredValueRupees: dto.declaredValueRupees,
        fareAtDrop: dto.receiverPays === true,
      },
      {
        channel: OrderChannel.BOOKING, createdById: user.id,
        onCreate: async (tx, created) => {
          await this.rules.atBooking(tx, created, extras, user.id);
          // An online booking waits for its payment: no vehicle is looked for until it is paid, and it lapses if not paid in time.
          const payment = online ? { paymentStatus: 'AWAITING' as const, payBy: new Date(Date.now() + paySettings.payWithinMinutes * 60_000) } : {};
          await tx.order.update({ where: { id: created.id }, data: { goodsTermsVersion: dto.goodsAccepted, ...payment } });
        },
      },
    );
    return this.getOrder(user, order.id);
  }

  async pay(user: AuthUser, id: string) {
    const party = await this.account(user);
    return this.payments.pay(id, party.id, user.id);
  }

  async paymentsOf(user: AuthUser, id: string) {
    const party = await this.account(user);
    return this.payments.forCustomer(id, party.id);
  }

  async listOrders(user: AuthUser, q: BookingOrderQuery) {
    const party = await this.account(user);
    const where: Prisma.OrderWhereInput = { customerId: party.id, ...(q.status ? { status: q.status } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.order.findMany({ where, select: BOOKING_ORDER_SELECT, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.order.count({ where }),
    ]);
    return { items: rows.map((r) => toBookingOrder(r, this.config.publicBaseUrl)), total };
  }

  private async findOrder(user: AuthUser, id: string) {
    const party = await this.account(user);
    const row = await this.prisma.order.findFirst({ where: { id, customerId: party.id }, select: BOOKING_ORDER_SELECT });
    if (!row) throw notFound('Order');
    return row;
  }

  async getOrder(user: AuthUser, id: string) {
    return toBookingOrder(await this.findOrder(user, id), this.config.publicBaseUrl);
  }

  /**
   * Cancels a booking (PRD BKG-6): free until a vehicle is assigned and for the grace minutes after, then the stage's
   * fee, which the customer confirms (`feePaise`); after loading they call. Cancelling twice is fine.
   */
  async cancel(user: AuthUser, id: string, dto: CancelBookingDto) {
    const done = await this.rules.cancelByCustomer(user, id, dto);
    return { ...(await this.getOrder(user, id)), cancellationFeePaise: done.feePaise };
  }

  /** The tax invoice once raised; before that, what it will come to (PRD BKG-5). */
  async receipt(user: AuthUser, id: string) {
    const party = await this.account(user);
    const order = await this.prisma.order.findFirst({
      where: { id, customerId: party.id },
      select: {
        orderNo: true, status: true, pricePaise: true, taxMode: true, paymentMode: true, pickupState: true,
        trips: { where: { status: { notIn: ENDED_TRIP_STATUSES } }, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, tripNo: true, customerPricePaise: true, invoice: true, cashCollection: { select: { amountPaise: true, collectedAt: true } } } },
      },
    });
    if (!order) throw notFound('Order');
    if (order.status === 'CANCELLED') throw conflict('NO_RECEIPT', 'A cancelled booking has no receipt');
    const settings = await this.settings.get();
    const issuer = { name: settings.company.name, gstin: settings.company.gstin, address: settings.company.address };
    const trip = order.trips[0];
    const paidOnlinePaise = await onlineReceivedPaise(this.prisma, id);
    const cash = {
      ...(trip?.cashCollection ? { paidInCashPaise: trip.cashCollection.amountPaise, paidAt: trip.cashCollection.collectedAt } : { paidInCashPaise: 0, paidAt: null }),
      paidOnlinePaise,
    };
    if (trip?.invoice) {
      const inv = trip.invoice;
      return {
        kind: 'INVOICE' as const, issuer, orderNo: order.orderNo, tripNo: trip.tripNo, invoiceNo: inv.invoiceNo, issuedAt: inv.issuedAt, status: inv.status,
        freightPaise: inv.freightPaise, chargesPaise: inv.chargesPaise, taxablePaise: inv.taxablePaise, taxMode: inv.taxMode, gstRateBps: inv.gstRateBps,
        cgstPaise: inv.cgstPaise, sgstPaise: inv.sgstPaise, igstPaise: inv.igstPaise, totalPaise: inv.totalPaise, ...cash,
      };
    }
    const figures = trip
      ? await this.finance.invoiceFigures(this.prisma, { id: trip.id, customerPricePaise: trip.customerPricePaise, order: { taxMode: order.taxMode, pickupState: order.pickupState, customer: party } })
      : { chargesPaise: 0, taxablePaise: order.pricePaise, gst: invoiceTaxFor(settings, party, order.taxMode, order.pricePaise, order.pickupState) };
    const g = figures.gst;
    return {
      kind: 'PROVISIONAL' as const, issuer, orderNo: order.orderNo, tripNo: trip?.tripNo ?? null,
      freightPaise: trip?.customerPricePaise ?? order.pricePaise, chargesPaise: figures.chargesPaise, taxablePaise: figures.taxablePaise, taxMode: order.taxMode,
      gstRateBps: g.rateBps, cgstPaise: g.cgstPaise, sgstPaise: g.sgstPaise, igstPaise: g.igstPaise, totalPaise: g.totalPaise, ...cash,
    };
  }
}

/** Staff give the people of a company customer their booking logins (PRD BKG-1). */
@Injectable()
export class BookingUsersService {
  constructor(private readonly prisma: PrismaService) {}

  private async customer(partyId: string) {
    const party = await this.prisma.party.findUnique({ where: { id: partyId } });
    if (!party) throw notFound('Party');
    if (!party.roles.includes('CUSTOMER')) throw new DomainError('BAD_CUSTOMER', 'Booking logins are for customers');
    return party;
  }

  async list(partyId: string) {
    await this.customer(partyId);
    const users = await this.prisma.user.findMany({ where: { partyId, role: Role.CUSTOMER }, orderBy: { createdAt: 'asc' } });
    return users.map(publicCustomer);
  }

  /**
   * Links a mobile number to the customer. A number that signed up on its own moves to this account (its earlier
   * bookings stay with its own account) and is signed out; staff and partner numbers are refused.
   */
  async link(partyId: string, dto: LinkBookingUserDto) {
    await this.customer(partyId);
    const phone = normalisePhone(dto.phone);
    if (!phone) throw new DomainError('BAD_PHONE', 'Enter a valid 10-digit mobile number', 400);
    const name = dto.name.trim();
    const existing = await this.prisma.user.findUnique({ where: { phone } });
    if (existing && existing.role !== Role.CUSTOMER) throw conflict('PHONE_IN_USE', 'This mobile number belongs to a staff or partner login');
    if (existing && !existing.active) throw conflict('PHONE_IN_USE', 'This mobile number has a deactivated booking login');
    if (existing?.partyId === partyId) return publicCustomer(existing);
    if (existing) {
      const moved = await this.prisma.$transaction(async (tx) => {
        await tx.refreshToken.updateMany({ where: { userId: existing.id, revokedAt: null }, data: { revokedAt: new Date() } });
        return tx.user.update({ where: { id: existing.id }, data: { partyId, name } });
      });
      return publicCustomer(moved);
    }
    try {
      return publicCustomer(await this.prisma.user.create({ data: { phone, name, role: Role.CUSTOMER, partyId } }));
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw conflict('PHONE_IN_USE', 'This mobile number was just registered; try again');
      throw err;
    }
  }

  /** Removes the login; the number can then sign up on its own. Bookings stay with the account. */
  async remove(partyId: string, userId: string) {
    const done = await this.prisma.user.deleteMany({ where: { id: userId, partyId, role: Role.CUSTOMER } });
    if (done.count !== 1) throw notFound('Booking login');
    return { ok: true };
  }
}

// ---------- controllers ----------

@Controller('booking')
export class BookingController {
  constructor(private readonly booking: BookingService) {}

  @Public()
  @Post('auth/otp/request')
  @HttpCode(200)
  @RateLimit({ name: 'booking-otp-req-ip', limit: OTP_PER_IP, windowSec: 600 }, { name: 'booking-otp-req-phone', limit: 3, windowSec: 600, by: 'body', field: 'phone' })
  requestOtp(@Body() dto: BookingOtpRequestDto) {
    return this.booking.requestOtp(dto.phone, dto.language);
  }

  @Public()
  @Post('auth/otp/verify')
  @HttpCode(200)
  @RateLimit({ name: 'booking-otp-verify-ip', limit: 2 * OTP_PER_IP, windowSec: 600 }, { name: 'booking-otp-verify-phone', limit: 8, windowSec: 600, by: 'body', field: 'phone' })
  verifyOtp(@Body() dto: BookingOtpVerifyDto) {
    return this.booking.verifyOtp(dto);
  }

  @Get('me')
  @Roles(Role.CUSTOMER)
  me(@CurrentUser() user: AuthUser) {
    return this.booking.me(user);
  }

  @Patch('me')
  @Roles(Role.CUSTOMER)
  updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateMeDto) {
    return this.booking.updateMe(user, dto);
  }

  @Get('vehicle-types')
  @Roles(Role.CUSTOMER)
  catalogue(@Query() q: CatalogueQuery) {
    return this.booking.catalogue(q);
  }

  @Post('quotes')
  @HttpCode(200)
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'booking-quote', limit: 60, windowSec: 600, by: 'user' })
  quote(@CurrentUser() user: AuthUser, @Body() dto: BookingQuoteDto) {
    return this.booking.quote(user, dto);
  }

  @Post('orders')
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'booking-order', limit: 20, windowSec: 600, by: 'user' })
  createOrder(@CurrentUser() user: AuthUser, @Body() dto: BookingOrderDto) {
    return this.booking.createOrder(user, dto);
  }

  @Get('orders')
  @Roles(Role.CUSTOMER)
  listOrders(@CurrentUser() user: AuthUser, @Query() q: BookingOrderQuery) {
    return this.booking.listOrders(user, q);
  }

  @Get('orders/:id')
  @Roles(Role.CUSTOMER)
  getOrder(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.booking.getOrder(user, id);
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'booking-cancel', limit: 20, windowSec: 600, by: 'user' })
  cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelBookingDto) {
    return this.booking.cancel(user, id, dto);
  }

  /** Starts paying for an online booking, or gives back the attempt still open (task L16). */
  @Post('orders/:id/payment')
  @HttpCode(200)
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'booking-pay', limit: 20, windowSec: 600, by: 'user' })
  pay(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.booking.pay(user, id);
  }

  @Get('orders/:id/payments')
  @Roles(Role.CUSTOMER)
  payments(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.booking.paymentsOf(user, id);
  }

  @Get('orders/:id/receipt')
  @Roles(Role.CUSTOMER)
  receipt(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.booking.receipt(user, id);
  }
}

@Controller('parties/:id/booking-users')
@Roles(Role.ADMIN, Role.OPS)
export class BookingUsersController {
  constructor(private readonly users: BookingUsersService) {}

  @Get()
  list(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.list(id);
  }

  @Post()
  link(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LinkBookingUserDto) {
    return this.users.link(id, dto);
  }

  @Post(':userId/remove')
  @HttpCode(200)
  remove(@Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string) {
    return this.users.remove(id, userId);
  }
}
