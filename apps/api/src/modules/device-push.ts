/**
 * Push to the native driver app (task L12). The app registers its Expo push token; messages go through the Expo push
 * service, which hands them to Firebase Cloud Messaging (Android) and APNs (iOS). Without NATIVE_PUSH=expo the
 * native channel is off; tests use the mock.
 */

/** An Expo push token, as the app's `getExpoPushTokenAsync` returns it. */
export const EXPO_TOKEN_RE = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/;

export interface DevicePayload {
  title: string;
  body: string;
  url: string | null;
  kind: string;
}

/** Sends one push to one device; throws an error with `gone: true` when the device is no longer registered. */
export interface DeviceTransport {
  send(token: string, payload: DevicePayload): Promise<void>;
}

/** The test transport: keeps payloads in memory; tokens in `gone` answer like an uninstalled app. */
export class MockDeviceTransport implements DeviceTransport {
  static readonly sent: Array<{ token: string; payload: DevicePayload }> = [];
  static readonly gone = new Set<string>();
  async send(token: string, payload: DevicePayload) {
    if (MockDeviceTransport.gone.has(token)) throw Object.assign(new Error('DeviceNotRegistered'), { gone: true });
    MockDeviceTransport.sent.push({ token, payload });
  }
}

const SEND_TIMEOUT_MS = 10_000;

/** Kinds that ring on the app's urgent Android channel (sound, heads-up): new offers and new trips. */
const URGENT = new Set(['NEW_OFFER', 'TRIP_ASSIGNED', 'ROUTE_ASSIGNED']);
/** An offer lasts seconds; one delivered after the phone comes back from a dead zone would ring for nothing. */
const SHORT_LIVED: Record<string, number> = { NEW_OFFER: 60 };
const DEFAULT_TTL_SEC = 3600;

export function androidChannel(kind: string): string {
  return URGENT.has(kind) ? 'offers' : 'default';
}

/** How long the push service keeps trying to deliver, seconds. */
export function ttlFor(kind: string): number {
  return SHORT_LIVED[kind] ?? DEFAULT_TTL_SEC;
}

/** The Expo push service (https://docs.expo.dev/push-notifications/sending-notifications/). */
export class ExpoPushTransport implements DeviceTransport {
  constructor(
    private readonly url: string,
    private readonly accessToken: string | null,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async send(token: string, payload: DevicePayload) {
    const res = await this.fetchFn(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}) },
      body: JSON.stringify({
        to: token, title: payload.title, body: payload.body, data: { url: payload.url, kind: payload.kind },
        sound: 'default', priority: 'high', channelId: androidChannel(payload.kind), ttl: ttlFor(payload.kind),
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Expo push answered ${res.status}`);
    type Ticket = { status?: string; message?: string; details?: { error?: string } };
    const body = (await res.json().catch(() => null)) as { data?: Ticket | Ticket[] } | null;
    // One message sent: the ticket comes back on its own, or as a list of one.
    const ticket = Array.isArray(body?.data) ? body.data[0] : body?.data;
    if (ticket?.status === 'error') {
      const code = ticket.details?.error ?? 'Error';
      throw Object.assign(new Error(`Expo push: ${code}`), { gone: code === 'DeviceNotRegistered' });
    }
    if (ticket?.status !== 'ok') throw new Error('Expo push gave no ticket');
  }
}
