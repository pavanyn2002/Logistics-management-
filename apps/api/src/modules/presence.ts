import { Body, Controller, Get, HttpCode, Injectable, Logger, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma, Role } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsLatitude, IsLongitude, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { DomainError, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { RealtimeService } from '../common/realtime.service';
import { RedisService } from '../common/redis.service';
import { mockAlertKey } from '../domain/safeguards';
import { ACTIVE_TRIP_STATUSES } from '../domain/trip-state';
import { cityAt } from '../domain/zones';
import { CitiesService } from './cities';
import { SettingsService } from './settings';

type Tx = Prisma.TransactionClient;

/** Every online driver's id, for the sweep and the staff list. */
const ONLINE_SET = 'presence:online';
const presenceKey = (driverId: string) => `presence:driver:${driverId}`;
/** Free online drivers only: a driver on a trip stays online but leaves the geo set until the trip ends. */
const geoKey = (cityId: string, vehicleType: string) => `geo:${cityId}:${vehicleType}`;
/** A safety net only: the sweep takes silent drivers offline long before this. */
const HASH_TTL_SEC = 24 * 3600;
const MAX_NEARBY = 50;
/** How many geo members one nearby search looks at, at most, before giving up on finding more free drivers. */
const MAX_SCAN = 1000;
/** A stored track point at most this often; the live position itself updates on every ping. */
const TRACK_POINT_MIN_MS = 30_000;
/** Before a trip starts, the driver's position reaches its tracking only this close to the pickup time (privacy). */
const APPROACH_WINDOW_MS = 60 * 60_000;

/*
 * The Redis side changes only through these scripts, so each change is atomic. The geo key scheme is repeated in Lua
 * ('geo:' .. city .. ':' .. type); it assumes one Redis instance (TRD 16.8), not a cluster.
 */

/** KEYS: hash, online set. ARGV: driverId, presenceId, vehicleId, vehicleType, cityId, lat, lng, at, ttl, free (1/0). */
const ONLINE_LUA = `
local oldCity = redis.call('HGET', KEYS[1], 'cityId')
local oldType = redis.call('HGET', KEYS[1], 'vehicleType')
if oldCity and oldCity ~= '' and oldType then redis.call('ZREM', 'geo:' .. oldCity .. ':' .. oldType, ARGV[1]) end
redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1], 'presenceId', ARGV[2], 'vehicleId', ARGV[3], 'vehicleType', ARGV[4], 'cityId', ARGV[5], 'lat', ARGV[6], 'lng', ARGV[7], 'at', ARGV[8])
redis.call('EXPIRE', KEYS[1], ARGV[9])
if ARGV[10] == '1' then redis.call('GEOADD', 'geo:' .. ARGV[5] .. ':' .. ARGV[4], ARGV[7], ARGV[6], ARGV[1]) end
redis.call('SADD', KEYS[2], ARGV[1])
return 1`;

/** KEYS: hash. ARGV: driverId, presenceId, cityId ('' outside), lat, lng, at, ttl, free (1/0). 0 when the spell has ended. */
const PING_LUA = `
if redis.call('HGET', KEYS[1], 'presenceId') ~= ARGV[2] then return 0 end
local vt = redis.call('HGET', KEYS[1], 'vehicleType')
local old = redis.call('HGET', KEYS[1], 'cityId') or ''
if old ~= '' and (old ~= ARGV[3] or ARGV[8] ~= '1') then redis.call('ZREM', 'geo:' .. old .. ':' .. vt, ARGV[1]) end
if ARGV[3] ~= '' and ARGV[8] == '1' then redis.call('GEOADD', 'geo:' .. ARGV[3] .. ':' .. vt, ARGV[5], ARGV[4], ARGV[1]) end
redis.call('HSET', KEYS[1], 'cityId', ARGV[3], 'lat', ARGV[4], 'lng', ARGV[5], 'at', ARGV[6])
redis.call('EXPIRE', KEYS[1], ARGV[7])
return 1`;

/**
 * KEYS: hash, online set. ARGV: driverId, staleBefore ('' = always), presenceId ('' = any). Removes the driver from the
 * live sets; 0 when a guard says to leave them (they reported since, or they are on another spell now).
 */
const OFFLINE_LUA = `
if ARGV[2] ~= '' then
  local at = redis.call('HGET', KEYS[1], 'at')
  if at and tonumber(at) >= tonumber(ARGV[2]) then return 0 end
end
if ARGV[3] ~= '' and redis.call('HGET', KEYS[1], 'presenceId') ~= ARGV[3] then return 0 end
local city = redis.call('HGET', KEYS[1], 'cityId')
local vt = redis.call('HGET', KEYS[1], 'vehicleType')
if city and city ~= '' and vt then redis.call('ZREM', 'geo:' .. city .. ':' .. vt, ARGV[1]) end
redis.call('DEL', KEYS[1])
redis.call('SREM', KEYS[2], ARGV[1])
return 1`;

export type OfflineReason = 'DRIVER' | 'TIMEOUT' | 'STAFF' | 'SUSPENDED' | 'RESTARTED' | 'ERASED';

/** When a forced offline should leave the driver alone: they reported since `staleBefore`, or moved off `closedSpell`. */
interface OfflineGuard {
  staleBefore?: number;
  closedSpell?: string;
}

/** What Redis holds for an online driver. */
export interface LivePresence {
  driverId: string;
  presenceId: string;
  vehicleId: string;
  vehicleType: string;
  /** Empty while the driver is outside every served city: online, but not offered orders. */
  cityId: string | null;
  lat: number;
  lng: number;
  /** When the position was reported, in ms. */
  at: number;
}

export interface NearbyDriver extends LivePresence {
  distanceM: number;
}

class PositionDto {
  @IsNumber() @IsLatitude() lat: number;
  @IsNumber() @IsLongitude() lng: number;
  @IsOptional() @IsNumber() @Min(0) @Max(300) speedKmph?: number;
  /** The phone reports a mock (fake) location: refused, and staff are told (PRD TRP-12). */
  @IsOptional() @IsBoolean() mock?: boolean;
}

class OnlineDto extends PositionDto {
  @IsUUID() vehicleId: string;
}

class NearbyQuery {
  @Type(() => Number) @IsLatitude() lat: number;
  @Type(() => Number) @IsLongitude() lng: number;
  @IsString() @MaxLength(40) vehicleType: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(100) @Max(50_000) radiusM?: number;
}

class OnlineQuery {
  @IsOptional() @IsUUID() cityId?: string;
  @IsOptional() @IsString() @MaxLength(40) vehicleType?: string;
}

/** Serialises every change to a driver's (and a vehicle's) presence. Always taken in sorted order. */
async function lockPresence(tx: Tx, ids: string[]) {
  for (const id of [...ids].sort()) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'presence:' + id}))`;
}

/** Whether a driver's position may feed a trip's tracking now (it shows on the public tracking link). */
export function feedsTracking(trip: { status: string; plannedStartAt: Date }, now: number): boolean {
  return trip.status !== 'ASSIGNED' || trip.plannedStartAt.getTime() - now <= APPROACH_WINDOW_MS;
}

/**
 * Driver presence and live positions (PRD DSP-1, TRD 16.4). Online drivers' latest positions live in Redis geo sets,
 * one per city and vehicle type, so "nearest free drivers" is one GEOSEARCH. The database keeps the online history.
 *
 * Consistency: going online and every offline run under an advisory lock per driver (and per vehicle) and write Redis
 * inside that lock through atomic scripts; a ping writes only while the spell it read is still the live one. The sweep
 * repairs what a crash between the database and Redis can leave behind.
 */
@Injectable()
export class PresenceService {
  private readonly logger = new Logger('Presence');

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly cities: CitiesService,
    private readonly settings: SettingsService,
    private readonly realtime: RealtimeService,
  ) {}

  private get r() {
    return this.redis.client;
  }

  /** The driver party behind a driver or owner-driver login. */
  private async driverOf(user: AuthUser) {
    if (!user.partyId) throw forbidden('Only drivers go online');
    const party = await this.prisma.party.findUnique({ where: { id: user.partyId }, select: { id: true, roles: true, parentId: true } });
    if (!party || !party.roles.includes('DRIVER')) throw forbidden('Only drivers go online');
    return party;
  }

  /** The vehicles a driver may go online in: their own and their agency's active ones (the driver app's picker). */
  async myVehicles(user: AuthUser) {
    const driver = await this.driverOf(user);
    return this.prisma.vehicle.findMany({
      where: { ownerId: { in: [driver.id, ...(driver.parentId ? [driver.parentId] : [])] }, status: 'ACTIVE', owner: { status: 'ACTIVE' } },
      select: { id: true, regNo: true, vehicleType: true },
      orderBy: { regNo: 'asc' },
      take: 500,
    });
  }

  async live(driverId: string): Promise<LivePresence | null> {
    const h = await this.r.hgetall(presenceKey(driverId));
    if (!h.presenceId) return null;
    return {
      driverId, presenceId: h.presenceId, vehicleId: h.vehicleId, vehicleType: h.vehicleType, cityId: h.cityId || null,
      lat: Number(h.lat), lng: Number(h.lng), at: Number(h.at),
    };
  }

  private async cityIdAt(lat: number, lng: number) {
    return cityAt(await this.cities.served(), { lat, lng })?.id ?? null;
  }

  /** A fake position is never used to offer orders or track a trip (PRD TRP-12). */
  private async refuseMock(driver: { id: string; name: string }) {
    await this.prisma.alert.createMany({
      data: [{ type: 'MOCK_LOCATION', severity: 'HIGH', subjectType: 'PARTY', subjectId: driver.id, message: `${driver.name}'s phone reported a fake (mock) location`, dedupeKey: mockAlertKey('DRIVER', driver.id, new Date()) }],
      skipDuplicates: true,
    });
    throw new DomainError('MOCK_LOCATION', 'Your phone reports a fake (mock) location. Turn off any location app to go online.', 422);
  }

  async goOnline(user: AuthUser, dto: OnlineDto) {
    const { id: driverId } = await this.driverOf(user);
    if (dto.mock) await this.refuseMock(await this.prisma.party.findUniqueOrThrow({ where: { id: driverId }, select: { id: true, name: true } }));
    const cityId = await this.cityIdAt(dto.lat, dto.lng);
    if (!cityId) throw new DomainError('NOT_IN_SERVICE_AREA', 'You are outside the cities served; go online inside one');

    const { spell, vehicleType } = await this.prisma.$transaction(async (tx) => {
      // One open spell per driver and per vehicle, whatever arrives at once. Statuses are read under the lock: a
      // suspension that commits first is seen here, and one that commits after takes the driver offline again.
      await lockPresence(tx, [driverId, dto.vehicleId]);
      const driver = await tx.party.findUniqueOrThrow({ where: { id: driverId }, select: { status: true, parentId: true } });
      if (driver.status !== 'ACTIVE') throw new DomainError('DRIVER_INACTIVE', `Your account is ${driver.status}`, 403);
      const vehicle = await tx.vehicle.findUnique({
        where: { id: dto.vehicleId },
        select: { id: true, ownerId: true, status: true, vehicleType: true, regNo: true, owner: { select: { status: true } } },
      });
      // A driver drives their own vehicle, or one of the agency they belong to.
      if (!vehicle || (vehicle.ownerId !== driverId && vehicle.ownerId !== driver.parentId)) throw new DomainError('NOT_YOUR_VEHICLE', 'You cannot drive this vehicle', 403);
      if (vehicle.status !== 'ACTIVE') throw new DomainError('VEHICLE_INACTIVE', `Vehicle ${vehicle.regNo} is ${vehicle.status}`);
      if (vehicle.owner.status !== 'ACTIVE') throw new DomainError('OWNER_INACTIVE', `The owner of ${vehicle.regNo} is ${vehicle.owner.status}`, 403);
      const vehicleTaken = await tx.driverPresence.findFirst({ where: { vehicleId: vehicle.id, offlineAt: null, driverId: { not: driverId } }, select: { id: true } });
      if (vehicleTaken) throw new DomainError('VEHICLE_IN_USE', `Vehicle ${vehicle.regNo} is online with another driver`, 409);
      const vehicleTrip = await tx.trip.findFirst({
        where: { vehicleId: vehicle.id, driverId: { not: driverId }, status: { in: [...ACTIVE_TRIP_STATUSES] } },
        select: { tripNo: true },
      });
      if (vehicleTrip) throw new DomainError('VEHICLE_BUSY', `Vehicle ${vehicle.regNo} is on trip ${vehicleTrip.tripNo} with another driver`, 409);
      const busy = await tx.trip.count({ where: { driverId, status: { in: [...ACTIVE_TRIP_STATUSES] } } });

      // Going online again with the same vehicle (a reconnecting app) keeps the spell; another vehicle starts one.
      let open = await tx.driverPresence.findFirst({ where: { driverId, offlineAt: null } });
      if (open && open.vehicleId !== vehicle.id) {
        await tx.driverPresence.update({ where: { id: open.id }, data: { offlineAt: new Date(), offlineReason: 'RESTARTED' } });
        open = null;
      }
      const current = open ?? (await tx.driverPresence.create({ data: { driverId, vehicleId: vehicle.id, vehicleType: vehicle.vehicleType } }));
      await this.r.eval(
        ONLINE_LUA, 2, presenceKey(driverId), ONLINE_SET,
        driverId, current.id, vehicle.id, vehicle.vehicleType, cityId, dto.lat, dto.lng, Date.now(), HASH_TTL_SEC, busy ? '0' : '1',
      );
      return { spell: current, vehicleType: vehicle.vehicleType };
    });

    await this.realtime.publish(['staff'], 'driver-online', { driverId, online: true });
    const { presence } = await this.settings.get();
    return { online: true, presenceId: spell.id, cityId, vehicleType, pingIntervalSec: presence.pingIntervalSec };
  }

  /** The latest position. During the driver's trip in this vehicle it is also the trip's tracking. */
  async ping(user: AuthUser, dto: PositionDto) {
    const driver = await this.driverOf(user);
    if (dto.mock) await this.refuseMock(await this.prisma.party.findUniqueOrThrow({ where: { id: driver.id }, select: { id: true, name: true } }));
    const live = await this.live(driver.id);
    if (!live) throw new DomainError('NOT_ONLINE', 'Go online first', 409);
    const cityId = await this.cityIdAt(dto.lat, dto.lng);
    const trips = await this.prisma.trip.findMany({
      where: { status: { in: [...ACTIVE_TRIP_STATUSES] }, OR: [{ driverId: driver.id }, { vehicleId: live.vehicleId }] },
      select: { id: true, orderId: true, status: true, driverId: true, vehicleId: true, plannedStartAt: true, lastLocationAt: true, order: { select: { customerId: true } } },
      orderBy: { createdAt: 'desc' },
    });
    const now = Date.now();
    const written = await this.r.eval(
      PING_LUA, 1, presenceKey(driver.id),
      driver.id, live.presenceId, cityId ?? '', dto.lat, dto.lng, now, HASH_TTL_SEC, trips.length ? '0' : '1',
    );
    // The spell ended (offline, the sweep, staff) between reading it and writing: the position is not kept.
    if (written !== 1) throw new DomainError('NOT_ONLINE', 'Go online first', 409);

    const trip = trips.find((t) => t.driverId === driver.id && t.vehicleId === live.vehicleId && feedsTracking(t, now));
    const at = new Date(now).toISOString();
    await this.realtime.publish(['staff'], 'driver-position', { driverId: driver.id, vehicleType: live.vehicleType, cityId, lat: dto.lat, lng: dto.lng, at, tripId: trip?.id ?? null });
    if (trip) await this.realtime.publish([`trip:${trip.id}`, `party:${trip.order.customerId}`], 'position', { tripId: trip.id, orderId: trip.orderId, lat: dto.lat, lng: dto.lng, at });
    if (trip && (!trip.lastLocationAt || now - trip.lastLocationAt.getTime() >= TRACK_POINT_MIN_MS)) {
      const at = new Date(now);
      await this.prisma.locationPoint.create({ data: { tripId: trip.id, recordedAt: at, lat: dto.lat, lng: dto.lng, speedKmph: dto.speedKmph ?? null, source: 'APP' } });
      await this.prisma.trip.updateMany({
        where: { id: trip.id, OR: [{ lastLocationAt: null }, { lastLocationAt: { lt: at } }] },
        data: { lastLat: dto.lat, lastLng: dto.lng, lastLocationAt: at },
      });
    }
    return { online: true, cityId, inServiceArea: !!cityId, tripId: trip?.id ?? null };
  }

  async goOffline(user: AuthUser) {
    const driver = await this.driverOf(user);
    await this.takeOffline(driver.id, 'DRIVER');
    return { online: false };
  }

  /**
   * Ends the driver's spell and removes them from the live sets, under the driver's lock. Safe to call when they are
   * not online. With a guard it may leave them alone; it says whether it took them offline.
   */
  async takeOffline(driverId: string, reason: OfflineReason, guard: OfflineGuard = {}): Promise<boolean> {
    const guarded = guard.staleBefore != null || !!guard.closedSpell;
    const taken = await this.prisma.$transaction(async (tx) => {
      await lockPresence(tx, [driverId]);
      if (guard.closedSpell && (await tx.driverPresence.count({ where: { id: guard.closedSpell, offlineAt: null } }))) return false;
      const removed = await this.r.eval(OFFLINE_LUA, 2, presenceKey(driverId), ONLINE_SET, driverId, guard.staleBefore ?? '', guard.closedSpell ?? '');
      if (guarded && removed !== 1) return false;
      await tx.driverPresence.updateMany({ where: { driverId, offlineAt: null }, data: { offlineAt: new Date(), offlineReason: reason } });
      return true;
    });
    if (taken) await this.realtime.publish(['staff'], 'driver-online', { driverId, online: false });
    return taken;
  }

  /** A suspended party is offered nothing more: itself if a driver, its drivers if an agency, anyone in its vehicles. */
  async takePartyOffline(partyId: string, reason: OfflineReason) {
    const vehicles = await this.prisma.vehicle.findMany({ where: { ownerId: partyId }, select: { id: true } });
    const [drivers, inVehicles] = await Promise.all([
      this.prisma.party.findMany({ where: { OR: [{ id: partyId }, { parentId: partyId }], roles: { has: 'DRIVER' } }, select: { id: true } }),
      this.prisma.driverPresence.findMany({ where: { offlineAt: null, vehicleId: { in: vehicles.map((v) => v.id) } }, select: { driverId: true } }),
    ]);
    for (const id of new Set([...drivers.map((d) => d.id), ...inVehicles.map((p) => p.driverId)])) await this.takeOffline(id, reason);
  }

  async staffOffline(driverId: string) {
    const party = await this.prisma.party.findUnique({ where: { id: driverId }, select: { roles: true } });
    if (!party || !party.roles.includes('DRIVER')) throw notFound('Driver');
    await this.takeOffline(driverId, 'STAFF');
    return { online: false };
  }

  async me(user: AuthUser) {
    const driver = await this.driverOf(user);
    const live = await this.live(driver.id);
    return live ? { online: true, ...this.view(live) } : { online: false };
  }

  private view(l: LivePresence) {
    return { driverId: l.driverId, vehicleId: l.vehicleId, vehicleType: l.vehicleType, cityId: l.cityId, lat: l.lat, lng: l.lng, at: new Date(l.at) };
  }

  /**
   * Online, fresh drivers of the vehicle type within the radius of a point, nearest first, leaving out anyone whose
   * driver or vehicle is on an active trip (TRD 16.4). Dispatch filters further (compliance, cash limit). Looks further
   * out when the nearest are all unusable; removes members whose live entry is gone or says otherwise. `exclude` leaves
   * drivers out before the limit applies (dispatch: those already asked, or holding another offer).
   */
  async nearby(q: { lat: number; lng: number; vehicleType: string; radiusM: number; limit?: number; cityId?: string | null; exclude?: ReadonlySet<string> }): Promise<NearbyDriver[]> {
    const cityId = q.cityId ?? (await this.cityIdAt(q.lat, q.lng));
    if (!cityId) return [];
    const key = geoKey(cityId, q.vehicleType);
    const limit = Math.min(q.limit ?? 20, MAX_NEARBY);
    const { presence } = await this.settings.get();
    let count = limit * 3;
    for (;;) {
      const raw = (await this.r.geosearch(key, 'FROMLONLAT', q.lng, q.lat, 'BYRADIUS', q.radiusM, 'm', 'ASC', 'COUNT', count, 'WITHDIST')) as [string, string][];
      const found = (await this.freeAmong(raw, key, cityId, q.vehicleType, Date.now() - presence.timeoutSec * 1000)).filter((x) => !q.exclude?.has(x.driverId));
      if (found.length >= limit || raw.length < count || count >= MAX_SCAN) return found.slice(0, limit);
      count = Math.min(count * 4, MAX_SCAN);
    }
  }

  private async freeAmong(raw: [string, string][], key: string, cityId: string, vehicleType: string, freshAfter: number): Promise<NearbyDriver[]> {
    if (raw.length === 0) return [];
    const lives = await Promise.all(raw.map(async ([driverId, dist]) => ({ driverId, live: await this.live(driverId), distanceM: Math.round(Number(dist)) })));
    const orphans = new Set(lives.filter((x) => !x.live || x.live.cityId !== cityId || x.live.vehicleType !== vehicleType).map((x) => x.driverId));
    if (orphans.size) await this.r.zrem(key, ...orphans);
    const fresh = lives.filter((x): x is { driverId: string; live: LivePresence; distanceM: number } => !!x.live && !orphans.has(x.driverId) && x.live.at >= freshAfter);
    if (fresh.length === 0) return [];
    const busy = await this.prisma.trip.findMany({
      where: {
        status: { in: [...ACTIVE_TRIP_STATUSES] },
        OR: [{ driverId: { in: fresh.map((x) => x.driverId) } }, { vehicleId: { in: fresh.map((x) => x.live.vehicleId) } }],
      },
      select: { driverId: true, vehicleId: true },
    });
    const busyDrivers = new Set(busy.map((b) => b.driverId));
    const busyVehicles = new Set(busy.map((b) => b.vehicleId));
    return fresh.filter((x) => !busyDrivers.has(x.driverId) && !busyVehicles.has(x.live.vehicleId)).map((x) => ({ ...x.live, distanceM: x.distanceM }));
  }

  /** Online drivers for the console, with how fresh each position is. */
  async online(q: OnlineQuery) {
    const ids = await this.r.smembers(ONLINE_SET);
    const lives = (await Promise.all(ids.map((id) => this.live(id)))).filter((l): l is LivePresence => !!l);
    const shown = lives.filter((l) => (!q.cityId || l.cityId === q.cityId) && (!q.vehicleType || l.vehicleType === q.vehicleType));
    const parties = await this.prisma.party.findMany({ where: { id: { in: shown.map((l) => l.driverId) } }, select: { id: true, name: true } });
    const names = new Map(parties.map((p) => [p.id, p.name]));
    const { presence } = await this.settings.get();
    const now = Date.now();
    return shown
      .map((l) => ({ ...this.view(l), name: names.get(l.driverId) ?? null, ageSec: Math.round((now - l.at) / 1000), stale: now - l.at > presence.timeoutSec * 1000 }))
      .sort((a, b) => a.ageSec - b.ageSec);
  }

  /**
   * Takes offline every driver silent past the timeout, and repairs what a crash between the database and Redis can
   * leave: a live entry on a closed spell, and an open spell with no live entry (a Redis restart). Runs every minute;
   * `now` lets tests move the clock.
   */
  async sweep(now = new Date()) {
    const { presence } = await this.settings.get();
    const staleBefore = now.getTime() - presence.timeoutSec * 1000;
    let timedOut = 0;
    const ids = await this.r.smembers(ONLINE_SET);
    for (const id of ids) {
      if (await this.takeOffline(id, 'TIMEOUT', { staleBefore })) timedOut++;
    }
    const lives = (await Promise.all(ids.map((id) => this.live(id)))).filter((l): l is LivePresence => !!l);
    const open = await this.prisma.driverPresence.findMany({ where: { id: { in: lives.map((l) => l.presenceId) }, offlineAt: null }, select: { id: true } });
    const openIds = new Set(open.map((p) => p.id));
    for (const l of lives) {
      if (!openIds.has(l.presenceId)) await this.takeOffline(l.driverId, 'TIMEOUT', { closedSpell: l.presenceId });
    }
    const unlisted = await this.prisma.driverPresence.findMany({ where: { offlineAt: null, onlineAt: { lt: now } }, select: { id: true, driverId: true } });
    for (const p of unlisted) {
      await this.prisma.$transaction(async (tx) => {
        await lockPresence(tx, [p.driverId]);
        if ((await this.live(p.driverId))?.presenceId === p.id) return;
        await tx.driverPresence.updateMany({ where: { id: p.id, offlineAt: null }, data: { offlineAt: now, offlineReason: 'TIMEOUT' } });
      });
    }
    return { timedOut };
  }

  @Cron('* * * * *')
  async scheduledSweep() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      const { timedOut } = await this.sweep();
      if (timedOut) this.logger.log(`${timedOut} silent driver(s) taken offline`);
    } catch (err) {
      this.logger.error(`Presence sweep failed: ${(err as Error).message}`);
    }
  }
}

@Controller('presence')
export class PresenceController {
  constructor(private readonly presence: PresenceService) {}

  /** Owner-drivers log in as suppliers; agencies without a driver role are refused inside. */
  @Post('online')
  @HttpCode(200)
  @Roles(Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'presence-online', limit: 30, windowSec: 600, by: 'user' })
  online(@CurrentUser() user: AuthUser, @Body() dto: OnlineDto) {
    return this.presence.goOnline(user, dto);
  }

  @Post('ping')
  @HttpCode(200)
  @Roles(Role.DRIVER, Role.SUPPLIER)
  // Every few seconds while online; generous, but a runaway app is capped.
  @RateLimit({ name: 'presence-ping', limit: 60, windowSec: 60, by: 'user' })
  ping(@CurrentUser() user: AuthUser, @Body() dto: PositionDto) {
    return this.presence.ping(user, dto);
  }

  @Post('offline')
  @HttpCode(200)
  @Roles(Role.DRIVER, Role.SUPPLIER)
  offline(@CurrentUser() user: AuthUser) {
    return this.presence.goOffline(user);
  }

  @Get('me')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  me(@CurrentUser() user: AuthUser) {
    return this.presence.me(user);
  }

  @Get('vehicles')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  vehicles(@CurrentUser() user: AuthUser) {
    return this.presence.myVehicles(user);
  }

  @Get('drivers')
  @Roles(Role.ADMIN, Role.OPS, Role.SUPPLY)
  list(@Query() q: OnlineQuery) {
    return this.presence.online(q);
  }

  @Get('nearby')
  @Roles(Role.ADMIN, Role.OPS)
  nearby(@Query() q: NearbyQuery) {
    return this.presence.nearby({ lat: q.lat, lng: q.lng, vehicleType: q.vehicleType, radiusM: q.radiusM ?? 5000 });
  }

  @Post('drivers/:id/offline')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  forceOffline(@Param('id', ParseUUIDPipe) id: string) {
    return this.presence.staffOffline(id);
  }
}
