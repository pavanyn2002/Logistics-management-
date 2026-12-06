import { Body, Controller, Get, Inject, Injectable, Logger, Param, Put, Query } from '@nestjs/common';
import { MapProvider, Role } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsLatitude, IsLongitude, IsObject, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { Roles } from '../common/auth';
import { decryptField, encryptField } from '../common/crypto';
import { DomainError, notFound } from '../common/errors';
import { keepStoredCredentials, maskCredentials } from '../common/mask';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { LIVE_STATUSES, LiveStatus, ProfileBands, RouteProfile, byRisk, delayRisk, roadKey, routeProfile } from '../domain/maps';
import { MapplsMaps } from '../maps/mappls';
import { TestMaps } from '../maps/mock';
import { LatLng, MapsAdapter, MapsConfig, MapsError, Place, RoadMatrix, RoadRoute, inIndia } from '../maps/types';
import { SettingsService } from './settings';

/** The maps providers this build carries (task L17). */
export const MAPS_ADAPTERS: MapsAdapter[] = [new TestMaps(), new MapplsMaps()];

const CODE = /^[a-z0-9-]{2,30}$/;
/** A road asked for is kept this long: the same addresses quoted again do not ask the provider again. */
const ROAD_CACHE_MS = 60 * 60_000;
const ROAD_CACHE_MAX = 2_000;
/** After a provider fails, quotes use the estimate for this long instead of waiting on it again. */
const BACKOFF_MS = 60_000;
/** A live trip's road time to its drop is asked for at most this often. */
const ETA_CACHE_MS = 2 * 60_000;
const SEARCH_LIMIT = 8;
/** Road times for the live view asked for at once, at most. */
const ETA_CONCURRENCY = 8;
const LIVE_LIMIT = 200;
const CARRYING: LiveStatus[] = ['LOADED', 'IN_TRANSIT'];
/** Road matrix cells (one point to another) are kept this long, at most this many: re-planning asks only what is new. */
const CELL_CACHE_MS = 30 * 60_000;
const CELL_CACHE_MAX = 400_000;
/** A plan waits this long for road times at most, then uses estimates. */
const MATRIX_BUDGET_MS = 25_000;
const MATRIX_GRACE_MS = 5_000;

/** Road times between points for planning, with how many cells the provider answered. */
export interface PlanningMatrix {
  distances: (number | null)[][];
  durations: (number | null)[][];
  /** Cells the provider answered, of all cells between different points; 0 when there is no provider. */
  answered: number;
  of: number;
  /** Why road times were not used, when a provider is on but failed. */
  failure: string | null;
}

class ConfigureMapsDto {
  @IsOptional() @IsString() @Length(2, 100) name?: string;
  @IsBoolean() enabled: boolean;
  @IsObject() config: Record<string, unknown>;
}

export class PlaceSearchQuery {
  // Trimmed first, so a query of spaces is refused rather than sent as nothing.
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString() @Length(2, 120) q: string;
  @IsOptional() @Type(() => Number) @IsLatitude() lat?: number;
  @IsOptional() @Type(() => Number) @IsLongitude() lng?: number;
}

export class PointQuery {
  @Type(() => Number) @IsLatitude() lat: number;
  @Type(() => Number) @IsLongitude() lng: number;
}

class LiveQuery {
  @IsOptional() @IsString() @MaxLength(40) vehicleType?: string;
}

/**
 * Maps through the provider the operator chooses (PRD RTE-1, CTL-1; TRD 16.9; task L17): road distance and time for
 * quotes, place search and reverse geocoding for the booking app and the console, and the live view of trips on the
 * road. Without a provider, or when it fails, quotes use the straight-line estimate as before.
 */
@Injectable()
export class MapsService {
  private readonly logger = new Logger(MapsService.name);
  private readonly adapters = new Map(MAPS_ADAPTERS.map((a) => [a.code, a]));
  private readonly roads = new Map<string, { at: number; road: RoadRoute | null }>();
  private readonly etas = new Map<string, { at: number; seconds: number | null }>();
  private readonly cells = new Map<string, { at: number; m: number | null; s: number | null }>();
  private downUntil = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  // ---------- providers ----------

  private offered(a: MapsAdapter) {
    return !(a.testOnly && this.config.env === 'production');
  }

  private configOf(p: MapProvider): MapsConfig {
    return JSON.parse(decryptField(p.configEnc, this.config.dataKey)) as MapsConfig;
  }

  private view(p: MapProvider) {
    return { code: p.code, name: p.name, enabled: p.enabled, config: maskCredentials(this.configOf(p)), updatedAt: p.updatedAt };
  }

  async listProviders() {
    const rows = await this.prisma.mapProvider.findMany();
    return [...this.adapters.values()].filter((a) => this.offered(a)).map((a) => {
      const row = rows.find((r) => r.code === a.code);
      return { code: a.code, adapterName: a.name, configured: !!row, ...(row ? this.view(row) : {}) };
    });
  }

  /** Stores a provider's settings. Switching one on switches the others off. */
  async configure(code: string, dto: ConfigureMapsDto) {
    const adapter = this.adapters.get(code);
    if (!adapter || !this.offered(adapter)) throw notFound('Maps provider');
    const current = await this.prisma.mapProvider.findUnique({ where: { code } });
    const kept = keepStoredCredentials(current ? this.configOf(current) : {}, dto.config);
    if ('maskedKey' in kept) throw new DomainError('MASKED_VALUE', `Type the real value of "${kept.maskedKey}": a masked value cannot be saved`, 400);
    let config: MapsConfig;
    try {
      config = adapter.checkConfig(kept.config);
    } catch (err) {
      if (err instanceof MapsError) throw new DomainError('BAD_MAPS_CONFIG', err.message, 400);
      throw err;
    }
    const configEnc = encryptField(JSON.stringify(config), this.config.dataKey);
    const name = dto.name ?? current?.name ?? adapter.name;
    const saved = await this.prisma.$transaction(async (tx) => {
      // One save at a time, so two admins switching on different providers cannot leave both on.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('maps-provider'))`;
      if (dto.enabled) await tx.mapProvider.updateMany({ where: { code: { not: code }, enabled: true }, data: { enabled: false } });
      return tx.mapProvider.upsert({ where: { code }, create: { code, name, enabled: dto.enabled, configEnc }, update: { name, enabled: dto.enabled, configEnc } });
    });
    // Roads from the old settings or provider are not reused.
    this.roads.clear();
    this.etas.clear();
    this.cells.clear();
    this.downUntil = 0;
    return this.view(saved);
  }

  private async active() {
    const row = await this.prisma.mapProvider.findFirst({ where: { enabled: true } });
    const adapter = row ? this.adapters.get(row.code) : undefined;
    if (!row || !adapter || !this.offered(adapter)) return null;
    return { adapter, config: this.configOf(row) };
  }

  // ---------- roads (RTE-1) ----------

  /**
   * The road through the points for this kind of vehicle, from the provider: null when there is no provider, it finds
   * no road, or it fails (then it is left alone for a minute). Never throws: a quote then uses the estimate.
   */
  async road(points: LatLng[], profile: RouteProfile): Promise<RoadRoute | null> {
    if (points.length < 2 || !points.every(inIndia)) return null;
    const key = roadKey(points, profile);
    const hit = this.roads.get(key);
    if (hit && Date.now() - hit.at < ROAD_CACHE_MS) return hit.road;
    if (Date.now() < this.downUntil) return null;
    const live = await this.activeOrNull();
    if (!live) return null;
    const road = await this.ask(live, points, profile);
    if (road !== undefined) this.remember(key, road);
    return road ?? null;
  }

  /** The provider in use, or null; settings that cannot be read count as a failure (left alone for a minute). */
  private async activeOrNull() {
    try {
      return await this.active();
    } catch (err) {
      this.downUntil = Date.now() + BACKOFF_MS;
      this.logger.warn(`Maps provider settings could not be read; using estimates for a minute: ${(err as Error).message}`);
      return null;
    }
  }

  /** The provider's road, null for no road, or undefined when it failed (then it is left alone for a minute). */
  private async ask(live: NonNullable<Awaited<ReturnType<MapsService['active']>>>, points: LatLng[], profile: RouteProfile): Promise<RoadRoute | null | undefined> {
    try {
      return await live.adapter.route(points, profile, live.config);
    } catch (err) {
      this.downUntil = Date.now() + BACKOFF_MS;
      this.logger.warn(`Maps provider ${live.adapter.code} failed; using estimates for a minute: ${(err as Error).message}`);
      return undefined;
    }
  }

  /** The road for a vehicle type, by its code. */
  async roadFor(points: LatLng[], vehicle: { code: string; payloadKg: number }) {
    return this.road(points, routeProfile(vehicle, (await this.settings.get()).routing));
  }

  /**
   * Road distance and time between every two points for route planning (PRD RTS-4), from the provider's distance
   * matrix: cells asked for in the last half hour are not asked again, so re-planning and applying a plan cost little.
   * Cells the provider could not answer are null (the planner estimates them). `cachedOnly` reads the cache and asks
   * nothing. Never throws.
   */
  async matrix(points: LatLng[], profile: RouteProfile, opts: { cachedOnly?: boolean } = {}): Promise<PlanningMatrix> {
    const n = points.length;
    const empty = (): PlanningMatrix => ({ distances: points.map(() => points.map(() => null)), durations: points.map(() => points.map(() => null)), answered: 0, of: n * (n - 1), failure: null });
    const out = empty();
    if (n < 2 || !points.every(inIndia)) return out;
    const live = await this.activeOrNull();
    if (!live?.adapter.matrix) return out;
    const key = (p: LatLng) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
    const keys = points.map(key);
    // Two stops at one place are 0 apart: not a leg to ask for, nor one left to estimate (review of L30b).
    out.of = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (keys[i] !== keys[j]) out.of++;
    // Reading the cache inside a transaction does not wait out a failure of some other maps call (review of L30b).
    if (!opts.cachedOnly && Date.now() < this.downUntil) return { ...out, failure: 'the maps provider failed a moment ago' };
    const cellKey = (i: number, j: number) => `${profile}:${keys[i]}>${keys[j]}`;
    const fresh = (i: number, j: number) => {
      const hit = this.cells.get(cellKey(i, j));
      return hit && Date.now() - hit.at < CELL_CACHE_MS ? hit : null;
    };
    const missing = points.map((_p, i) => i).filter((i) => points.some((_q, j) => i !== j && keys[i] !== keys[j] && !fresh(i, j)));
    // Inside a transaction only what was just asked is read: the provider is never waited on while rows are locked.
    let failure: string | null = null;
    if (missing.length && !opts.cachedOnly) {
      // Each block is kept as it arrives; at the time limit no new request starts and the legs not answered are
      // estimated (review of L30b: a big plan's matrix used to be thrown away whole, its requests still running).
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), MATRIX_BUDGET_MS);
      timer.unref();
      const onBlock = (s0: number, d0: number, block: RoadMatrix) => {
        block.distances.forEach((row, r) => row.forEach((m, c) => this.rememberCell(cellKey(missing[s0 + r], d0 + c), m, block.durations[r][c])));
      };
      try {
        const asked = live.adapter.matrix(missing.map((i) => points[i]), points, profile, live.config, { signal: stop.signal, onBlock });
        // A provider that does not watch the signal is not waited on much longer.
        await Promise.race([asked, new Promise<never>((_r, reject) => setTimeout(() => reject(new MapsError('it took too long', false)), MATRIX_BUDGET_MS + MATRIX_GRACE_MS).unref())]);
      } catch (err) {
        if (stop.signal.aborted) {
          this.logger.warn(`Maps provider ${live.adapter.code} took too long for the whole road matrix; the legs not answered are estimates`);
          failure = 'the maps provider took too long for the whole plan';
        } else {
          this.downUntil = Date.now() + BACKOFF_MS;
          this.logger.warn(`Maps provider ${live.adapter.code} gave no road matrix; planning with estimates for a minute: ${(err as Error).message}`);
          return { ...out, failure: `the maps provider gave no road times (${(err as Error).message})` };
        }
      } finally {
        clearTimeout(timer);
        stop.abort();
      }
    }
    out.failure = failure;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j || keys[i] === keys[j]) { out.distances[i][j] = 0; out.durations[i][j] = 0; continue; }
        const c = fresh(i, j);
        out.distances[i][j] = c?.m ?? null;
        out.durations[i][j] = c?.s ?? null;
        if (c?.m != null && c.s != null) out.answered++;
      }
    }
    return out;
  }

  private rememberCell(key: string, m: number | null, s: number | null) {
    if (this.cells.size >= CELL_CACHE_MAX) {
      // Drop the oldest tenth at once rather than one at a time.
      let drop = Math.ceil(CELL_CACHE_MAX / 10);
      for (const k of this.cells.keys()) { this.cells.delete(k); if (--drop <= 0) break; }
    }
    this.cells.set(key, { at: Date.now(), m, s });
  }

  private remember(key: string, road: RoadRoute | null) {
    if (this.roads.size >= ROAD_CACHE_MAX) {
      const oldest = this.roads.keys().next().value;
      if (oldest !== undefined) this.roads.delete(oldest);
    }
    this.roads.set(key, { at: Date.now(), road });
  }

  // ---------- places ----------

  /** Whether address search can be offered (a provider is switched on). */
  async available() {
    return { search: !!(await this.active()) };
  }

  private async need() {
    const live = await this.active();
    if (!live) throw new DomainError('MAPS_OFF', 'Address search is not available: no maps provider is switched on', 503);
    return live;
  }

  private unavailable(err: unknown): never {
    if (err instanceof MapsError) throw new DomainError('MAPS_UNAVAILABLE', 'The maps service did not answer; type the address instead', 503);
    throw err;
  }

  /** Places matching what was typed, nearest to the point given first. */
  async search(q: PlaceSearchQuery): Promise<Place[]> {
    const live = await this.need();
    const near = q.lat != null && q.lng != null ? { lat: q.lat, lng: q.lng } : null;
    try {
      return await live.adapter.search(q.q.trim(), near, SEARCH_LIMIT, live.config);
    } catch (err) {
      return this.unavailable(err);
    }
  }

  /** The address at a point (a pin dropped on the map, or the phone's position). */
  async reverse(point: PointQuery): Promise<Place | null> {
    const live = await this.need();
    try {
      return await live.adapter.reverse({ lat: point.lat, lng: point.lng }, live.config);
    } catch (err) {
      return this.unavailable(err);
    }
  }

  // ---------- the live view (CTL-1) ----------

  /** Trips on the road with their last position, how late they may be, and their open alerts; the most at risk first. */
  async live(q: LiveQuery, now = new Date()) {
    const trips = await this.prisma.trip.findMany({
      where: { status: { in: [...LIVE_STATUSES] }, ...(q.vehicleType ? { order: { vehicleType: q.vehicleType } } : {}) },
      select: {
        id: true, tripNo: true, status: true, createdAt: true, plannedEndAt: true, lastLat: true, lastLng: true, lastLocationAt: true,
        vehicle: { select: { regNo: true } }, driver: { select: { name: true, phone: true } },
        order: {
          select: {
            id: true, orderNo: true, vehicleType: true, reportingAt: true, expectedDeliveryAt: true, pickupAddress: true, dropAddress: true,
            pickupLat: true, pickupLng: true, dropLat: true, dropLng: true, customer: { select: { name: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: LIVE_LIMIT,
    });
    const alerts = await this.prisma.alert.groupBy({ by: ['subjectId'], where: { status: 'OPEN', subjectType: 'TRIP', subjectId: { in: trips.map((t) => t.id) } }, _count: true });
    const types = new Map((await this.prisma.vehicleType.findMany({ select: { code: true, payloadKg: true } })).map((v) => [v.code, v]));
    const { routing, tracking } = await this.settings.get();
    const etas = await this.secondsToDrop(trips, types, routing);
    const rows = [];
    for (const t of trips) {
      const status = t.status as LiveStatus;
      const deliverBy = t.order.expectedDeliveryAt ?? t.plannedEndAt;
      const secondsToDrop = etas.get(t.id) ?? null;
      const risk = delayRisk({ status, reportingAt: t.order.reportingAt, deliverBy, lastLocationAt: t.lastLocationAt, assignedAt: t.createdAt, secondsToDrop }, now, tracking);
      rows.push({
        tripId: t.id, tripNo: t.tripNo, status, orderId: t.order.id, orderNo: t.order.orderNo, customer: t.order.customer.name, vehicleType: t.order.vehicleType,
        vehicleRegNo: t.vehicle?.regNo ?? null, driver: t.driver ? { name: t.driver.name, phone: t.driver.phone } : null,
        position: t.lastLat != null && t.lastLng != null ? { lat: t.lastLat, lng: t.lastLng, at: t.lastLocationAt } : null,
        pickup: { address: t.order.pickupAddress, lat: t.order.pickupLat, lng: t.order.pickupLng },
        drop: { address: t.order.dropAddress, lat: t.order.dropLat, lng: t.order.dropLng },
        reportingAt: t.order.reportingAt, deliverBy,
        etaAt: secondsToDrop == null ? null : new Date(now.getTime() + secondsToDrop * 1000),
        risk, openAlerts: alerts.find((a) => a.subjectId === t.id)?._count ?? 0,
        due: BEFORE_PICKUP(status) ? t.order.reportingAt : deliverBy,
      });
    }
    rows.sort(byRisk);
    const { maps } = await this.settings.get();
    return { at: now, tiles: { url: maps.tileUrl, attribution: maps.tileAttribution }, trips: rows.map(({ due: _due, ...r }) => r) };
  }

  /**
   * Road seconds from each carrying vehicle's last position to its drop, by trip id: asked for at most every two minutes
   * per trip, several at once, and not kept with the quote roads (positions rarely repeat). A provider failure leaves the
   * rest unasked.
   */
  private async secondsToDrop(
    trips: { id: string; status: string; lastLat: number | null; lastLng: number | null; order: { vehicleType: string; dropLat: number | null; dropLng: number | null } }[],
    types: Map<string, { code: string; payloadKg: number }>,
    bands: ProfileBands,
  ): Promise<Map<string, number | null>> {
    const now = Date.now();
    for (const [id, e] of this.etas) if (now - e.at >= ETA_CACHE_MS) this.etas.delete(id);
    const out = new Map<string, number | null>();
    const misses: { id: string; points: LatLng[]; profile: RouteProfile }[] = [];
    for (const t of trips) {
      if (!CARRYING.includes(t.status as LiveStatus) || t.lastLat == null || t.lastLng == null || t.order.dropLat == null || t.order.dropLng == null) continue;
      const hit = this.etas.get(t.id);
      if (hit) {
        out.set(t.id, hit.seconds);
        continue;
      }
      const points = [{ lat: t.lastLat, lng: t.lastLng }, { lat: t.order.dropLat, lng: t.order.dropLng }];
      if (points.every(inIndia)) misses.push({ id: t.id, points, profile: routeProfile(types.get(t.order.vehicleType) ?? { code: t.order.vehicleType, payloadKg: 1000 }, bands) });
    }
    const live = misses.length && Date.now() >= this.downUntil ? await this.activeOrNull() : null;
    if (!live) return out;
    let next = 0;
    const worker = async () => {
      while (next < misses.length && Date.now() >= this.downUntil) {
        const m = misses[next++];
        const road = await this.ask(live, m.points, m.profile);
        if (road === undefined) continue;
        out.set(m.id, road?.durationS ?? null);
        this.etas.set(m.id, { at: Date.now(), seconds: road?.durationS ?? null });
      }
    };
    await Promise.all(Array.from({ length: Math.min(ETA_CONCURRENCY, misses.length) }, worker));
    return out;
  }
}

const BEFORE_PICKUP = (s: LiveStatus) => s === 'ASSIGNED';

@Controller()
export class MapsController {
  constructor(private readonly maps: MapsService) {}

  @Get('maps/providers')
  @Roles(Role.ADMIN)
  providers() {
    return this.maps.listProviders();
  }

  @Put('maps/providers/:code')
  @Roles(Role.ADMIN)
  configure(@Param('code') code: string, @Body() dto: ConfigureMapsDto) {
    if (!CODE.test(code)) throw notFound('Maps provider');
    return this.maps.configure(code, dto);
  }

  @Get('places')
  @Roles(Role.ADMIN, Role.OPS)
  @RateLimit({ name: 'places-staff', limit: 120, windowSec: 60, by: 'user' })
  search(@Query() q: PlaceSearchQuery) {
    return this.maps.search(q);
  }

  @Get('places/reverse')
  @Roles(Role.ADMIN, Role.OPS)
  @RateLimit({ name: 'places-staff-reverse', limit: 120, windowSec: 60, by: 'user' })
  reverse(@Query() q: PointQuery) {
    return this.maps.reverse(q);
  }

  @Get('trips/live')
  @Roles(Role.ADMIN, Role.OPS)
  live(@Query() q: LiveQuery) {
    return this.maps.live(q);
  }

  @Get('booking/places/available')
  @Roles(Role.CUSTOMER)
  bookingAvailable() {
    return this.maps.available();
  }

  /** The booking app's address search. */
  @Get('booking/places')
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'booking-places', limit: 60, windowSec: 60, by: 'user' })
  bookingSearch(@Query() q: PlaceSearchQuery) {
    return this.maps.search(q);
  }

  @Get('booking/places/reverse')
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'booking-places-reverse', limit: 30, windowSec: 60, by: 'user' })
  bookingReverse(@Query() q: PointQuery) {
    return this.maps.reverse(q);
  }
}
