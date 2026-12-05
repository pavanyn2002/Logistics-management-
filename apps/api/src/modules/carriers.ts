import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, Param, ParseUUIDPipe, Post, Put, Req } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { CarrierAccount, CarrierBooking, Order, Prisma, Role, TripStatus } from '@prisma/client';
import { IsBoolean, IsObject, IsOptional, IsString, Length, Matches } from 'class-validator';
import type { Request } from 'express';
import { BorzoCarrier } from '../carriers/borzo';
import { MockCarrier } from '../carriers/mock';
import { PorterCarrier } from '../carriers/porter';
import { CarrierAdapter, CarrierConfig, CarrierError, CarrierJob, CarrierState, CarrierUpdate } from '../carriers/types';
import { AuthUser, CurrentUser, Public, Roles } from '../common/auth';
import { decryptField, encryptField, randomToken } from '../common/crypto';
import { DomainError, notFound } from '../common/errors';
import { keepStoredCredentials, maskCredentials } from '../common/mask';
import { lockOrder } from '../common/order-lock';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { RealtimeService } from '../common/realtime.service';
import { AppConfig, CONFIG } from '../config';
import { ewayRequired, financialYear, seriesNumber } from '../domain/eway';
import { stateName } from '../domain/states';
import { SettingsService } from './settings';
import { SourcingService } from './sourcing';
import { TripsService } from './trips';
import { ENDED_TRIP_STATUSES } from '../domain/trip-state';

type Tx = Prisma.TransactionClient;
type OrderWithContact = Order & { customer: { phone: string | null } };
const WITH_CONTACT = { customer: { select: { phone: true } } } as const;

/** A booking still being placed after this long was interrupted (the API restarted mid-call). */
const PENDING_STALE_MS = 5 * 60_000;
/** Booked orders are asked for their status this often, in case a callback was lost. */
const POLL_EVERY_MS = 60_000;
const SYNC_MS = 30_000;

/** The trip states a carrier's progress walks through, in order. */
const PATH: TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'POD_SUBMITTED'];
const TARGET: Partial<Record<CarrierState, TripStatus>> = {
  COURIER_ASSIGNED: 'ASSIGNED', AT_PICKUP: 'AT_PICKUP', PICKED_UP: 'IN_TRANSIT', AT_DROP: 'AT_DROP', DELIVERED: 'POD_SUBMITTED',
};
/** A carrier trip can still be called off before the courier has the goods. */
const CANCELLABLE: TripStatus[] = ['ASSIGNED', 'AT_PICKUP'];

class ConfigureCarrierDto {
  @IsOptional() @IsString() @Length(2, 100) name?: string;
  @IsBoolean() enabled: boolean;
  @IsObject() config: Record<string, unknown>;
  /** The secret the carrier signs its callbacks with; left out, the stored one is kept. */
  @IsOptional() @IsString() @Length(8, 200) webhookSecret?: string;
  @IsOptional() @Matches(/^[A-Z]{5}[0-9]{4}[A-Z]$/) pan?: string;
}
class BookCarrierDto {
  @IsString() @Matches(/^[a-z0-9-]{2,30}$/) carrier: string;
}
class CancelCarrierDto {
  @IsString() @Length(3, 500) reason: string;
  /** Admin only: cancel here even though the carrier refused or could not be reached (the carrier is not told). */
  @IsOptional() @IsBoolean() force?: boolean;
}

/** The adapters this build carries (PRD CAR-1, CAR-2). */
export const CARRIER_ADAPTERS: CarrierAdapter[] = [new MockCarrier(), new BorzoCarrier(), new PorterCarrier()];

/**
 * Third-party carriers (PRD CAR-1 to CAR-4; TRD 16.7). Booking holds the order (ASSIGNED, so no driver or staff
 * assignment can race it), places the job with the carrier outside any transaction, then makes the trip: the carrier is
 * the supplier, its price the hire price, no vehicle or driver of ours. The carrier's updates, by callback or by asking,
 * walk the trip forward through the same steps as any other trip.
 */
@Injectable()
export class CarriersService {
  private readonly logger = new Logger('Carriers');
  private readonly adapters = new Map(CARRIER_ADAPTERS.map((a) => [a.code, a]));
  private syncing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
    private readonly sourcing: SourcingService,
    private readonly realtime: RealtimeService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private adapter(code: string): CarrierAdapter {
    const a = this.adapters.get(code);
    if (!a) throw notFound('Carrier');
    if (a.testOnly && this.config.env === 'production') throw new DomainError('TEST_CARRIER', 'The test carrier cannot be used in production', 403);
    return a;
  }

  private configOf(account: CarrierAccount): CarrierConfig {
    return JSON.parse(decryptField(account.configEnc, this.config.dataKey)) as CarrierConfig;
  }

  private async enabledAccount(code: string) {
    const account = await this.prisma.carrierAccount.findUnique({ where: { code } });
    if (!account?.enabled) throw new DomainError('CARRIER_DISABLED', 'This carrier is not switched on', 409);
    return { account, adapter: this.adapter(code), config: this.configOf(account) };
  }

  // ---------- accounts ----------

  async list() {
    const accounts = await this.prisma.carrierAccount.findMany();
    return [...this.adapters.values()]
      .filter((a) => !(a.testOnly && this.config.env === 'production'))
      .map((a) => {
        const acc = accounts.find((x) => x.code === a.code);
        return { code: a.code, adapterName: a.name, configured: !!acc, ...(acc ? this.view(acc) : {}) };
      });
  }

  private view(acc: CarrierAccount) {
    const shown = maskCredentials(this.configOf(acc));
    return { code: acc.code, name: acc.name, enabled: acc.enabled, partyId: acc.partyId, config: shown, hasWebhookSecret: !!acc.webhookSecretEnc, updatedAt: acc.updatedAt };
  }

  /** Switches a carrier on or off and stores its settings. Its first setup creates the party it is paid as. */
  async configure(code: string, dto: ConfigureCarrierDto) {
    const adapter = this.adapter(code);
    const current = await this.prisma.carrierAccount.findUnique({ where: { code } });
    const kept = keepStoredCredentials(current ? (this.configOf(current) as Record<string, unknown>) : {}, dto.config);
    if ('maskedKey' in kept) throw new DomainError('MASKED_VALUE', `Type the real value of "${kept.maskedKey}": a masked value cannot be saved`, 400);
    let config: CarrierConfig;
    try {
      config = adapter.checkConfig(kept.config);
    } catch (err) {
      if (err instanceof CarrierError) throw new DomainError('BAD_CARRIER_CONFIG', err.message, 400);
      throw err;
    }
    const configEnc = encryptField(JSON.stringify(config), this.config.dataKey);
    const webhookSecretEnc = dto.webhookSecret ? encryptField(dto.webhookSecret, this.config.dataKey) : undefined;
    const name = dto.name ?? adapter.name;
    const acc = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.carrierAccount.findUnique({ where: { code }, include: { party: { select: { pan: true } } } });
      // A carrier is paid like any supplier, with TDS; without its PAN the no-PAN rate (20%) would be withheld.
      if (dto.enabled && !dto.pan && !existing?.party.pan) throw new DomainError('PAN_REQUIRED', "Enter the carrier's PAN before switching it on", 400);
      if (existing) {
        await tx.party.update({ where: { id: existing.partyId }, data: { name, ...(dto.pan ? { pan: dto.pan } : {}) } });
        return tx.carrierAccount.update({ where: { code }, data: { name, enabled: dto.enabled, configEnc, ...(webhookSecretEnc ? { webhookSecretEnc } : {}) } });
      }
      const party = await tx.party.create({ data: { kind: 'ORG', roles: ['CARRIER'], name, status: 'ACTIVE', tdsCategory: 'OTHER', pan: dto.pan ?? null } });
      return tx.carrierAccount.create({ data: { code, name, partyId: party.id, enabled: dto.enabled, configEnc, webhookSecretEnc: webhookSecretEnc ?? null } });
    });
    return this.view(acc);
  }

  // ---------- quotes and booking ----------

  /** The job as a carrier sees it. The pickup contact is the customer's number: orders keep no separate one. */
  private job(order: OrderWithContact): CarrierJob {
    return {
      reference: order.orderNo, vehicleType: order.vehicleType, weightKg: order.weightKg, material: order.material, packages: order.packages,
      pickup: { name: order.pickupName, phone: order.customer.phone, address: order.pickupAddress, city: order.pickupCity, state: stateName(order.pickupState), pincode: order.pickupPincode, lat: order.pickupLat, lng: order.pickupLng },
      drop: { name: order.dropName, phone: order.consigneePhone ?? null, address: order.dropAddress, city: order.dropCity, state: stateName(order.dropState), pincode: order.dropPincode, lat: order.dropLat, lng: order.dropLng },
      pickupAt: order.reportingAt,
    };
  }

  /** Orders a carrier may not take, whoever the carrier. */
  private async refuseIneligible(order: Order) {
    if (order.status !== 'OPEN') throw new DomainError('ORDER_NOT_OPEN', `Order is ${order.status}`, 409);
    if (order.paymentStatus === 'AWAITING') throw new DomainError('AWAITING_PAYMENT', 'This booking is to be paid online first', 409);
    if (order.routeId) throw new DomainError('ORDER_ON_ROUTE', 'This order is a stop of a route: take it off the route first', 409);
    if (order.paymentMode === 'CASH') throw new DomainError('CASH_NOT_FOR_CARRIERS', 'Cash orders go to our own drivers: a carrier cannot collect for us', 422);
    if (order.codPaise > 0) throw new DomainError('CASH_NOT_FOR_CARRIERS', 'Cash on delivery orders go to our own drivers: a carrier cannot collect for the sender', 422);
    const { eway } = await this.settings.get();
    if (ewayRequired(order.declaredValueRupees, eway.thresholdRupees)) {
      throw new DomainError('EWAY_NOT_FOR_CARRIERS', 'Goods needing an e-way bill go in our own vehicles, whose numbers we know', 422);
    }
  }

  /** Every enabled carrier's price for an order, cheapest first, with the margin left (PRD CAR-3). */
  async quotes(orderId: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: WITH_CONTACT });
    if (!order) throw notFound('Order');
    await this.refuseIneligible(order);
    const accounts = await this.prisma.carrierAccount.findMany({ where: { enabled: true } });
    const job = this.job(order);
    const results = await Promise.all(accounts.filter((a) => this.adapters.has(a.code)).map(async (acc) => {
      const base = { carrier: acc.code, name: acc.name };
      try {
        const adapter = this.adapter(acc.code);
        const config = this.configOf(acc);
        const reason = adapter.unservedReason(job, config);
        if (reason) return { ...base, available: false as const, reason: `${acc.name} ${reason}` };
        const q = await adapter.quote(job, config);
        return { ...base, available: true as const, costPaise: q.costPaise, marginPaise: order.pricePaise - q.costPaise };
      } catch (err) {
        if (!(err instanceof CarrierError) && !(err instanceof DomainError)) this.logger.error(`Quote from ${acc.code} failed: ${(err as Error).message}`);
        return { ...base, available: false as const, reason: err instanceof CarrierError || err instanceof DomainError ? err.message : `${acc.name} could not quote` };
      }
    }));
    return results.sort((a, b) => (a.available ? a.costPaise : Infinity) - (b.available ? b.costPaise : Infinity));
  }

  /** Books an open order with a carrier (PRD CAR-4). `user` is null when dispatch books on its own. */
  async book(orderId: string, code: string, user: AuthUser | null, source: 'MANUAL' | 'AUTO' = 'MANUAL') {
    const { account, adapter, config } = await this.enabledAccount(code);
    const first = await this.prisma.order.findUnique({ where: { id: orderId }, include: WITH_CONTACT });
    if (!first) throw notFound('Order');
    const reason = adapter.unservedReason(this.job(first), config);
    if (reason) throw new DomainError('CARRIER_CANNOT_SERVE', `${account.name} ${reason}`, 422);

    // Hold the order: from here no driver can accept it and staff cannot assign it, until the carrier answers.
    const held = await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: WITH_CONTACT });
      await this.refuseIneligible(order);
      const claimed = await tx.order.updateMany({ where: { id: orderId, status: 'OPEN' }, data: { status: 'ASSIGNED' } });
      if (claimed.count !== 1) throw new DomainError('ORDER_NOT_OPEN', 'The order was just taken', 409);
      const withdrawn = await this.stopDispatch(tx, orderId);
      const booking = await tx.carrierBooking.create({ data: { orderId, liveOrderId: orderId, carrierAccountId: account.id, source, createdById: user?.id ?? null } });
      return { order, booking, withdrawn };
    });
    for (const o of held.withdrawn) await this.realtime.publish([`party:${o.driverId}`], 'offer', { offerId: o.id, status: 'WITHDRAWN' });
    if (held.withdrawn.length || source === 'AUTO') await this.realtime.publish(['staff'], 'dispatch', { orderId, status: 'STOPPED' });

    let placed;
    try {
      placed = await adapter.book(this.job(held.order), config);
    } catch (err) {
      if (!(err instanceof CarrierError)) {
        // Something unforeseen broke mid-booking: the carrier may hold the job, so staff are asked to check.
        await this.release(held.booking, `${(err as Error).message}`, true);
        throw err;
      }
      await this.release(held.booking, err.message, !err.refused);
      throw new DomainError(err.refused ? 'CARRIER_REFUSED' : 'CARRIER_UNAVAILABLE', err.message, err.refused ? 422 : 502);
    }

    const booked = await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const still = await tx.carrierBooking.findUniqueOrThrow({ where: { id: held.booking.id } });
      if (still.status !== 'PENDING') return null;
      const fy = financialYear(new Date());
      const tripNo = seriesNumber('TRP', fy, await this.prisma.nextCounter(tx, `TRP/${fy}`));
      const trip = await tx.trip.create({
        data: {
          tripNo, orderId, supplierId: account.partyId, customerPricePaise: held.order.pricePaise, hirePricePaise: placed.costPaise,
          plannedStartAt: held.order.reportingAt, plannedEndAt: this.sourcing.plannedEnd(held.order), trackingToken: randomToken(24),
          createdById: user?.id ?? null,
          events: { create: { type: 'STATE_CHANGE', toStatus: 'ASSIGNED', actorId: user?.id ?? null, note: `Booked with ${account.name}, reference ${placed.externalRef}` } },
        },
      });
      await tx.carrierEvent.create({ data: { bookingId: still.id, source: 'BOOK', dedupeKey: 'book', rawStatus: placed.rawStatus, carrierState: placed.state, payload: { ...placed } } });
      return tx.carrierBooking.update({
        where: { id: still.id },
        data: { status: 'BOOKED', tripId: trip.id, externalRef: placed.externalRef, costPaise: placed.costPaise, rawStatus: placed.rawStatus, carrierState: placed.state, trackingUrl: placed.trackingUrl, lastSyncAt: new Date() },
      });
    });
    if (!booked) {
      // Released meanwhile (taken for interrupted): undo the carrier's side too.
      await adapter.cancel(placed.externalRef, config).catch((err: Error) => this.logger.warn(`Could not cancel ${placed.externalRef}: ${err.message}`));
      throw new DomainError('CARRIER_UNAVAILABLE', 'The booking took too long and was called off; try again', 502);
    }
    return this.bookingView(booked.id);
  }

  /** Ends a search for drivers when a carrier takes the order; says which offers it withdrew. */
  private async stopDispatch(tx: Tx, orderId: string) {
    const now = new Date();
    const open = await tx.driverOffer.findMany({ where: { orderId, status: 'OFFERED' }, select: { id: true, driverId: true } });
    await tx.driverOffer.updateMany({ where: { orderId, status: 'OFFERED' }, data: { status: 'WITHDRAWN', note: 'CARRIER', respondedAt: now } });
    await tx.dispatch.updateMany({ where: { orderId, status: { in: ['SEARCHING', 'OFFERED'] } }, data: { status: 'STOPPED', outcome: 'CARRIER', endedAt: now } });
    return open;
  }

  /** A booking that did not happen: the order is open again. An unclear answer is raised for staff to check. */
  private async release(booking: CarrierBooking, reason: string, uncertain: boolean) {
    const order = await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, booking.orderId);
      const done = await tx.carrierBooking.updateMany({ where: { id: booking.id, status: 'PENDING' }, data: { status: 'FAILED', liveOrderId: null, failureReason: reason.slice(0, 500) } });
      if (!done.count) return null;
      await tx.order.updateMany({ where: { id: booking.orderId, status: 'ASSIGNED', trips: { none: { status: { notIn: ENDED_TRIP_STATUSES } } } }, data: { status: 'OPEN' } });
      return tx.order.findUniqueOrThrow({ where: { id: booking.orderId }, select: { orderNo: true } });
    });
    if (order && uncertain) {
      await this.alert('CARRIER_BOOKING_UNCERTAIN', 'HIGH', booking.orderId, `booking:${booking.id}`,
        `Booking order ${order.orderNo} with a carrier got no clear answer (${reason.slice(0, 200)}). Check the carrier's dashboard for reference ${order.orderNo} and cancel it there if it was placed; the order is open again.`);
    }
  }

  private async alert(type: string, severity: string, orderId: string, key: string, message: string) {
    await this.prisma.alert.createMany({ data: [{ type, severity, subjectType: 'ORDER', subjectId: orderId, message, dedupeKey: `${type}:${key}` }], skipDuplicates: true });
  }

  /** Calls a carrier booking off, with the carrier first; only before the courier has the goods. */
  async cancel(bookingId: string, dto: CancelCarrierDto, user: AuthUser) {
    const booking = await this.prisma.carrierBooking.findUnique({ where: { id: bookingId }, include: { trip: true, carrierAccount: true } });
    if (!booking) throw notFound('Carrier booking');
    if (booking.status !== 'BOOKED' || !booking.trip || !booking.externalRef) throw new DomainError('NOT_CANCELLABLE', `This booking is ${booking.status}`, 409);
    if (!CANCELLABLE.includes(booking.trip.status)) throw new DomainError('TOO_LATE', 'The courier already has the goods; ask the carrier to return them', 409);
    if (dto.force && user.role !== Role.ADMIN) throw new DomainError('FORBIDDEN', 'Only an admin can cancel without the carrier', 403);
    const adapter = this.adapter(booking.carrierAccount.code);
    let carrierTold = true;
    try {
      await adapter.cancel(booking.externalRef, this.configOf(booking.carrierAccount));
    } catch (err) {
      if (!(err instanceof CarrierError)) throw err;
      if (!dto.force) throw new DomainError(err.refused ? 'CARRIER_REFUSED' : 'CARRIER_UNAVAILABLE', err.message, err.refused ? 409 : 502);
      carrierTold = false;
    }
    await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, booking.orderId);
      const done = await tx.carrierBooking.updateMany({ where: { id: bookingId, status: 'BOOKED' }, data: { status: 'CANCELLED', liveOrderId: null, carrierState: 'CANCELLED' } });
      if (!done.count) return;
      await tx.carrierEvent.createMany({ data: [{ bookingId, source: 'CANCEL', dedupeKey: 'cancel', rawStatus: 'cancelled', carrierState: 'CANCELLED', payload: { reason: dto.reason, by: user.id, carrierTold } }], skipDuplicates: true });
      const trip = await tx.trip.findUniqueOrThrow({ where: { id: booking.trip!.id } });
      if (CANCELLABLE.includes(trip.status)) await this.trips.step(tx, trip, 'CANCELLED', user.id, { note: `Carrier booking cancelled${carrierTold ? '' : ' here only (the carrier was not told)'}: ${dto.reason}` });
      if (!carrierTold) {
        await this.alertTx(tx, 'CARRIER_NOT_TOLD', 'HIGH', booking.orderId, bookingId,
          `Order reference ${booking.externalRef} was cancelled here without ${booking.carrierAccount.name} agreeing; cancel it on the carrier's side too, or a courier may still come and charge.`);
      }
    });
    return this.bookingView(bookingId);
  }

  // ---------- the carrier's updates ----------

  /** A carrier's callback: checked against its secret, stored, and applied to each booking it names. */
  async webhook(code: string, rawBody: Buffer | undefined, headers: Request['headers'], body: unknown) {
    const account = await this.prisma.carrierAccount.findUnique({ where: { code } });
    // Unknown, switched off or unsigned all answer alike, so the endpoint does not say which carriers are set up.
    if (!account?.enabled || !account.webhookSecretEnc || !rawBody || !this.adapters.has(code)) throw new DomainError('BAD_SIGNATURE', 'The callback signature does not match', 401);
    const adapter = this.adapter(code);
    if (!adapter.verifyWebhook(rawBody, headers, decryptField(account.webhookSecretEnc, this.config.dataKey), this.configOf(account))) {
      throw new DomainError('BAD_SIGNATURE', 'The callback signature does not match', 401);
    }
    let updates: CarrierUpdate[];
    try {
      updates = adapter.parseWebhook(body);
    } catch (err) {
      if (err instanceof CarrierError) throw new DomainError('BAD_EVENT', err.message, 400);
      throw err;
    }
    let applied = 0;
    for (const u of updates) {
      const booking = await this.prisma.carrierBooking.findUnique({ where: { carrierAccountId_externalRef: { carrierAccountId: account.id, externalRef: u.externalRef } } });
      // An order we do not know (placed outside this platform) is acknowledged, or the carrier retries it for a day.
      if (booking && (await this.apply(booking, u, 'WEBHOOK'))) applied++;
    }
    return { received: updates.length, applied };
  }

  /** Stores one update once and moves the trip forward to match. Returns whether it was new. */
  async apply(booking: CarrierBooking, u: CarrierUpdate, source: 'WEBHOOK' | 'POLL'): Promise<boolean> {
    const result = await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, booking.orderId);
      const stored = await tx.carrierEvent.createMany({
        data: [{ bookingId: booking.id, source, dedupeKey: u.dedupeKey.slice(0, 300), rawStatus: u.rawStatus.slice(0, 100), carrierState: u.state, payload: u.payload as Prisma.InputJsonValue }],
        skipDuplicates: true,
      });
      if (!stored.count) return null;
      const now = new Date();
      const cur = await tx.carrierBooking.update({
        where: { id: booking.id },
        data: {
          rawStatus: u.rawStatus.slice(0, 100), lastSyncAt: now, ...(u.state ? { carrierState: u.state } : {}),
          ...(u.courierName !== undefined ? { courierName: u.courierName?.slice(0, 100) ?? null } : {}),
          ...(u.courierVehicle !== undefined ? { courierVehicle: u.courierVehicle?.slice(0, 30) ?? null } : {}),
          ...(u.trackingUrl ? { trackingUrl: u.trackingUrl.slice(0, 500) } : {}),
          ...(u.podUrl ? { podUrl: u.podUrl.slice(0, 500) } : {}),
        },
        include: { carrierAccount: { select: { name: true } } },
      });
      if (cur.status !== 'BOOKED' || !cur.tripId || !u.state) return { inTransit: false, tripId: cur.tripId };
      return this.follow(tx, cur, u);
    });
    if (result?.inTransit && result.tripId) await this.trips.notifyMilestone(result.tripId, 'IN_TRANSIT');
    return result !== null;
  }

  /** Walks the trip forward to the carrier's state, never back; a cancel or a return goes to staff. */
  private async follow(tx: Tx, booking: CarrierBooking & { carrierAccount: { name: string } }, u: CarrierUpdate) {
    const tripId = booking.tripId!;
    let trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId } });
    const name = booking.carrierAccount.name;
    if (u.state === 'CANCELLED') {
      // The booking ends either way; after pickup the trip stays for staff to resolve.
      await tx.carrierBooking.update({ where: { id: booking.id }, data: { status: 'CANCELLED', liveOrderId: null } });
      if (CANCELLABLE.includes(trip.status)) await this.trips.step(tx, trip, 'CANCELLED', null, { note: `Cancelled by ${name}` });
      await this.alertTx(tx, 'CARRIER_CANCELLED', 'HIGH', booking.orderId, booking.id,
        CANCELLABLE.includes(trip.status) ? `${name} cancelled order reference ${booking.externalRef}; the order is open again for a driver or another carrier.` : `${name} reports reference ${booking.externalRef} cancelled after pickup; find out where the goods are.`);
      return { inTransit: false, tripId };
    }
    if (u.state === 'RETURNED') {
      await this.alertTx(tx, 'CARRIER_RETURN', 'HIGH', booking.orderId, booking.id, `${name} is returning the goods for reference ${booking.externalRef}; tell the customer.`);
      return { inTransit: false, tripId };
    }
    const target = u.state ? TARGET[u.state] : undefined;
    if (!target) return { inTransit: false, tripId };
    if (u.state === 'DELIVERED') await tx.carrierBooking.update({ where: { id: booking.id }, data: { status: 'DELIVERED', liveOrderId: null } });
    let inTransit = false;
    for (let i = PATH.indexOf(trip.status) + 1; i > 0 && i <= PATH.indexOf(target); i++) {
      const next = PATH[i];
      if (next === 'POD_SUBMITTED') {
        const pod = { receiverName: `Reported by ${name}`, otpVerified: false, remarks: `Delivered by ${name}, reference ${booking.externalRef}${booking.podUrl ? `; proof: ${booking.podUrl}` : ''}`.slice(0, 1000), shortageNote: null, fileIds: [], submittedById: null, submittedAt: new Date(), verifiedById: null, verifiedAt: null, rejectedNote: null };
        await tx.pod.upsert({ where: { tripId }, create: { tripId, ...pod }, update: pod });
      }
      await this.trips.step(tx, trip, next, null, { note: `${name}: ${u.rawStatus}` });
      if (next === 'IN_TRANSIT') inTransit = true;
      trip = { ...trip, status: next };
    }
    // "On its way" goes out only while it is true, not when one update jumps straight to delivered.
    return { inTransit: inTransit && (target === 'IN_TRANSIT' || target === 'AT_DROP'), tripId };
  }

  private async alertTx(tx: Tx, type: string, severity: string, orderId: string, key: string, message: string) {
    await tx.alert.createMany({ data: [{ type, severity, subjectType: 'ORDER', subjectId: orderId, message, dedupeKey: `${type}:${key}` }], skipDuplicates: true });
  }

  /**
   * Catches what callbacks missed: asks each carrier about its booked orders every minute, and releases bookings that
   * were interrupted while being placed.
   */
  async sync(now = new Date()) {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const stale = await this.prisma.carrierBooking.findMany({ where: { status: 'PENDING', createdAt: { lt: new Date(now.getTime() - PENDING_STALE_MS) } }, take: 50 });
      for (const b of stale) await this.release(b, 'Interrupted while being placed', true);
      const due = await this.prisma.carrierBooking.findMany({
        where: { status: 'BOOKED', trip: { status: { in: PATH.slice(0, -1) } }, OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: new Date(now.getTime() - POLL_EVERY_MS) } }] },
        include: { carrierAccount: true }, orderBy: { lastSyncAt: 'asc' }, take: 50,
      });
      for (const b of due) {
        try {
          const update = await this.adapter(b.carrierAccount.code).track(b.externalRef!, this.configOf(b.carrierAccount));
          await this.apply(b, update, 'POLL');
        } catch (err) {
          this.logger.warn(`Status of ${b.carrierAccount.code} ${b.externalRef} not read: ${(err as Error).message}`);
        }
        await this.prisma.carrierBooking.updateMany({ where: { id: b.id }, data: { lastSyncAt: new Date() } });
      }
    } finally {
      this.syncing = false;
    }
  }

  @Interval(SYNC_MS)
  async tick() {
    if (this.config.env === 'test') return;
    await this.sync().catch((err: Error) => this.logger.error(`Carrier sync failed: ${err.message}`));
  }

  /**
   * Dispatch's fallback (PRD DSP-3): the preferred carrier first, then the others cheapest first, until one books.
   * Leaves the order to staff, with an alert, when none can.
   */
  async autoBook(orderId: string): Promise<boolean> {
    const { dispatch } = await this.settings.get();
    let options: string[];
    try {
      const quotes = await this.quotes(orderId);
      // Never at a loss below the policy's floor: such an order is better left to staff.
      options = quotes.filter((q) => q.available && q.marginPaise >= dispatch.carrierMinMarginPaise).map((q) => q.carrier);
    } catch (err) {
      if (err instanceof DomainError) options = [];
      else throw err;
    }
    if (dispatch.carrierCode && options.includes(dispatch.carrierCode)) options = [dispatch.carrierCode, ...options.filter((c) => c !== dispatch.carrierCode)];
    for (const code of options) {
      try {
        await this.book(orderId, code, null, 'AUTO');
        return true;
      } catch (err) {
        if (!(err instanceof DomainError)) throw err;
        if (err.code === 'ORDER_NOT_OPEN') return false;
        // No clear answer: the carrier may have placed it. Booking another could send two couriers; staff check first.
        if (err.code === 'CARRIER_UNAVAILABLE') return false;
        this.logger.warn(`Carrier ${code} did not take order ${orderId}: ${err.message}`);
      }
    }
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { orderNo: true, status: true } });
    if (order?.status === 'OPEN') {
      await this.alert('NO_CARRIER', 'MEDIUM', orderId, orderId, `No driver and no carrier could take order ${order.orderNo}; assign it by hand.`);
    }
    return false;
  }

  // ---------- views ----------

  private async bookingView(id: string) {
    const b = await this.prisma.carrierBooking.findUniqueOrThrow({
      where: { id },
      include: { carrierAccount: { select: { code: true, name: true } }, trip: { select: { id: true, tripNo: true, status: true } }, events: { orderBy: { receivedAt: 'asc' }, select: { source: true, rawStatus: true, carrierState: true, receivedAt: true } } },
    });
    const { liveOrderId: _live, carrierAccountId: _acc, ...rest } = b;
    return rest;
  }

  async forOrder(orderId: string) {
    const rows = await this.prisma.carrierBooking.findMany({ where: { orderId }, orderBy: { createdAt: 'desc' }, select: { id: true } });
    return Promise.all(rows.map((r) => this.bookingView(r.id)));
  }
}

@Controller()
export class CarriersController {
  constructor(private readonly carriers: CarriersService) {}

  @Get('carriers')
  @Roles(Role.ADMIN, Role.OPS)
  list() {
    return this.carriers.list();
  }

  @Put('carriers/:code')
  @Roles(Role.ADMIN)
  configure(@Param('code') code: string, @Body() dto: ConfigureCarrierDto) {
    return this.carriers.configure(code, dto);
  }

  @Get('orders/:id/carrier-quotes')
  @Roles(Role.ADMIN, Role.OPS)
  quotes(@Param('id', ParseUUIDPipe) id: string) {
    return this.carriers.quotes(id);
  }

  @Get('orders/:id/carrier-bookings')
  @Roles(Role.ADMIN, Role.OPS)
  bookings(@Param('id', ParseUUIDPipe) id: string) {
    return this.carriers.forOrder(id);
  }

  @Post('orders/:id/carrier-bookings')
  @Roles(Role.ADMIN, Role.OPS)
  @RateLimit({ name: 'carrier-book', limit: 30, windowSec: 60, by: 'user' })
  book(@Param('id', ParseUUIDPipe) id: string, @Body() dto: BookCarrierDto, @CurrentUser() user: AuthUser) {
    return this.carriers.book(id, dto.carrier, user);
  }

  @Post('carrier-bookings/:id/cancel')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelCarrierDto, @CurrentUser() user: AuthUser) {
    return this.carriers.cancel(id, dto, user);
  }

  /** Status callbacks from a carrier, signed with its webhook secret. */
  @Post('carriers/:code/webhook')
  @HttpCode(200)
  @Public()
  @RateLimit({ name: 'carrier-webhook', limit: 600, windowSec: 60 })
  webhook(@Param('code') code: string, @Req() req: Request & { rawBody?: Buffer }, @Body() body: unknown) {
    if (!/^[a-z0-9-]{2,30}$/.test(code)) throw new DomainError('BAD_SIGNATURE', 'The callback signature does not match', 401);
    return this.carriers.webhook(code, req.rawBody, req.headers, body);
  }
}

