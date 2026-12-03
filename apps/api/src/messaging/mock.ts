import { createHmac, randomUUID } from 'node:crypto';
import { safeEqual } from '../common/crypto';
import { LANGUAGES, Language, isLanguage } from '../domain/languages';
import { DeliveryReport, MessagingError, MessagingProvider, OutboundText, ProviderConfig, TextChannel, withEnglish } from './types';

export interface MockSent {
  reference: string;
  providerRef: string;
  channel: TextChannel;
  /** The number as the platform stores it (10 digits), so tests can match it with a party's phone. */
  to: string;
  kind: string;
  language: Language;
  message: string;
}

/**
 * The test provider: keeps what it was asked to send in memory. Switches in its settings make it fail, so the
 * retry and fallback paths can be tested: `failChannels` (refused for good), `unreachable` (temporary failure).
 */
export class MockMessaging implements MessagingProvider {
  readonly code = 'mock';
  readonly name = 'Test messaging provider';
  readonly testOnly = true;
  readonly channels = ['SMS', 'WHATSAPP'] as const;
  static readonly outbox: MockSent[] = [];
  static readonly SIGNATURE_HEADER = 'x-mock-signature';

  static sign(body: string, secret: string): string {
    return createHmac('sha256', secret).update(body).digest('hex');
  }

  checkConfig(raw: Record<string, unknown>): ProviderConfig | string {
    const failChannels = raw.failChannels ?? [];
    if (!Array.isArray(failChannels) || failChannels.some((c) => c !== 'SMS' && c !== 'WHATSAPP')) return 'failChannels lists SMS or WHATSAPP';
    if (raw.unreachable !== undefined && typeof raw.unreachable !== 'boolean') return 'unreachable is true or false';
    const languages = raw.languages ?? [...LANGUAGES];
    if (!Array.isArray(languages) || !languages.every(isLanguage)) return `languages lists ${LANGUAGES.join(', ')}`;
    return { failChannels, unreachable: raw.unreachable === true, languages };
  }

  languages(config: ProviderConfig): Language[] {
    return withEnglish(config.languages);
  }

  async send(msg: OutboundText, config: ProviderConfig): Promise<{ providerRef: string }> {
    if (config.unreachable) throw new MessagingError('The test provider is unreachable', false);
    if ((config.failChannels as string[]).includes(msg.channel)) throw new MessagingError(`The test provider refuses ${msg.channel}`, true);
    const providerRef = `MOCK-${randomUUID()}`;
    MockMessaging.outbox.push({ reference: msg.reference, providerRef, channel: msg.channel, to: msg.to.slice(2), kind: msg.kind, language: msg.language, message: msg.text });
    return { providerRef };
  }

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, secret: string): boolean {
    const sig = headers[MockMessaging.SIGNATURE_HEADER];
    return typeof sig === 'string' && safeEqual(sig, MockMessaging.sign(rawBody.toString('utf8'), secret));
  }

  /** `{ reports: [{ ref, status: delivered|read|failed, error? }] }` */
  parseWebhook(body: unknown): DeliveryReport[] {
    const reports = (body as { reports?: unknown })?.reports;
    if (!Array.isArray(reports)) throw new MessagingError('reports must be a list', true);
    return reports.map((r: { ref?: unknown; status?: unknown; error?: unknown }) => {
      const status = String(r.status ?? '').toUpperCase();
      if (typeof r.ref !== 'string' || !['DELIVERED', 'READ', 'FAILED'].includes(status)) throw new MessagingError('Each report needs ref and status', true);
      return { providerRef: r.ref, status: status as DeliveryReport['status'], error: typeof r.error === 'string' ? r.error.slice(0, 300) : undefined };
    });
  }
}
