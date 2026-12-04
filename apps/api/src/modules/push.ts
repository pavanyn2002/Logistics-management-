import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Logger, Post, Req } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { IsIn, IsObject, IsString, Length, Matches, ValidateNested } from 'class-validator';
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
import { DevicePayload, DeviceTransport, EXPO_TOKEN_RE, ExpoPushTransport, MockDeviceTransport } from './device-push';
import { SettingsService } from './settings';

/**
 * Browser push services a subscription may point at. The server sends to the subscription's address, so any other
 * host would let a login make the server call an address of its choosing.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/];
const MAX_SUBSCRIPTIONS_PER_LOGIN = 10;
const MAX_DEVICES_PER_LOGIN = 5;
/** Logins sent to at once: a fan-out to every driver must not wait on each in turn. */
const SEND_CONCURRENCY = 10;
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
class DeviceTokenDto {
  @IsString() @Length(20, 260) @Matches(EXPO_TOKEN_RE) token: string;
  @IsIn(['ANDROID', 'IOS']) platform: 'ANDROID' | 'IOS';
}
class DeviceTokenRemoveDto {
  @IsString() @Length(20, 260) token: string;
}

/** Web Push to the booking app, the console and the driver's browser (PRD CTL-3). Best effort: no retries. */
type Owner = { language: string | null; party: { preferredLanguage: string | null } | null };

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(key(r), [...(out.get(key(r)) ?? []), r]);
  return out;
}

@Injectable()
export class PushService {
  private readonly logger = new Logger('Push');
  private readonly transport: PushTransport | null;
  private readonly devices: DeviceTransport | null;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {
    this.transport = config.env === 'test' ? new MockPushTransport() : config.vapid ? new WebPushTransport(config.vapid) : null;
    this.devices = config.env === 'test' ? new MockDeviceTransport() : config.nativePush ? new ExpoPushTransport(config.nativePush.url, config.nativePush.accessToken) : null;
  }

  publicKey() {
    return { publicKey: this.config.vapid?.publicKey ?? null, enabled: !!this.transport, native: !!this.devices };
  }

  /** The driver app registers its phone (L12). One phone, one token: a new login on the phone takes it over. */
  async registerDevice(user: AuthUser, dto: DeviceTokenDto) {
    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await tx.deviceToken.upsert({
        where: { token: dto.token },
        create: { token: dto.token, userId: user.id, platform: dto.platform, registeredAt: now },
        update: { userId: user.id, platform: dto.platform, registeredAt: now },
      });
      // The phone just registered always stays; the oldest of the others go beyond the cap.
      const stale = await tx.deviceToken.findMany({ where: { userId: user.id, token: { not: dto.token } }, orderBy: [{ registeredAt: 'desc' }, { id: 'desc' }], skip: MAX_DEVICES_PER_LOGIN - 1, select: { id: true } });
      if (stale.length) await tx.deviceToken.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
    });
    return { registered: true, enabled: !!this.devices };
  }

  async unregisterDevice(user: AuthUser, token: string) {
    const { count } = await this.prisma.deviceToken.deleteMany({ where: { token, userId: user.id } });
    return { removed: count };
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
    if ((!this.transport && !this.devices) || !userIds.length || !messaging.push) return 0;
    const ids = [...new Set(userIds)];
    const who = { user: { select: { language: true, party: { select: { preferredLanguage: true } } } } } as const;
    const [subs, phones] = await Promise.all([
      this.transport ? this.prisma.pushSubscription.findMany({ where: { userId: { in: ids }, user: { active: true } }, include: who }) : Promise.resolve([]),
      this.devices ? this.prisma.deviceToken.findMany({ where: { userId: { in: ids }, user: { active: true } }, include: who }) : Promise.resolve([]),
    ]);
    const fallback: Language = isLanguage(messaging.defaultLanguage) ? messaging.defaultLanguage : 'en';
    const subsOf = groupBy(subs, (s) => s.userId);
    const phonesOf = groupBy(phones, (d) => d.userId);
    const targets = ids.filter((id) => subsOf.has(id) || phonesOf.has(id));
    let reached = 0;
    for (let i = 0; i < targets.length; i += SEND_CONCURRENCY) {
      const batch = targets.slice(i, i + SEND_CONCURRENCY);
      const done = await Promise.all(batch.map((userId) => this.deliver(userId, subsOf.get(userId) ?? [], phonesOf.get(userId) ?? [], { kind, params, url, fallback })));
      reached += done.filter(Boolean).length;
    }
    return reached;
  }

  /** One login's message: its phones and browsers at once, so a slow push service holds up none of the others. */
  private async deliver(
    userId: string,
    list: Array<{ id: string; endpoint: string; p256dh: string; auth: string; user: Owner }>,
    devices: Array<{ id: string; token: string; user: Owner }>,
    m: { kind: MessageKind; params: Record<string, string>; url: string | null; fallback: Language },
  ): Promise<boolean> {
    const owner = list[0]?.user ?? devices[0]!.user;
    const chosen = owner.language ?? owner.party?.preferredLanguage;
    const lang = languageFor(m.kind, isLanguage(chosen) ? chosen : m.fallback);
    // The link opens the page in the same language.
    const link = m.url ? localParams({ trackUrl: m.url }, lang).trackUrl : null;
    const content: DevicePayload = { title: messageTitle(m.kind, lang), body: renderMessage(m.kind, localParams(m.params, lang), lang), url: link, kind: m.kind };
    const payload = JSON.stringify(content);
    const msg = await this.prisma.message.create({ data: { kind: m.kind, channel: 'PUSH', language: lang, userId, paramsEnc: encryptField(JSON.stringify(m.params), this.config.dataKey), status: 'SENDING', attempts: 1 } });
    const forget = (p: Promise<unknown>) => p.catch((err) => this.logger.warn(`Push cleanup failed: ${(err as Error).message}`));
    const toPhones = devices.map(async (device) => {
      try {
        await this.devices!.send(device.token, content);
        await forget(this.prisma.deviceToken.update({ where: { id: device.id }, data: { lastUsedAt: new Date() } }));
      } catch (err) {
        // The app was uninstalled or its token replaced: forget the phone.
        if ((err as { gone?: boolean }).gone) await forget(this.prisma.deviceToken.deleteMany({ where: { id: device.id } }));
        throw new Error((err as Error).message.slice(0, 200));
      }
    });
    const toBrowsers = list.map(async (sub) => {
      try {
        await this.transport!.send({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload);
        await forget(this.prisma.pushSubscription.update({ where: { id: sub.id }, data: { lastUsedAt: new Date() } }));
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        // The browser dropped the subscription: forget it.
        if (status === 404 || status === 410) await forget(this.prisma.pushSubscription.deleteMany({ where: { id: sub.id } }));
        throw new Error(status ? `Push service answered ${status}` : (err as Error).message.slice(0, 200));
      }
    });
    const results = await Promise.allSettled([...toPhones, ...toBrowsers]);
    const ok = results.some((r) => r.status === 'fulfilled');
    const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    await this.prisma.message.update({ where: { id: msg.id }, data: ok ? { status: 'SENT', sentAt: new Date() } : { status: 'FAILED', lastError: (failure?.reason as Error | undefined)?.message ?? null } });
    return ok;
  }

  /**
   * A login's phones and browsers stop getting its pushes: every session of it was ended (a new password, a stolen
   * refresh token, an erasure), so whoever holds a lost phone sees nothing more on its lock screen.
   */
  static forgetDevices(db: Pick<Prisma.TransactionClient, 'deviceToken' | 'pushSubscription'>, userIds: string[]) {
    return Promise.all([db.deviceToken.deleteMany({ where: { userId: { in: userIds } } }), db.pushSubscription.deleteMany({ where: { userId: { in: userIds } } })]);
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

  /** The native driver app's phone (L12). */
  @Post('me/device-tokens')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'device-register', limit: 20, windowSec: 3600, by: 'user' })
  registerDevice(@CurrentUser() user: AuthUser, @Body() dto: DeviceTokenDto) {
    return this.push.registerDevice(user, dto);
  }

  @Delete('me/device-tokens')
  @HttpCode(200)
  @Roles(Role.DRIVER, Role.SUPPLIER)
  unregisterDevice(@CurrentUser() user: AuthUser, @Body() dto: DeviceTokenRemoveDto) {
    return this.push.unregisterDevice(user, dto.token);
  }
}

