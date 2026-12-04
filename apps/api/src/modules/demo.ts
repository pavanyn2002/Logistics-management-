import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, Post } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { DocType, Prisma, Role, Trip } from '@prisma/client';
import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { DomainError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { AppConfig, CONFIG } from '../config';
import {
  DEMO_ACCEPT_AFTER_MS, DEMO_DEFAULT_DRIVERS, DEMO_MAX_DRIVERS, DEMO_STEP_M, Point, demoPan, demoPhone, demoRegNo, demoStep, demoTypeTag, startingPoint, stepToward,
  wander,
} from '../domain/demo';
import { ACTIVE_TRIP_STATUSES } from '../domain/trip-state';
import { DispatchService } from './dispatch';
import { PresenceService } from './presence';
import { TripsService } from './trips';

const DEMO_TICK_MS = 5_000;
const YEARS_5 = 5 * 365 * 86_400_000;
const VEHICLE_DOCS: DocType[] = ['RC', 'FITNESS', 'INSURANCE', 'PUC', 'ROAD_TAX', 'PERMIT'];
/** Registration numbers tried for one demo vehicle before giving up (another vehicle may hold the first ones). */
const REG_NO_TRIES = 20;

class StartDemoDto {
  @IsOptional() @IsInt() @Min(1) @Max(DEMO_MAX_DRIVERS) drivers?: number;
  @IsOptional() @IsString() @MaxLength(40) vehicleType?: string;
  @IsOptional() @IsUUID() cityId?: string;
}

interface DemoDriver {
  partyId: string;
  user: AuthUser;
  vehicleId: string;
}

/**
 * Demo mode (PRD ADM-5; task L26): simulated drivers go online in a city, take the offers dispatch sends them and drive
 * their trips through every step, as a real driver's phone would, through the same services and rules (arrival near the
 * site, the sender's pickup code, the receiver's delivery code). For sales demonstrations and staff training on an
 * install with no real customers, switched on there with `DEMO_MODE=true`; refused everywhere else. Demo drivers are
 * parties marked `isDemo`, with phone numbers no person has, and stay after the demo stops (offline), ready for the next.
 *
 * Start, stop and each beat run one at a time, so a stop never meets a beat half done.
 */
@Injectable()
export class DemoService {
  private readonly logger = new Logger('Demo');
  private running: { cityId: string; vehicleType: string; drivers: number; startedAt: Date } | null = null;
  private beating = false;
  private ticks = 0;
  private queue: Promise<unknown> = Promise.resolve();
  /** Where each demo vehicle is (the simulation's own position, sent as the phone's). */
  private readonly at = new Map<string, Point>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly presence: PresenceService,
    private readonly dispatch: DispatchService,
    private readonly trips: TripsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private refuseUnlessAllowed() {
    if (!this.config.demoMode) throw new DomainError('DEMO_NOT_ALLOWED', 'Demo mode is switched off on this install (DEMO_MODE)', 403);
  }

  /** Runs `fn` after whatever start, stop or beat is under way. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  async status() {
    const allowed = this.config.demoMode;
    if (!allowed) return { allowed, running: false, drivers: [] };
    const parties = await this.prisma.party.findMany({ where: { isDemo: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    const trips = await this.prisma.trip.findMany({ where: { driverId: { in: parties.map((p) => p.id) }, status: { in: ACTIVE_TRIP_STATUSES } }, select: { id: true, tripNo: true, status: true, driverId: true } });
    const drivers = await Promise.all(parties.map(async (p) => {
      const live = await this.presence.live(p.id);
      const trip = trips.find((t) => t.driverId === p.id) ?? null;
      return { partyId: p.id, name: p.name, online: !!live, position: this.at.get(p.id) ?? null, trip: trip ? { id: trip.id, tripNo: trip.tripNo, status: trip.status } : null };
    }));
    return { allowed, running: !!this.running, ...(this.running ?? {}), drivers };
  }

  /** Makes (or reuses) the demo drivers and their vehicles, and puts them online around the city's centre. */
  async start(dto: StartDemoDto, by: AuthUser) {
    this.refuseUnlessAllowed();
    return this.serial(() => this.begin(dto, by));
  }

  private async begin(dto: StartDemoDto, by: AuthUser) {
    const city = dto.cityId
      ? await this.prisma.city.findFirst({ where: { id: dto.cityId, active: true } })
      : await this.prisma.city.findFirst({ where: { active: true, centreLat: { not: null }, centreLng: { not: null } }, orderBy: { code: 'asc' } });
    if (!city || city.centreLat == null || city.centreLng == null) throw new DomainError('DEMO_NO_CITY', 'Add a served city with its centre point before starting a demo', 409);
    const vehicleType = await this.prisma.vehicleType.findUnique({ where: { code: dto.vehicleType ?? 'TWO_WHEELER' } });
    if (!vehicleType || !vehicleType.active) throw new DomainError('DEMO_NO_VEHICLE_TYPE', `There is no vehicle type ${dto.vehicleType ?? 'TWO_WHEELER'}`, 409);
    const count = dto.drivers ?? DEMO_DEFAULT_DRIVERS;
    const centre = { lat: city.centreLat, lng: city.centreLng };
    this.running = null;
    const fleet: DemoDriver[] = [];
    for (let i = 1; i <= count; i++) fleet.push(await this.driver(i, vehicleType.code, vehicleType.payloadKg, by));
    // Drivers beyond this demo's count are taken offline, so the map shows what was asked for.
    const extra = await this.prisma.party.findMany({ where: { isDemo: true, id: { notIn: fleet.map((d) => d.partyId) } }, select: { id: true } });
    for (const p of extra) await this.presence.takeOffline(p.id, 'STAFF');
    this.at.clear();
    // A driver still busy with a trip from an earlier demo carries on from where that trip was last seen.
    const busy = await this.prisma.trip.findMany({ where: { driverId: { in: fleet.map((d) => d.partyId) }, status: { in: ACTIVE_TRIP_STATUSES } }, select: { driverId: true, lastLat: true, lastLng: true } });
    const skipped: Array<{ name: string; reason: string }> = [];
    for (const [i, d] of fleet.entries()) {
      const trip = busy.find((t) => t.driverId === d.partyId);
      const p = trip?.lastLat != null && trip.lastLng != null ? { lat: trip.lastLat, lng: trip.lastLng } : startingPoint(centre, i, fleet.length);
      try {
        await this.presence.takeOffline(d.partyId, 'RESTARTED');
        await this.presence.goOnline(d.user, { lat: p.lat, lng: p.lng, vehicleId: d.vehicleId });
        this.at.set(d.partyId, p);
      } catch (err) {
        // One driver who cannot go online (suspended by staff, a start point outside the zones) does not stop the rest.
        if (!(err instanceof DomainError)) throw err;
        skipped.push({ name: d.user.name ?? d.partyId, reason: err.message });
      }
    }
    if (!this.at.size) throw new DomainError('DEMO_NO_DRIVER_ONLINE', `No demo driver could go online: ${skipped[0]?.reason ?? 'none was made'}`, 409);
    this.running = { cityId: city.id, vehicleType: vehicleType.code, drivers: count, startedAt: new Date() };
    this.logger.log(`Demo started: ${this.at.size} ${vehicleType.code} drivers in ${city.name}${skipped.length ? `, ${skipped.length} could not go online` : ''}`);
    return { ...(await this.status()), skipped };
  }

  /** Stops the simulation and takes the demo drivers offline. Their trips stay as they are, for staff to finish or cancel. */
  async stop() {
    this.refuseUnlessAllowed();
    return this.serial(async () => {
      this.running = null;
      const parties = await this.prisma.party.findMany({ where: { isDemo: true }, select: { id: true } });
      for (const p of parties) await this.presence.takeOffline(p.id, 'STAFF');
      this.at.clear();
      return this.status();
    });
  }

  /**
   * The `i`-th demo driver, with a login, a licence, and a vehicle of the type with every document valid, made in one
   * go. The documents are recorded as checked by the admin who started the demo: they stand for a review, they are not one.
   */
  private async driver(i: number, vehicleType: string, payloadKg: number, by: AuthUser): Promise<DemoDriver> {
    const phone = demoPhone(i);
    const until = new Date(Date.now() + YEARS_5);
    const checked = { status: 'VERIFIED' as const, verifiedAt: new Date(), verifiedById: by.id };
    return this.prisma.$transaction(async (tx) => {
      let party = await tx.party.findFirst({ where: { isDemo: true, phone }, orderBy: { createdAt: 'asc' } });
      if (!party) {
        party = await tx.party.create({
          data: { kind: 'PERSON', roles: ['OWNER', 'DRIVER'], name: `Demo driver ${i}`, phone, status: 'ACTIVE', isDemo: true, pan: demoPan(i), city: null },
        });
        await tx.document.create({
          data: { partyId: party.id, type: 'DRIVING_LICENCE', number: `DEMO-DL-${i}`, expiresOn: until, ...checked, meta: { classes: ['MCWG', 'LMV', 'HMV', 'TRANS'], demo: true } },
        });
      }
      const user = (await tx.user.findFirst({ where: { partyId: party.id } }))
        ?? (await tx.user.create({ data: { name: party.name, phone, role: Role.DRIVER, partyId: party.id, passwordHash: null } }));
      // Its own vehicle of this type, found by owner and type: another type's vehicle is never taken for it.
      let vehicle = await tx.vehicle.findFirst({ where: { ownerId: party.id, vehicleType }, orderBy: { createdAt: 'asc' } });
      if (!vehicle) {
        const regNo = await this.freeRegNo(tx, i, vehicleType);
        vehicle = await tx.vehicle.create({ data: { regNo, ownerId: party.id, vehicleType, payloadKg, gvwKg: Math.max(payloadKg * 2, 150), hasGps: true, fastagActive: true, status: 'ACTIVE' } });
        await tx.document.createMany({
          data: VEHICLE_DOCS.map((type) => ({
            vehicleId: vehicle!.id, type, number: `DEMO-${type}-${i}`, expiresOn: type === 'RC' ? null : until, ...checked,
            meta: type === 'PERMIT' ? { national: true, demo: true } : { demo: true },
          })),
        });
      }
      return { partyId: party.id, user: { id: user.id, role: Role.DRIVER, partyId: party.id, name: party.name }, vehicleId: vehicle.id };
    });
  }

  /** `KA00DM` + the driver's number, + a tag for the type unless a two-wheeler; the next suffix when one is taken. */
  private async freeRegNo(tx: Prisma.TransactionClient, i: number, vehicleType: string): Promise<string> {
    const base = `${demoRegNo(i)}${vehicleType === 'TWO_WHEELER' ? '' : demoTypeTag(vehicleType)}`;
    for (let k = 0; k < REG_NO_TRIES; k++) {
      const regNo = k ? `${base}${k}` : base;
      if (!(await tx.vehicle.findUnique({ where: { regNo }, select: { id: true } }))) return regNo;
    }
    throw new DomainError('DEMO_NO_REG_NO', `No free registration number for demo vehicle ${base}`, 409);
  }

  @Interval(DEMO_TICK_MS)
  async scheduledTick() {
    // Tests drive the beat themselves.
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.tick();
    } catch (err) {
      this.logger.warn(`Demo tick failed: ${(err as Error).message}`);
    }
  }

  /** One beat of the simulation: each demo driver online takes an offer, moves, or reports the next step. One at a time. */
  async tick(now = new Date()) {
    if (!this.running || this.beating) return;
    this.beating = true;
    try {
      await this.serial(async () => {
        if (this.running) await this.beat(now);
      });
    } finally {
      this.beating = false;
    }
  }

  private async beat(now: Date) {
    this.ticks++;
    const parties = await this.prisma.party.findMany({ where: { isDemo: true }, select: { id: true, name: true, users: { select: { id: true }, take: 1 } } });
    for (const p of parties) {
      const live = await this.presence.live(p.id);
      if (!live || !p.users[0]) continue;
      const user: AuthUser = { id: p.users[0].id, role: Role.DRIVER, partyId: p.id, name: p.name };
      try {
        await this.act(user, live.vehicleId, now);
      } catch (err) {
        // One driver's trouble (a refusal, a database hiccup) leaves the others to carry on; it is tried next beat.
        if (err instanceof DomainError) this.logger.debug(`${p.name}: ${err.message}`);
        else this.logger.warn(`${p.name}: ${(err as Error).message}`);
      }
    }
  }

  private async act(user: AuthUser, vehicleId: string, now: Date) {
    const driverId = user.partyId!;
    const trip = await this.prisma.trip.findFirst({ where: { driverId, status: { in: ACTIVE_TRIP_STATUSES } }, orderBy: { createdAt: 'asc' } });
    const here = this.at.get(driverId) ?? (await this.lastPosition(driverId));
    if (!trip) {
      const offer = await this.prisma.driverOffer.findFirst({ where: { driverId, status: 'OFFERED', expiresAt: { gt: now }, offeredAt: { lte: new Date(now.getTime() - DEMO_ACCEPT_AFTER_MS) } } });
      if (offer) {
        await this.dispatch.accept(offer.id, user);
        return;
      }
      if (here) await this.ping(user, wander(here, this.ticks), vehicleId);
      return;
    }
    await this.drive(user, trip, here, vehicleId);
  }

  /** Moves the trip on by one step, as its driver would. Every report carries the position, as the phone's does. */
  private async drive(user: AuthUser, trip: Trip, here: Point | null, vehicleId: string) {
    const step = demoStep(trip.status);
    if (!step) return;
    const at = here ? { lat: here.lat, lng: here.lng, positionAt: new Date().toISOString() } : {};
    if ('report' in step) {
      const code = step.report === 'LOADED' ? (await this.prisma.pickupCode.findUnique({ where: { tripId: trip.id } }))?.code : undefined;
      await this.trips.transition(trip.id, { to: step.report, ...at, ...(code ? { code } : {}) }, user);
      return;
    }
    if ('pod' in step) {
      // The receiver's code is sent to them as for any trip; the simulation is handed it, as the receiver would read it out.
      const sent = await this.trips.requestPodOtp(trip.id, user, { reveal: true });
      if (!('devCode' in sent) || !sent.devCode) return;
      await this.trips.submitPod(trip.id, { receiverName: 'Demo receiver', otp: sent.devCode, remarks: 'Delivered in demo mode' }, user);
      return;
    }
    const order = await this.prisma.order.findUniqueOrThrow({ where: { id: trip.orderId }, select: { pickupLat: true, pickupLng: true, dropLat: true, dropLng: true } });
    const site = step.drive === 'pickup' ? { lat: order.pickupLat, lng: order.pickupLng } : { lat: order.dropLat, lng: order.dropLng };
    if (site.lat == null || site.lng == null || !here) {
      // No point to drive to: report arriving where it is, with that position (the arrival check wants one).
      await this.trips.transition(trip.id, { to: step.then, ...at }, user);
      return;
    }
    const next = stepToward(here, { lat: site.lat, lng: site.lng }, DEMO_STEP_M);
    await this.ping(user, next, vehicleId);
    if (next.arrived) await this.trips.transition(trip.id, { to: step.then, lat: next.lat, lng: next.lng, positionAt: new Date().toISOString() }, user);
  }

  /** Sends the position as the phone would (it feeds the trip's tracking), going online again if the spell lapsed. */
  private async ping(user: AuthUser, p: Point, vehicleId: string) {
    this.at.set(user.partyId!, { lat: p.lat, lng: p.lng });
    try {
      await this.presence.ping(user, { lat: p.lat, lng: p.lng, speedKmph: 30 });
    } catch (err) {
      if (!(err instanceof DomainError) || (err.getResponse() as { code?: string }).code !== 'NOT_ONLINE') throw err;
      await this.presence.goOnline(user, { lat: p.lat, lng: p.lng, vehicleId });
    }
  }

  private async lastPosition(driverId: string): Promise<Point | null> {
    const live = await this.presence.live(driverId);
    return live && live.lat != null && live.lng != null ? { lat: live.lat, lng: live.lng } : null;
  }
}

@Controller('demo')
@Roles(Role.ADMIN)
export class DemoController {
  constructor(private readonly demo: DemoService) {}

  @Get()
  status() {
    return this.demo.status();
  }

  @Post('start')
  @HttpCode(200)
  start(@Body() dto: StartDemoDto, @CurrentUser() user: AuthUser) {
    return this.demo.start(dto, user);
  }

  @Post('stop')
  @HttpCode(200)
  stop() {
    return this.demo.stop();
  }
}
