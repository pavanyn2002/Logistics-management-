/**
 * Status webhooks to platforms and storefronts (PRD CHN-4, STF-2; task L33), in the Standard Webhooks format
 * (https://www.standardwebhooks.com): headers `webhook-id`, `webhook-timestamp` (Unix seconds) and `webhook-signature`
 * (`v1,<base64 HMAC-SHA256 of "<id>.<timestamp>.<body>">`), keyed by the base64 part of a `whsec_` secret.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

/** The event types a platform can subscribe to. An endpoint with none listed gets them all. */
export const WEBHOOK_EVENTS = [
  'order.created',
  'order.cancelled',
  'order.slot_changed',
  'order.eta_changed',
  'trip.assigned',
  'trip.status_changed',
  'order.delivered',
  'order.returned',
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number] | 'webhook.test';

export const isWebhookEvent = (s: string): s is (typeof WEBHOOK_EVENTS)[number] => (WEBHOOK_EVENTS as readonly string[]).includes(s);

/** How far a re-planned arrival must move before the platform is told (task L40): smaller shifts are noise. */
export const ETA_CHANGE_MIN = 15;

/** Whether a stop's planned arrival moved enough to tell the platform: both known, and at least ETA_CHANGE_MIN apart. */
export function etaChanged(previous: Date | null | undefined, next: Date | null | undefined, minMinutes = ETA_CHANGE_MIN): boolean {
  if (!previous || !next) return false;
  return Math.abs(next.getTime() - previous.getTime()) >= minMinutes * 60_000;
}

/** Whether an endpoint subscribed to these types takes this event (a test goes to the endpoint it was sent to only). */
export const subscribes = (events: readonly string[], type: string): boolean => events.length === 0 || events.includes(type);

/**
 * When each attempt after the first is made, from the previous one: the Standard Webhooks schedule (5 s, 5 min,
 * 30 min, 2 h, 5 h, 10 h, 10 h), so an endpoint down for a day still gets the event. After the last it is failed;
 * staff can send it again.
 */
export const RETRY_DELAYS_MS = [5_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 5 * 3600_000, 10 * 3600_000, 10 * 3600_000] as const;
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

/** When to try again after `attempts` tries have failed, or null when there are no tries left. */
export function nextAttemptAt(attempts: number, now: Date): Date | null {
  if (attempts < 1 || attempts >= MAX_ATTEMPTS) return null;
  return new Date(now.getTime() + RETRY_DELAYS_MS[attempts - 1]);
}

/** Whether an answer means the event arrived: any 2xx. Everything else, redirects included, is tried again. */
export const delivered = (status: number): boolean => status >= 200 && status < 300;

const SECRET_PREFIX = 'whsec_';

/** A new signing secret: `whsec_` and 32 random bytes in base64. */
export const newWebhookSecret = (): string => `${SECRET_PREFIX}${randomBytes(32).toString('base64')}`;

function keyOf(secret: string): Buffer {
  const raw = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  return Buffer.from(raw, 'base64');
}

/** The `webhook-signature` header for one message. */
export function signWebhook(secret: string, msgId: string, timestamp: number, body: string): string {
  const mac = createHmac('sha256', keyOf(secret)).update(`${msgId}.${timestamp}.${body}`).digest('base64');
  return `v1,${mac}`;
}

/**
 * The header for a message signed with each secret in turn, space-separated (Standard Webhooks): while a rotated secret
 * overlaps the old one, a receiver holding either accepts the message.
 */
export const signWebhookAll = (secrets: readonly string[], msgId: string, timestamp: number, body: string): string =>
  secrets.map((s) => signWebhook(s, msgId, timestamp, body)).join(' ');

/** How long an old secret keeps signing after a rotation unless told otherwise, and the most it may (hours). */
export const ROTATION_OVERLAP_DEFAULT_HOURS = 24;
export const ROTATION_OVERLAP_MAX_HOURS = 72;

/** Until when the old secret still signs after a rotation at `now` with this overlap, or null when it stops at once. */
export function overlapUntil(hours: number, now: Date): Date | null {
  if (!Number.isInteger(hours) || hours < 0 || hours > ROTATION_OVERLAP_MAX_HOURS) throw new RangeError(`overlap is 0 to ${ROTATION_OVERLAP_MAX_HOURS} whole hours`);
  return hours === 0 ? null : new Date(now.getTime() + hours * 3600_000);
}

/** Most a receiver should allow between the timestamp and its clock, to refuse a replayed message. */
export const TIMESTAMP_TOLERANCE_SEC = 5 * 60;

/**
 * Checks a message as a receiver should (for the docs, the adapters and the tests): one of the space-separated
 * `v1,` signatures matches, and the timestamp is within the tolerance of now.
 */
export function verifyWebhook(secret: string, headers: { id?: string; timestamp?: string; signature?: string }, body: string, now = new Date()): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  const ts = Number(timestamp);
  if (Math.abs(now.getTime() / 1000 - ts) > TIMESTAMP_TOLERANCE_SEC) return false;
  const expected = Buffer.from(signWebhook(secret, id, ts, body).slice(3), 'base64');
  return signature.split(' ').some((part) => {
    if (!part.startsWith('v1,')) return false;
    const got = Buffer.from(part.slice(3), 'base64');
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

/**
 * Whether an endpoint address is one we send to: https, with a host name and no user name or password in it. Plain http
 * is allowed only to this machine outside production (development receivers and the tests).
 */
export function endpointUrlProblem(raw: string, production: boolean): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'url is not a web address';
  }
  if (raw.length > 500) return 'url is at most 500 characters';
  if (url.username || url.password) return 'url carries no user name or password: the signature proves who sent it';
  if (url.hash) return 'url has no #fragment';
  if (url.protocol === 'https:') return null;
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol === 'http:' && local && !production) return null;
  return 'url must be an https address';
}

/**
 * Whether an address is not on the public internet: loopback, private ranges, link-local (cloud metadata), carrier-grade
 * NAT, multicast, unspecified, and their IPv6 forms. Sending there would let a platform's endpoint reach this server's
 * own network (server-side request forgery).
 */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return NON_PUBLIC.check(ip, 'ipv4');
  if (kind !== 6) return true;
  // The block list also matches IPv4-mapped IPv6 in either spelling (`::ffff:10.0.0.1` and `::ffff:a00:1`), which is how
  // the URL parser writes a mapped literal (review of L33).
  return NON_PUBLIC.check(ip, 'ipv6');
}

const NON_PUBLIC = (() => {
  const list = new BlockList();
  const v4: Array<[string, number]> = [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
  ];
  for (const [net, bits] of v4) list.addSubnet(net, bits, 'ipv4');
  const v6: Array<[string, number]> = [
    // Unspecified, loopback and IPv4-compatible (::/96); NAT64 (64:ff9b::/96, 64:ff9b:1::/48), Teredo (2001::/32) and
    // 6to4 (2002::/16), which carry an IPv4 address inside; unique local, link-local and multicast.
    ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2001::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
  ];
  for (const [net, bits] of v6) list.addSubnet(net, bits, 'ipv6');
  return list;
})();
