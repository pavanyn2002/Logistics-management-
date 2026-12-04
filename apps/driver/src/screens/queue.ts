import type { StringKey } from '../i18n/strings';
import { ApiClient, ApiError } from '../lib/api';
import type { QueuedAction } from '../lib/actionQueue';
import { statusReached, TripStatus } from '../lib/tripFlow';
import { actionQueue } from '../services';

/**
 * Sends one waiting action. A step refused as a bad transition may have arrived on an earlier try whose answer was
 * lost (the signal went mid-request): when the trip is already at or past it, it counts as sent.
 */
export async function sendQueued(api: ApiClient, a: QueuedAction): Promise<void> {
  if (a.kind === 'message') {
    await api.post(`/trips/${a.tripId}/messages`, a.body);
    return;
  }
  try {
    await api.post(`/trips/${a.tripId}/transition`, a.body);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'BAD_TRANSITION') {
      const trip = await api.get<{ status: TripStatus }>(`/trips/${a.tripId}`);
      if (statusReached(trip.status, a.body.to as TripStatus)) return;
    }
    throw e;
  }
}

/** The status a trip will have once its waiting steps arrive, or null when none wait. */
export function queuedStatus(tripId: string): TripStatus | null {
  const steps = actionQueue().pending(tripId).filter((a) => a.kind === 'transition');
  const last = steps[steps.length - 1];
  return last && last.kind === 'transition' ? (last.body.to as TripStatus) : null;
}

/** Sends what waited for signal; returns a line for the driver about any step the office refused, or null. */
export async function flushQueue(api: ApiClient, t: (k: StringKey, p?: Record<string, string | number>) => string): Promise<string | null> {
  const out = await actionQueue().flush((a: QueuedAction) => sendQueued(api, a));
  if (!out.rejected.length) return null;
  return out.rejected.map((r) => t('error.rejected', { step: r.action.kind === 'transition' ? r.action.body.to : r.action.body.preset, reason: r.error.message })).join('\n');
}
