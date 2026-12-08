import { Controller, Get, HttpCode, Injectable, Logger, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { rupeesText } from '../domain/money';
import { Interval } from '@nestjs/schedule';
import { Dispatch, DispatchStatus, DriverOffer, Order, Prisma, Role, ServiceType } from '@prisma/client';
import { IsEnum, IsOptional } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { DomainError, notFound } from '../common/errors';
import { capList } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { RealtimeService } from '../common/realtime.service';
import { gatePasses } from '../domain/compliance';
import { AppSettings } from '../domain/settings';
import { driverCashHeld } from './cash';
import { takesCash } from '../domain/cod';
import { FaresService } from './fares';
import { NearbyDriver, PresenceService } from './presence';
import { lockOrder } from '../common/order-lock';
import { SettingsService } from './settings';
import { SourcingService } from './sourcing';
import { CarriersService } from './carriers';
import { PushService } from './push';
import { TripsService } from './trips';

type Tx = Prisma.TransactionClient;
type Candidate = NearbyDriver & { step: number };
/** An offer whose state changed, to tell its driver. */
type OfferNews = { id: string; driverId: string; status: string };

const RUNNING: DispatchStatus[] = ['SEARCHING', 'OFFERED'];
const SAME_CITY: ServiceType[] = ['CITY_ON_DEMAND', 'CITY_SCHEDULED'];
/** Drivers checked against the order's rules in one pass; the rest wait for the next pass. */
const MAX_CHECKS = 60;
const TICK_BATCH = 100;
/** Searches shown on the dispatch board at once. */
const BOARD_LIMIT = 200;
const TICK_MS = 2000;


/** Whether the search is still where it was when the engine read it (nobody moved it on meanwhile). */
async function unchanged(tx: Tx, d: Dispatch) {
  const cur = await tx.dispatch.findUnique({ where: { id: d.id }, select: { status: true, startedAt: true, offersMade: true } });
  return cur?.status === 'SEARCHING' && cur.startedAt.getTime() === d.startedAt.getTime() && cur.offersMade === d.offersMade;
}

const freshSearch = (now: Date, startedById: string | null) => ({
  status: 'SEARCHING' as const, radiusStep: 0, offersMade: 0, startedAt: now, nextRunAt: now, endedAt: null, outcome: null, startedById,
});

class DispatchQuery {
  @IsOptional() @IsEnum(DispatchStatus) status?: DispatchStatus;
}

/**
 * Auto-dispatch (PRD DSP-2 to DSP-4, TRD 16.7). For each open same-city order of a service type switched on, offer it
 * to the nearest free, compliant online driver with the right vehicle, one driver at a time; on a decline or timeout
 * offer it to the next, widening the radius step by step; when the search runs out, leave it to staff (the fallback;
 * carriers come with L9). Accepting creates the trip through the same compliance gate as a manual assignment, so
 * exactly one acceptance, or one staff assignment, wins.
 *
 * The engine runs on a timer from the database (due searches, expired offers), so it survives restarts and runs on
 * several API replicas. Candidates are found and checked without locks; only the final step (is the search where it
 * was, is the driver still free of offers, write the offer) runs under the order's lock, and a driver another search
 * is offering to at that moment is skipped rather than waited for.
 */
@Injectable()
export class DispatchService {
  /** Drivers fetched per look at one radius; the search pages on while every one fetched is unusable. */
  static candidatesPerLook = 20;
  private readonly logger = new Logger('Dispatch');
  private ticking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly presence: PresenceService,
    private readonly sourcing: SourcingService,
    private readonly fares: FaresService,
    private readonly trips: TripsService,
    private readonly realtime: RealtimeService,
    private readonly carriers: CarriersService,
    private readonly push: PushService,
  ) {}

  /** Tells the console the search moved, and each driver whose offer changed (after the change has committed). */
  private async hint(orderId: string, status: DispatchStatus | null, offers: OfferNews[]) {
    if (status) await this.realtime.publish(['staff'], 'dispatch', { orderId, status });
    for (const o of offers) await this.realtime.publish([`party:${o.driverId}`], 'offer', { offerId: o.id, status: o.status });
    // A driver whose app is closed hears of a new offer by push (the live stream reaches only an open app).
    for (const o of offers.filter((x) => x.status === 'OFFERED')) await this.pushOffer(o);
  }

  private async pushOffer(o: OfferNews) {
    const offer = await this.prisma.driverOffer.findUnique({ where: { id: o.id }, include: { order: { select: { pickupCity: true, dropCity: true } } } });
    if (!offer) return;
    const earning = rupeesText(offer.earningPaise);
    const users = await this.push.loginsOf(o.driverId, [Role.DRIVER, Role.SUPPLIER]);
    this.push.later(users, 'NEW_OFFER', { from: offer.order.pickupCity, to: offer.order.dropCity, earning }, '/driver');
  }

  // ---------- the engine ----------

  /** One pass: close offers that expired or whose order closed, start due searches, advance waiting ones. */
  async tick(now = new Date()) {
    await this.safely('closing offers', () => this.closeOffers(now));
    await this.safely('starting searches', () => this.startDue(now));
    const due = await this.prisma.dispatch.findMany({
      where: { status: 'SEARCHING', nextRunAt: { lte: now } }, select: { orderId: true }, orderBy: { nextRunAt: 'asc' }, take: TICK_BATCH,
    });
    for (const d of due) await this.advanceSafely(d.orderId, now);
  }

  @Interval(TICK_MS)
  async scheduledTick() {
    if (process.env.NODE_ENV === 'test' || this.ticking) return;
    this.ticking = true;
    try {
      await this.tick();
    } catch (err) {
      this.logger.error(`Dispatch tick failed: ${(err as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }

  private async safely(what: string, run: () => Promise<void>) {
    try {
      await run();
    } catch (err) {
      this.logger.error(`Dispatch failed ${what}: ${(err as Error).message}`);
    }
  }

  /** One order's failure never stops the others: it is logged and looked at again after the retry wait. */
  private async advanceSafely(orderId: string, now = new Date()) {
    try {
      await this.advance(orderId, now);
    } catch (err) {
      this.logger.error(`Dispatch of order ${orderId} failed: ${(err as Error).message}`);
      const { dispatch: s } = await this.settings.get();
      const retryAt = new Date(Math.max(now.getTime(), Date.now()) + s.retrySec * 1000);
      await this.prisma.dispatch.updateMany({ where: { orderId, status: 'SEARCHING' }, data: { nextRunAt: retryAt } }).catch(() => undefined);
    }
  }

  private async closeOffers(now: Date) {
    const expired = await this.prisma.driverOffer.findMany({ where: { status: 'OFFERED', expiresAt: { lte: now } }, select: { id: true, orderId: true, dispatchId: true, driverId: true }, take: TICK_BATCH });
    for (const o of expired) {
      const closed = await this.prisma.$transaction(async (tx) => {
        await lockOrder(tx, o.orderId);
        const done = await tx.driverOffer.updateMany({ where: { id: o.id, status: 'OFFERED' }, data: { status: 'EXPIRED' } });
        if (done.count) await tx.dispatch.updateMany({ where: { id: o.dispatchId, status: 'OFFERED' }, data: { status: 'SEARCHING', nextRunAt: now } });
        return done.count > 0;
      });
      if (closed) await this.hint(o.orderId, 'SEARCHING', [{ id: o.id, driverId: o.driverId, status: 'EXPIRED' }]);
    }
    // An order cancelled or assigned by staff while a driver holds its offer: the search ends at once.
    const orphaned = await this.prisma.driverOffer.findMany({ where: { status: 'OFFERED', order: { status: { not: 'OPEN' } } }, select: { orderId: true }, take: TICK_BATCH });
    for (const orderId of new Set(orphaned.map((o) => o.orderId))) {
      await this.prisma.dispatch.updateMany({ where: { orderId, status: 'OFFERED' }, data: { status: 'SEARCHING', nextRunAt: now } });
      await this.advanceSafely(orderId, now);
    }
  }

  /**
   * Searches for open orders of the service types switched on, from `leadMinutes` before their pickup time; and again
   * for an order whose trip was cancelled after a driver took it.
   */
  private async startDue(now: Date) {
    const { dispatch: s } = await this.settings.get();
    const types: ServiceType[] = [...(s.autoCityOnDemand ? ['CITY_ON_DEMAND' as const] : []), ...(s.autoCityScheduled ? ['CITY_SCHEDULED' as const] : [])];
    if (types.length === 0) return;
    const due: Prisma.OrderWhereInput = {
      // An online booking is looked for a vehicle only once it is paid (task L16).
      // An order on a route goes with the route's driver (PRD RTS-6), never to the gig search.
      status: 'OPEN', paymentStatus: { not: 'AWAITING' }, routeId: null, serviceType: { in: types }, pickupLat: { not: null }, pickupLng: { not: null },
      reportingAt: { gte: new Date(now.getTime() - s.staleOrderMinutes * 60_000), lte: new Date(now.getTime() + s.leadMinutes * 60_000) },
    };
    const orders = await this.prisma.order.findMany({ where: { ...due, dispatch: { is: null } }, select: { id: true }, take: TICK_BATCH });
    if (orders.length) await this.prisma.dispatch.createMany({ data: orders.map((o) => ({ orderId: o.id, startedAt: now, nextRunAt: now })), skipDuplicates: true });
    const reopened = await this.prisma.dispatch.findMany({ where: { status: 'ASSIGNED', order: due }, select: { id: true }, take: TICK_BATCH });
    for (const d of reopened) await this.prisma.dispatch.updateMany({ where: { id: d.id, status: 'ASSIGNED' }, data: freshSearch(now, null) });
  }

  /** Offers a searching order to the next driver, or ends the search, or waits and looks again later. */
  async advance(orderId: string, now = new Date()) {
    const settings = await this.settings.get();
    const s = settings.dispatch;
    const d = await this.prisma.dispatch.findUnique({ where: { orderId } });
    if (!d || d.status !== 'SEARCHING') return;
    const order = await this.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    const ending = this.ending(d, order, settings, now);
    if (ending) return this.endIfUnchanged(d, ending.status, ending.outcome, now);
    const hire = await this.earning(order);
    if (!hire) return this.endIfUnchanged(d, 'FAILED', 'NO_EARNING_RULE', now);
    const { candidates, step } = await this.findCandidates(d, order, settings, now);

    const offered = await this.prisma.$transaction(async (tx): Promise<OfferNews | null> => {
      await lockOrder(tx, orderId);
      if (!(await unchanged(tx, d))) return null;
      // Offers run on the real clock, even when this pass started a while ago.
      const offeredAt = new Date(Math.max(now.getTime(), Date.now()));
      for (const c of candidates) {
        // One offer per driver at a time, across all orders. A driver another search is offering to right now is
        // skipped, never waited for, so two searches cannot deadlock.
        const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${'driver-offer:' + c.driverId})) AS locked`;
        if (!locked) continue;
        if (await tx.driverOffer.count({ where: { driverId: c.driverId, status: 'OFFERED', expiresAt: { gt: offeredAt } } })) continue;
        const offer = await tx.driverOffer.create({
          data: {
            dispatchId: d.id, orderId, driverId: c.driverId, vehicleId: c.vehicleId, distanceM: c.distanceM,
            earningPaise: hire.hirePricePaise, earningRuleId: hire.earningRuleId,
            offeredAt, expiresAt: new Date(offeredAt.getTime() + s.offerTimeoutSec * 1000),
          },
        });
        await tx.dispatch.update({ where: { id: d.id }, data: { status: 'OFFERED', radiusStep: c.step, offersMade: { increment: 1 } } });
        return { id: offer.id, driverId: c.driverId, status: 'OFFERED' };
      }
      // Nobody free now: look again shortly, until the search time runs out.
      await tx.dispatch.update({ where: { id: d.id }, data: { radiusStep: step, nextRunAt: new Date(now.getTime() + s.retrySec * 1000) } });
      return null;
    }, { timeout: 15_000 });
    if (offered) await this.hint(orderId, 'OFFERED', [offered]);
  }

  private ending(d: Dispatch, order: Order, settings: AppSettings, now: Date): { status: DispatchStatus; outcome: string } | null {
    const s = settings.dispatch;
    if (order.status === 'CANCELLED') return { status: 'STOPPED', outcome: 'ORDER_CLOSED' };
    if (order.status !== 'OPEN') return { status: 'ASSIGNED', outcome: 'ASSIGNED_BY_STAFF' };
    // Put on a route after the search started: the route's driver takes it (bug 236).
    if (order.routeId) return { status: 'STOPPED', outcome: 'ON_ROUTE' };
    // Carriers only: the search ends at once and the fallback books a carrier.
    if (!s.driversFirst) return { status: 'FAILED', outcome: 'CARRIERS_ONLY' };
    if (order.pickupLat == null || order.pickupLng == null) return { status: 'FAILED', outcome: 'NO_PICKUP_POSITION' };
    if (d.offersMade >= s.maxOffers) return { status: 'FAILED', outcome: 'MAX_OFFERS' };
    if (now.getTime() - d.startedAt.getTime() >= s.searchMinutes * 60_000) return { status: 'FAILED', outcome: 'NO_DRIVER' };
    return null;
  }

  private async endIfUnchanged(d: Dispatch, status: DispatchStatus, outcome: string, now: Date) {
    const withdrawn = await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, d.orderId);
      return (await unchanged(tx, d)) ? this.end(tx, d.id, status, outcome, now) : null;
    });
    if (withdrawn) await this.hint(d.orderId, status, withdrawn);
    if (withdrawn && status === 'FAILED') this.fallBack(d.orderId);
  }

  private readonly fallingBack = new Map<string, Promise<void>>();

  /**
   * No driver took the order: book a carrier if the policy says so (PRD DSP-3); otherwise it waits for staff. Runs
   * beside the engine (a carrier can take many seconds to answer), once per order at a time.
   */
  private fallBack(orderId: string) {
    if (this.fallingBack.has(orderId)) return;
    const run = (async () => {
      try {
        if ((await this.settings.get()).dispatch.carrierFallback) await this.carriers.autoBook(orderId);
      } catch (err) {
        this.logger.warn(`Carrier fallback for order ${orderId} failed: ${(err as Error).message}`);
      } finally {
        this.fallingBack.delete(orderId);
      }
    })();
    this.fallingBack.set(orderId, run);
  }

  /** Resolves when every carrier fallback started so far has finished (for tests and shutdown). */
  async settled() {
    await Promise.all([...this.fallingBack.values()]);
  }

  /**
   * The nearest drivers who could be given the order, from the search's radius outwards, leaving out drivers already
   * asked in this search or holding another offer. Pages on while every driver fetched fails the order's rules.
   */
  private async findCandidates(d: Dispatch, order: Order, settings: AppSettings, now: Date): Promise<{ candidates: Candidate[]; step: number }> {
    const s = settings.dispatch;
    const [asked, holding] = await Promise.all([
      this.prisma.driverOffer.findMany({ where: { dispatchId: d.id, offeredAt: { gte: d.startedAt } }, select: { driverId: true } }),
      this.prisma.driverOffer.findMany({ where: { status: 'OFFERED', expiresAt: { gt: now } }, select: { driverId: true }, distinct: ['driverId'] }),
    ]);
    const exclude = new Set([...asked, ...holding].map((o) => o.driverId));
    const found: Candidate[] = [];
    let checks = 0;
    for (let step = d.radiusStep; step < s.radiusStepsM.length; step++) {
      for (;;) {
        const batch = await this.presence.nearby({
          lat: order.pickupLat!, lng: order.pickupLng!, vehicleType: order.vehicleType, radiusM: s.radiusStepsM[step],
          limit: DispatchService.candidatesPerLook, cityId: order.cityId, exclude,
        });
        if (batch.length === 0) break;
        for (const c of batch) {
          exclude.add(c.driverId);
          if (await this.canTake(order, c, settings)) found.push({ ...c, step });
          if (++checks >= MAX_CHECKS) return { candidates: found, step };
        }
        if (found.length) return { candidates: found, step };
      }
    }
    return { candidates: found, step: s.radiusStepsM.length - 1 };
  }

  /** The owner's pay for the trip from the driver earning rule, or null when no rule gives one. */
  private async earning(order: Order): Promise<{ hirePricePaise: number; earningRuleId: string } | null> {
    try {
      return await this.fares.hireFromEarningRule(order);
    } catch (err) {
      if (err instanceof DomainError) return null;
      throw err;
    }
  }

  /** The checks a manual assignment would make, so an offer is never one the driver cannot be given. */
  private async canTake(order: Order, c: NearbyDriver, settings: AppSettings): Promise<boolean> {
    const vehicle = await this.prisma.vehicle.findUnique({ where: { id: c.vehicleId }, select: { status: true, vehicleType: true } });
    if (!vehicle || vehicle.status !== 'ACTIVE' || vehicle.vehicleType !== order.vehicleType) return false;
    // An employed driver is given routes in their shifts, never offered jobs (PRD FLT-1).
    const driver = await this.prisma.party.findUnique({ where: { id: c.driverId }, select: { employment: true } });
    if (!driver || driver.employment === 'EMPLOYED') return false;
    if (takesCash(order) && (await driverCashHeld(this.prisma, c.driverId)) >= settings.cash.driverCashLimitPaise) return false;
    try {
      return gatePasses(await this.sourcing.evaluate(this.prisma, order, c.vehicleId, c.driverId, this.sourcing.plannedEnd(order)));
    } catch (err) {
      if (err instanceof DomainError) return false;
      throw err;
    }
  }

  /** Ends a search and withdraws its open offer; says which offers it withdrew. */
  private async end(tx: Tx, dispatchId: string, status: DispatchStatus, outcome: string, now: Date): Promise<OfferNews[]> {
    const open = await tx.driverOffer.findMany({ where: { dispatchId, status: 'OFFERED' }, select: { id: true, driverId: true } });
    await tx.driverOffer.updateMany({ where: { dispatchId, status: 'OFFERED' }, data: { status: 'WITHDRAWN', note: outcome, respondedAt: now } });
    await tx.dispatch.update({ where: { id: dispatchId }, data: { status, outcome, endedAt: now } });
    return open.map((o) => ({ ...o, status: 'WITHDRAWN' }));
  }

  // ---------- drivers ----------

  private async mine(offerId: string, user: AuthUser): Promise<DriverOffer> {
    const offer = await this.prisma.driverOffer.findUnique({ where: { id: offerId } });
    if (!offer || !user.partyId || offer.driverId !== user.partyId) throw notFound('Offer');
    return offer;
  }

  /** The driver's open offers. An agency's driver does not see what the trip pays the agency. */
  async myOffers(user: AuthUser) {
    if (!user.partyId) return [];
    const offers = await this.prisma.driverOffer.findMany({
      where: { driverId: user.partyId, status: 'OFFERED', expiresAt: { gt: new Date() }, order: { status: 'OPEN' } },
      include: {
        order: {
          select: {
            orderNo: true, serviceType: true, vehicleType: true, reportingAt: true, paymentMode: true, material: true, weightKg: true, packages: true,
            pickupAddress: true, pickupPincode: true, pickupLat: true, pickupLng: true, dropAddress: true, dropPincode: true, dropLat: true, dropLng: true,
          },
        },
      },
      orderBy: { offeredAt: 'desc' },
    });
    const vehicles = await this.prisma.vehicle.findMany({ where: { id: { in: offers.map((o) => o.vehicleId) } }, select: { id: true, ownerId: true, regNo: true } });
    const byId = new Map(vehicles.map((v) => [v.id, v]));
    return offers.map((o) => ({
      id: o.id, expiresAt: o.expiresAt, distanceM: o.distanceM, vehicleId: o.vehicleId, vehicleRegNo: byId.get(o.vehicleId)?.regNo ?? null,
      earningPaise: byId.get(o.vehicleId)?.ownerId === o.driverId ? o.earningPaise : null,
      order: o.order,
    }));
  }

  /** Accepting is atomic: the offer must still be open, and the trip is made in the same transaction. */
  async accept(offerId: string, user: AuthUser) {
    const offer = await this.mine(offerId, user);
    // Made employed since the offer was made: they are given routes now, not jobs (PRD FLT-1).
    const driver = await this.prisma.party.findUnique({ where: { id: offer.driverId }, select: { employment: true } });
    if (driver?.employment === 'EMPLOYED') throw new DomainError('OFFER_CLOSED', 'This offer was withdrawn: you are given routes in your shifts now', 409);
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        await lockOrder(tx, offer.orderId);
        const now = new Date();
        const won = await tx.driverOffer.updateMany({ where: { id: offerId, status: 'OFFERED', expiresAt: { gt: now } }, data: { status: 'ACCEPTED', respondedAt: now } });
        if (won.count !== 1) throw new DomainError('OFFER_CLOSED', 'This offer has expired or was withdrawn', 409);
        const assigned = await this.sourcing.assign(
          offer.orderId, { vehicleId: offer.vehicleId, driverId: offer.driverId, hirePricePaise: offer.earningPaise }, user, tx, { earningRuleId: offer.earningRuleId },
        );
        await tx.dispatch.update({ where: { id: offer.dispatchId }, data: { status: 'ASSIGNED', outcome: 'ACCEPTED', endedAt: now } });
        return assigned;
      }, { timeout: 15_000 });
      await this.trips.notifyMilestone(result.trip.id, 'ASSIGNED');
      await this.hint(offer.orderId, 'ASSIGNED', [{ id: offer.id, driverId: offer.driverId, status: 'ACCEPTED' }]);
      return { tripId: result.trip.id, tripNo: result.trip.tripNo };
    } catch (err) {
      if (!(err instanceof DomainError) || err.code === 'OFFER_CLOSED') throw err;
      // The trip could not be made (the driver became busy, a document lapsed, staff assigned it): say why and move on.
      await this.failOffer(offer, err.code);
      const reason = (err.getResponse() as { message?: string }).message ?? err.code;
      throw new DomainError('OFFER_FAILED', `The order could not be given to you: ${reason}`, 409, { reason: err.code });
    }
  }

  private async failOffer(offer: DriverOffer, code: string) {
    const failed = await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, offer.orderId);
      const done = await tx.driverOffer.updateMany({ where: { id: offer.id, status: 'OFFERED' }, data: { status: 'FAILED', note: code, respondedAt: new Date() } });
      if (done.count) await tx.dispatch.updateMany({ where: { id: offer.dispatchId, status: 'OFFERED' }, data: { status: 'SEARCHING', nextRunAt: new Date() } });
      return done.count > 0;
    });
    // An offer that expired or was withdrawn meanwhile was already announced as such.
    if (failed) await this.hint(offer.orderId, 'SEARCHING', [{ id: offer.id, driverId: offer.driverId, status: 'FAILED' }]);
    await this.advanceSafely(offer.orderId);
  }

  async decline(offerId: string, user: AuthUser) {
    const offer = await this.mine(offerId, user);
    await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, offer.orderId);
      const declined = await tx.driverOffer.updateMany({ where: { id: offerId, status: 'OFFERED' }, data: { status: 'DECLINED', respondedAt: new Date() } });
      if (declined.count !== 1) throw new DomainError('OFFER_CLOSED', 'This offer has expired or was withdrawn', 409);
      await tx.dispatch.updateMany({ where: { id: offer.dispatchId, status: 'OFFERED' }, data: { status: 'SEARCHING', nextRunAt: new Date() } });
    });
    await this.hint(offer.orderId, 'SEARCHING', [{ id: offer.id, driverId: offer.driverId, status: 'DECLINED' }]);
    // The decline stands whatever happens next; the next driver is asked now, or by the engine's next pass.
    await this.advanceSafely(offer.orderId);
    return { declined: true };
  }

  // ---------- staff ----------

  /** The latest searches; an answer cut at the limit says so (X-List-Cut). */
  async list(q: DispatchQuery) {
    const rows = await this.prisma.dispatch.findMany({
      where: q.status ? { status: q.status } : {},
      include: { order: { select: { id: true, orderNo: true, serviceType: true, vehicleType: true, pickupAddress: true, reportingAt: true, status: true } } },
      orderBy: { createdAt: 'desc' },
      take: BOARD_LIMIT + 1,
    });
    return capList(rows, BOARD_LIMIT);
  }

  async forOrder(orderId: string) {
    const d = await this.prisma.dispatch.findUnique({ where: { orderId }, include: { offers: { orderBy: { offeredAt: 'asc' } } } });
    if (!d) throw notFound('Dispatch');
    const drivers = await this.prisma.party.findMany({ where: { id: { in: d.offers.map((o) => o.driverId) } }, select: { id: true, name: true } });
    const names = new Map(drivers.map((p) => [p.id, p.name]));
    return { ...d, offers: d.offers.map((o) => ({ ...o, driverName: names.get(o.driverId) ?? null })) };
  }

  /** Starts a search by hand (an open same-city order with a pickup position), or restarts one that ended. */
  async start(orderId: string, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const order = await tx.order.findUnique({ where: { id: orderId }, include: { dispatch: true } });
      if (!order) throw notFound('Order');
      if (order.status !== 'OPEN') throw new DomainError('ORDER_NOT_OPEN', `Order is ${order.status}`, 409);
      if (order.paymentStatus === 'AWAITING') throw new DomainError('AWAITING_PAYMENT', 'This booking is to be paid online first; a vehicle is looked for once paid', 409);
      if (order.routeId) throw new DomainError('ORDER_ON_ROUTE', 'This order is a stop of a route: take it off the route first', 409);
      if (!SAME_CITY.includes(order.serviceType)) throw new DomainError('SAME_CITY_ONLY', 'Auto-dispatch finds drivers for same-city orders only');
      if (order.pickupLat == null || order.pickupLng == null) throw new DomainError('NO_PICKUP_POSITION', 'The order has no pickup position to search around');
      if (order.dispatch && RUNNING.includes(order.dispatch.status)) throw new DomainError('DISPATCH_RUNNING', 'A search is already running for this order', 409);
      const fresh = freshSearch(new Date(), user.id);
      await tx.dispatch.upsert({ where: { orderId }, create: { orderId, ...fresh }, update: fresh });
    });
    await this.advanceSafely(orderId);
    return this.forOrder(orderId);
  }

  async stop(orderId: string) {
    const withdrawn = await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const d = await tx.dispatch.findUnique({ where: { orderId } });
      if (!d || !RUNNING.includes(d.status)) throw new DomainError('DISPATCH_NOT_RUNNING', 'No search is running for this order', 409);
      return this.end(tx, d.id, 'STOPPED', 'STOPPED', new Date());
    });
    await this.hint(orderId, 'STOPPED', withdrawn);
    return this.forOrder(orderId);
  }
}

@Controller()
export class DispatchController {
  constructor(private readonly dispatch: DispatchService) {}

  @Get('dispatch/offers')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  myOffers(@CurrentUser() user: AuthUser) {
    return this.dispatch.myOffers(user);
  }

  @Post('dispatch/offers/:id/accept')
  @HttpCode(200)
  @Roles(Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'offer-respond', limit: 30, windowSec: 60, by: 'user' })
  accept(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.dispatch.accept(id, user);
  }

  @Post('dispatch/offers/:id/decline')
  @HttpCode(200)
  @Roles(Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'offer-respond', limit: 30, windowSec: 60, by: 'user' })
  decline(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.dispatch.decline(id, user);
  }

  @Get('dispatch')
  @Roles(Role.ADMIN, Role.OPS)
  list(@Query() q: DispatchQuery) {
    return this.dispatch.list(q);
  }

  @Get('orders/:id/dispatch')
  @Roles(Role.ADMIN, Role.OPS)
  forOrder(@Param('id', ParseUUIDPipe) id: string) {
    return this.dispatch.forOrder(id);
  }

  @Post('orders/:id/dispatch/start')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  start(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.dispatch.start(id, user);
  }

  @Post('orders/:id/dispatch/stop')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  stop(@Param('id', ParseUUIDPipe) id: string) {
    return this.dispatch.stop(id);
  }
}
