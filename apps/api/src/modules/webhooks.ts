import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Prisma, Role, WebhookDeliveryStatus } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import * as http from 'node:http';
import { isIP } from 'node:net';
import * as https from 'node:https';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { decryptField, encryptField } from '../common/crypto';
import { PageQuery, paging } from '../common/dto';
import { DomainError, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import {
  WEBHOOK_EVENTS, type WebhookEventType, delivered, endpointUrlProblem, isPrivateAddress, newWebhookSecret, nextAttemptAt, signWebhook, subscribes,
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
/** Events and their delivery log are kept this long, then dropped. */
const RETENTION_DAYS = 30;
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

class DeliveryQuery extends PageQuery {
  @IsOptional() @IsEnum(WebhookDeliveryStatus) status?: WebhookDeliveryStatus;
}

// ---------- sending ----------

interface Answer { status: number | null; body: string; error: string | null }

/**
 * POSTs a JSON body without following redirects. The host name is looked up once, here, and the connection made to the
 * address checked: a name that resolves to this server's own network is refused (unless private addresses are allowed
 * outside production), so a lookup cannot be switched between the check and the connection.
 */
export function postJson(url: string, headers: Record<string, string>, body: string, allowPrivate: boolean, deadlineMs = DEADLINE_MS): Promise<Answer> {
  return new Promise((resolve) => {
    const target = new URL(url);
    // An address written in the URL is never looked up, so it is checked here (review of L33).
    const literal = target.hostname.replace(/^\[|\]$/g, '');
    if (!allowPrivate && isIP(literal) && isPrivateAddress(literal)) return resolve({ status: null, body: '', error: 'The address is on a private network' });
    const lib = target.protocol === 'https:' ? https : http;
    const lookup = (host: string, opts: object, cb: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void) => {
      dnsLookup(host, { all: true }, (err, addresses) => {
        if (err) return cb(err, []);
        const refused = !allowPrivate && addresses.some((a) => isPrivateAddress(a.address));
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
  // The body names its own event id, so a receiver can quote it when asking about a delivery.
  const payload = { type, timestamp: now.toISOString(), data: { eventId: id, ...data } } as Prisma.InputJsonObject;
  await tx.webhookEvent.create({ data: { id, clientId, type, orderId, payload } });
  await tx.webhookDelivery.createMany({ data: to.map((e) => ({ eventId: id, endpointId: e.id, nextAttemptAt: now })) });
  return id;
}

// ---------- the service ----------

const ENDPOINT_SELECT = { id: true, clientId: true, url: true, events: true, active: true, createdAt: true, updatedAt: true } satisfies Prisma.WebhookEndpointSelect;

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
      SELECT c.id, c."endpointId", e."orderId" FROM c JOIN "WebhookEvent" e ON e.id = c."eventId" ORDER BY c."createdAt" ASC, e."createdAt" ASC`;
    // One order's events to one endpoint go one after another, oldest first, so a receiver that answers at once sees
    // them in order; different orders and endpoints go side by side. A retried event can still arrive after a later
    // one: receivers order by `timestamp` and `previousStatus`.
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
    const old = await this.prisma.webhookEvent.findMany({ where: { createdAt: { lt: new Date(now.getTime() - RETENTION_DAYS * 86_400_000) } }, take: PURGE_BATCH, select: { id: true } });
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
      let secret: string;
      try {
        secret = decryptField(d.endpoint.secretEnc, this.config.dataKey);
      } catch {
        secret = '';
      }
      answer = secret
        ? await postJson(d.endpoint.url, { 'webhook-id': msgId, 'webhook-timestamp': String(ts), 'webhook-signature': signWebhook(secret, msgId, ts, body) }, body, !this.production)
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

  // ---- staff: endpoints and the delivery log ----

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
  async addEndpoint(clientId: string, dto: EndpointDto, user: AuthUser) {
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
        data: { clientId, url, events: [...new Set(dto.events ?? [])], secretEnc: encryptField(secret, this.config.dataKey), createdById: user.id },
        select: ENDPOINT_SELECT,
      });
      return { ...row, secret };
    });
  }

  async updateEndpoint(clientId: string, id: string, dto: UpdateEndpointDto) {
    await this.endpointOf(clientId, id);
    return this.prisma.webhookEndpoint.update({
      where: { id },
      data: { url: dto.url != null ? this.checkUrl(dto.url) : undefined, events: dto.events ? [...new Set(dto.events)] : undefined, active: dto.active },
      select: ENDPOINT_SELECT,
    });
  }

  /** A new secret, returned once; the old one stops signing at once. */
  async rotateSecret(clientId: string, id: string) {
    await this.endpointOf(clientId, id);
    const secret = newWebhookSecret();
    const row = await this.prisma.webhookEndpoint.update({ where: { id }, data: { secretEnc: encryptField(secret, this.config.dataKey) }, select: ENDPOINT_SELECT });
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
        where, orderBy: { createdAt: 'desc' }, ...paging(q),
        select: {
          id: true, status: true, attempts: true, nextAttemptAt: true, lastAttemptAt: true, lastStatus: true, lastError: true, deliveredAt: true, createdAt: true,
          event: { select: { id: true, type: true, orderId: true, payload: true, createdAt: true } },
        },
      }),
      this.prisma.webhookDelivery.count({ where }),
    ]);
    return { items, total };
  }

  /** Sends a delivery again from the first attempt (its message id stays the same, so a receiver dedupes it). */
  async redeliver(id: string) {
    const done = await this.prisma.webhookDelivery.updateMany({
      where: { id, status: { in: ['SUCCEEDED', 'FAILED'] } },
      data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null },
    });
    if (done.count !== 1) {
      const d = await this.prisma.webhookDelivery.findUnique({ where: { id }, select: { status: true } });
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
  rotate(@Param('id', ParseUUIDPipe) id: string, @Param('wid', ParseUUIDPipe) wid: string) {
    return this.webhooks.rotateSecret(id, wid);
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
