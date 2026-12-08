import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Prisma, Role, WebhookDeliveryStatus } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import * as http from 'node:http';
import { BlockList, isIP } from 'node:net';
import * as https from 'node:https';
import { ApiClientPrincipal, AuthUser, CurrentClient, CurrentUser, PlatformClient, Roles } from '../common/auth';
import { decryptField, encryptField } from '../common/crypto';
import { PageQuery, paging } from '../common/dto';
import { DomainError, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { SettingsService } from './settings';
import {
  ROTATION_OVERLAP_DEFAULT_HOURS, ROTATION_OVERLAP_MAX_HOURS, WEBHOOK_EVENTS, type WebhookEventType, delivered, endpointUrlProblem, isPrivateAddress,
  newWebhookSecret, nextAttemptAt, overlapUntil, signWebhookAll, subscribes,
} from '../domain/webhooks';

type Tx = Prisma.TransactionClient;

const TICK_MS = 5_000;
const BATCH = 50;
const PARALLEL = 10;
const TIMEOUT_MS = 10_000;
/** The longest one request may take in all, so a receiver that trickles bytes cannot hold the worker (review of L33). */
const DEADLINE_MS = 15_000;
const PURGE_EVERY_MS = 60 * 60_000;
const STUCK_SENDING_MS = 2 * 60_000;
const PURGE_BATCH = 1000;
/** Kept from the receiver's answer for the delivery log. */
const ANSWER_CHARS = 500;
const MAX_ENDPOINTS_PER_CLIENT = 5;

// ---------- DTOs ----------

class EndpointDto {
  @IsString() @MaxLength(500) url: string;
  @IsOptional() @IsArray() @ArrayMaxSize(WEBHOOK_EVENTS.length) @IsIn(WEBHOOK_EVENTS, { each: true }) events?: string[];
}

class UpdateEndpointDto {
  @IsOptional() @IsString() @MaxLength(500) url?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(WEBHOOK_EVENTS.length) @IsIn(WEBHOOK_EVENTS, { each: true }) events?: string[];
  @IsOptional() @IsBoolean() active?: boolean;
}

class RotateDto {
  /** How long the old secret keeps signing beside the new one, so the receiver can switch without losing messages; 0 stops it at once. */
  // Left out for the default; null is refused rather than read as the default, which a caller meaning 0 would not expect.
  @ValidateIf((_, v) => v !== undefined) @IsInt() @Min(0) @Max(ROTATION_OVERLAP_MAX_HOURS) keepOldSecretHours?: number;
}

class DeliveryQuery extends PageQuery {
  @IsOptional() @IsEnum(WebhookDeliveryStatus) status?: WebhookDeliveryStatus;
}

// ---------- sending ----------

interface Answer { status: number | null; body: string; error: string | null }

/** This machine: the only private address a webhook may go to, and only outside production (development receivers, tests). */
const LOOPBACK = (() => {
  const list = new BlockList();
  list.addSubnet('127.0.0.0', 8, 'ipv4');
  list.addAddress('::1', 'ipv6');
  return list;
})();
/** Also matches an IPv4-mapped IPv6 loopback in either spelling, as the URL parser writes it in hex. */
const isLoopback = (ip: string): boolean => {
  const kind = isIP(ip);
  return kind === 4 ? LOOPBACK.check(ip, 'ipv4') : kind === 6 ? LOOPBACK.check(ip, 'ipv6') : false;
};

/**
 * POSTs a JSON body without following redirects. The host name is looked up once, here, and the connection made to the
 * address checked: a name that resolves to this server's own network is refused (outside production, this machine itself
 * is allowed when `allowLoopback`; other private ranges never are, as platforms choose their own addresses: review of
 * L38), so a lookup cannot be switched between the check and the connection.
 */
export function postJson(url: string, headers: Record<string, string>, body: string, allowLoopback: boolean, deadlineMs = DEADLINE_MS): Promise<Answer> {
  return new Promise((resolve) => {
    const target = new URL(url);
    // An address written in the URL is never looked up, so it is checked here (review of L33).
    const literal = target.hostname.replace(/^\[|\]$/g, '');
    const refusedAt = (ip: string) => isPrivateAddress(ip) && !(allowLoopback && isLoopback(ip));
    if (isIP(literal) && refusedAt(literal)) return resolve({ status: null, body: '', error: 'The address is on a private network' });
    const lib = target.protocol === 'https:' ? https : http;
    const lookup = (host: string, opts: object, cb: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void) => {
      dnsLookup(host, { all: true }, (err, addresses) => {
        if (err) return cb(err, []);
        const refused = addresses.some((a) => refusedAt(a.address));
        if (refused) return cb(Object.assign(new Error('The address is on a private network'), { code: 'EPRIVATE' }), []);
        if ((opts as { all?: boolean }).all) return cb(null, addresses);
        cb(null, addresses[0].address, addresses[0].family);
      });
    };
    const req = lib.request(
      target,
      { method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body).toString(), 'user-agent': 'logistics-webhooks/1' }, timeout: TIMEOUT_MS, lookup },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          if (text.length < ANSWER_CHARS) text += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? null, body: text.slice(0, ANSWER_CHARS), error: null }));
        res.on('error', (e) => resolve({ status: res.statusCode ?? null, body: text.slice(0, ANSWER_CHARS), error: e.message }));
      },
    );
    req.on('timeout', () => req.destroy(new Error(`No answer in ${TIMEOUT_MS / 1000} s`)));
    const deadline = setTimeout(() => req.destroy(new Error(`Not finished in ${deadlineMs / 1000} s`)), deadlineMs);
    req.on('close', () => clearTimeout(deadline));
    req.on('error', (e) => resolve({ status: null, body: '', error: e.message.slice(0, ANSWER_CHARS) }));
    req.end(body);
  });
}

// ---------- writing events (inside the caller's transaction) ----------

/**
 * Records an event about an order for the platform that booked it, if any, in the caller's transaction (the outbox):
 * `data` is added to the order's own references. Nothing is written when the order did not come from a platform or no
 * endpoint takes this type. `withStatus` adds the order's status, for events about the order itself.
 */
export async function recordOrderEvent(tx: Tx, orderId: string, type: WebhookEventType, data: Record<string, unknown> = {}, withStatus = false) {
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { apiClientId: true, orderNo: true, externalRef: true, status: true, hub: { select: { code: true } } } });
  if (!order?.apiClientId) return null;
  const ref = { orderNo: order.orderNo, externalRef: order.externalRef, hubCode: order.hub?.code ?? null, ...(withStatus ? { status: order.status } : {}) };
  return recordEvent(tx, order.apiClientId, type, { order: ref, ...data }, orderId);
}

async function recordEvent(tx: Tx, clientId: string, type: WebhookEventType, data: Record<string, unknown>, orderId: string | null, onlyEndpointId?: string) {
  const endpoints = await tx.webhookEndpoint.findMany({ where: { clientId, active: true, ...(onlyEndpointId ? { id: onlyEndpointId } : {}) }, select: { id: true, events: true } });
  const to = onlyEndpointId ? endpoints : endpoints.filter((e) => subscribes(e.events, type));
  if (to.length === 0) return null;
  const now = new Date();
  const id = randomUUID();
  // Taken here, after the change it reports was written: a later change to the same order waits for this one's row
  // locks (the trip's guarded move, the order's update), so it takes a higher number.
  const [{ seq }] = await tx.$queryRaw<{ seq: bigint }[]>`SELECT nextval(pg_get_serial_sequence('"WebhookEvent"', 'sequence')) AS seq`;
  const sequence = Number(seq);
  // The body names its own event id, so a receiver can quote it when asking about a delivery; the sequence lets it
  // skip an event older than one it already applied (a retry arriving late).
  const payload = { type, timestamp: now.toISOString(), sequence, data: { eventId: id, ...data } } as Prisma.InputJsonObject;
  await tx.webhookEvent.create({ data: { id, clientId, type, orderId, sequence, payload } });
  await tx.webhookDelivery.createMany({ data: to.map((e) => ({ eventId: id, endpointId: e.id, nextAttemptAt: now })) });
  return id;
}

// ---------- the service ----------

const ENDPOINT_SELECT = { id: true, clientId: true, url: true, events: true, active: true, offByOperator: true, previousSecretUntil: true, createdAt: true, updatedAt: true } satisfies Prisma.WebhookEndpointSelect;

/**
 * Status webhooks to platforms and storefronts (PRD CHN-4, STF-2; task L33). An event is written in the same transaction
 * as the change it reports, with one delivery per endpoint that takes it; a worker sends due deliveries, signed in the
 * Standard Webhooks format, and tries failures again on the standard schedule. Staff read the delivery log and send an
 * event again. Polling (GET platform/orders/:ref/events) stays available.
 */
@Injectable()
export class WebhooksService {
  private readonly logger = new Logger('Webhooks');
  private ticking = false;
  private purgedAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsService,
  ) {}

  private get production() {
    return this.config.env === 'production';
  }

  // ---- the worker ----

  @Interval(TICK_MS)
  async tick() {
    if (this.config.env === 'test' || this.ticking) return;
    this.ticking = true;
    try {
      await this.runDue();
    } catch (err) {
      this.logger.error(`Webhook worker failed: ${(err as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }

  /** Sends the deliveries due, frees ones stuck mid-send by a crash, and drops events past the retention period. */
  async runDue(now = new Date()) {
    await this.prisma.webhookDelivery.updateMany({ where: { status: 'SENDING', updatedAt: { lt: new Date(now.getTime() - STUCK_SENDING_MS) } }, data: { status: 'PENDING', nextAttemptAt: now } });
    // Claimed under SKIP LOCKED, so two workers (two API containers) never send the same delivery.
    const claimed = await this.prisma.$queryRaw<{ id: string; endpointId: string; orderId: string | null }[]>`
      WITH c AS (
        UPDATE "WebhookDelivery" SET status = 'SENDING', "updatedAt" = now()
        WHERE id IN (
          SELECT id FROM "WebhookDelivery" WHERE status = 'PENDING' AND "nextAttemptAt" <= ${now}
          ORDER BY "createdAt" ASC LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
        )
        RETURNING id, "eventId", "endpointId", "createdAt"
      )
      SELECT c.id, c."endpointId", e."orderId" FROM c JOIN "WebhookEvent" e ON e.id = c."eventId" ORDER BY e.sequence ASC`;
    // One order's events to one endpoint go one after another, in sequence (events written in one transaction share
    // their time: review of L38), so a receiver that answers at once sees them in order; different orders and endpoints
    // go side by side. A retried event can still arrive after a later one: receivers compare trip events' `sequence`.
    const groups = new Map<string, string[]>();
    for (const d of claimed) {
      const key = `${d.endpointId}:${d.orderId ?? d.id}`;
      groups.set(key, [...(groups.get(key) ?? []), d.id]);
    }
    const queues = [...groups.values()];
    let sent = 0;
    for (let i = 0; i < queues.length; i += PARALLEL) {
      const results = await Promise.all(queues.slice(i, i + PARALLEL).map(async (ids) => {
        let ok = 0;
        for (const id of ids) {
          try {
            if (await this.send(id, now)) ok++;
          } catch (err) {
            // Left in SENDING; the stuck-delivery sweep puts it back. The rest of the batch goes on.
            this.logger.error(`Webhook delivery ${id} failed: ${(err as Error).message}`);
          }
        }
        return ok;
      }));
      sent += results.reduce((a, b) => a + b, 0);
    }
    return { tried: claimed.length, sent, purged: await this.purge(now) };
  }

  /** Drops events past the retention period, at most hourly per worker (review of L33). */
  private async purge(now: Date): Promise<number> {
    if (now.getTime() - this.purgedAt < PURGE_EVERY_MS) return 0;
    this.purgedAt = now.getTime();
    // Events and their delivery log are kept `webhooks.retentionDays`, then dropped (L46).
    const { webhooks } = await this.settings.get();
    const old = await this.prisma.webhookEvent.findMany({ where: { createdAt: { lt: new Date(now.getTime() - webhooks.retentionDays * 86_400_000) } }, take: PURGE_BATCH, select: { id: true } });
    if (old.length) await this.prisma.webhookEvent.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    return old.length;
  }

  /** One attempt at one claimed delivery. Never throws: the outcome is written to the delivery. */
  private async send(id: string, now: Date): Promise<boolean> {
    // Renews the claim just before sending, so a delivery waiting behind others of its order is not taken for stuck.
    const renewed = await this.prisma.webhookDelivery.updateMany({ where: { id, status: 'SENDING' }, data: { updatedAt: new Date() } });
    if (renewed.count !== 1) return false;
    const d = await this.prisma.webhookDelivery.findUnique({ where: { id }, include: { event: true, endpoint: true } });
    if (!d) return false;
    const attempts = d.attempts + 1;
    let answer: Answer;
    if (!d.endpoint.active) {
      answer = { status: null, body: '', error: 'The endpoint is switched off' };
    } else {
      const body = JSON.stringify(d.event.payload);
      const msgId = `msg_${d.event.id}`;
      const ts = Math.floor(Date.now() / 1000);
      const secrets = this.signingSecrets(d.endpoint, new Date());
      answer = secrets
        ? await postJson(d.endpoint.url, { 'webhook-id': msgId, 'webhook-timestamp': String(ts), 'webhook-signature': signWebhookAll(secrets, msgId, ts, body) }, body, !this.production)
        : { status: null, body: '', error: 'The signing secret could not be read: rotate it' };
    }
    const ok = answer.status != null && delivered(answer.status);
    const retry = ok || !d.endpoint.active ? null : nextAttemptAt(attempts, now);
    const error = ok ? null : (answer.error ?? `Answered ${answer.status}${answer.body ? `: ${answer.body}` : ''}`).slice(0, ANSWER_CHARS);
    await this.prisma.webhookDelivery.updateMany({
      // A sender that outlived its claim (another worker took it back) does not overwrite the newer outcome.
      where: { id, status: 'SENDING', attempts: d.attempts },
      data: {
        attempts, lastAttemptAt: new Date(), lastStatus: answer.status, lastError: error,
        ...(ok ? { status: 'SUCCEEDED', deliveredAt: new Date() } : retry ? { status: 'PENDING', nextAttemptAt: retry } : { status: 'FAILED' }),
      },
    });
    return ok;
  }

  /** The secrets that sign now: the current one, and the one before it while a rotation overlaps; null when unreadable. */
  private signingSecrets(e: { secretEnc: string; previousSecretEnc: string | null; previousSecretUntil: Date | null }, now: Date): string[] | null {
    const read = (enc: string) => {
      try {
        return decryptField(enc, this.config.dataKey);
      } catch {
        return null;
      }
    };
    const current = read(e.secretEnc);
    if (!current) return null;
    const old = e.previousSecretEnc && e.previousSecretUntil && e.previousSecretUntil > now ? read(e.previousSecretEnc) : null;
    return old ? [current, old] : [current];
  }

  // ---- endpoints and the delivery log: staff for any client, a platform for its own ----

  private async client(clientId: string) {
    const c = await this.prisma.apiClient.findUnique({ where: { id: clientId }, select: { id: true } });
    if (!c) throw notFound('API client');
  }

  private checkUrl(url: string) {
    const problem = endpointUrlProblem(url.trim(), this.production);
    if (problem) throw new DomainError('BAD_URL', problem, 400);
    return url.trim();
  }

  async endpoints(clientId: string) {
    await this.client(clientId);
    return { items: await this.prisma.webhookEndpoint.findMany({ where: { clientId }, select: ENDPOINT_SELECT, orderBy: { createdAt: 'asc' } }) };
  }

  /** The secret is returned once, here. */
  async addEndpoint(clientId: string, dto: EndpointDto, user: AuthUser | null) {
    const url = this.checkUrl(dto.url);
    return this.prisma.$transaction(async (tx) => {
      // Serialised per client so the cap holds when two are added at once.
      await tx.$queryRaw`SELECT id FROM "ApiClient" WHERE id = ${clientId} FOR UPDATE`;
      await this.client(clientId);
      if ((await tx.webhookEndpoint.count({ where: { clientId } })) >= MAX_ENDPOINTS_PER_CLIENT) {
        throw new DomainError('TOO_MANY_ENDPOINTS', `A client has at most ${MAX_ENDPOINTS_PER_CLIENT} webhook endpoints`, 409);
      }
      const secret = newWebhookSecret();
      const row = await tx.webhookEndpoint.create({
        data: { clientId, url, events: [...new Set(dto.events ?? [])], secretEnc: encryptField(secret, this.config.dataKey), createdById: user?.id ?? null },
        select: ENDPOINT_SELECT,
      });
      return { ...row, secret };
    });
  }

  /**
   * Staff (`by: 'staff'`) or the platform itself. An endpoint staff switched off stays off for the platform: it cannot
   * switch it back on through the API (review of L38); staff can.
   */
  async updateEndpoint(clientId: string, id: string, dto: UpdateEndpointDto, by: 'staff' | 'platform' = 'staff') {
    const endpoint = await this.endpointOf(clientId, id);
    if (by === 'platform' && dto.active === true && endpoint.offByOperator) {
      throw new DomainError('ENDPOINT_OFF_BY_OPERATOR', 'The operator switched this endpoint off: ask them to switch it on', 409);
    }
    const offByOperator = dto.active === undefined ? undefined : by === 'staff' && dto.active === false;
    return this.prisma.webhookEndpoint.update({
      where: { id },
      data: { url: dto.url != null ? this.checkUrl(dto.url) : undefined, events: dto.events ? [...new Set(dto.events)] : undefined, active: dto.active, offByOperator },
      select: ENDPOINT_SELECT,
    });
  }

  /**
   * A new secret, returned once. The old one keeps signing beside it for `keepOldSecretHours` (24 by default; 0 stops it
   * at once, for a leaked secret), so the receiver can switch over without refusing messages meanwhile.
   */
  async rotateSecret(clientId: string, id: string, dto: RotateDto = {}) {
    await this.endpointOf(clientId, id);
    const secret = newWebhookSecret();
    const until = overlapUntil(dto.keepOldSecretHours ?? ROTATION_OVERLAP_DEFAULT_HOURS, new Date());
    const row = await this.prisma.$transaction(async (tx) => {
      // Locked, so two rotations at once keep a secret that really signed as the old one.
      const [current] = await tx.$queryRaw<{ secretEnc: string }[]>`SELECT "secretEnc" FROM "WebhookEndpoint" WHERE id = ${id} FOR UPDATE`;
      return tx.webhookEndpoint.update({
        where: { id },
        data: { secretEnc: encryptField(secret, this.config.dataKey), previousSecretEnc: until ? current.secretEnc : null, previousSecretUntil: until },
        select: ENDPOINT_SELECT,
      });
    });
    return { ...row, secret };
  }

  /** Sends a `webhook.test` event to this endpoint only, for the platform's developers to check their receiver. */
  async sendTest(clientId: string, id: string) {
    const endpoint = await this.endpointOf(clientId, id);
    if (!endpoint.active) throw new DomainError('ENDPOINT_OFF', 'Switch the endpoint on to send it a test', 409);
    const eventId = await this.prisma.$transaction((tx) => recordEvent(tx, clientId, 'webhook.test', { message: 'A test event from the logistics platform' }, null, id));
    return { eventId };
  }

  async deliveries(clientId: string, endpointId: string, q: DeliveryQuery) {
    await this.endpointOf(clientId, endpointId);
    const where: Prisma.WebhookDeliveryWhereInput = { endpointId, ...(q.status ? { status: q.status } : {}) };
    const [items, total] = await Promise.all([
      this.prisma.webhookDelivery.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q),
        select: {
          id: true, status: true, attempts: true, nextAttemptAt: true, lastAttemptAt: true, lastStatus: true, lastError: true, deliveredAt: true, createdAt: true,
          event: { select: { id: true, type: true, orderId: true, payload: true, createdAt: true } },
        },
      }),
      this.prisma.webhookDelivery.count({ where }),
    ]);
    return { items, total };
  }

  /**
   * Sends a delivery again from the first attempt (its message id stays the same, so a receiver dedupes it). With a
   * client, only a delivery to one of its own endpoints.
   */
  async redeliver(id: string, clientId?: string) {
    const own = clientId ? { endpoint: { clientId } } : {};
    const done = await this.prisma.webhookDelivery.updateMany({
      where: { id, status: { in: ['SUCCEEDED', 'FAILED'] }, ...own },
      data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null },
    });
    if (done.count !== 1) {
      const d = await this.prisma.webhookDelivery.findFirst({ where: { id, ...own }, select: { status: true } });
      if (!d) throw notFound('Delivery');
      throw new DomainError('ALREADY_QUEUED', 'This delivery is already waiting to be sent', 409);
    }
    return this.prisma.webhookDelivery.findUniqueOrThrow({ where: { id }, select: { id: true, status: true, attempts: true, nextAttemptAt: true } });
  }

  private async endpointOf(clientId: string, id: string) {
    const e = await this.prisma.webhookEndpoint.findFirst({ where: { id, clientId }, select: ENDPOINT_SELECT });
    if (!e) throw notFound('Webhook endpoint');
    return e;
  }
}

// ---------- controller ----------

/** Admins set up where each platform's events go and read the delivery log (PRD CHN-4). */
@Controller()
@Roles(Role.ADMIN)
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get('api-clients/:id/webhooks')
  list(@Param('id', ParseUUIDPipe) id: string) {
    return this.webhooks.endpoints(id);
  }

  @Post('api-clients/:id/webhooks')
  add(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EndpointDto, @CurrentUser() user: AuthUser) {
    return this.webhooks.addEndpoint(id, dto, user);
  }

  @Patch('api-clients/:id/webhooks/:wid')
  update(@Param('id', ParseUUIDPipe) id: string, @Param('wid', ParseUUIDPipe) wid: string, @Body() dto: UpdateEndpointDto) {
    return this.webhooks.updateEndpoint(id, wid, dto);
  }

  @Post('api-clients/:id/webhooks/:wid/rotate-secret')
  @HttpCode(200)
  @RateLimit({ name: 'webhook-rotate', limit: 20, windowSec: 3600, by: 'user' })
  rotate(@Param('id', ParseUUIDPipe) id: string, @Param('wid', ParseUUIDPipe) wid: string, @Body() dto: RotateDto) {
    return this.webhooks.rotateSecret(id, wid, dto);
  }

  @Post('api-clients/:id/webhooks/:wid/test')
  @HttpCode(200)
  @RateLimit({ name: 'webhook-test', limit: 30, windowSec: 3600, by: 'user' })
  test(@Param('id', ParseUUIDPipe) id: string, @Param('wid', ParseUUIDPipe) wid: string) {
    return this.webhooks.sendTest(id, wid);
  }

  @Get('api-clients/:id/webhooks/:wid/deliveries')
  deliveries(@Param('id', ParseUUIDPipe) id: string, @Param('wid', ParseUUIDPipe) wid: string, @Query() q: DeliveryQuery) {
    return this.webhooks.deliveries(id, wid, q);
  }

  @Post('webhook-deliveries/:id/redeliver')
  @HttpCode(200)
  redeliver(@Param('id', ParseUUIDPipe) id: string) {
    return this.webhooks.redeliver(id);
  }
}

/**
 * A platform's own webhook endpoints and delivery log (PRD CHN-4, STF-2), as storefront platforms let their developers
 * manage them: add, change, rotate the secret, send a test, read what was sent and send it again. Scoped to the
 * calling client and counted by the platform's per-key limit, as every platform route is.
 */
@Controller('platform/webhooks')
@PlatformClient()
export class PlatformWebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get()
  list(@CurrentClient() client: ApiClientPrincipal) {
    return this.webhooks.endpoints(client.clientId);
  }

  /** Made by the platform itself, so recorded as made by no staff user. */
  @Post()
  add(@Body() dto: EndpointDto, @CurrentClient() client: ApiClientPrincipal) {
    return this.webhooks.addEndpoint(client.clientId, dto, null);
  }

  @Patch(':wid')
  update(@Param('wid', ParseUUIDPipe) wid: string, @Body() dto: UpdateEndpointDto, @CurrentClient() client: ApiClientPrincipal) {
    return this.webhooks.updateEndpoint(client.clientId, wid, dto, 'platform');
  }

  @Post(':wid/rotate-secret')
  @HttpCode(200)
  @RateLimit({ name: 'platform-webhook-rotate', limit: 20, windowSec: 3600 })
  rotate(@Param('wid', ParseUUIDPipe) wid: string, @Body() dto: RotateDto, @CurrentClient() client: ApiClientPrincipal) {
    return this.webhooks.rotateSecret(client.clientId, wid, dto);
  }

  @Post(':wid/test')
  @HttpCode(200)
  @RateLimit({ name: 'platform-webhook-test', limit: 30, windowSec: 3600 })
  test(@Param('wid', ParseUUIDPipe) wid: string, @CurrentClient() client: ApiClientPrincipal) {
    return this.webhooks.sendTest(client.clientId, wid);
  }

  @Get(':wid/deliveries')
  deliveries(@Param('wid', ParseUUIDPipe) wid: string, @Query() q: DeliveryQuery, @CurrentClient() client: ApiClientPrincipal) {
    return this.webhooks.deliveries(client.clientId, wid, q);
  }

  @Post('deliveries/:id/redeliver')
  @HttpCode(200)
  redeliver(@Param('id', ParseUUIDPipe) id: string, @CurrentClient() client: ApiClientPrincipal) {
    return this.webhooks.redeliver(id, client.clientId);
  }
}
