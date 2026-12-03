import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Message, MessagingAccount, Prisma } from '@prisma/client';
import { decryptField, encryptField } from '../common/crypto';
import { normalisePhone } from '../common/dto';
import { DomainError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { AppConfig, CONFIG } from '../config';
import { MockMessaging, MockSent } from '../messaging/mock';
import { Language, isLanguage } from '../domain/languages';
import { MessageKind, TEMPLATES, languageFor, localParams, renderMessage } from '../messaging/templates';
import { MessagingError, MessagingProvider, ProviderConfig, TextChannel, withCountryCode } from '../messaging/types';
import { WebhookMessaging } from '../messaging/webhook';
import { SettingsService } from './settings';

/** The adapters this build carries. A real provider (MSG91, Gupshup, Exotel…) is added here when the client picks one. */
export const MESSAGING_PROVIDERS: MessagingProvider[] = [new MockMessaging(), new WebhookMessaging()];

const CODE_TTL_MS = 5 * 60_000;
const TICK_MS = 15_000;
const STUCK_SENDING_MS = 2 * 60_000;
const DUE_BATCH = 50;
const PURGE_BATCH = 1000;

type MessagingSettings = Awaited<ReturnType<SettingsService['get']>>['messaging'];

interface Active {
  adapter: MessagingProvider;
  config: ProviderConfig;
}

/** Writes messages to the console in development when no provider is set up. */
const DEV_LOG: MessagingProvider = {
  code: 'log', name: 'Development log', channels: ['SMS', 'WHATSAPP'],
  checkConfig: () => ({}),
  languages: () => ['en', 'hi', 'kn'],
  send: async (m) => {
    new Logger('Notifier').log(`[dev] ${m.channel} to ${m.to}: ${m.text}`);
    return { providerRef: `log:${m.reference}` };
  },
  verifyWebhook: () => false,
  parseWebhook: () => [],
};

/**
 * Sends text messages by SMS and WhatsApp through the install's provider (PRD CTL-3; task L15). Every message is a row
 * in `Message`: sent at once, tried again on a temporary failure, moved from WhatsApp to SMS when WhatsApp fails, and
 * updated by the provider's delivery reports. A failed message never undoes or blocks the action that sent it.
 */
@Injectable()
export class Notifier {
  private readonly logger = new Logger('Notifier');
  private readonly adapters = new Map(MESSAGING_PROVIDERS.map((a) => [a.code, a]));
  private ticking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** What the test provider was asked to send (tests read this). */
  get sent(): MockSent[] {
    return MockMessaging.outbox;
  }

  adapter(code: string): MessagingProvider {
    const a = this.adapters.get(code);
    if (!a) throw new DomainError('NOT_FOUND', 'No such messaging provider', 404);
    if (a.testOnly && this.config.env === 'production') throw new DomainError('TEST_PROVIDER', 'The test provider cannot be used in production', 403);
    return a;
  }

  configOf(account: MessagingAccount): ProviderConfig {
    return JSON.parse(decryptField(account.configEnc, this.config.dataKey)) as ProviderConfig;
  }

  /** The provider in use: the enabled account, else the legacy NOTIFY_WEBHOOK_URL, else (outside production) a stand-in. */
  private async active(): Promise<Active | null> {
    const account = await this.prisma.messagingAccount.findFirst({ where: { enabled: true } });
    if (account) {
      const adapter = this.adapters.get(account.code);
      if (adapter && !(adapter.testOnly && this.config.env === 'production')) return { adapter, config: this.configOf(account) };
      return null;
    }
    const url = process.env.NOTIFY_WEBHOOK_URL;
    if (url) return { adapter: this.adapters.get('webhook')!, config: { url, token: process.env.NOTIFY_WEBHOOK_TOKEN ?? '', channels: ['SMS'], templates: {}, languages: ['en'], senderId: '' } };
    if (this.config.env === 'test') return { adapter: this.adapters.get('mock')!, config: { failChannels: [], unreachable: false, languages: ['en', 'hi', 'kn'] } };
    if (this.config.env === 'development') return { adapter: DEV_LOG, config: {} };
    return null;
  }

  private channelsOf(a: Active): TextChannel[] {
    const configured = a.config.channels as TextChannel[] | undefined;
    return a.adapter.channels.filter((c) => !configured || configured.includes(c));
  }

  /**
   * Sends one message to a mobile number. Resolves true when the provider accepted it (on any channel), false when it
   * failed or is waiting to be tried again; it never throws for a delivery problem.
   */
  async send(kind: MessageKind, phone: string, params: Record<string, string> = {}, related?: { type: string; id: string }, language?: Language): Promise<boolean> {
    try {
      const ten = normalisePhone(phone);
      const { messaging } = await this.settings.get();
      // Only to choose the channel: a provider that cannot be read still leaves a row, failed by attempt() below.
      const active = await this.active().catch(() => null);
      const tpl = TEMPLATES[kind];
      const whatsappAllowed = messaging.whatsappFirst && (!tpl.oneTimeCode || messaging.codesOverWhatsapp);
      const available = active ? this.channelsOf(active) : ['SMS' as const];
      const channel: TextChannel = whatsappAllowed && available.includes('WHATSAPP') ? 'WHATSAPP' : 'SMS';
      // The person's language (as told, else their login's or party's, else the install's), if the provider has templates for it.
      const wanted = languageFor(kind, language ?? (ten ? await this.languageOf(ten) : null) ?? (isLanguage(messaging.defaultLanguage) ? messaging.defaultLanguage : 'en'));
      const lang: Language = !active || active.adapter.languages(active.config).includes(wanted) ? wanted : 'en';
      // A new code makes any older one still waiting to be retried useless: it is not sent late.
      if (tpl.oneTimeCode && ten) {
        await this.prisma.message.updateMany({ where: { toPhone: ten, kind, status: 'QUEUED' }, data: { status: 'FAILED', lastError: 'A newer code was sent', nextAttemptAt: null } });
      }
      // Created already claimed (SENDING, first attempt), so the worker cannot pick it up while it is being sent here.
      const row = await this.prisma.message.create({
        data: {
          kind, channel, language: lang, toPhone: ten ?? phone.replace(/\D/g, '').slice(-15), paramsEnc: this.seal(params),
          expiresAt: tpl.oneTimeCode ? new Date(Date.now() + CODE_TTL_MS) : null,
          relatedType: related?.type ?? null, relatedId: related?.id ?? null,
          ...(ten ? { status: 'SENDING' as const, attempts: 1 } : { status: 'FAILED' as const, lastError: 'Not an Indian mobile number' }),
        },
      });
      return ten ? await this.attempt(row) : false;
    } catch (err) {
      this.logger.error(`Message ${kind} not sent: ${(err as Error).message}`);
      return false;
    }
  }

  /** The language of whoever holds this number: their login's choice, else their party's. */
  private async languageOf(phone: string): Promise<Language | null> {
    const user = await this.prisma.user.findUnique({ where: { phone }, select: { language: true, party: { select: { preferredLanguage: true } } } });
    const party = user ? null : await this.prisma.party.findFirst({ where: { phone, preferredLanguage: { not: null } }, orderBy: { createdAt: 'asc' }, select: { preferredLanguage: true } });
    const found = user?.language ?? user?.party?.preferredLanguage ?? party?.preferredLanguage;
    return isLanguage(found) ? found : null;
  }

  private seal(params: Record<string, string>) {
    return encryptField(JSON.stringify(params), this.config.dataKey);
  }

  /** Claims a queued message and hands it to the provider once. */
  async deliver(id: string): Promise<boolean> {
    const claimed = await this.prisma.message.updateMany({ where: { id, status: 'QUEUED' }, data: { status: 'SENDING', attempts: { increment: 1 } } });
    if (claimed.count !== 1) return false;
    return this.attempt(await this.prisma.message.findUniqueOrThrow({ where: { id } }));
  }

  /** One try of a message this process has claimed (status SENDING, attempts already counted). */
  private async attempt(m: Message): Promise<boolean> {
    let active: Active | null;
    let messaging: MessagingSettings;
    let params: Record<string, string>;
    try {
      ({ messaging } = await this.settings.get());
      if (m.expiresAt && m.expiresAt <= new Date()) return await this.fail(m, 'The code expired before it could be sent', false);
      // Left by a crash and freed again too often (each claim counts): stop here rather than loop.
      if (m.attempts > messaging.maxAttempts) return await this.fail(m, 'Tried too many times', false);
      active = await this.active();
      params = JSON.parse(decryptField(m.paramsEnc, this.config.dataKey)) as Record<string, string>;
    } catch (err) {
      // A provider set-up or stored message that cannot be read (a changed data key, say) will not read next time either.
      this.logger.error(`Message ${m.id} could not be prepared: ${(err as Error).message}`);
      return this.fail(m, 'The message or the provider settings could not be read', false);
    }
    if (!active) {
      this.logger.error(`Message ${m.kind} to ******${m.toPhone!.slice(-4)} NOT sent: no messaging provider is set up`);
      return this.fail(m, 'No messaging provider is set up', false);
    }
    const kind = m.kind as MessageKind;
    // A provider switched since the message was written may lack its language's template: send English then.
    const language: Language = isLanguage(m.language) && active.adapter.languages(active.config).includes(m.language) ? m.language : 'en';
    let providerRef: string;
    try {
      const local = localParams(params, language);
      ({ providerRef } = await active.adapter.send({ reference: m.id, channel: m.channel as TextChannel, to: withCountryCode(m.toPhone!), kind, language, text: renderMessage(kind, local, language), params: local }, active.config));
    } catch (err) {
      const permanent = err instanceof MessagingError && err.permanent;
      if (!(err instanceof MessagingError)) this.logger.error(`Provider ${active.adapter.code} failed unexpectedly: ${(err as Error).message}`);
      const reason = (err as Error).message.slice(0, 300);
      if (permanent || m.attempts >= messaging.maxAttempts) return this.fail(m, reason, true);
      const wait = messaging.retryMinutes[Math.min(m.attempts - 1, messaging.retryMinutes.length - 1)];
      await this.prisma.message.update({ where: { id: m.id }, data: { status: 'QUEUED', lastError: reason, nextAttemptAt: new Date(Date.now() + wait * 60_000) } });
      return false;
    }
    // The provider has it: nothing after this point may treat the message as unsent.
    const sent = { status: 'SENT' as const, providerCode: active.adapter.code, sentAt: new Date(), lastError: null, nextAttemptAt: null };
    try {
      await this.prisma.message.update({ where: { id: m.id }, data: { ...sent, providerRef } });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
      // The provider gave an id it gave before: keep the message as sent, without an id reports could match.
      this.logger.warn(`Provider ${active.adapter.code} repeated message id ${providerRef}; delivery reports for it cannot be matched`);
      await this.prisma.message.update({ where: { id: m.id }, data: { ...sent, providerRef: null } });
    }
    return true;
  }

  /** Marks it failed; a WhatsApp message that failed goes again by SMS (once). */
  private async fail(m: Message, reason: string, mayFallBack: boolean): Promise<boolean> {
    await this.prisma.message.update({ where: { id: m.id }, data: { status: 'FAILED', lastError: reason, nextAttemptAt: null } });
    return mayFallBack ? this.fallBack(m) : false;
  }

  private async fallBack(m: Message): Promise<boolean> {
    if (m.channel !== 'WHATSAPP' || (m.expiresAt && m.expiresAt <= new Date())) return false;
    const active = await this.active();
    if (!active || !this.channelsOf(active).includes('SMS')) return false;
    try {
      const sms = await this.prisma.message.create({
        data: { kind: m.kind, channel: 'SMS', language: m.language, toPhone: m.toPhone, paramsEnc: m.paramsEnc, expiresAt: m.expiresAt, status: 'SENDING', attempts: 1, fallbackOfId: m.id, relatedType: m.relatedType, relatedId: m.relatedId },
      });
      return await this.attempt(sms);
    } catch (err) {
      // Another report or worker already fell back for this message.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return false;
      throw err;
    }
  }

  // ---------- delivery reports ----------

  /** Applies the provider's signed delivery reports. Status only moves forward; a failure after sending falls back. */
  async receipts(code: string, rawBody: Buffer | undefined, headers: Record<string, string | string[] | undefined>, body: unknown) {
    const account = await this.prisma.messagingAccount.findUnique({ where: { code } });
    const adapter = this.adapters.get(code);
    const refused = () => new DomainError('BAD_SIGNATURE', 'The callback signature does not match', 401);
    // Unknown, switched off, unsigned and test-in-production all answer alike.
    if (!account?.enabled || !account.webhookSecretEnc || !rawBody || !adapter || (adapter.testOnly && this.config.env === 'production')) throw refused();
    if (!adapter.verifyWebhook(rawBody, headers, decryptField(account.webhookSecretEnc, this.config.dataKey))) throw refused();
    let reports;
    try {
      reports = adapter.parseWebhook(body);
    } catch (err) {
      throw new DomainError('BAD_EVENT', `Could not read the report: ${(err as Error).message}`, 400);
    }
    let applied = 0;
    for (const r of reports) {
      const m = await this.prisma.message.findUnique({ where: { providerCode_providerRef: { providerCode: code, providerRef: r.providerRef } } });
      if (!m) continue;
      const now = new Date();
      const from = r.status === 'DELIVERED' ? ['SENT' as const] : r.status === 'READ' ? ['SENT' as const, 'DELIVERED' as const] : ['SENT' as const];
      const data = r.status === 'FAILED' ? { status: 'FAILED' as const, lastError: r.error ?? 'The provider reported a failure' } : { status: r.status, deliveredAt: m.deliveredAt ?? now };
      const { count } = await this.prisma.message.updateMany({ where: { id: m.id, status: { in: from } }, data });
      applied += count;
      if (count && r.status === 'FAILED') await this.fallBack(m);
    }
    return { received: reports.length, applied };
  }

  // ---------- the worker ----------

  @Interval(TICK_MS)
  async tick() {
    if (this.config.env === 'test' || this.ticking) return;
    this.ticking = true;
    try {
      await this.runDue();
    } catch (err) {
      this.logger.error(`Message worker failed: ${(err as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }

  /** Retries due messages, frees ones stuck mid-send by a crash, and drops log rows past the retention period. */
  async runDue(now = new Date()) {
    const stuck = new Date(now.getTime() - STUCK_SENDING_MS);
    await this.prisma.message.updateMany({ where: { status: 'SENDING', channel: { not: 'PUSH' }, updatedAt: { lt: stuck } }, data: { status: 'QUEUED', nextAttemptAt: now } });
    // Push is not retried: one left mid-send is closed as failed.
    await this.prisma.message.updateMany({ where: { status: 'SENDING', channel: 'PUSH', updatedAt: { lt: stuck } }, data: { status: 'FAILED', lastError: 'Interrupted while sending' } });
    const due = await this.prisma.message.findMany({ where: { status: 'QUEUED', nextAttemptAt: { lte: now } }, orderBy: { nextAttemptAt: 'asc' }, take: DUE_BATCH, select: { id: true } });
    let sent = 0;
    for (const m of due) if (await this.deliver(m.id)) sent++;
    const { messaging } = await this.settings.get();
    const old = await this.prisma.message.findMany({ where: { createdAt: { lt: new Date(now.getTime() - messaging.retentionDays * 86_400_000) } }, take: PURGE_BATCH, select: { id: true } });
    if (old.length) await this.prisma.message.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    return { tried: due.length, sent, purged: old.length };
  }
}
