import { useEffect, useState } from 'react';
import { ApiError, api, errorMessage, type StorageLike } from '../lib/api';
import { LocationBuffer } from '../lib/locationBuffer';
import { rememberPosition } from './geo';

/** off: no active trip, nothing is tracked. waiting: tracking started, no GPS fix yet. */
export type SharingStatus = 'off' | 'waiting' | 'on' | 'denied' | 'unavailable';

export interface SharingState {
  status: SharingStatus;
  tripId: string | null;
  queued: number;
  lastSentAt: number | null;
  lastError: string | null;
}

const OFF: SharingState = { status: 'off', tripId: null, queued: 0, lastSentAt: null, lastError: null };
const KEY_PREFIX = 'lms.loc.';
const FLUSH_EVERY_MS = 30_000;
/** Phones report a fix every second; one point every 10 seconds is plenty for a truck. */
const MIN_POINT_GAP_MS = 10_000;
/** The server will never accept these, so retrying would only keep stale positions on the phone. */
const PERMANENT = new Set([400, 403, 404, 409, 422]);

function storage(): StorageLike | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Positions queued for trips that are no longer the active one are deleted, not kept. */
function dropOtherBuffers(keepKey: string | null): void {
  const s = storage();
  if (!s) return;
  try {
    const stale: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(KEY_PREFIX) && k !== keepKey) stale.push(k);
    }
    stale.forEach((k) => s.removeItem(k));
  } catch {
    /* ignore */
  }
}

/**
 * Shares the phone's position for one active trip while the app is open.
 * `tripId` undefined means "not known yet" (do nothing); null means "no active trip" (stop and forget).
 * Points are buffered, sent every 30 seconds, and kept across failures, reloads and offline spells.
 */
export function useLocationSharing(tripId: string | null | undefined): SharingState {
  const [state, setState] = useState<SharingState>(OFF);

  useEffect(() => {
    if (tripId === undefined) return;
    if (tripId === null) {
      dropOtherBuffers(null);
      setState(OFF);
      return;
    }
    const key = KEY_PREFIX + tripId;
    dropOtherBuffers(key);
    if (!('geolocation' in navigator)) {
      setState({ ...OFF, status: 'unavailable', tripId });
      return;
    }

    const buffer = new LocationBuffer({ key, storage: storage(), cap: 500 });
    let stopped = false;
    let lastKept = 0;
    let firstSend = true;
    const patch = (p: Partial<SharingState>) => {
      if (!stopped) setState((s) => ({ ...s, ...p, tripId, queued: buffer.size }));
    };
    setState({ status: 'waiting', tripId, queued: buffer.size, lastSentAt: null, lastError: null });

    const flush = async () => {
      if (stopped || buffer.size === 0) return;
      if (navigator.onLine === false) {
        patch({});
        return;
      }
      const res = await buffer.flush((points) => api.post(`/trips/${tripId}/locations`, { points }));
      if (res.ok) {
        if (res.sent > 0) patch({ lastSentAt: Date.now(), lastError: null });
        return;
      }
      if (res.error instanceof ApiError && PERMANENT.has(res.error.status)) buffer.clear();
      patch({ lastError: errorMessage(res.error) });
    };

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude: lat, longitude: lng, speed } = pos.coords;
        const now = Date.now();
        // Trust the device's own fix time unless it is nonsense; never send a time in the future.
        const fixedAt = Number.isFinite(pos.timestamp) && pos.timestamp > now - 3_600_000 ? Math.min(pos.timestamp, now) : now;
        rememberPosition({ lat, lng }, fixedAt);
        if (fixedAt - lastKept >= MIN_POINT_GAP_MS) {
          lastKept = fixedAt;
          const kmph = typeof speed === 'number' && Number.isFinite(speed) && speed >= 0 ? Math.min(200, Math.round(speed * 36) / 10) : undefined;
          buffer.add({ recordedAt: new Date(fixedAt).toISOString(), lat, lng, ...(kmph !== undefined ? { speedKmph: kmph } : {}) });
        }
        patch({ status: 'on' });
        // Send the first position straight away so the office sees the vehicle without a 30-second wait.
        if (firstSend) {
          firstSend = false;
          void flush();
        }
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) patch({ status: 'denied' });
        else patch({ lastError: err.message || null });
      },
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 60_000 },
    );

    const timer = window.setInterval(() => void flush(), FLUSH_EVERY_MS);
    const onOnline = () => void flush();
    const onHide = () => {
      if (document.visibilityState === 'hidden') void flush();
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onHide);

    return () => {
      // No parting upload: when this runs because the trip has ended, the server would refuse it anyway.
      stopped = true;
      navigator.geolocation.clearWatch(watchId);
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [tripId]);

  return state;
}
