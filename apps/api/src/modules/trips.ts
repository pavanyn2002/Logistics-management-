import { Body, Controller, Get, Inject, Injectable, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { Prisma, Role, Trip, TripStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsLatitude, IsLongitude, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { AnyUser, AuthUser, CurrentUser, Public, Roles, isStaff } from '../common/auth';
import { PageQuery, paging } from '../common/dto';
import { DomainError, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { ewayValidUntil, financialYear, haversineKm, seriesNumber } from '../domain/eway';
import { arrivalProblem } from '../domain/safeguards';
import { ScanStage, missingAt } from '../domain/parcels';
import { ACTIVE_TRIP_STATUSES, actorFor, canTransition, detentionSummary, ENDED_TRIP_STATUSES, nextStatuses } from '../domain/trip-state';
import { renderMessage } from '../messaging/templates';
import { lockRoute, shareLeavingHire } from './route-hire';
import { OtpService } from './auth';
import { Notifier } from './notify';
import { PushService } from './push';
import { VoiceService } from './voice';
import { recordOrderEvent } from './webhooks';
import { milestoneFor } from '../domain/service-area';
import { SettingsService } from './settings';

type Tx = Prisma.TransactionClient;

/** Compares two codes without leaking how much of a guess was right through timing. */
function sameCode(given: string, real: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(real);
  return a.length === b.length && timingSafeEqual(a, b);
}

class TransitionDto {
  @IsEnum(TripStatus) to: TripStatus;
  @IsOptional() @IsLatitude() lat?: number;
  @IsOptional() @IsLongitude() lng?: number;
  /** When the phone took the position (L21 arrival check). */
  @IsOptional() @IsDateString() positionAt?: string;
  /** The phone reports a mock (fake) location. */
  @IsOptional() @IsBoolean() mock?: boolean;
  /** The sender's pickup code, to mark the trip loaded (L21). */
  @IsOptional() @Matches(/^\d{4}$/, { message: 'code must be the 4-digit pickup code' }) code?: string;
  /** Staff marking a step a safeguard would refuse (no pickup code, arrival not checked); needs a note. */
  @IsOptional() @IsBoolean() override?: boolean;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

/** The arrival steps the check applies to, and the site each one is checked against. */
const ARRIVALS: Partial<Record<TripStatus, 'pickup' | 'drop'>> = { AT_PICKUP: 'pickup', AT_DROP: 'drop', RETURNED: 'pickup' };
class EwayDto {
  @Matches(/^[0-9]{12}$/, { message: 'number must be the 12-digit e-way bill number' }) number: string;
  @IsOptional() @IsDateString() generatedAt?: string;
  @IsOptional() @IsDateString() validUntil?: string;
}
class PodDto {
  @IsString() @MinLength(2) @MaxLength(120) receiverName: string;
  @IsOptional() @IsString() @Length(6, 6) otp?: string;
  @IsOptional() @IsString() @MaxLength(500) remarks?: string;
  @IsOptional() @IsString() @MaxLength(500) shortageNote?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsUUID('all', { each: true }) fileIds?: string[];
  /** The receiver's signature drawn on the phone and uploaded as an image (RTS-2). */
  @IsOptional() @IsUUID() signatureFileId?: string;
}
class VerifyPodDto {
  @IsBoolean() approve: boolean;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
class PointDto {
  @IsDateString() recordedAt: string;
  @IsLatitude() lat: number;
  @IsLongitude() lng: number;
  @IsOptional() @IsNumber() @Min(0) @Max(200) speedKmph?: number;
  /** The phone reports this point as a mock (fake) location: kept as evidence, never used as the position. */
  @IsOptional() @IsBoolean() mock?: boolean;
}
class LocationsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => PointDto) points: PointDto[];
}
class SosDto {
  @IsOptional() @IsLatitude() lat?: number;
  @IsOptional() @IsLongitude() lng?: number;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
class NoteDto {
  @IsString() @MinLength(2) @MaxLength(500) note: string;
}
class TripQuery extends PageQuery {
  @IsOptional() @IsEnum(TripStatus) status?: TripStatus;
  @IsOptional() @IsString() @MaxLength(60) q?: string;
  @IsOptional() @IsString() active?: string;
}

/** The vehicle number to show: our vehicle's, or the one the carrier reported for a carrier trip (may be unknown). */
export function vehicleLabel(trip: { vehicle: { regNo: string } | null; carrierBooking?: { courierVehicle: string | null } | null }): string {
  return trip.vehicle?.regNo ?? trip.carrierBooking?.courierVehicle ?? 'to be confirmed by the carrier';
}

@Injectable()
export class TripsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly otp: OtpService,
    private readonly notifier: Notifier,
    private readonly push: PushService,
    private readonly voice: VoiceService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private static when(d: Date): string {
    return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }

  /**
   * Tells the people outside the company what just happened. Runs after the change is saved;
   * a failed message never undoes or blocks the trip.
   */
  async notifyMilestone(tripId: string, milestone: 'ASSIGNED' | 'IN_TRANSIT' | 'POD_VERIFIED'): Promise<void> {
    try {
      // The sender needs the pickup code whatever the milestone setting says (L21).
      if (milestone === 'ASSIGNED') await this.sendPickupCode(tripId);
      if (!(await this.settings.get()).notifications.milestones) return;
      const trip = await this.prisma.trip.findUnique({
        where: { id: tripId },
        include: { order: { include: { customer: { select: { phone: true } } } }, vehicle: { select: { regNo: true } }, driver: { select: { phone: true } }, carrierBooking: { select: { courierName: true, courierVehicle: true } } },
      });
      if (!trip) return;
      const regNo = vehicleLabel(trip);
      const o = trip.order;
      const trackUrl = this.config.publicBaseUrl ? `${this.config.publicBaseUrl}/track/${trip.trackingToken}` : '';
      const related = { type: 'TRIP', id: trip.id };
      if (milestone === 'ASSIGNED' && trip.driverId) {
        const params = { tripNo: trip.tripNo, from: o.pickupCity, to: o.dropCity, vehicle: regNo, pickupName: o.pickupName, reportBy: TripsService.when(trip.plannedStartAt) };
        if (trip.driver?.phone) await this.notifier.send('TRIP_ASSIGNED', trip.driver.phone, params, related);
        this.push.later(await this.push.loginsOf(trip.driverId, [Role.DRIVER, Role.SUPPLIER]), 'TRIP_ASSIGNED', params, '/driver');
      }
      if (milestone === 'IN_TRANSIT') {
        const params = { consignment: trip.lrNumber ?? trip.tripNo, from: o.pickupCity, vehicle: regNo, expectedBy: TripsService.when(trip.plannedEndAt), trackUrl };
        for (const to of new Set([o.consigneePhone, o.customer.phone].filter((p): p is string => !!p))) await this.notifier.send('IN_TRANSIT', to, params, related);
        this.push.later(await this.push.loginsOf(o.customerId, [Role.CUSTOMER]), 'IN_TRANSIT', params, trackUrl || null);
      }
      if (milestone === 'POD_VERIFIED') {
        const params = { orderNo: o.orderNo, from: o.pickupCity, to: o.dropCity, consignment: trip.lrNumber ?? trip.tripNo };
        if (o.customer.phone) await this.notifier.send('DELIVERED', o.customer.phone, params, related);
        this.push.later(await this.push.loginsOf(o.customerId, [Role.CUSTOMER]), 'DELIVERED', params, null);
      }
    } catch {
      /* the notifier logs its own failures */
    }
  }

  /** One message to a route's driver for the whole route, instead of one per order's trip (PRD RTS-6). */
  async notifyRouteAssigned(routeId: string): Promise<void> {
    try {
      if (!(await this.settings.get()).notifications.milestones) return;
      const r = await this.prisma.route.findUnique({
        where: { id: routeId },
        include: { hub: { select: { name: true } }, vehicle: { select: { regNo: true } }, driver: { select: { phone: true } }, stops: { where: { kind: 'DROP' }, select: { id: true } } },
      });
      if (!r?.driverId) return;
      const params = { routeNo: r.routeNo, hub: r.hub.name, stops: String(r.stops.length), vehicle: r.vehicle?.regNo ?? '', reportBy: TripsService.when(r.startsAt) };
      const related = { type: 'ROUTE', id: r.id };
      if (r.driver?.phone) await this.notifier.send('ROUTE_ASSIGNED', r.driver.phone, params, related);
      this.push.later(await this.push.loginsOf(r.driverId, [Role.DRIVER, Role.SUPPLIER]), 'ROUTE_ASSIGNED', params, '/driver');
    } catch {
      /* the notifier logs its own failures */
    }
  }

  /**
   * Sends the sender (the customer's number) the trip's pickup code, by SMS and to their booking app (PRD TRP-11).
   * False when the trip has no code or the customer no number.
   */
  async sendPickupCode(tripId: string): Promise<{ sent: boolean; to: string | null }> {
    const trip = await this.prisma.trip.findUnique({
      where: { id: tripId },
      include: { pickupCode: true, order: { select: { customerId: true, customer: { select: { phone: true } } } }, vehicle: { select: { regNo: true } }, carrierBooking: { select: { courierVehicle: true } } },
    });
    if (!trip?.pickupCode) return { sent: false, to: null };
    const params = { tripNo: trip.tripNo, code: trip.pickupCode.code, vehicle: vehicleLabel(trip) };
    const phone = trip.order.customer.phone;
    const sent = phone ? await this.notifier.send('PICKUP_CODE', phone, params, { type: 'TRIP', id: trip.id }) : false;
    this.push.later(await this.push.loginsOf(trip.order.customerId, [Role.CUSTOMER]), 'PICKUP_CODE', params, null);
    return { sent, to: phone ? `******${phone.slice(-4)}` : null };
  }

  /** Staff send the pickup code again (the sender lost the message). */
  async resendPickupCode(id: string, user: AuthUser) {
    const trip = await this.load(id, user);
    if (trip.status !== 'ASSIGNED' && trip.status !== 'AT_PICKUP') throw new DomainError('PICKUP_DONE', 'The goods are already loaded', 409);
    if (!(await this.prisma.pickupCode.count({ where: { tripId: id } }))) throw new DomainError('NO_PICKUP_CODE', 'This trip has no pickup code', 409);
    return this.sendPickupCode(id);
  }

  /** Drivers see their own trips, suppliers their fleet's trips, staff everything. */
  scope(user: AuthUser): Prisma.TripWhereInput {
    if (isStaff(user)) return {};
    if (!user.partyId) return { id: '-' };
    return user.role === Role.DRIVER ? { driverId: user.partyId } : { OR: [{ supplierId: user.partyId }, { driverId: user.partyId }] };
  }

  async load(id: string, user: AuthUser): Promise<Trip> {
    const trip = await this.prisma.trip.findFirst({ where: { id, ...this.scope(user) } });
    if (!trip) throw notFound('Trip');
    return trip;
  }

  async list(q: TripQuery, user: AuthUser) {
    const where: Prisma.TripWhereInput = {
      ...this.scope(user),
      ...(q.status ? { status: q.status } : {}),
      ...(q.active === 'true' ? { status: { in: ACTIVE_TRIP_STATUSES } } : {}),
      ...(q.q ? { AND: [{ OR: [{ tripNo: { contains: q.q, mode: 'insensitive' } }, { lrNumber: { contains: q.q, mode: 'insensitive' } }, { vehicle: { regNo: { contains: q.q.toUpperCase().replace(/[^A-Z0-9]/g, '') } } }] }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.trip.findMany({
        where,
        include: {
          order: { select: { orderNo: true, pickupCity: true, dropCity: true, material: true, weightKg: true, customer: { select: { name: true } } } },
          vehicle: { select: { regNo: true } },
          driver: { select: { name: true, phone: true } },
          supplier: { select: { name: true } },
          carrierBooking: { select: { courierName: true, courierVehicle: true, carrierAccount: { select: { name: true } } } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...paging(q),
      }),
      this.prisma.trip.count({ where }),
    ]);
    // People outside the company never see what the customer pays; drivers who are not the supplier never see the hire price.
    return { items: items.map((t) => this.redactMoney(t, user)), total };
  }

  private redactMoney<T extends { customerPricePaise: number; hirePricePaise: number; supplierId: string; trackingToken?: string }>(trip: T, user: AuthUser) {
    if (isStaff(user)) return trip;
    const { customerPricePaise, trackingToken, ...rest } = trip;
    void customerPricePaise;
    void trackingToken;
    if (trip.supplierId !== user.partyId) {
      const { hirePricePaise, ...noHire } = rest as typeof rest & { hirePricePaise: number };
      void hirePricePaise;
      return noHire;
    }
    return rest;
  }

  async get(id: string, user: AuthUser) {
    const trip = await this.prisma.trip.findFirst({
      where: { id, ...this.scope(user) },
      include: {
        order: { include: { customer: { select: { id: true, name: true, gstin: true } } } },
        vehicle: { select: { id: true, regNo: true, vehicleType: true } },
        driver: { select: { id: true, name: true, phone: true } },
        supplier: { select: { id: true, name: true, phone: true } },
        carrierBooking: { select: { id: true, status: true, externalRef: true, courierName: true, courierVehicle: true, trackingUrl: true, podUrl: true, carrierAccount: { select: { code: true, name: true } } } },
        events: { orderBy: { createdAt: 'asc' } },
        pod: true,
      },
    });
    if (!trip) throw notFound('Trip');
    const actor = actorFor(user.role);
    const seesSupplierMoney = isStaff(user) || trip.supplierId === user.partyId;
    const [advances, charges, settlement, invoice] = seesSupplierMoney
      ? await Promise.all([
          this.prisma.advance.findMany({ where: { tripId: id }, orderBy: { paidAt: 'asc' } }),
          this.prisma.tripCharge.findMany({ where: { tripId: id, ...(isStaff(user) ? {} : { side: 'SUPPLIER' }) }, orderBy: { createdAt: 'asc' } }),
          this.prisma.settlement.findUnique({ where: { tripId: id } }),
          isStaff(user) ? this.prisma.invoice.findUnique({ where: { tripId: id } }) : null,
        ])
      : [[], [], null, null];
    const base = this.redactMoney(trip, user) as Record<string, unknown>;
    if (!isStaff(user)) {
      // Customer commercial terms stay inside the company.
      const order = { ...(trip.order as Record<string, unknown>) };
      for (const field of ['pricePaise', 'declaredValueRupees', 'fareLines', 'pricing', 'fareRuleId', 'quoteId']) delete order[field];
      base.order = order;
    }
    const detention = detentionSummary(trip.events, (await this.settings.get()).detention, new Date());
    // Whether loading needs the sender's code, never the code itself (L21).
    const code = await this.prisma.pickupCode.findUnique({ where: { tripId: id }, select: { fails: true } });
    const pickupCode = code ? { required: true, attemptsLeft: Math.max(0, (await this.settings.get()).safeguards.codeAttempts - code.fails) } : { required: false, attemptsLeft: 0 };
    return { ...base, advances, charges, settlement, invoice, detention, pickupCode, allowedTransitions: actor ? nextStatuses(trip.status, actor) : [] };
  }

  async transition(id: string, dto: TransitionDto, user: AuthUser) {
    const actor = actorFor(user.role);
    if (!actor) throw forbidden('Your role cannot change trip status');
    const trip = await this.load(id, user);
    if (!canTransition(trip.status, dto.to, actor)) {
      throw new DomainError('BAD_TRANSITION', `A trip that is ${trip.status} cannot move to ${dto.to}`, 409, { allowed: nextStatuses(trip.status, actor) });
    }
    if (dto.to === 'CANCELLED' && !dto.note) throw new DomainError('REASON_REQUIRED', 'Give a reason for cancelling', 400);
    if (dto.to === 'CANCELLED' && (await this.prisma.carrierBooking.count({ where: { tripId: id, status: 'BOOKED' } }))) {
      throw new DomainError('USE_CARRIER_CANCEL', 'This trip is booked with a carrier: cancel the carrier booking, so the carrier is told', 409);
    }
    if (dto.to === 'LOADED' && trip.ewayRequired) {
      if (!trip.ewayBillNo) throw new DomainError('EWAY_REQUIRED', 'An e-way bill is required before this load can leave. Enter the e-way bill number first.');
      if (trip.ewayValidUntil && trip.ewayValidUntil < new Date()) throw new DomainError('EWAY_EXPIRED', 'The e-way bill has expired');
    }
    const safeguards = (await this.settings.get()).safeguards;
    const overrides: Array<{ type: string; note: string }> = [];
    if (dto.mock) await this.flagMock(trip, user.id, dto);
    let shortAtLoad: string[] = [];
    if (dto.to === 'LOADED') {
      // Every labelled parcel scanned onto the vehicle, or what is missing said (RTS-3). A return is not reloaded.
      shortAtLoad = trip.returnToSender ? [] : missingAt(await this.prisma.parcel.findMany({ where: { orderId: trip.orderId } }), 'LOAD').map((x) => x.code);
      if (shortAtLoad.length && !dto.note?.trim()) {
        throw new DomainError('PARCELS_MISSING', `Scan every parcel onto the vehicle, or say what is missing: ${shortAtLoad.join(', ')} not scanned`, 422, { missing: shortAtLoad });
      }
      const codeOverride = await this.checkPickupCode(trip, dto, actor, safeguards.codeAttempts, user.id);
      if (codeOverride) overrides.push(codeOverride);
    }
    const arrivalSite = ARRIVALS[dto.to];
    if (arrivalSite && safeguards.arrivalCheck && trip.driverId) {
      const arrivalOverride = await this.checkArrival(trip, dto, actor, arrivalSite, safeguards, user.id);
      if (arrivalOverride) overrides.push(arrivalOverride);
    }
    // If the driver says they have arrived, compare where they are with where the site is.
    let geofence: { distanceFromSiteKm: number; outside: boolean } | null = null;
    if ((dto.to === 'AT_PICKUP' || dto.to === 'AT_DROP') && dto.lat !== undefined && dto.lng !== undefined) {
      const [order, settings] = await Promise.all([this.prisma.order.findUniqueOrThrow({ where: { id: trip.orderId } }), this.settings.get()]);
      const [siteLat, siteLng] = dto.to === 'AT_PICKUP' ? [order.pickupLat, order.pickupLng] : [order.dropLat, order.dropLng];
      if (siteLat != null && siteLng != null) {
        const km = haversineKm(dto.lat, dto.lng, siteLat, siteLng);
        geofence = { distanceFromSiteKm: Math.round(km * 10) / 10, outside: km * 1000 > settings.tracking.geofenceRadiusM };
      }
    }
    const result = await this.prisma.$transaction(async (tx) => {
      await this.step(tx, trip, dto.to, user.id, { lat: dto.lat, lng: dto.lng, note: dto.note });
      if (shortAtLoad.length) await this.flagShortParcels(tx, trip, 'LOAD', shortAtLoad, dto.note!.trim(), user.id);
      for (const o of overrides) {
        await tx.tripEvent.create({ data: { tripId: id, type: o.type, note: o.note, actorId: user.id, data: { to: dto.to, lat: dto.lat ?? null, lng: dto.lng ?? null } } });
      }
      if (geofence?.outside) {
        // Recorded and flagged for a person to look at, not blocked: phone GPS is often wrong near large sites.
        await tx.tripEvent.create({ data: { tripId: id, type: 'GEOFENCE', lat: dto.lat, lng: dto.lng, data: geofence, actorId: user.id, note: `Marked ${dto.to} ${geofence.distanceFromSiteKm} km from the site` } });
        await tx.alert.createMany({
          data: [{ type: 'GEOFENCE_MISMATCH', severity: 'MEDIUM', subjectType: 'TRIP', subjectId: id, message: `${trip.tripNo} was marked ${dto.to} ${geofence.distanceFromSiteKm} km away from the site`, dedupeKey: `geofence:${id}:${dto.to}` }],
          skipDuplicates: true,
        });
      }
      return tx.trip.findUnique({ where: { id } });
    });
    if (dto.to === 'IN_TRANSIT') await this.notifyMilestone(id, 'IN_TRANSIT');
    return result;
  }

  /**
   * The sender's code at loading (PRD TRP-11). A driver must give it; wrong codes count, and at the limit only staff
   * can mark the load. Staff give the code or override with a reason. Returns the override to record, if any.
   */
  private async checkPickupCode(trip: Trip, dto: TransitionDto, actor: string, attempts: number, actorId: string) {
    const code = await this.prisma.pickupCode.findUnique({ where: { tripId: trip.id } });
    if (!code) return null;
    const right = !!dto.code && sameCode(dto.code, code.code);
    if (actor === 'OPS') {
      if (right) return null;
      if (!dto.override || !dto.note) throw new DomainError('OVERRIDE_REQUIRED', "Enter the sender's pickup code, or override with a reason", 422, { safeguard: 'PICKUP_CODE' });
      return { type: 'PICKUP_CODE_OVERRIDE', note: `Loaded without the pickup code: ${dto.note}` };
    }
    const locked = () => new DomainError('PICKUP_CODE_LOCKED', 'Too many wrong pickup codes. Call the office to mark the loading.', 409);
    if (code.fails >= attempts) throw locked();
    if (!dto.code) throw new DomainError('PICKUP_CODE_REQUIRED', "Ask the sender for the pickup code and enter it", 422);
    // Every try takes one of the attempts in the database before the code is compared, so a burst of guesses sent at
    // once gets no more comparisons than the limit.
    const counted = await this.prisma.pickupCode.updateMany({ where: { tripId: trip.id, fails: { lt: attempts } }, data: { fails: { increment: 1 } } });
    if (counted.count !== 1) throw locked();
    if (right) return null;
    const fails = (await this.prisma.pickupCode.findUniqueOrThrow({ where: { tripId: trip.id } })).fails;
    await this.prisma.tripEvent.create({ data: { tripId: trip.id, type: 'PICKUP_CODE_WRONG', actorId, note: `Wrong pickup code (${fails} of ${attempts})` } });
    if (fails >= attempts) {
      await this.prisma.alert.createMany({
        data: [{ type: 'PICKUP_CODE_LOCKED', severity: 'HIGH', subjectType: 'TRIP', subjectId: trip.id, message: `${trip.tripNo}: ${attempts} wrong pickup codes; loading needs a staff override`, dedupeKey: `pickup-code:${trip.id}` }],
        skipDuplicates: true,
      });
    }
    throw new DomainError('BAD_PICKUP_CODE', 'That pickup code is wrong', 422, { attemptsLeft: Math.max(0, attempts - fails) });
  }

  /**
   * The arrival check (PRD TRP-12): a driver's arrival needs a fresh, real position near the site; a refusal is kept
   * on the trip. Staff marking an arrival override the check and give a reason. Returns the override to record.
   */
  private async checkArrival(trip: Trip, dto: TransitionDto, actor: string, site: 'pickup' | 'drop', rules: { arrivalRadiusM: number; positionMaxAgeSec: number }, actorId: string) {
    if (actor === 'OPS') {
      if (!dto.override || !dto.note) throw new DomainError('OVERRIDE_REQUIRED', 'Staff marking an arrival override the location check: give a reason', 422, { safeguard: 'ARRIVAL' });
      return { type: 'ARRIVAL_OVERRIDE', note: `Marked ${dto.to} by staff: ${dto.note}` };
    }
    const order = await this.prisma.order.findUniqueOrThrow({ where: { id: trip.orderId }, select: { pickupLat: true, pickupLng: true, dropLat: true, dropLng: true } });
    const at = site === 'pickup' ? { lat: order.pickupLat, lng: order.pickupLng } : { lat: order.dropLat, lng: order.dropLng };
    const problem = arrivalProblem({ lat: dto.lat, lng: dto.lng, positionAt: dto.positionAt ? new Date(dto.positionAt) : undefined, mock: dto.mock }, at, rules, new Date());
    if (!problem) return null;
    await this.prisma.tripEvent.create({
      data: { tripId: trip.id, type: 'ARRIVAL_REFUSED', lat: dto.lat, lng: dto.lng, actorId, note: `${dto.to} refused: ${problem.code}`, data: { to: dto.to, code: problem.code, distanceM: problem.distanceM ?? null, positionAt: dto.positionAt ?? null } },
    });
    throw new DomainError(problem.code, problem.message, 422, { distanceM: problem.distanceM ?? null, allowedM: rules.arrivalRadiusM });
  }

  /** A position the phone itself calls fake is flagged for staff and never trusted (PRD TRP-12). */
  async flagMock(trip: Pick<Trip, 'id' | 'tripNo'>, actorId: string, at: { lat?: number; lng?: number }) {
    await this.prisma.tripEvent.create({ data: { tripId: trip.id, type: 'MOCK_LOCATION', lat: at.lat, lng: at.lng, actorId, note: 'The phone reported a mock location' } });
    await this.prisma.alert.createMany({
      data: [{ type: 'MOCK_LOCATION', severity: 'HIGH', subjectType: 'TRIP', subjectId: trip.id, message: `${trip.tripNo}: the driver's phone reported a fake (mock) location`, dedupeKey: `mock:${trip.id}:${new Date().toISOString().slice(0, 10)}` }],
      skipDuplicates: true,
    });
  }

  /** Driver emergency. Always recorded and shown to the control tower, whatever else is going on. */
  async sos(id: string, dto: SosDto, user: AuthUser) {
    const trip = await this.load(id, user);
    if (!ACTIVE_TRIP_STATUSES.includes(trip.status)) throw new DomainError('TRIP_NOT_ACTIVE', 'SOS is available during an active trip', 409);
    const full = await this.prisma.trip.findUniqueOrThrow({ where: { id }, include: { vehicle: { select: { regNo: true } }, driver: { select: { name: true, phone: true } }, carrierBooking: { select: { courierName: true, courierVehicle: true } } } });
    const where = dto.lat !== undefined && dto.lng !== undefined ? ` Location: https://www.google.com/maps?q=${dto.lat},${dto.lng}` : full.lastLat != null ? ` Last known: https://www.google.com/maps?q=${full.lastLat},${full.lastLng}` : '';
    const sosParams = { who: full.driver?.name ?? full.carrierBooking?.courierName ?? 'the carrier', phone: full.driver?.phone ?? 'no phone', vehicle: vehicleLabel(full), tripNo: trip.tripNo, note: dto.note ?? '', where };
    const message = renderMessage('SOS', sosParams);
    await this.prisma.tripEvent.create({ data: { tripId: id, type: 'SOS', lat: dto.lat, lng: dto.lng, note: dto.note ?? null, actorId: user.id } });
    // One open alert per two minutes per trip, so a panicked driver tapping repeatedly does not flood the queue.
    await this.prisma.alert.createMany({
      data: [{ type: 'SOS', severity: 'CRITICAL', subjectType: 'TRIP', subjectId: id, message, dedupeKey: `sos:${id}:${Math.floor(Date.now() / 120_000)}` }],
      skipDuplicates: true,
    });
    const phone = (await this.settings.get()).company.controlRoomPhone;
    const sent = phone ? await this.notifier.send('SOS', phone, sosParams, { type: 'TRIP', id }) : false;
    return { ok: true, controlRoomNotified: sent };
  }

  /**
   * Moves a trip one step along with what goes with it: the consignment note at loading, the tracking link closing on
   * cancel, and the order's status. Used by staff and drivers (`transition`) and by carrier updates.
   */
  async step(tx: Tx, trip: Pick<Trip, 'id' | 'status' | 'orderId'>, to: TripStatus, actorId: string | null, ev: { lat?: number; lng?: number; note?: string | null } = {}) {
    const data: Prisma.TripUncheckedUpdateManyInput = {};
    // Every step of a route's trip takes the route's lock first, before the trip moves: a cancel changes the route's
    // stops and hire, and a driver reaching a stop must not land in the middle of a re-plan or reorder that read the
    // stops as not reached (bug 251). A planner adding orders or another step on the route waits rather than deadlocks.
    const onRoute = await tx.trip.findUniqueOrThrow({ where: { id: trip.id }, select: { routeId: true, hirePricePaise: true } });
    if (onRoute.routeId) await lockRoute(tx, onRoute.routeId);
    // Only a goods transport agency issues a consignment note; an order taxed as a delivery service or as exempt
    // vehicle hire must not get one, or the operator would be a GTA for it in law (PRD TAX-1, Compliance §0.3).
    const issuesLr = to === 'LOADED' && (await tx.order.findUniqueOrThrow({ where: { id: trip.orderId }, select: { taxMode: true } })).taxMode === 'GTA';
    if (issuesLr) {
      const fy = financialYear(new Date());
      data.lrNumber = seriesNumber('LR', fy, await this.prisma.nextCounter(tx, `LR/${fy}`));
      data.lrIssuedAt = new Date();
    }
    if (to === 'CANCELLED') data.trackingExpiresAt = new Date();
    // The receiver's link still shows the new slot for a day after a missed delivery is booked again (L36).
    if (to === 'REBOOKED') data.trackingExpiresAt = new Date(Date.now() + 24 * 3_600_000);
    await this.move(tx, trip, to, actorId, ev, data);
    if (to === 'LOADED') await tx.order.update({ where: { id: trip.orderId }, data: { status: 'IN_PROGRESS' } });
    if (to === 'CANCELLED') await this.reopenOrder(tx, trip, onRoute, actorId);
    if (to === 'REBOOKED') await this.rebookOrder(tx, trip, onRoute, actorId);
  }

  /**
   * A missed delivery booked in another slot (PRD RTS-9): the order is open for a new route, one attempt more. The goods
   * go back to the hub with the van, so the parcels are scanned again at the next loading. The route keeps the stop as
   * failed; a fixed route hire is shared over its other trips, so the supplier is still paid the route's price.
   */
  private async rebookOrder(tx: Tx, trip: Pick<Trip, 'id' | 'orderId'>, { routeId, hirePricePaise }: Pick<Trip, 'routeId' | 'hirePricePaise'>, actorId: string | null) {
    const order = await tx.order.update({ where: { id: trip.orderId }, data: { status: 'OPEN', routeId: null, attempts: { increment: 1 } }, select: { orderNo: true } });
    await tx.parcel.updateMany({ where: { orderId: trip.orderId }, data: { loadedAt: null, loadedById: null, droppedAt: null, droppedById: null } });
    if (!routeId) return;
    const route = await tx.route.findUniqueOrThrow({ where: { id: routeId }, select: { hirePricePaise: true } });
    if (route.hirePricePaise == null) return;
    // With no other trip to carry it, the hire stays on this one, settled as the attempt (task L42).
    if (!(await tx.trip.count({ where: { routeId, status: { notIn: ENDED_TRIP_STATUSES }, settlement: { is: null } } }))) return;
    await shareLeavingHire(tx, routeId, hirePricePaise, actorId, `${order.orderNo}'s delivery was booked again`);
    // Its share now sits with the route's other trips; this attempt is never settled on its own.
    await tx.trip.updateMany({ where: { id: trip.id, settlement: { is: null } }, data: { hirePricePaise: 0, earningRuleId: null } });
  }

  /** A cancelled trip's order is open again, and off the route it was a stop of (PRD RTS-6: then it can go elsewhere). */
  private async reopenOrder(tx: Tx, trip: Pick<Trip, 'id' | 'orderId'>, { routeId, hirePricePaise }: Pick<Trip, 'routeId' | 'hirePricePaise'>, actorId: string | null) {
    await tx.order.update({ where: { id: trip.orderId }, data: { status: 'OPEN', ...(routeId ? { routeId: null } : {}) } });
    // The next trip scans the parcels again from the start (review of L31).
    await tx.parcel.updateMany({ where: { orderId: trip.orderId }, data: { loadedAt: null, loadedById: null, droppedAt: null, droppedById: null } });
    if (!routeId) return;
    await tx.routeStop.deleteMany({ where: { routeId, orderId: trip.orderId } });
    // A route whose last order left has nothing more to do (bug 235).
    if ((await tx.routeStop.count({ where: { routeId } })) === 0) {
      await tx.route.updateMany({ where: { id: routeId, status: 'ASSIGNED' }, data: { status: 'CANCELLED', cancelNote: 'Every order was taken off the route' } });
      return;
    }
    const { orderNo } = await tx.order.findUniqueOrThrow({ where: { id: trip.orderId }, select: { orderNo: true } });
    await shareLeavingHire(tx, routeId, hirePricePaise, actorId, `${orderNo} left the route`);
  }

  /** Single place where a trip changes status. Fails if someone else moved it first. */
  /** Records parcels not scanned at loading or the drop and raises an alert for staff to follow up (RTS-3). */
  private async flagShortParcels(tx: Tx, trip: Pick<Trip, 'id' | 'tripNo'>, stage: ScanStage, codes: string[], note: string, actorId: string) {
    await tx.tripEvent.create({ data: { tripId: trip.id, type: 'PARCELS_MISSING', actorId, note, data: { stage, codes } } });
    await tx.alert.createMany({
      data: [{ type: 'PARCELS_MISSING', severity: 'MEDIUM', subjectType: 'TRIP', subjectId: trip.id, message: `${trip.tripNo}: ${codes.length} parcel(s) not scanned ${stage === 'LOAD' ? 'at loading' : 'at the drop'} (${note})`, dedupeKey: `parcels:${trip.id}:${stage}` }],
      skipDuplicates: true,
    });
  }

  async move(tx: Tx, trip: Pick<Trip, 'id' | 'status'>, to: TripStatus, actorId: string | null, ev: { lat?: number; lng?: number; note?: string | null } = {}, extra: Prisma.TripUncheckedUpdateManyInput = {}) {
    const changed = await tx.trip.updateMany({ where: { id: trip.id, status: trip.status }, data: { ...extra, status: to } });
    if (changed.count !== 1) throw new DomainError('STALE_TRIP', 'This trip was changed by someone else. Refresh and try again.', 409);
    await tx.tripEvent.create({ data: { tripId: trip.id, type: 'STATE_CHANGE', fromStatus: trip.status, toStatus: to, lat: ev.lat, lng: ev.lng, note: ev.note ?? null, actorId } });
    await this.recordTripEvent(tx, trip.id, 'trip.status_changed', trip.status);
  }

  /**
   * The platform's webhook for a trip of its order (PRD CHN-4, STF-2), written with the change: the trip, its milestone
   * and, on a route, the route and the order's drop stop. Never the driver, vehicle or hire.
   */
  async recordTripEvent(tx: Tx, tripId: string, type: 'trip.assigned' | 'trip.status_changed', previous?: TripStatus) {
    const t = await tx.trip.findUniqueOrThrow({
      where: { id: tripId },
      select: {
        orderId: true, tripNo: true, status: true, returnToSender: true, failReason: true, trackingToken: true, trackingExpiresAt: true, routeId: true,
        order: { select: { apiClientId: true } }, route: { select: { routeNo: true, date: true, startsAt: true, endsAt: true } },
      },
    });
    if (!t.order.apiClientId) return;
    // When the trip reached this status: the time its status history (the events list) gives the same step, so a
    // client that polls and takes webhooks can match the two (task L47).
    const changed = await tx.tripEvent.findFirst({ where: { tripId, type: 'STATE_CHANGE', toStatus: t.status }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    const stop = t.routeId ? await tx.routeStop.findFirst({ where: { routeId: t.routeId, orderId: t.orderId, kind: 'DROP' }, select: { id: true, seq: true, plannedAt: true } }) : null;
    // The arrival sent here is what the platform now knows: later re-plans are measured from it (task L40).
    if (stop?.plannedAt) await tx.routeStop.update({ where: { id: stop.id }, data: { toldPlannedAt: stop.plannedAt } });
    // As `toPlatformOrder` shows it: no link once tracking has ended (review of L33).
    const live = t.status !== 'CANCELLED' && (!t.trackingExpiresAt || t.trackingExpiresAt > new Date()) && this.config.publicBaseUrl;
    await recordOrderEvent(tx, t.orderId, type, {
      trip: {
        tripNo: t.tripNo, status: t.status, ...(previous ? { previousStatus: previous } : {}), changedAt: changed?.createdAt ?? null, milestone: milestoneFor(t.status, t.returnToSender),
        returnToSender: t.returnToSender, failReason: t.failReason, trackingUrl: live ? `${this.config.publicBaseUrl}/track/${t.trackingToken}` : null,
      },
      route: t.route ? { routeNo: t.route.routeNo, date: t.route.date, startsAt: t.route.startsAt, endsAt: t.route.endsAt, stopSeq: stop?.seq ?? null, plannedArrivalAt: stop?.plannedAt ?? null } : null,
    });
  }

  async setEway(id: string, dto: EwayDto, user: AuthUser) {
    const trip = await this.load(id, user);
    if (!['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT'].includes(trip.status)) throw new DomainError('TRIP_NOT_ACTIVE', 'E-way bill can only be set before delivery', 409);
    const [order, settings] = await Promise.all([this.prisma.order.findUniqueOrThrow({ where: { id: trip.orderId } }), this.settings.get()]);
    const generatedAt = dto.generatedAt ? new Date(dto.generatedAt) : new Date();
    if (generatedAt.getTime() > Date.now() + 5 * 60_000) throw new DomainError('BAD_DATES', 'Generation time is in the future', 400);
    let validUntil: Date;
    if (dto.validUntil) validUntil = new Date(dto.validUntil);
    else if (order.distanceKm) validUntil = ewayValidUntil(generatedAt, order.distanceKm, order.isOdc, settings.eway);
    else throw new DomainError('VALIDITY_REQUIRED', 'Order has no distance; enter the e-way bill validity date');
    if (validUntil <= generatedAt) throw new DomainError('BAD_DATES', 'Validity must be after generation time', 400);
    return this.prisma.$transaction(async (tx) => {
      await tx.tripEvent.create({ data: { tripId: id, type: 'EWAY_BILL', note: `E-way bill ${dto.number}, valid until ${TripsService.when(validUntil)}`, actorId: user.id } });
      return tx.trip.update({ where: { id }, data: { ewayBillNo: dto.number, ewayValidUntil: validUntil } });
    });
  }

  async addNote(id: string, dto: NoteDto, user: AuthUser) {
    await this.load(id, user);
    return this.prisma.tripEvent.create({ data: { tripId: id, type: 'NOTE', note: dto.note, actorId: user.id } });
  }

  // ---- proof of delivery ----

  /** `reveal` is for demo mode's simulated driver only (see `OtpService.issue`); the HTTP route never sets it. */
  async requestPodOtp(id: string, user: AuthUser, opts: { reveal?: boolean } = {}) {
    const trip = await this.load(id, user);
    if (trip.status !== 'AT_DROP' && trip.status !== 'UNLOADED' && trip.status !== 'RETURNED') throw new DomainError('NOT_AT_DROP', 'The vehicle must be at the drop point first', 409);
    const to = await this.podPhone(trip);
    if (!to) throw new DomainError('NO_CONSIGNEE_PHONE', 'No mobile number for the receiver on the order; upload a photo of the signed POD instead');
    const devCode = await this.otp.issue(to, 'POD', id, 'DELIVERY_CODE', { tripNo: trip.tripNo }, undefined, { reveal: opts.reveal });
    return { sent: true, to: `******${to.slice(-4)}`, ...(devCode ? { devCode } : {}) };
  }

  /**
   * Who confirms the handover with a code: the consignee, or the sender when the goods came back (L21). A reverse pickup
   * is handed over at the hub, so its code goes to the hub's contact (review of L36).
   */
  private async podPhone(trip: Trip): Promise<string | null> {
    const order = await this.prisma.order.findUniqueOrThrow({
      where: { id: trip.orderId }, select: { consigneePhone: true, toHub: true, hub: { select: { contactPhone: true } }, customer: { select: { phone: true } } },
    });
    if (trip.returnToSender) return order.customer.phone;
    return order.toHub ? (order.hub?.contactPhone ?? order.customer.phone) : order.consigneePhone;
  }

  async submitPod(id: string, dto: PodDto, user: AuthUser) {
    const trip = await this.load(id, user);
    if (trip.status === 'POD_SUBMITTED') {
      // The same proof sent again because its answer was lost (the signal went mid-request): it already stands, so
      // the driver gets the trip back instead of a refusal that leaves the form open with nothing to do.
      const standing = await this.prisma.pod.findUnique({ where: { tripId: id }, select: { submittedById: true, receiverName: true } });
      if (standing?.submittedById === user.id && standing.receiverName === dto.receiverName) return this.prisma.trip.findUnique({ where: { id }, include: { pod: true } });
    }
    if (trip.status !== 'UNLOADED' && trip.status !== 'RETURNED') throw new DomainError('NOT_UNLOADED', 'Mark the vehicle unloaded before submitting the POD', 409);
    const podPhone = await this.podPhone(trip);
    const fileIds = [...new Set(dto.fileIds ?? [])];
    const allFiles = dto.signatureFileId ? [...new Set([...fileIds, dto.signatureFileId])] : fileIds;
    if (allFiles.length) {
      const found = await this.prisma.storedFile.count({ where: { id: { in: allFiles }, OR: [{ tripId: id }, { uploadedById: user.id }] } });
      if (found !== allFiles.length) throw new DomainError('BAD_FILES', 'One or more POD files were not found for this trip');
    }
    // A signature is proof on its own, so it must be an image drawn for this trip, not one from another (review of L31).
    if (dto.signatureFileId && !(await this.prisma.storedFile.count({ where: { id: dto.signatureFileId, tripId: id, mime: { startsWith: 'image/' } } }))) {
      throw new DomainError('BAD_FILES', "The signature must be an image taken on this trip's drop");
    }
    // Money taken at the door comes first (PRD BKG-13, BKG-14): the goods are not handed over unpaid.
    if (!trip.returnToSender) await this.requireDoorPayments(trip);
    // Every labelled parcel scanned off at the drop, or the shortage said (RTS-3); a return is handed back whole.
    const short = trip.returnToSender ? [] : missingAt(await this.prisma.parcel.findMany({ where: { orderId: trip.orderId } }), 'DROP');
    if (short.length && !dto.shortageNote?.trim()) {
      throw new DomainError('PARCELS_MISSING', `Scan every parcel at the drop, or say what is short: ${short.map((x) => x.code).join(', ')} not scanned`, 422, { missing: short.map((x) => x.code) });
    }
    let otpVerified = false;
    if (dto.otp) {
      if (!podPhone || !(await this.otp.verify(podPhone, 'POD', id, dto.otp))) {
        throw new DomainError('BAD_OTP', 'The delivery code is wrong or has expired', 400);
      }
      otpVerified = true;
    }
    if (!otpVerified && fileIds.length === 0 && !dto.signatureFileId) throw new DomainError('POD_PROOF_REQUIRED', "Give the consignee delivery code, a photo of the signed POD or the receiver's signature");
    return this.prisma.$transaction(async (tx) => {
      const pod = { receiverName: dto.receiverName, otpVerified, remarks: dto.remarks ?? null, shortageNote: dto.shortageNote ?? null, fileIds, signatureFileId: dto.signatureFileId ?? null, submittedById: user.id, submittedAt: new Date(), verifiedById: null, verifiedAt: null, rejectedNote: null };
      await tx.pod.upsert({ where: { tripId: id }, create: { tripId: id, ...pod }, update: pod });
      if (short.length) await this.flagShortParcels(tx, trip, 'DROP', short.map((x) => x.code), dto.shortageNote!.trim(), user.id);
      const confirmedBy = trip.returnToSender ? 'Return confirmed by sender code' : 'Delivery confirmed by consignee code';
      await this.move(tx, trip, 'POD_SUBMITTED', user.id, { note: otpVerified ? confirmedBy : 'POD photo submitted' });
      return tx.trip.findUnique({ where: { id }, include: { pod: true } });
    });
  }

  private async requireDoorPayments(trip: Trip) {
    const order = await this.prisma.order.findUniqueOrThrow({
      where: { id: trip.orderId },
      select: { codPaise: true, fareAtDrop: true, paymentMode: true, codCollection: { select: { id: true } }, trips: { where: { id: trip.id }, select: { cashCollection: { select: { id: true } } } } },
    });
    if (order.codPaise > 0 && !order.codCollection) {
      throw new DomainError('COD_NOT_COLLECTED', 'Take the cash on delivery for the goods (cash or UPI) before handing them over', 409, { codPaise: order.codPaise });
    }
    if (order.fareAtDrop && order.paymentMode === 'CASH' && !order.trips[0]?.cashCollection) {
      throw new DomainError('FARE_NOT_COLLECTED', 'The receiver pays the fare at the drop: take it (cash or UPI) before the proof of delivery', 409);
    }
  }

  async verifyPod(id: string, dto: VerifyPodDto, user: AuthUser) {
    const trip = await this.load(id, user);
    if (trip.status !== 'POD_SUBMITTED') throw new DomainError('NO_POD', 'There is no POD waiting for review', 409);
    if (!dto.approve && !dto.note) throw new DomainError('REASON_REQUIRED', 'Give a reason when rejecting a POD', 400);
    const result = await this.prisma.$transaction(async (tx) => {
      if (dto.approve) {
        await tx.pod.update({ where: { tripId: id }, data: { verifiedById: user.id, verifiedAt: new Date() } });
        await this.move(tx, trip, 'POD_VERIFIED', user.id, { note: dto.note }, { trackingExpiresAt: new Date(Date.now() + 24 * 3_600_000) });
        await tx.order.update({ where: { id: trip.orderId }, data: { status: trip.returnToSender ? 'RETURNED' : 'DELIVERED' } });
        const pod = await tx.pod.findUniqueOrThrow({ where: { tripId: id }, select: { receiverName: true, otpVerified: true, verifiedAt: true } });
        await recordOrderEvent(tx, trip.orderId, trip.returnToSender ? 'order.returned' : 'order.delivered', { trip: { tripNo: trip.tripNo }, pod }, true);
      } else {
        await tx.pod.update({ where: { tripId: id }, data: { rejectedNote: dto.note } });
        await this.move(tx, trip, trip.returnToSender ? 'RETURNED' : 'UNLOADED', user.id, { note: `POD rejected: ${dto.note}` });
      }
      return tx.trip.findUnique({ where: { id }, include: { pod: true } });
    });
    // The customer was told of the return when it started; "delivered" would be wrong.
    if (dto.approve && !trip.returnToSender) await this.notifyMilestone(id, 'POD_VERIFIED');
    return result;
  }

  // ---- tracking ----

  async addLocations(id: string, dto: LocationsDto, user: AuthUser) {
    const trip = await this.load(id, user);
    if (!ACTIVE_TRIP_STATUSES.includes(trip.status)) throw new DomainError('TRIP_NOT_ACTIVE', 'Location is only recorded during an active trip', 409);
    const maxTime = Date.now() + 5 * 60_000;
    const minTime = trip.createdAt.getTime();
    const points = dto.points
      .map((p) => ({ tripId: id, recordedAt: new Date(p.recordedAt), lat: p.lat, lng: p.lng, speedKmph: p.speedKmph ?? null, source: p.mock ? 'MOCK' : isStaff(user) ? 'MANUAL' : 'APP' }))
      .filter((p) => p.recordedAt.getTime() <= maxTime && p.recordedAt.getTime() >= minTime);
    if (points.length === 0) return { accepted: 0 };
    const res = await this.prisma.locationPoint.createMany({ data: points, skipDuplicates: true });
    const mocked = points.filter((p) => p.source === 'MOCK');
    if (mocked.length) await this.flagMock(trip, user.id, mocked[0]);
    const trusted = points.filter((p) => p.source !== 'MOCK');
    if (trusted.length === 0) return { accepted: res.count };
    const latest = trusted.reduce((a, b) => (a.recordedAt > b.recordedAt ? a : b));
    await this.prisma.trip.updateMany({
      where: { id, OR: [{ lastLocationAt: null }, { lastLocationAt: { lt: latest.recordedAt } }] },
      data: { lastLat: latest.lat, lastLng: latest.lng, lastLocationAt: latest.recordedAt },
    });
    return { accepted: res.count };
  }

  async locations(id: string, user: AuthUser) {
    await this.load(id, user);
    const rows = await this.prisma.locationPoint.findMany({ where: { tripId: id }, orderBy: { recordedAt: 'desc' }, take: 2000, select: { recordedAt: true, lat: true, lng: true, speedKmph: true, source: true } });
    return rows.reverse();
  }

  /** Data for the printable consignment note. */
  async lr(id: string, user: AuthUser) {
    const trip = await this.prisma.trip.findFirst({
      where: { id, ...this.scope(user) },
      include: { order: { include: { customer: true } }, vehicle: true, driver: { select: { name: true, phone: true } }, carrierBooking: { select: { courierName: true, courierVehicle: true, carrierAccount: { select: { name: true } } } } },
    });
    if (!trip) throw notFound('Trip');
    if (!trip.lrNumber) {
      const message = trip.order.taxMode === 'GTA' ? 'The consignment note is issued when the vehicle is loaded' : 'No consignment note is issued for this order: it is not billed as goods transport agency service';
      throw new DomainError('NO_LR', message, 409);
    }
    const s = await this.settings.get();
    const o = trip.order;
    return {
      lrNumber: trip.lrNumber, lrIssuedAt: trip.lrIssuedAt, tripNo: trip.tripNo,
      carrier: s.company,
      consignor: { name: o.pickupName, address: o.pickupAddress, city: o.pickupCity, stateCode: o.pickupState },
      consignee: { name: o.dropName, address: o.dropAddress, city: o.dropCity, stateCode: o.dropState },
      billedTo: { name: o.customer.name, gstin: o.customer.gstin, gstMode: o.customer.gstMode },
      goods: { material: o.material, weightKg: o.weightKg, packages: o.packages, declaredValueRupees: isStaff(user) ? o.declaredValueRupees : undefined, isHazmat: o.isHazmat, isOdc: o.isOdc },
      vehicle: trip.vehicle
        ? { regNo: trip.vehicle.regNo, vehicleType: trip.vehicle.vehicleType }
        : { regNo: trip.carrierBooking?.courierVehicle ?? null, vehicleType: o.vehicleType, carrier: trip.carrierBooking?.carrierAccount.name ?? null },
      driver: trip.driver ?? { name: trip.carrierBooking?.courierName ?? null, phone: null },
      ewayBillNo: trip.ewayBillNo, ewayValidUntil: trip.ewayValidUntil,
      gstNote: o.customer.gstMode === 'RCM' ? 'GST payable by the recipient under reverse charge' : 'GST charged by the carrier under forward charge',
      liabilityNote: 'Carried at owner\'s risk unless a higher value is declared and the risk charge paid. Carrier liability is limited as per the Carriage by Road Act, 2007 and Rules, 2011.',
    };
  }

  async publicTrack(token: string) {
    const trip = await this.prisma.trip.findUnique({
      where: { trackingToken: token },
      include: { order: { select: { pickupCity: true, dropCity: true } }, vehicle: { select: { regNo: true } }, carrierBooking: { select: { courierName: true, courierVehicle: true } }, events: { where: { type: 'STATE_CHANGE' }, orderBy: { createdAt: 'asc' }, select: { toStatus: true, createdAt: true } } },
    });
    if (!trip || (trip.trackingExpiresAt && trip.trackingExpiresAt < new Date())) throw notFound('Tracking link');
    return {
      tripNo: trip.tripNo, status: trip.status, vehicleRegNo: vehicleLabel(trip),
      from: trip.order.pickupCity, to: trip.order.dropCity, expectedBy: trip.plannedEndAt,
      lastLocation: trip.lastLocationAt ? { lat: trip.lastLat, lng: trip.lastLng, at: trip.lastLocationAt } : null,
      milestones: trip.events,
      // The goods went back to the sender (PRD TRP-14): its proof steps are the return's, not a delivery.
      returned: trip.returnToSender,
      // The consignee (who has this link) calls the driver through the virtual number while the trip is live.
      callNumber: await this.voice.callNumberFor(trip),
    };
  }
}

@Controller()
export class TripsController {
  constructor(private readonly trips: TripsService) {}

  @Get('trips')
  @AnyUser()
  list(@Query() q: TripQuery, @CurrentUser() user: AuthUser) {
    return this.trips.list(q, user);
  }

  @Get('trips/:id')
  @AnyUser()
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.trips.get(id, user);
  }

  @Post('trips/:id/transition')
  @Roles(Role.ADMIN, Role.OPS, Role.DRIVER, Role.SUPPLIER)
  transition(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TransitionDto, @CurrentUser() user: AuthUser) {
    return this.trips.transition(id, dto, user);
  }

  @Post('trips/:id/eway-bill')
  @Roles(Role.ADMIN, Role.OPS, Role.DRIVER, Role.SUPPLIER)
  setEway(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EwayDto, @CurrentUser() user: AuthUser) {
    return this.trips.setEway(id, dto, user);
  }

  @Post('trips/:id/notes')
  @AnyUser()
  addNote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto, @CurrentUser() user: AuthUser) {
    return this.trips.addNote(id, dto, user);
  }

  @Post('trips/:id/pickup-code/resend')
  @Roles(Role.ADMIN, Role.OPS)
  @RateLimit({ name: 'pickup-code', limit: 5, windowSec: 600, by: 'user' })
  resendPickupCode(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.trips.resendPickupCode(id, user);
  }

  @Post('trips/:id/sos')
  @Roles(Role.ADMIN, Role.OPS, Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'sos', limit: 20, windowSec: 600, by: 'user' })
  sos(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SosDto, @CurrentUser() user: AuthUser) {
    return this.trips.sos(id, dto, user);
  }

  @Post('trips/:id/pod/otp')
  @Roles(Role.ADMIN, Role.OPS, Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'pod-otp', limit: 10, windowSec: 600, by: 'user' })
  requestPodOtp(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.trips.requestPodOtp(id, user);
  }

  @Post('trips/:id/pod')
  @Roles(Role.ADMIN, Role.OPS, Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'pod-submit', limit: 20, windowSec: 600, by: 'user' })
  submitPod(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PodDto, @CurrentUser() user: AuthUser) {
    return this.trips.submitPod(id, dto, user);
  }

  @Post('trips/:id/pod/verify')
  @Roles(Role.ADMIN, Role.OPS)
  verifyPod(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VerifyPodDto, @CurrentUser() user: AuthUser) {
    return this.trips.verifyPod(id, dto, user);
  }

  @Post('trips/:id/locations')
  @Roles(Role.ADMIN, Role.OPS, Role.DRIVER, Role.SUPPLIER)
  addLocations(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LocationsDto, @CurrentUser() user: AuthUser) {
    return this.trips.addLocations(id, dto, user);
  }

  @Get('trips/:id/locations')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE, Role.COMPLIANCE, Role.SUPPLY, Role.SUPPLIER)
  locations(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.trips.locations(id, user);
  }

  @Get('trips/:id/lr')
  @AnyUser()
  lr(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.trips.lr(id, user);
  }

  @Public()
  @Get('public/track/:token')
  @RateLimit({ name: 'public-track', limit: 30, windowSec: 60 })
  track(@Param('token') token: string) {
    return this.trips.publicTrack(token);
  }
}
