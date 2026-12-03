import { createHmac } from 'node:crypto';
import { safeEqual } from '../common/crypto';
import { LANGUAGES, Language, isLanguage } from '../domain/languages';
import { DeliveryReport, MessagingError, MessagingProvider, OutboundText, ProviderConfig, withEnglish } from './types';

type Http = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

const TIMEOUT_MS = 8000;

/**
 * Forwards each message to a gateway the client runs or contracts (an SMS or WhatsApp aggregator, or a small relay in
 * front of one): `POST url` with `{ reference, channel, to, kind, text, params, template }` and a bearer token. A 2xx
 * answer with `{ "id": "<gateway message id>" }` means accepted; 4xx is permanent (bad number, unknown template);
 * 5xx, 429 and network errors are tried again. Delivery reports come back signed with HMAC-SHA256 of the raw body
 * (hex) in `X-Webhook-Signature`: `{ "reports": [{ "id", "status": "delivered" | "read" | "failed", "error"? }] }`.
 */
export class WebhookMessaging implements MessagingProvider {
  readonly code = 'webhook';
  readonly name = 'Webhook gateway';
  readonly channels = ['SMS', 'WHATSAPP'] as const;

  constructor(private readonly http: Http = fetch as unknown as Http) {}

  checkConfig(raw: Record<string, unknown>): ProviderConfig | string {
    const url = String(raw.url ?? '');
    if (!/^https:\/\/[^\s]+$/.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) return 'url must be an https address';
    if (typeof raw.token !== 'string' || raw.token.length < 16) return 'token must be at least 16 characters';
    const channels = raw.channels ?? ['SMS'];
    if (!Array.isArray(channels) || channels.length === 0 || channels.some((c) => c !== 'SMS' && c !== 'WHATSAPP')) return 'channels lists SMS and/or WHATSAPP';
    const templates = raw.templates ?? {};
    if (typeof templates !== 'object' || templates === null || Array.isArray(templates)) return 'templates maps a message kind to its registered template ids';
    for (const [kind, ids] of Object.entries(templates as Record<string, unknown>)) {
      // `KIND` for English, `KIND.hi` / `KIND.kn` for the template registered in that language.
      const lang = kind.split('.')[1];
      if (!/^[A-Z_]{2,40}(\.[a-z]{2})?$/.test(kind) || (lang !== undefined && (!isLanguage(lang) || lang === 'en')) || typeof ids !== 'object' || ids === null) return `templates.${kind} is not valid`;
      for (const v of Object.values(ids as Record<string, unknown>)) if (typeof v !== 'string' || v.length > 100) return `templates.${kind} ids are text`;
    }
    const languages = raw.languages ?? ['en'];
    if (!Array.isArray(languages) || !languages.every(isLanguage)) return `languages lists the languages with registered templates: ${LANGUAGES.join(', ')}`;
    // A kind registered in English must be registered in every other language too, or its text would go against the
    // English template and be refused.
    const keys = Object.keys(templates as object);
    for (const lang of languages as Language[]) {
      if (lang === 'en') continue;
      const missing = keys.filter((k) => !k.includes('.') && !keys.includes(`${k}.${lang}`));
      if (missing.length) return `templates needs ${missing.map((k) => `${k}.${lang}`).join(', ')} for language ${lang}`;
    }
    return { url, token: raw.token, channels, templates, languages, senderId: typeof raw.senderId === 'string' ? raw.senderId.slice(0, 11) : '' };
  }

  /** Only languages whose templates are registered: DLT refuses a Hindi text against an English template. */
  languages(config: ProviderConfig): Language[] {
    return withEnglish(config.languages);
  }

  async send(msg: OutboundText, config: ProviderConfig): Promise<{ providerRef: string }> {
    if (!(config.channels as string[]).includes(msg.channel)) throw new MessagingError(`The gateway does not send ${msg.channel}`, true);
    const all = config.templates as Record<string, Record<string, string>>;
    // Never another language's template: DLT refuses a text that does not match the template it names.
    const template = (msg.language === 'en' ? all[msg.kind] : all[`${msg.kind}.${msg.language}`]) ?? {};
    // `message` repeats the text under the original contract's field name, for adapters written for NOTIFY_WEBHOOK_URL.
    const body = JSON.stringify({ ...msg, message: msg.text, template, senderId: config.senderId || undefined });
    let res: { status: number; text(): Promise<string> };
    try {
      res = await this.http(String(config.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${String(config.token)}` },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new MessagingError(`Gateway not reached: ${(err as Error).message}`, false);
    }
    const text = await res.text().catch(() => '');
    if (res.status >= 200 && res.status < 300) {
      let id: unknown;
      try {
        id = (JSON.parse(text) as { id?: unknown }).id;
      } catch {
        id = undefined;
      }
      // Without an id the message still went; delivery reports just cannot be matched to it.
      return { providerRef: typeof id === 'string' && id.length > 0 && id.length <= 200 ? id : `webhook:${msg.reference}` };
    }
    const permanent = res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408;
    throw new MessagingError(`Gateway answered ${res.status}`, permanent);
  }

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, secret: string): boolean {
    const sig = headers['x-webhook-signature'];
    if (typeof sig !== 'string') return false;
    return safeEqual(sig.toLowerCase(), createHmac('sha256', secret).update(rawBody).digest('hex'));
  }

  parseWebhook(body: unknown): DeliveryReport[] {
    const reports = (body as { reports?: unknown })?.reports;
    if (!Array.isArray(reports)) throw new MessagingError('reports must be a list', true);
    return reports.map((r: { id?: unknown; status?: unknown; error?: unknown }) => {
      const status = String(r.status ?? '').toUpperCase();
      if (typeof r.id !== 'string' || !['DELIVERED', 'READ', 'FAILED'].includes(status)) throw new MessagingError('Each report needs id and status', true);
      return { providerRef: r.id, status: status as DeliveryReport['status'], error: typeof r.error === 'string' ? r.error.slice(0, 300) : undefined };
    });
  }
}
