/**
 * The checkout slot picker a store embeds in its own pages (PRD STF-3; task L34). The shopper's browser cannot hold
 * the store's secret API key, so the picker uses a publishable key that can only list slots and hold one, and only from
 * the web addresses (origins) the merchant has listed. The order itself is still placed by the store's server with the
 * secret key, naming the hold.
 */
import { randomBytes } from 'node:crypto';

/** At most this many web addresses per client may embed the picker. */
export const MAX_EMBED_ORIGINS = 10;

/** A publishable key: not secret, shown in the store's page source. */
export const EMBED_KEY = /^pk_[A-Za-z0-9_-]{24}$/;

export function newEmbedKey(): string {
  return `pk_${randomBytes(18).toString('base64url')}`;
}

/**
 * The origin (scheme, host and port) a merchant typed, written as browsers send it in the Origin header, or why it
 * cannot be used: https only, except http to this machine outside production; no path, query, user name or password.
 */
export function normaliseOrigin(raw: string, production: boolean): { origin: string } | { error: string } {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { error: `"${text}" is not a web address` };
  }
  if (url.username || url.password) return { error: `"${text}": leave out the user name and password` };
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) return { error: `"${text}": the address of the site only, with no path (https://shop.example.in)` };
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol === 'https:' || (url.protocol === 'http:' && local && !production)) return { origin: url.origin };
  return { error: `"${text}" must start with https://` };
}

/** Whether a request's Origin header is one of the client's. An absent Origin is never allowed: the picker runs in a browser. */
export function originAllowed(origin: string | undefined, allowed: readonly string[]): boolean {
  if (!origin) return false;
  return allowed.includes(origin.toLowerCase());
}
