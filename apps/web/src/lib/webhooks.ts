/** Status webhooks to platforms (PRD CHN-4, STF-2; task L33): what the console shows and checks before sending. */

export const WEBHOOK_EVENTS = ['order.created', 'order.cancelled', 'order.slot_changed', 'order.eta_changed', 'trip.assigned', 'trip.status_changed', 'order.delivered', 'order.returned'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const WEBHOOK_EVENT_TEXT: Record<WebhookEvent, string> = {
  'order.created': 'Order created',
  'order.cancelled': 'Order cancelled',
  'order.slot_changed': 'Delivery slot changed',
  'order.eta_changed': 'Expected arrival moved (route re-planned on the road)',
  'trip.assigned': 'Vehicle assigned (with the route and stop)',
  'trip.status_changed': 'Trip moved on (pickup, drop, failed attempt…)',
  'order.delivered': 'Delivered (proof checked)',
  'order.returned': 'Returned to the sender',
};

export interface WebhookEndpoint { id: string; url: string; events: string[]; active: boolean; previousSecretUntil: string | null; createdAt: string; updatedAt: string }

/** How long the old secret keeps signing after an ordinary rotation (the server's default). */
export const ROTATION_OVERLAP_HOURS = 24;

/** Whether the secret before the last rotation still signs beside the new one at `now`. */
export const oldSecretSigns = (e: Pick<WebhookEndpoint, 'previousSecretUntil'>, now: Date): boolean =>
  e.previousSecretUntil != null && new Date(e.previousSecretUntil).getTime() > now.getTime();
export interface IssuedEndpoint extends WebhookEndpoint { secret: string }

export type DeliveryStatus = 'PENDING' | 'SENDING' | 'SUCCEEDED' | 'FAILED';
export interface WebhookDelivery {
  id: string; status: DeliveryStatus; attempts: number; nextAttemptAt: string; lastAttemptAt: string | null; lastStatus: number | null; lastError: string | null;
  deliveredAt: string | null; createdAt: string;
  event: { id: string; type: string; orderId: string | null; payload: { data?: { order?: { orderNo?: string; externalRef?: string | null } } }; createdAt: string };
}

export const DELIVERY_TEXT: Record<DeliveryStatus, string> = { PENDING: 'Waiting', SENDING: 'Sending', SUCCEEDED: 'Delivered', FAILED: 'Failed' };
/** Badge tones by the console's status codes. */
export const DELIVERY_BADGE: Record<DeliveryStatus, string> = { PENDING: 'OPEN', SENDING: 'IN_PROGRESS', SUCCEEDED: 'ACTIVE', FAILED: 'FAILED' };

/** As the server checks it: https, no user name or password; plain http only to this machine, which production refuses. */
export function endpointUrlError(raw: string): string | undefined {
  const text = raw.trim();
  if (!text) return 'Enter the address the platform receives events at';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return 'This is not a web address';
  }
  if (text.length > 500) return 'At most 500 characters';
  if (url.username || url.password) return 'Leave out the user name and password: the signature proves who sent it';
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return 'The address must start with https://';
  return undefined;
}

/** The body for a new or changed endpoint: every event when all or none are ticked. */
export function endpointBody(url: string, events: readonly string[]): { url: string; events: string[] } {
  const all = events.length === 0 || WEBHOOK_EVENTS.every((e) => events.includes(e));
  return { url: url.trim(), events: all ? [] : WEBHOOK_EVENTS.filter((e) => events.includes(e)) };
}

/** What an endpoint is sent, in words. */
export const eventsText = (events: readonly string[]): string =>
  events.length === 0 ? 'Every event' : events.map((e) => WEBHOOK_EVENT_TEXT[e as WebhookEvent] ?? e).join(', ');

/** The last answer of a delivery, in words. */
export function lastAnswer(d: Pick<WebhookDelivery, 'status' | 'attempts' | 'lastStatus' | 'lastError'>): string {
  if (d.attempts === 0) return 'Not tried yet';
  if (d.status === 'SUCCEEDED') return `Answered ${d.lastStatus}`;
  return d.lastError ?? (d.lastStatus != null ? `Answered ${d.lastStatus}` : 'No answer');
}

export const canRedeliver = (d: Pick<WebhookDelivery, 'status'>): boolean => d.status === 'SUCCEEDED' || d.status === 'FAILED';
