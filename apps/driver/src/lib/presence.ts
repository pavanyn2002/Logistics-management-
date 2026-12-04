import { ApiError } from './api';
import { isLive, TripStatus } from './tripFlow';

/**
 * Presence pings from the phone's position (PRD DSP-1; task L12). The phone reports positions in the background; the
 * newest one goes to `POST /presence/ping` no more often than the server's interval. While the driver drives a
 * trip's vehicle the server also uses it as the trip's tracking, so nothing else is sent for the trip.
 */
export interface Fix {
  lat: number;
  lng: number;
  /** When the phone took it, ms. */
  at: number;
  /** m/s from the phone, or null. */
  speed: number | null;
  mocked?: boolean;
}

export type PingResult =
  | { kind: 'SENT'; inServiceArea: boolean; tripId: string | null }
  | { kind: 'SKIPPED' }
  /** The server took the driver offline (timeout, staff, a deactivation): stop and show it. */
  | { kind: 'OFFLINE' }
  /** Taken offline (a timeout in a tunnel) during a trip, and back online at once so the trip stays tracked. */
  | { kind: 'REJOINED' }
  /** The session is over (signed out elsewhere, a new password) or the account is barred: stop for good. */
  | { kind: 'ENDED' }
  /** A simulated position was refused. */
  | { kind: 'MOCK' }
  | { kind: 'FAILED'; code: string };

interface Poster {
  post<T>(path: string, body: unknown): Promise<T>;
}

/** The newest real fix from a batch, ignoring ones older than the last sent. */
export function newestFix(fixes: readonly Fix[], lastSentAt: number): Fix | null {
  const fresh = fixes.filter((f) => Number.isFinite(f.lat) && Number.isFinite(f.lng) && f.at > lastSentAt);
  return fresh.length ? fresh.reduce((a, b) => (b.at > a.at ? b : a)) : null;
}

export class PresencePinger {
  private lastSentAt = 0;
  private lastFixAt = 0;

  constructor(
    private readonly api: Poster,
    private intervalMs = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  setInterval(sec: number) {
    this.intervalMs = Math.max(3, sec) * 1000;
  }

  async onFixes(fixes: readonly Fix[]): Promise<PingResult> {
    const fix = newestFix(fixes, this.lastFixAt);
    if (!fix) return { kind: 'SKIPPED' };
    // A little early is fine: the server times out at twice the interval or more.
    if (this.now() - this.lastSentAt < this.intervalMs * 0.8) return { kind: 'SKIPPED' };
    this.lastSentAt = this.now();
    this.lastFixAt = fix.at;
    const speedKmph = fix.speed !== null && fix.speed >= 0 ? Math.round(fix.speed * 3.6) : undefined;
    try {
      const res = await this.api.post<{ inServiceArea: boolean; tripId: string | null }>('/presence/ping', {
        lat: fix.lat, lng: fix.lng, ...(speedKmph !== undefined ? { speedKmph } : {}), ...(fix.mocked ? { mock: true } : {}),
      });
      return { kind: 'SENT', inServiceArea: res.inServiceArea, tripId: res.tripId };
    } catch (err) {
      const code = typeof err === 'object' && err && 'code' in err ? String((err as { code: unknown }).code) : 'NETWORK';
      const status = typeof err === 'object' && err && 'status' in err ? Number((err as { status: unknown }).status) : 0;
      if (code === 'NOT_ONLINE') return { kind: 'OFFLINE' };
      if (code === 'SESSION_EXPIRED' || status === 401 || status === 403) return { kind: 'ENDED' };
      if (code === 'MOCK_LOCATION') return { kind: 'MOCK' };
      // Let the next fix try again at once after a failure.
      this.lastSentAt = 0;
      return { kind: 'FAILED', code };
    }
  }
}

/**
 * A position within `timeoutMs`: the phone's fresh fix, or else its last known one. GPS can take minutes under a
 * roof or never answer; an arrival or an emergency must not wait on it. Throws `NO_FIX` when there is neither.
 */
export async function firstFix(fresh: () => Promise<Fix>, lastKnown: () => Promise<Fix | null>, timeoutMs: number): Promise<Fix> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    const got = await Promise.race([fresh().catch(() => null), timeout]);
    if (got) return got;
    const last = await lastKnown().catch(() => null);
    if (last) return last;
    throw new ApiError(0, 'NO_FIX', 'Could not get your position');
  } finally {
    clearTimeout(timer);
  }
}

interface Api {
  get<T>(path: string, query?: Record<string, string | number>): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
}

/**
 * After the server took the driver offline, goes online again with the same vehicle when a trip is in progress, so
 * the customer keeps tracking it. The server refuses a suspended driver, so this never undoes a deactivation.
 */
export async function rejoinIfLive(api: Api, fixes: readonly Fix[], vehicleId: string | null): Promise<boolean> {
  const fix = newestFix(fixes, 0);
  if (!fix || !vehicleId || fix.mocked) return false;
  try {
    const list = await api.get<{ items: { status: TripStatus }[] }>('/trips', { pageSize: 20 });
    if (!list.items.some((t) => isLive(t.status))) return false;
    await api.post('/presence/online', { vehicleId, lat: fix.lat, lng: fix.lng });
    return true;
  } catch {
    return false;
  }
}
