import { Controller, Get, HttpCode, Injectable, Logger, OnModuleDestroy, Param, Post, Query, Req, Res } from '@nestjs/common';
import { Prisma, Role, TripStatus } from '@prisma/client';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { Request, Response } from 'express';
import { AuthUser, CurrentUser, Public, Roles } from '../common/auth';
import { randomToken } from '../common/crypto';
import { DomainError, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { RealtimeService, RtEvent } from '../common/realtime.service';
import { RedisService } from '../common/redis.service';

const TICKET_TTL_SEC = 60;
const HEARTBEAT_MS = 20_000;
/** A signed-in stream ends after this; the app reconnects with a new ticket, which checks the login again. */
const MAX_STREAM_MS = 30 * 60_000;
const MAX_STREAMS_PER_USER = 5;
const MAX_STREAMS_PER_LINK = 10;
const MAX_STREAMS = 2000;
/** A client that stops reading is cut off once this much is waiting for it, instead of filling the server's memory. */
const MAX_BUFFERED_BYTES = 1_000_000;
/**
 * Trip status changes are read back this far, on the database's clock, so a transaction that commits late (or a
 * replica whose clock is a little off) is still announced. Each change is announced once.
 */
const TAIL_LOOKBACK_SEC = 120;
const TAIL_EVERY_MS = 1000;
const TAIL_PAGE = 1000;

const STAFF_STREAM: Role[] = [Role.ADMIN, Role.OPS, Role.SUPPLY];
const PARTY_STREAM: Role[] = [Role.DRIVER, Role.SUPPLIER, Role.CUSTOMER];

interface Ticket {
  userId: string;
  role: Role;
  partyId: string | null;
}

/** Decides what one connection is sent, and in what shape; null leaves a message out. */
type Shape = (e: RtEvent) => RtEvent | null;

interface StreamSpec {
  /** Counts this login's or link's open streams. */
  key: string;
  maxPerKey: number;
  topics: string[];
  shape: Shape;
  lifetimeMs: number;
  /** Asked every `StreamService.recheckMs`; the stream ends when it answers false. */
  allowed: () => Promise<boolean>;
}

class StreamQuery {
  @IsString() @MaxLength(100) ticket: string;
  /** Staff only: positions of drivers in this city alone. */
  @IsOptional() @IsUUID() cityId?: string;
}

/** Only these fields of each event leave the server, per audience. */
function pick(data: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]]));
}

const SHAPES: Record<'staff' | 'driver' | 'customer' | 'public', Record<string, string[]>> = {
  staff: {
    trip: ['tripId', 'orderId', 'status'], dispatch: ['orderId', 'status'],
    'driver-position': ['driverId', 'vehicleType', 'cityId', 'lat', 'lng', 'at', 'tripId'], 'driver-online': ['driverId', 'online'],
  },
  driver: { trip: ['tripId', 'status'], offer: ['offerId', 'status'] },
  customer: { trip: ['orderId', 'status'], position: ['orderId', 'lat', 'lng', 'at'] },
  public: { trip: ['status'], position: ['lat', 'lng', 'at'] },
};

const shapeFor = (audience: keyof typeof SHAPES, filter?: (e: RtEvent) => boolean): Shape => (e) => {
  const keys = SHAPES[audience][e.event];
  if (!keys || (filter && !filter(e))) return null;
  return { event: e.event, data: pick(e.data, keys) };
};

interface TailRow {
  id: string;
  createdAt: Date;
  toStatus: TripStatus;
  tripId: string;
  orderId: string;
  /** Null on a carrier's trip. */
  driverId: string | null;
  supplierId: string;
  customerId: string;
}

/**
 * Live updates to the console, the driver app, the booking app and tracking links (PRD DSP-5, BKG-4; TRD 16.4), as
 * Server-Sent Events. A signed-in client first asks for a one-time ticket, then opens the stream with it (browsers
 * cannot send a token header on an event stream, and a ticket keeps tokens out of URLs and logs). Tracking links open
 * their own stream with the link's token.
 */
@Injectable()
export class StreamService implements OnModuleDestroy {
  /** How often an open stream checks that its login or link is still allowed. Tests shorten it. */
  static recheckMs = 60_000;

  private readonly logger = new Logger('Stream');
  private readonly perKey = new Map<string, number>();
  private open = 0;
  private tailReady: Promise<void> | null = null;
  private tailTimer: NodeJS.Timeout | null = null;
  private tailing = false;
  private destroyed = false;
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly realtime: RealtimeService,
  ) {}

  async issueTicket(user: AuthUser) {
    const row = await this.prisma.user.findUnique({ where: { id: user.id }, select: { active: true, role: true, partyId: true } });
    if (!row?.active) throw new DomainError('UNAUTHENTICATED', 'Sign in again', 401);
    // The role on record decides, not the one in the token, which may predate a change.
    if (!STAFF_STREAM.includes(row.role) && !PARTY_STREAM.includes(row.role)) throw forbidden('This role has no live updates');
    if (PARTY_STREAM.includes(row.role) && !row.partyId) throw forbidden('This login has no account to follow');
    const ticket = randomToken(24);
    const value: Ticket = { userId: user.id, role: row.role, partyId: row.partyId };
    await this.redis.client.set(`stream-ticket:${ticket}`, JSON.stringify(value), 'EX', TICKET_TTL_SEC);
    return { ticket, expiresInSec: TICKET_TTL_SEC };
  }

  private async redeem(ticket: string): Promise<Ticket> {
    const raw = await this.redis.client.getdel(`stream-ticket:${ticket}`);
    if (!raw) throw new DomainError('BAD_TICKET', 'Ask for a new stream ticket', 401);
    return JSON.parse(raw) as Ticket;
  }

  /** The login is still active, with the same role and account, and that account is not suspended (or erased). */
  private async loginStillAllowed(t: Ticket) {
    const row = await this.prisma.user.findUnique({ where: { id: t.userId }, select: { active: true, role: true, partyId: true, party: { select: { status: true } } } });
    return !!row && row.active && row.role === t.role && row.partyId === t.partyId && row.party?.status !== 'SUSPENDED';
  }

  async openSignedIn(q: StreamQuery, req: Request, res: Response) {
    const t = await this.redeem(q.ticket);
    const base = { key: `user:${t.userId}`, maxPerKey: MAX_STREAMS_PER_USER, lifetimeMs: MAX_STREAM_MS, allowed: () => this.loginStillAllowed(t) };
    if (STAFF_STREAM.includes(t.role)) {
      const inCity = (e: RtEvent) => !q.cityId || e.event !== 'driver-position' || e.data.cityId === q.cityId;
      return this.serve(req, res, { ...base, topics: ['staff'], shape: shapeFor('staff', inCity) });
    }
    const audience = t.role === Role.CUSTOMER ? 'customer' : 'driver';
    return this.serve(req, res, { ...base, topics: [`party:${t.partyId}`], shape: shapeFor(audience) });
  }

  async openTracking(token: string, req: Request, res: Response) {
    const live = async () => {
      const trip = await this.prisma.trip.findUnique({ where: { trackingToken: token }, select: { id: true, trackingExpiresAt: true } });
      return trip && (!trip.trackingExpiresAt || trip.trackingExpiresAt > new Date()) ? trip : null;
    };
    const trip = await live();
    if (!trip) throw notFound('Tracking link');
    const until = trip.trackingExpiresAt ? Math.min(trip.trackingExpiresAt.getTime() - Date.now(), MAX_STREAM_MS) : MAX_STREAM_MS;
    // A cancelled or closed trip's link expires at once, so the check also ends the stream when the trip ends.
    return this.serve(req, res, {
      key: `link:${trip.id}`, maxPerKey: MAX_STREAMS_PER_LINK, topics: [`trip:${trip.id}`], shape: shapeFor('public'),
      lifetimeMs: until, allowed: async () => !!(await live()),
    });
  }

  /** Writes one event stream until the client leaves, its time is up, or it is no longer allowed. */
  private async serve(req: Request, res: Response, spec: StreamSpec) {
    if (this.open >= MAX_STREAMS) throw new DomainError('BUSY', 'Too many live connections; try again shortly', 503);
    if ((this.perKey.get(spec.key) ?? 0) >= spec.maxPerKey) throw new DomainError('TOO_MANY_STREAMS', 'Too many live connections for this login or link', 429);
    this.open++;
    this.perKey.set(spec.key, (this.perKey.get(spec.key) ?? 0) + 1);

    let closed = false;
    const unsubs: Array<() => void> = [];
    const timers: NodeJS.Timeout[] = [];
    const release = () => {
      if (closed) return false;
      closed = true;
      timers.forEach((t) => clearInterval(t));
      unsubs.forEach((u) => u());
      this.open--;
      const left = (this.perKey.get(spec.key) ?? 1) - 1;
      if (left > 0) this.perKey.set(spec.key, left);
      else this.perKey.delete(spec.key);
      return true;
    };
    const close = () => {
      if (release()) res.end();
    };
    req.on('close', close);
    const write = (chunk: string) => {
      if (closed) return;
      res.write(chunk);
      if (res.writableLength > MAX_BUFFERED_BYTES) close();
    };
    const send = (e: RtEvent) => {
      const shaped = spec.shape(e);
      if (shaped) write(`event: ${shaped.event}\ndata: ${JSON.stringify(shaped.data)}\n\n`);
    };

    // Listen before answering, so a failure is still an ordinary error response and nothing is left behind.
    try {
      await this.startTail();
      for (const topic of spec.topics) {
        const unsub = await this.realtime.subscribe(topic, send);
        if (closed) unsub();
        else unsubs.push(unsub);
      }
    } catch (err) {
      release();
      this.logger.warn(`Live updates unavailable: ${(err as Error).message}`);
      throw new DomainError('BUSY', 'Live updates are unavailable; try again shortly', 503);
    }
    if (closed) return; // the client left while we were getting ready

    timers.push(setInterval(() => write(': keep-alive\n\n'), HEARTBEAT_MS));
    timers.push(setTimeout(close, Math.max(spec.lifetimeMs, 1000)));
    timers.push(setInterval(() => {
      spec.allowed().then((ok) => ok || close(), (err: Error) => this.logger.warn(`Stream check failed: ${err.message}`));
    }, StreamService.recheckMs));

    res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    // Reload now: anything that changed before this moment is not sent again.
    write(`retry: 3000\nevent: ready\ndata: {}\n\n`);
  }

  // ---------- trip status changes, read from the database by every replica for its own streams ----------

  /** Starts reading trip changes with the first stream; resolves once changes already made will not be announced. */
  private startTail(): Promise<void> {
    this.tailReady ??= this.tail(true).then(
      () => {
        if (!this.destroyed) this.tailTimer = setInterval(() => void this.tail(false).catch((err: Error) => this.logger.warn(`Reading trip changes failed: ${err.message}`)), TAIL_EVERY_MS);
      },
      (err: unknown) => {
        this.tailReady = null;
        throw err;
      },
    );
    return this.tailReady;
  }

  /**
   * Announces trip status changes once each. Reading committed `TripEvent` rows (rather than announcing inside the
   * transaction that changes a trip) means a change that rolls back is never announced, and one is never announced
   * before a client could read it. The first read only marks what is already there as seen.
   */
  private async tail(prime: boolean) {
    if (this.tailing) return;
    this.tailing = true;
    try {
      const now = Date.now();
      let after: { createdAt: Date; id: string } | null = null;
      for (;;) {
        const rows: TailRow[] = await this.prisma.$queryRaw<TailRow[]>`
          SELECT e."id", e."createdAt", e."toStatus", t."id" AS "tripId", t."orderId", t."driverId", t."supplierId", o."customerId"
          FROM "TripEvent" e JOIN "Trip" t ON t."id" = e."tripId" JOIN "Order" o ON o."id" = t."orderId"
          WHERE e."type" = 'STATE_CHANGE' AND e."createdAt" >= now() - make_interval(secs => ${TAIL_LOOKBACK_SEC})
            ${after ? Prisma.sql`AND (e."createdAt", e."id") > (${after.createdAt}, ${after.id})` : Prisma.empty}
          ORDER BY e."createdAt", e."id"
          LIMIT ${TAIL_PAGE}`;
        for (const e of rows) {
          if (this.seen.has(e.id)) continue;
          this.seen.set(e.id, now);
          if (prime) continue;
          this.realtime.deliverLocal(
            ['staff', `trip:${e.tripId}`, ...(e.driverId ? [`party:${e.driverId}`] : []), `party:${e.supplierId}`, `party:${e.customerId}`],
            { event: 'trip', data: { tripId: e.tripId, orderId: e.orderId, status: e.toStatus } },
          );
        }
        if (rows.length < TAIL_PAGE) break;
        after = rows[rows.length - 1];
      }
      for (const [id, at] of this.seen) if (at < now - 2 * TAIL_LOOKBACK_SEC * 1000) this.seen.delete(id);
    } finally {
      this.tailing = false;
    }
  }

  onModuleDestroy() {
    this.destroyed = true;
    if (this.tailTimer) clearInterval(this.tailTimer);
    this.tailTimer = null;
  }
}

@Controller('stream')
export class StreamController {
  constructor(private readonly streams: StreamService) {}

  @Post('tickets')
  @HttpCode(200)
  @Roles(...Object.values(Role))
  @RateLimit({ name: 'stream-ticket', limit: 30, windowSec: 60, by: 'user' })
  ticket(@CurrentUser() user: AuthUser) {
    return this.streams.issueTicket(user);
  }

  /**
   * Opening needs a ticket, and tickets are limited per login, so the per-address limit here is only a flood backstop:
   * many phones share one address on Indian mobile networks.
   */
  @Get()
  @Public()
  @RateLimit({ name: 'stream-open', limit: 600, windowSec: 60 })
  open(@Query() q: StreamQuery, @Req() req: Request, @Res() res: Response) {
    return this.streams.openSignedIn(q, req, res);
  }

  @Get('track/:token')
  @Public()
  @RateLimit({ name: 'stream-track', limit: 300, windowSec: 60 })
  track(@Param('token') token: string, @Req() req: Request, @Res() res: Response) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw notFound('Tracking link');
    return this.streams.openTracking(token, req, res);
  }
}
