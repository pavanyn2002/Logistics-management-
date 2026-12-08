import { Body, Controller, HttpCode, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { EarningKind, FareRule, OrderChannel, Prisma, Quote, RateBasis, Role, ServiceType, VehicleType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { MAX_PAISE } from '../common/dto';
import { DomainError, conflict, notFound } from '../common/errors';
import { capList } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { PricingSourceCode, canonicalJson, orderIntakeRefusal, pricingSources } from '../domain/channels';
import { estimateRoadKm, haversineKm } from '../domain/eway';
import { FareLine, driverEarning, estimateMinutes, estimateRoadMetres, freightLine, inWindow, localMinuteOfDay, quoteFare, waitingCharge } from '../domain/fares';
import { lanePricePaise } from '../domain/money';
import { PINCODE } from '../domain/service-area';
import { localDate } from '../domain/slots';
import { kmOf, minutesOf } from '../domain/maps';
import { CitiesService } from './cities';
import { FinanceService } from './finance';
import { MapsService } from './maps';
import { SettingsService } from './settings';
import { fareOnlyPaise } from '../domain/booking-rules';

/** Fare or earning rules listed at once. */
const RULE_LIST_LIMIT = 500;

type Db = Prisma.TransactionClient | PrismaService;
type Tx = Prisma.TransactionClient;

const SAME_CITY: ServiceType[] = [ServiceType.CITY_ON_DEMAND, ServiceType.CITY_SCHEDULED];
const MINUTES_IN_DAY = 1440;

// ---------- DTOs ----------

export class CreateFareRuleDto {
  @IsUUID() cityId: string;
  @IsString() @MaxLength(40) vehicleType: string;
  @IsEnum(ServiceType) serviceType: ServiceType;
  @IsInt() @Min(0) @Max(MAX_PAISE) baseFarePaise: number;
  @IsOptional() @IsInt() @Min(0) @Max(500) includedKm?: number;
  @IsInt() @Min(0) @Max(MAX_PAISE) perKmPaise: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) perMinPaise?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) minFarePaise?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) helperPaise?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MINUTES_IN_DAY) waitingFreeMin?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) waitingPerMinPaise?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MINUTES_IN_DAY - 1) nightStartMin?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MINUTES_IN_DAY - 1) nightEndMin?: number;
  @IsOptional() @IsInt() @Min(0) @Max(10_000) nightSurchargeBps?: number;
  /** The charge for taking a failed delivery back to the pickup, as basis points of the fare (L21). */
  @IsOptional() @IsInt() @Min(0) @Max(10_000) returnChargeBps?: number;
  @IsDateString() validFrom: string;
  @IsOptional() @IsDateString() validTo?: string;
}

export class FareRuleQuery {
  @IsOptional() @IsUUID() cityId?: string;
  @IsOptional() @IsString() @MaxLength(40) vehicleType?: string;
  @IsOptional() @IsEnum(ServiceType) serviceType?: ServiceType;
  /** Only the rules that apply now. */
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean() current?: boolean;
}

export class EndRuleDto {
  /** Defaults to now. A rule that has not started yet is withdrawn. */
  @IsOptional() @IsDateString() validTo?: string;
}

export class CreateEarningRuleDto {
  @IsString() @MaxLength(40) vehicleType: string;
  @IsEnum(EarningKind) kind: EarningKind;
  @IsOptional() @IsInt() @Min(1) @Max(10_000) shareBps?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) fixedPaise?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) perKmPaise?: number;
  @IsDateString() validFrom: string;
  @IsOptional() @IsDateString() validTo?: string;
}

export class EarningRuleQuery {
  @IsOptional() @IsString() @MaxLength(40) vehicleType?: string;
}

/** The trip details a price depends on, as a platform or the console sends them. */
export class QuoteFieldsDto {
  @IsInt() @Min(1) @Max(80000) weightKg: number;
  /** Leave empty to get the smallest vehicle type that can carry the weight and has a price. */
  @IsOptional() @IsString() @MaxLength(40) vehicleType?: string;
  @IsOptional() @IsInt() @Min(1) @Max(6000) distanceKm?: number;
  /** The most a booking may take is a setting (`fares.maxHelpers`); this is only the field's sanity cap. */
  @IsOptional() @IsInt() @Min(0) @Max(20) helpers?: number;
  /** When the trip starts; defaults to now. Decides the night surcharge and which rules apply. */
  @IsOptional() @IsDateString() pickupAt?: string;
}

class ConsoleQuoteDto extends QuoteFieldsDto {
  @IsUUID() customerId: string;
  @IsEnum(ServiceType) serviceType: ServiceType;
  /** Intercity lanes are priced by city name; same-city trips are placed by PIN code or coordinates. */
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) pickupCity?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) dropCity?: string;
  @IsOptional() @Matches(PINCODE) pickupPincode?: string;
  @IsOptional() @Matches(PINCODE) dropPincode?: string;
  @IsOptional() @IsLatitude() pickupLat?: number;
  @IsOptional() @IsLongitude() pickupLng?: number;
  @IsOptional() @IsLatitude() dropLat?: number;
  @IsOptional() @IsLongitude() dropLng?: number;
}

class WaitingDto {
  @IsInt() @Min(1) @Max(MINUTES_IN_DAY * 3) minutes: number;
}

// ---------- pricing ----------

export interface TripPlace {
  pincode?: string | null;
  lat?: number | null;
  lng?: number | null;
}

/** Everything a price depends on. Lane names are the city names the rate card uses. */
export interface PriceRequest {
  channel: OrderChannel;
  customerId: string;
  serviceType: ServiceType;
  vehicle: VehicleType;
  cityId: string | null;
  pickupCity: string;
  dropCity: string;
  pickup: TripPlace;
  drop: TripPlace;
  weightKg: number;
  helpers: number;
  distanceKm: number | null;
  at: Date;
}

export interface Priced {
  pricing: PricingSourceCode;
  totalPaise: number;
  lines: FareLine[];
  fareRuleId: string | null;
  laneRateId: string | null;
  distanceM: number | null;
  durationMin: number | null;
  estimated: boolean;
  atNight: boolean;
}

export type PriceOutcome = { ok: true; priced: Priced } | { ok: false; code: 'NO_RATE' | 'DISTANCE_REQUIRED' };

const round5 = (v: number | null | undefined) => (typeof v === 'number' ? Math.round(v * 1e5) / 1e5 : null);

/**
 * The trip details an order must share with the quote it books, so a quote for a small van nearby cannot book a
 * truck across town at the same price.
 */
export function quoteTerms(r: Omit<PriceRequest, 'channel' | 'customerId' | 'vehicle' | 'at'> & { vehicleType: string }) {
  return {
    serviceType: r.serviceType, vehicleType: r.vehicleType, cityId: r.cityId,
    pickupCity: r.pickupCity.trim().toLowerCase(), dropCity: r.dropCity.trim().toLowerCase(),
    pickupPincode: r.pickup.pincode ?? null, dropPincode: r.drop.pincode ?? null,
    pickupLat: round5(r.pickup.lat), pickupLng: round5(r.pickup.lng), dropLat: round5(r.drop.lat), dropLng: round5(r.drop.lng),
    weightKg: r.weightKg, helpers: r.helpers, distanceKm: r.distanceKm ?? null,
  };
}
export type QuoteTerms = ReturnType<typeof quoteTerms>;

const BASIS_LABEL: Record<RateBasis, string> = { PER_TRIP: 'per trip', PER_TONNE: 'per tonne', PER_KM: 'per km' };

/** Rules apply from validFrom up to, not including, validTo. */
const currentAt = (at: Date) => ({ validFrom: { lte: at }, OR: [{ validTo: null }, { validTo: { gt: at } }] });

/**
 * How many helpers a new booking may take (`fares.maxHelpers`, L46). Checked where an order or a quote is made, not when
 * an existing order is priced again (a drop change), so lowering the setting never strands orders already booked.
 */
export function checkHelpers(helpers: number, maxHelpers: number): void {
  if (helpers > maxHelpers) throw new DomainError('TOO_MANY_HELPERS', `At most ${maxHelpers} helpers can be booked`, 422);
}

@Injectable()
export class FaresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly cities: CitiesService,
    private readonly finance: FinanceService,
    private readonly maps: MapsService,
  ) {}

  /** The customer's lane rate in force at a time (PRD CUS-2). Lanes match city names case-insensitively. */
  findRate(customerId: string, originCity: string, destCity: string, vehicleType: string, at: Date) {
    return this.prisma.laneRate.findFirst({
      where: {
        customerId, vehicleType,
        originCity: { equals: originCity.trim(), mode: 'insensitive' },
        destCity: { equals: destCity.trim(), mode: 'insensitive' },
        validFrom: { lte: at },
        OR: [{ validTo: null }, { validTo: { gte: at } }],
      },
      orderBy: { validFrom: 'desc' },
    });
  }

  findFareRule(cityId: string, vehicleType: string, serviceType: ServiceType, at: Date) {
    return this.prisma.fareRule.findFirst({ where: { cityId, vehicleType, serviceType, ...currentAt(at) }, orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }] });
  }

  findEarningRule(vehicleType: string, at: Date) {
    return this.prisma.earningRule.findFirst({ where: { vehicleType, ...currentAt(at) }, orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }] });
  }

  /** A price from the first source the channel allows that has one (PRD FARE-3). */
  async price(req: PriceRequest): Promise<PriceOutcome> {
    const settings = await this.settings.get();
    let needsDistance = false;
    for (const source of pricingSources(settings, req.channel, req.serviceType)) {
      const result = source === 'RATE_CARD' ? await this.fromRateCard(req, settings.routing.roadFactorBp) : await this.fromFareRule(req, settings.fares.citySpeedKmph, settings.routing.roadFactorBp);
      if (result === 'DISTANCE_REQUIRED') needsDistance = true;
      else if (result) return { ok: true, priced: result };
    }
    return { ok: false, code: needsDistance ? 'DISTANCE_REQUIRED' : 'NO_RATE' };
  }

  private async fromRateCard(req: PriceRequest, roadFactorBp: number): Promise<Priced | 'DISTANCE_REQUIRED' | null> {
    const rate = await this.findRate(req.customerId, req.pickupCity, req.dropCity, req.vehicle.code, req.at);
    if (!rate) return null;
    const coords = this.coords(req);
    // Per km: the provider's road when there is one (RTE-1), else the estimate.
    const road = rate.basis === RateBasis.PER_KM && req.distanceKm == null ? await this.road(req) : null;
    const distanceKm = req.distanceKm ?? (road ? kmOf(road.distanceM) : coords ? estimateRoadKm(roadFactorBp, ...coords) : null);
    const total = lanePricePaise(rate.basis, rate.ratePaise, req.weightKg, distanceKm);
    if (total == null) return 'DISTANCE_REQUIRED';
    const rupees = (rate.ratePaise / 100).toLocaleString('en-IN');
    return {
      pricing: 'RATE_CARD', totalPaise: total, lines: [freightLine(total, `Rate card: ₹${rupees} ${BASIS_LABEL[rate.basis]}`)],
      fareRuleId: null, laneRateId: rate.id, distanceM: road ? road.distanceM : distanceKm == null ? null : distanceKm * 1000, durationMin: null,
      estimated: rate.basis === RateBasis.PER_KM && req.distanceKm == null && !road, atNight: false,
    };
  }

  private async fromFareRule(req: PriceRequest, speedKmph: number, roadFactorBp: number): Promise<Priced | 'DISTANCE_REQUIRED' | null> {
    if (!req.cityId || !SAME_CITY.includes(req.serviceType)) return null;
    const rule = await this.findFareRule(req.cityId, req.vehicle.code, req.serviceType, req.at);
    if (!rule) return null;
    const coords = this.coords(req);
    // The provider's road distance and time when there is one (RTE-1, task L17); otherwise, or when it fails, the
    // estimate from the straight line and the city speed (TRD 16.6).
    const road = req.distanceKm == null ? await this.road(req) : null;
    const distanceM = req.distanceKm != null ? req.distanceKm * 1000 : road ? road.distanceM : coords ? estimateRoadMetres(roadFactorBp, ...coords) : null;
    if (distanceM == null) return 'DISTANCE_REQUIRED';
    const durationMin = road ? minutesOf(road.durationS) : estimateMinutes(distanceM, speedKmph);
    const fare = quoteFare(rule, { distanceM, durationMin, helpers: req.helpers, at: req.at });
    return {
      pricing: 'FARE_ENGINE', totalPaise: fare.totalPaise, lines: fare.lines, fareRuleId: rule.id, laneRateId: null,
      distanceM, durationMin, estimated: !road, atNight: fare.atNight,
    };
  }

  /** The provider's road from pickup to drop for this vehicle, or null (no coordinates, no provider, a failure). */
  private async road(req: PriceRequest) {
    const coords = this.coords(req);
    if (!coords) return null;
    return this.maps.roadFor([{ lat: coords[0], lng: coords[1] }, { lat: coords[2], lng: coords[3] }], req.vehicle);
  }

  private coords(req: PriceRequest): [number, number, number, number] | null {
    const c = [req.pickup.lat, req.pickup.lng, req.drop.lat, req.drop.lng];
    return c.every((v) => typeof v === 'number') ? (c as [number, number, number, number]) : null;
  }

  /**
   * A distance sent with coordinates cannot be shorter than the straight line between them: roads are never shorter,
   * and a made-up short distance would undercharge the customer and underpay a per-km driver.
   */
  checkDistance(distanceKm: number | null | undefined, pickup: TripPlace, drop: TripPlace) {
    const c = [pickup.lat, pickup.lng, drop.lat, drop.lng];
    if (distanceKm == null || !c.every((v) => typeof v === 'number')) return;
    const straight = Math.floor(haversineKm(c[0]!, c[1]!, c[2]!, c[3]!));
    if (distanceKm < straight) {
      throw new DomainError('DISTANCE_TOO_SHORT', `distanceKm ${distanceKm} is shorter than the ${straight} km straight line between pickup and drop`);
    }
  }

  /** Vehicle types to try for a quote: the one asked for, or every offered type that can carry the weight, smallest first. */
  async candidateTypes(weightKg: number, serviceType: ServiceType, vehicleType?: string) {
    if (!vehicleType) {
      return this.prisma.vehicleType.findMany({
        where: { payloadKg: { gte: weightKg }, active: true, serviceTypes: { has: serviceType } },
        orderBy: [{ payloadKg: 'asc' }, { sortOrder: 'asc' }, { code: 'asc' }],
      });
    }
    const t = await this.prisma.vehicleType.findUnique({ where: { code: vehicleType } });
    if (!t) throw new DomainError('BAD_VEHICLE_TYPE', `Unknown vehicle type "${vehicleType}"`);
    if (!t.active || !t.serviceTypes.includes(serviceType)) throw new DomainError('VEHICLE_NOT_OFFERED', `A ${t.name} is not offered for this service type`);
    if (weightKg > t.payloadKg) throw new DomainError('OVER_CAPACITY', `${weightKg} kg is more than a ${t.name} can carry (${t.payloadKg} kg)`);
    return [t];
  }

  /**
   * Prices the smallest suitable vehicle type and stores the quote with its expiry (PRD FARE-2).
   * `base` is the request without a vehicle; each candidate type is tried in turn.
   */
  async quote(base: Omit<PriceRequest, 'vehicle'>, vehicleType: string | undefined, apiClientId: string | null) {
    const { fares } = await this.settings.get();
    if (base.at.getTime() < Date.now() - fares.pastPickupGraceMinutes * 60_000) throw new DomainError('PICKUP_IN_PAST', 'pickupAt is in the past; quotes are for trips still to come');
    checkHelpers(base.helpers, fares.maxHelpers);
    this.checkDistance(base.distanceKm, base.pickup, base.drop);
    const types = await this.candidateTypes(base.weightKg, base.serviceType, vehicleType);
    let needsDistance = false;
    for (const vehicle of types) {
      const outcome = await this.price({ ...base, vehicle });
      if (!outcome.ok) {
        if (outcome.code === 'DISTANCE_REQUIRED') needsDistance = true;
        continue;
      }
      if (outcome.priced.totalPaise > MAX_PAISE) throw new DomainError('PRICE_TOO_LARGE', 'Computed price is out of range');
      const quote = await this.save({ ...base, vehicle }, outcome.priced, apiClientId);
      return { quote, vehicle, priced: outcome.priced };
    }
    if (needsDistance) throw new DomainError('DISTANCE_REQUIRED', 'This price is worked out from the distance: send coordinates for both ends, or distanceKm');
    throw new DomainError('NO_RATE', 'No rate card price or fare for this weight and trip');
  }

  private async save(req: PriceRequest, priced: Priced, apiClientId: string | null) {
    const { fares } = await this.settings.get();
    return this.prisma.quote.create({
      data: {
        channel: req.channel, customerId: req.customerId, apiClientId, serviceType: req.serviceType, vehicleType: req.vehicle.code,
        cityId: req.cityId, pricing: priced.pricing, fareRuleId: priced.fareRuleId, laneRateId: priced.laneRateId,
        terms: quoteTerms({ ...req, vehicleType: req.vehicle.code }), lines: priced.lines as unknown as Prisma.InputJsonValue,
        totalPaise: priced.totalPaise, distanceM: priced.distanceM, durationMin: priced.durationMin, estimated: priced.estimated,
        atNight: priced.atNight, pickupAt: req.at, expiresAt: new Date(Date.now() + fares.quoteTtlMinutes * 60_000),
      },
    });
  }

  /**
   * The quote an order books on, if it may: the same customer and platform, unused, unexpired, for the same trip,
   * reporting within the tolerance of the quoted pickup time and on the same side of the night window. The order claims it with `claimQuote` in its own transaction.
   */
  async checkQuote(quoteId: string, who: { customerId: string; apiClientId: string | null; channel: OrderChannel }, terms: QuoteTerms, reportingAt: Date): Promise<Quote> {
    const quote = await this.prisma.quote.findUnique({ where: { id: quoteId } });
    // A quote books only through the channel that asked for it: each channel has its own pricing rule.
    if (!quote || quote.customerId !== who.customerId || (quote.apiClientId ?? null) !== who.apiClientId || quote.channel !== who.channel) throw notFound('Quote');
    if (quote.orderId) throw conflict('QUOTE_USED', 'That quote has already been booked; ask for a new one');
    if (quote.expiresAt <= new Date()) throw new DomainError('QUOTE_EXPIRED', 'That quote has expired; ask for a new one');
    const quoted = quote.terms as Record<string, unknown>;
    const differs = Object.entries(terms).filter(([k, v]) => canonicalJson(quoted[k] ?? null) !== canonicalJson(v ?? null)).map(([k]) => k);
    const { fares } = await this.settings.get();
    let timeDiffers = Math.abs(reportingAt.getTime() - quote.pickupAt.getTime()) > fares.quoteTimeToleranceMinutes * 60_000;
    if (!timeDiffers && quote.fareRuleId) {
      const rule = await this.prisma.fareRule.findUnique({ where: { id: quote.fareRuleId } });
      timeDiffers = !!rule && inWindow(localMinuteOfDay(reportingAt), rule.nightStartMin, rule.nightEndMin) !== quote.atNight;
    }
    if (timeDiffers) differs.push('reportingAt');
    if (differs.length) throw new DomainError('QUOTE_MISMATCH', `The order differs from its quote in: ${differs.join(', ')}. Ask for a new quote.`, 422, { fields: differs });
    return quote;
  }

  /** Marks the quote used by the order; exactly one order wins when two book on it at once. */
  async claimQuote(tx: Tx, quoteId: string, orderId: string) {
    const claimed = await tx.quote.updateMany({ where: { id: quoteId, orderId: null, expiresAt: { gt: new Date() } }, data: { orderId } });
    if (claimed.count !== 1) throw conflict('QUOTE_USED', 'That quote was booked by another order or has just expired; ask for a new one');
  }

  /** The hire price from the driver earning rule, when staff leave it empty (PRD FARE-4). */
  async hireFromEarningRule(order: { vehicleType: string; pricePaise: number; fareLines: Prisma.JsonValue | null; distanceKm: number | null; reportingAt: Date }) {
    const rule = await this.findEarningRule(order.vehicleType, order.reportingAt);
    if (!rule) throw new DomainError('HIRE_PRICE_REQUIRED', 'Enter the hire price: there is no driver earning rule for this vehicle type');
    // On the fare alone: carrier's risk and another booking's cancellation fee or credit are not the driver's (L22).
    const hirePricePaise = driverEarning(rule, fareOnlyPaise(order.pricePaise, order.fareLines), order.distanceKm);
    if (hirePricePaise == null) throw new DomainError('DISTANCE_REQUIRED', 'The earning rule pays per km and the order has no distance; enter the hire price');
    if (hirePricePaise < 1 || hirePricePaise > MAX_PAISE) throw new DomainError('HIRE_PRICE_REQUIRED', 'The earning rule gives no usable amount for this order; enter the hire price');
    return { hirePricePaise, earningRuleId: rule.id };
  }

  /** Waiting at trip end, charged to the customer from the order's fare rule (PRD FARE-2). Once per trip. */
  async chargeWaiting(tripId: string, minutes: number, user: AuthUser) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { order: { select: { fareRuleId: true } } } });
    if (!trip) throw notFound('Trip');
    if (!trip.order.fareRuleId) throw new DomainError('NOT_FARE_PRICED', 'This order was not priced from a fare rule; add waiting as a charge by hand');
    const rule = await this.prisma.fareRule.findUniqueOrThrow({ where: { id: trip.order.fareRuleId } });
    const line = waitingCharge(rule, minutes);
    if (!line) throw new DomainError('WITHIN_FREE_WAITING', `${minutes} minutes is within the ${rule.waitingFreeMin} free minutes, or the fare has no waiting rate`);
    return this.finance.addCharge(tripId, { side: 'CUSTOMER', effect: 'ADD', kind: 'WAITING', amountPaise: line.amountPaise, note: line.label }, user, { once: true });
  }

  // ---------- rules ----------

  /** Creates a fare rule; `db` is the approval's transaction when a second person approved it (task L45). */
  async createFareRule(dto: CreateFareRuleDto, userId: string, db: Db = this.prisma) {
    if (!SAME_CITY.includes(dto.serviceType)) throw new DomainError('SAME_CITY_ONLY', 'Fare rules price same-city service types; intercity orders use rate cards');
    const [city, type] = await Promise.all([
      db.city.findUnique({ where: { id: dto.cityId } }),
      db.vehicleType.findUnique({ where: { code: dto.vehicleType } }),
    ]);
    if (!city) throw notFound('City');
    if (!type) throw new DomainError('BAD_VEHICLE_TYPE', `Unknown vehicle type "${dto.vehicleType}"`);
    if (!type.serviceTypes.includes(dto.serviceType)) throw new DomainError('VEHICLE_NOT_OFFERED', `A ${type.name} is not offered for this service type`);
    const hasStart = dto.nightStartMin != null;
    if (hasStart !== (dto.nightEndMin != null)) throw new DomainError('BAD_NIGHT_WINDOW', 'Give both the start and the end of the night window, or neither', 400);
    if (hasStart && dto.nightStartMin === dto.nightEndMin) throw new DomainError('BAD_NIGHT_WINDOW', 'The night window cannot start and end at the same minute', 400);
    if ((dto.nightSurchargeBps ?? 0) > 0 && !hasStart) throw new DomainError('BAD_NIGHT_WINDOW', 'A night surcharge needs a night window', 400);
    const validFrom = new Date(dto.validFrom);
    const validTo = dto.validTo ? new Date(dto.validTo) : null;
    if (validTo && validTo <= validFrom) throw new DomainError('BAD_DATES', 'validTo must be after validFrom', 400);
    return db.fareRule.create({ data: { ...dto, validFrom, validTo, createdById: userId } });
  }

  /** An answer cut at the limit says so (X-List-Cut). */
  async listFareRules(q: FareRuleQuery) {
    const now = new Date();
    const rows = await this.prisma.fareRule.findMany({
      where: { cityId: q.cityId, vehicleType: q.vehicleType, serviceType: q.serviceType, ...(q.current ? currentAt(now) : {}) },
      include: { city: { select: { code: true, name: true } } },
      orderBy: [{ cityId: 'asc' }, { vehicleType: 'asc' }, { serviceType: 'asc' }, { validFrom: 'desc' }],
      take: RULE_LIST_LIMIT + 1,
    });
    return capList(rows, RULE_LIST_LIMIT);
  }

  async createEarningRule(dto: CreateEarningRuleDto, userId: string, db: Db = this.prisma) {
    const type = await db.vehicleType.findUnique({ where: { code: dto.vehicleType } });
    if (!type) throw new DomainError('BAD_VEHICLE_TYPE', `Unknown vehicle type "${dto.vehicleType}"`);
    const share = dto.kind === EarningKind.SHARE;
    if (share ? !dto.shareBps || dto.fixedPaise != null || dto.perKmPaise != null : dto.shareBps != null || !((dto.fixedPaise ?? 0) > 0 || (dto.perKmPaise ?? 0) > 0)) {
      throw new DomainError('BAD_EARNING_RULE', share ? 'A share rule takes shareBps only' : 'A fixed-plus-km rule takes fixedPaise and/or perKmPaise, not shareBps', 400);
    }
    const validFrom = new Date(dto.validFrom);
    const validTo = dto.validTo ? new Date(dto.validTo) : null;
    if (validTo && validTo <= validFrom) throw new DomainError('BAD_DATES', 'validTo must be after validFrom', 400);
    return db.earningRule.create({ data: { ...dto, validFrom, validTo, createdById: userId } });
  }

  async listEarningRules(q: EarningRuleQuery) {
    return capList(await this.prisma.earningRule.findMany({ where: { vehicleType: q.vehicleType }, orderBy: [{ vehicleType: 'asc' }, { validFrom: 'desc' }], take: RULE_LIST_LIMIT + 1 }), RULE_LIST_LIMIT);
  }

  /** The city's name for a change summary; an unknown city is refused when the change is checked. */
  async cityName(cityId: string): Promise<string> {
    return (await this.prisma.city.findUnique({ where: { id: cityId }, select: { name: true } }))?.name ?? 'an unknown city';
  }

  /** How a rule is named in a change summary. */
  async ruleLabel(kind: 'fareRule' | 'earningRule', id: string): Promise<string> {
    // The India day the rule starts on, as staff entered it.
    const from = (d: Date) => localDate(d);
    if (kind === 'fareRule') {
      const r = await this.prisma.fareRule.findUnique({ where: { id }, select: { vehicleType: true, serviceType: true, validFrom: true, city: { select: { name: true } } } });
      if (!r) throw notFound('Fare rule');
      return `${r.vehicleType} in ${r.city.name}, ${r.serviceType} (from ${from(r.validFrom)})`;
    }
    const r = await this.prisma.earningRule.findUnique({ where: { id }, select: { vehicleType: true, validFrom: true } });
    if (!r) throw notFound('Earning rule');
    return `${r.vehicleType} (from ${from(r.validFrom)})`;
  }

  /** Rules are never edited, only ended, so every quote and order can be explained by the rule it used. */
  async endRule(kind: 'fareRule' | 'earningRule', id: string, dto: EndRuleDto, db: Db = this.prisma) {
    const delegate = (kind === 'fareRule' ? db.fareRule : db.earningRule) as unknown as {
      findUnique(a: object): Promise<Pick<FareRule, 'validFrom' | 'validTo'> | null>;
      updateMany(a: object): Promise<{ count: number }>;
      findUniqueOrThrow(a: object): Promise<object>;
    };
    const rule = await delegate.findUnique({ where: { id } });
    if (!rule) throw notFound(kind === 'fareRule' ? 'Fare rule' : 'Earning rule');
    // Never back into time the rule has already priced; a rule that has not started yet is withdrawn (it ends as it starts).
    const now = new Date();
    let validTo = dto.validTo ? new Date(dto.validTo) : now;
    if (validTo < now) validTo = now;
    if (validTo < rule.validFrom) validTo = rule.validFrom;
    const done = await delegate.updateMany({ where: { id, OR: [{ validTo: null }, { validTo: { gt: now } }] }, data: { validTo } });
    if (done.count !== 1) throw conflict('RULE_ENDED', 'That rule has already ended');
    return delegate.findUniqueOrThrow({ where: { id } });
  }

  /** Places a console quote: same-city trips by their zones, intercity lanes by the city names sent. */
  async consoleQuote(dto: ConsoleQuoteDto) {
    const refusal = orderIntakeRefusal(await this.settings.get(), OrderChannel.CONSOLE, dto.serviceType);
    if (refusal) throw new DomainError(refusal.code, refusal.message, refusal.code === 'CHANNEL_CLOSED' ? 403 : 422);
    const customer = await this.prisma.party.findUnique({ where: { id: dto.customerId } });
    if (!customer || !customer.roles.includes('CUSTOMER')) throw new DomainError('BAD_CUSTOMER', 'Customer not found');
    if (customer.status !== 'ACTIVE') throw new DomainError('CUSTOMER_INACTIVE', `Customer is ${customer.status}`);
    const pickup = { pincode: dto.pickupPincode, lat: dto.pickupLat, lng: dto.pickupLng };
    const drop = { pincode: dto.dropPincode, lat: dto.dropLat, lng: dto.dropLng };
    let place: { cityId: string | null; pickupCity: string; dropCity: string };
    if (SAME_CITY.includes(dto.serviceType)) {
      const served = await this.cities.resolveTrip(pickup, drop);
      if (!served.ok) throw new DomainError(served.code, served.message);
      place = { cityId: served.city.id, pickupCity: served.city.name, dropCity: served.city.name };
    } else {
      if (!dto.pickupCity || !dto.dropCity) throw new DomainError('BAD_REQUEST', 'An intercity quote needs pickupCity and dropCity', 400);
      place = { cityId: null, pickupCity: dto.pickupCity.trim(), dropCity: dto.dropCity.trim() };
    }
    const { quote, vehicle, priced } = await this.quote(
      {
        channel: OrderChannel.CONSOLE, customerId: dto.customerId, serviceType: dto.serviceType, ...place, pickup, drop,
        weightKg: dto.weightKg, helpers: dto.helpers ?? 0, distanceKm: dto.distanceKm ?? null, at: dto.pickupAt ? new Date(dto.pickupAt) : new Date(),
      },
      dto.vehicleType,
      null,
    );
    return quoteView(quote, vehicle, priced);
  }
}

/** What a quote looks like to whoever asked for it. */
export function quoteView(quote: Quote, vehicle: Pick<VehicleType, 'code' | 'name'>, priced: Priced) {
  return {
    quoteId: quote.id, expiresAt: quote.expiresAt, vehicleType: vehicle.code, vehicleName: vehicle.name,
    pricePaise: quote.totalPaise, currency: 'INR' as const, pricing: priced.pricing, lines: priced.lines, estimated: priced.estimated,
    distanceKm: priced.distanceM == null ? null : Math.round(priced.distanceM / 100) / 10, durationMin: priced.durationMin,
    serviceType: quote.serviceType,
  };
}

// ---------- controllers ----------

@Controller()
export class FaresController {
  constructor(private readonly fares: FaresService) {}

  @Post('fares/quote')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  quote(@Body() dto: ConsoleQuoteDto) {
    return this.fares.consoleQuote(dto);
  }

  @Post('trips/:id/waiting')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  waiting(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WaitingDto, @CurrentUser() user: AuthUser) {
    return this.fares.chargeWaiting(id, dto.minutes, user);
  }
}
