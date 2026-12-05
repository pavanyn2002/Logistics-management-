import { createHmac, timingSafeEqual } from 'node:crypto';

/** Constant-time comparison of two strings (false when their lengths differ). */
export function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const hmacBase64 = (key: string | Buffer, data: string | Buffer) => createHmac('sha256', key).update(data).digest('base64');

/** Shopify webhooks: X-Shopify-Hmac-Sha256 is the base64 HMAC-SHA256 of the raw body under the app's client secret. */
export function shopifyWebhookOk(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  return !!header && sameText(hmacBase64(appSecret, rawBody), header);
}

/**
 * Shopify's install and OAuth redirects: `hmac` is the hex HMAC-SHA256, under the app's client secret, of the other
 * query parameters sorted by name and joined as `a=1&b=2`.
 */
export function shopifyQueryOk(query: URLSearchParams, appSecret: string): boolean {
  const hmac = query.get('hmac');
  if (!hmac) return false;
  const message = [...query.entries()].filter(([k]) => k !== 'hmac' && k !== 'signature').sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');
  return sameText(createHmac('sha256', appSecret).update(message).digest('hex'), hmac);
}

/** WooCommerce webhooks: X-WC-Webhook-Signature is the base64 HMAC-SHA256 of the raw body under the webhook's secret. */
export function wooWebhookOk(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  return !!header && sameText(hmacBase64(secret, rawBody), header);
}

/** How far a platform event's timestamp may be from now. */
const TOLERANCE_SEC = 5 * 60;

/**
 * The platform's status events (Standard Webhooks): `webhook-signature` holds one or more `v1,<base64>` HMACs of
 * `<id>.<timestamp>.<body>` under the base64 part of the `whsec_` secret.
 */
export function platformEventOk(headers: { id?: string; timestamp?: string; signature?: string }, rawBody: Buffer, secret: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowSec - Number(timestamp)) > TOLERANCE_SEC) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = hmacBase64(key, Buffer.concat([Buffer.from(`${id}.${timestamp}.`), rawBody]));
  return signature.split(' ').some((part) => part.startsWith('v1,') && sameText(part.slice(3), expected));
}
