export interface LatLng {
  lat: number;
  lng: number;
}

export interface Fix extends LatLng {
  /** When the device took the fix (ms since 1970); the server refuses an arrival on an old one (L21). */
  at: number;
}

let last: Fix | null = null;

/** Remembers the newest GPS fix so a status tap or an SOS can attach a position without waiting. */
export function rememberPosition(p: LatLng, at = Date.now()): void {
  last = { ...p, at };
}

/**
 * Best-effort current position: a recent fix if we have one, otherwise ask the device and give up after a few seconds.
 * Resolves null when location is unavailable or the person refuses; callers carry on without it.
 */
export function currentPosition(maxAgeMs = 60_000, timeoutMs = 4000): Promise<Fix | null> {
  if (last && Date.now() - last.at < maxAgeMs) return Promise.resolve({ ...last });
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const giveUp = window.setTimeout(() => resolve(null), timeoutMs + 500);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        window.clearTimeout(giveUp);
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        // Some browsers give no timestamp; then the fix is as old as now.
        const at = Number.isFinite(pos.timestamp) && pos.timestamp > 0 ? Math.min(pos.timestamp, Date.now()) : Date.now();
        rememberPosition(p, at);
        resolve({ ...p, at });
      },
      () => {
        window.clearTimeout(giveUp);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: maxAgeMs },
    );
  });
}
