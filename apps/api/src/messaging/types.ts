/**
 * Text messages (SMS, WhatsApp) through a provider adapter (PRD CTL-3; task L15). In India every SMS must match a
 * template registered on the DLT platform, and WhatsApp business messages use templates approved by Meta, so the
 * platform never sends free text: it sends a message *kind* with named parameters, and the provider's settings map
 * each kind to its registered template.
 */

import type { Language } from '../domain/languages';

export type TextChannel = 'SMS' | 'WHATSAPP';

export interface ProviderConfig {
  [key: string]: unknown;
}

/** What a provider is asked to send. `to` is the number with the country code (91XXXXXXXXXX). */
export interface OutboundText {
  /** Our message id: providers echo it back in delivery reports where they can. */
  reference: string;
  channel: TextChannel;
  to: string;
  kind: string;
  /** The language of `text` (pick the template registered for it). */
  language: Language;
  /** The rendered text (what the SMS template with these parameters reads as). */
  text: string;
  params: Record<string, string>;
}

/** A delivery report from the provider, keyed by the provider's message id. */
export interface DeliveryReport {
  providerRef: string;
  status: 'DELIVERED' | 'READ' | 'FAILED';
  error?: string;
}

/** `permanent` means trying again cannot help (a bad number, a template the provider refused). */
export class MessagingError extends Error {
  constructor(message: string, readonly permanent: boolean) {
    super(message);
  }
}

export interface MessagingProvider {
  readonly code: string;
  readonly name: string;
  /** The test provider: refused in production. */
  readonly testOnly?: boolean;
  readonly channels: readonly TextChannel[];
  /** Checks and completes the settings; a string is the reason they are refused. */
  checkConfig(raw: Record<string, unknown>): ProviderConfig | string;
  /** The languages this set-up has templates for (English always); others are sent in English. */
  languages(config: ProviderConfig): Language[];
  send(msg: OutboundText, config: ProviderConfig): Promise<{ providerRef: string }>;
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, secret: string): boolean;
  /** Throws on a body it cannot read. */
  parseWebhook(body: unknown): DeliveryReport[];
}

/** A configured language list, always with English. */
export function withEnglish(list: unknown): Language[] {
  const langs = Array.isArray(list) ? (list as Language[]) : [];
  return langs.includes('en') ? langs : ['en', ...langs];
}

/** 10-digit Indian mobile number to the form providers want. */
export const withCountryCode = (tenDigits: string) => `91${tenDigits}`;
