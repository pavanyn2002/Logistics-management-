import type { Sealer } from './crypto.js';
import { shopDomainOk } from './shopify.js';
import { DEFAULT_SETTINGS, type ConnectorStore, type Shop, type ShopSettings } from './store.js';

/** What the operator sets when connecting a store (the CLI, `npm run add-shop`). Secrets arrive in plain text and are sealed. */
export interface ShopSetup {
  kind: 'shopify' | 'woocommerce';
  /** The myshopify.com domain, or the WooCommerce site's https address. */
  domain: string;
  /** For WooCommerce: a short id used in the webhook address (letters, digits, dashes). */
  key?: string;
  platformKey?: string;
  platformEventSecret?: string;
  wooKey?: string;
  wooSecret?: string;
  wooWebhookSecret?: string;
  settings?: Partial<ShopSettings>;
}

/** Why a setup cannot be saved, or the saved shop. */
export function saveShop(store: ConnectorStore, sealer: Sealer, s: ShopSetup): Shop | { error: string } {
  const seal = (v: string | undefined, before: string | null) => (v ? sealer.seal(v) : before);
  if (s.kind === 'shopify' && !shopDomainOk(s.domain)) return { error: 'A Shopify shop is its myshopify.com domain' };
  if (s.kind === 'woocommerce') {
    let url: URL;
    try {
      url = new URL(s.domain);
    } catch {
      return { error: 'A WooCommerce shop is its site address (https://…)' };
    }
    if (url.protocol !== 'https:') return { error: 'The WooCommerce site must use https: its REST key is sent to it' };
    if (!s.key || !/^[A-Za-z0-9-]{1,40}$/.test(s.key)) return { error: 'Give the WooCommerce shop a short id: letters, digits and dashes' };
  }
  if (s.platformEventSecret && !/^whsec_[A-Za-z0-9+/=]{20,}$/.test(s.platformEventSecret)) return { error: 'The event secret is the whsec_… secret shown when the webhook was added' };
  const id = s.kind === 'shopify' ? `shopify:${s.domain}` : `woo:${s.key}`;
  const before = store.shop(id);
  const shop: Shop = {
    id, kind: s.kind, domain: s.kind === 'shopify' ? s.domain : new URL(s.domain).origin,
    platformKey: seal(s.platformKey, before?.platformKey ?? null),
    platformEventSecret: seal(s.platformEventSecret, before?.platformEventSecret ?? null),
    shopifyToken: before?.shopifyToken ?? null,
    wooKey: seal(s.wooKey, before?.wooKey ?? null),
    wooSecret: seal(s.wooSecret, before?.wooSecret ?? null),
    wooWebhookSecret: seal(s.wooWebhookSecret, before?.wooWebhookSecret ?? null),
    settings: { ...DEFAULT_SETTINGS, ...before?.settings, ...s.settings },
    fulfilments: before?.fulfilments ?? {},
    installedAt: before?.installedAt ?? new Date().toISOString(),
  };
  store.save(shop);
  return shop;
}
