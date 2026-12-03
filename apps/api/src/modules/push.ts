import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Logger, Post, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import { IsObject, IsString, Length, Matches, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import type { Request } from 'express';
import webpush from 'web-push';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { encryptField } from '../common/crypto';
import { DomainError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { Language, isLanguage } from '../domain/languages';
import { MessageKind, languageFor, localParams, messageTitle, renderMessage } from '../messaging/templates';
import { SettingsService } from './settings';

/**
 * Browser push services a subscription may point at. The server sends to the subscription's address, so any other
 * host would let a login make the server call an address of its choosing.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/];
const MAX_SUBSCRIPTIONS_PER_LOGIN = 10;
const SEND_TIMEOUT_MS = 8000;
const ALL_ROLES = Object.values(Role);

export function pushEndpointProblem(endpoint: string): string | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return 'endpoint is not an address';
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username || url.password) return 'endpoint must be a plain https address';
  if (!PUSH_HOSTS.some((h) => h.test(url.hostname))) return "endpoint is not a known browser push service";
  return null;
}

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Sends one push payload; throws an error with `statusCode` (404 or 410: the subscription is gone). */
export interface PushTransport {
  send(target: PushTarget, payload: string): Promise<void>;
}

/** The test transport: keeps payloads in memory; endpoints in `gone` answer 410 like an expired subscription. */
export class MockPushTransport implements PushTransport {
  static readonly sent: Array<{ endpoint: string; payload: { title: string; body: string; url: string | null; kind: string } }> = [];
  static readonly gone = new Set<string>();
  async send(target: PushTarget, payload: string) {
    if (MockPushTransport.gone.has(target.endpoint)) throw Object.assign(new Error('Gone'), { statusCode: 410 });
    MockPushTransport.sent.push({ endpoint: target.endpoint, payload: JSON.parse(payload) });
  }
}

class WebPushTransport implements PushTransport {
  constructor(private readonly vapid: NonNullable<AppConfig['vapid']>) {}
  async send(target: PushTarget, payload: string) {
    await webpush.sendNotification(target, payload, {
      vapidDetails: { subject: this.vapid.subject, publicKey: this.vapid.publicKey, privateKey: this.vapid.privateKey },
      TTL: 3600,
      timeout: SEND_TIMEOUT_MS,
    });
  }
}

class PushKeysDto {
  @IsString() @Length(40, 200) @Matches(/^[A-Za-z0-9_-]+=*$/) p256dh: string;
  @IsString() @Length(10, 100) @Matches(/^[A-Za-z0-9_-]+=*$/) auth: string;
}
class SubscribeDto {
  @IsString() @Length(20, 1000) endpoint: string;
  @IsObject() @ValidateNested() @Type(() => PushKeysDto) keys: PushKeysDto;
}
class UnsubscribeDto {
  @IsString() @Length(20, 1000) endpoint: string;
}

/** Web Push to the booking app, the console and the driver's browser (PRD CTL-3). Best effort: no retries. */
@Injectable()
export class PushService {
  private readonly logger = new Logger('Push');
  private readonly transport: PushTransport | null;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {
    this.transport = config.env === 'test' ? new MockPushTransport() : config.vapid ? new WebPushTransport(config.vapid) : null;
  }

  publicKey() {
    return { publicKey: this.config.vapid?.publicKey ?? null, enabled: !!this.transport };
  }

  async subscribe(user: AuthUser, dto: SubscribeDto, userAgent: string | undefined) {
    const problem = pushEndpointProblem(dto.endpoint);
    if (problem) throw new DomainError('BAD_PUSH_ENDPOINT', problem, 400);
    const data = { userId: user.id, p256dh: dto.keys.p256dh, auth: dto.keys.auth, userAgent: userAgent?.slice(0, 200) ?? null };
    await this.prisma.$transaction(async (tx) => {
      // One browser, one subscription: a new login on it takes the subscription over.
      await tx.pushSubscription.upsert({ where: { endpoint: dto.endpoint }, create: { endpoint: dto.endpoint, ...data }, update: data });
      const stale = await tx.pushSubscription.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, skip: MAX_SUBSCRIPTIONS_PER_LOGIN, select: { id: true } });
      if (stale.length) await tx.pushSubscription.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
    });
    return { subscribed: true };
  }

  async unsubscribe(user: AuthUser, endpoint: string) {
    const { count } = await this.prisma.pushSubscription.deleteMany({ where: { endpoint, userId: user.id } });
    return { removed: count };
  }

  /** Sends without making the caller wait (the dispatch engine, trip changes); `settled()` waits for it in tests. */
  later(userIds: string[], kind: MessageKind, params: Record<string, string>, url: string | null = null) {
    const run = this.send(userIds, kind, params, url).catch((err) => this.logger.warn(`Push failed: ${(err as Error).message}`));
    this.pending.add(run);
    void run.finally(() => this.pending.delete(run));
  }

  async settled() {
    await Promise.all([...this.pending]);
  }

  /** One message row per login; sent to each of its browsers. Returns how many logins it reached. */
  async send(userIds: string[], kind: MessageKind, params: Record<string, string>, url: string | null = null): Promise<number> {
    const { messaging } = await this.settings.get();
    if (!this.transport || !userIds.length || !messaging.push) return 0;
    const subs = await this.prisma.pushSubscription.findMany({
      where: { userId: { in: [...new Set(userIds)] }, user: { active: true } },
      include: { user: { select: { language: true, party: { select: { preferredLanguage: true } } } } },
    });
    const byUser = new Map<string, typeof subs>();
    for (const s of subs) byUser.set(s.userId, [...(byUser.get(s.userId) ?? []), s]);
    const fallback: Language = isLanguage(messaging.defaultLanguage) ? messaging.defaultLanguage : 'en';
    let reached = 0;
    for (const [userId, list] of byUser) {
      const chosen = list[0].user.language ?? list[0].user.party?.preferredLanguage;
      const lang = languageFor(kind, isLanguage(chosen) ? chosen : fallback);
      // The link opens the page in the same language.
      const link = url ? localParams({ trackUrl: url }, lang).trackUrl : null;
      const payload = JSON.stringify({ title: messageTitle(kind, lang), body: renderMessage(kind, localParams(params, lang), lang), url: link, kind });
      const msg = await this.prisma.message.create({ data: { kind, channel: 'PUSH', language: lang, userId, paramsEnc: encryptField(JSON.stringify(params), this.config.dataKey), status: 'SENDING', attempts: 1 } });
      let ok = 0;
      let lastError: string | null = null;
      for (const sub of list) {
        try {
          await this.transport.send({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload);
          ok++;
          await this.prisma.pushSubscription.update({ where: { id: sub.id }, data: { lastUsedAt: new Date() } });
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          lastError = status ? `Push service answered ${status}` : (err as Error).message.slice(0, 200);
          // The browser dropped the subscription: forget it.
          if (status === 404 || status === 410) await this.prisma.pushSubscription.deleteMany({ where: { id: sub.id } });
        }
      }
      await this.prisma.message.update({ where: { id: msg.id }, data: ok ? { status: 'SENT', sentAt: new Date() } : { status: 'FAILED', lastError } });
      if (ok) reached++;
    }
    return reached;
  }

  /** The active logins of a party with the given role (a booking customer's logins, a driver's login). */
  async loginsOf(partyId: string, roles: Role[]): Promise<string[]> {
    const users = await this.prisma.user.findMany({ where: { partyId, role: { in: roles }, active: true }, select: { id: true } });
    return users.map((u) => u.id);
  }
}

@Controller()
export class PushController {
  constructor(private readonly push: PushService) {}

  @Get('push/key')
  @Roles(...ALL_ROLES)
  key() {
    return this.push.publicKey();
  }

  @Post('me/push-subscriptions')
  @Roles(...ALL_ROLES)
  @RateLimit({ name: 'push-subscribe', limit: 20, windowSec: 3600, by: 'user' })
  subscribe(@CurrentUser() user: AuthUser, @Body() dto: SubscribeDto, @Req() req: Request) {
    return this.push.subscribe(user, dto, req.headers['user-agent']);
  }

  @Delete('me/push-subscriptions')
  @HttpCode(200)
  @Roles(...ALL_ROLES)
  unsubscribe(@CurrentUser() user: AuthUser, @Body() dto: UnsubscribeDto) {
    return this.push.unsubscribe(user, dto.endpoint);
  }
}

