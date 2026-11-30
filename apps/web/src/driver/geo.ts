export interface LatLng {
  lat: number;
  lng: number;
}

let last: (LatLng & { at: number }) | null = null;

/** Remembers the newest GPS fix so a status tap or an SOS can attach a position without waiting. */
export function rememberPosition(p: LatLng): void {
  last = { ...p, at: Date.now() };
}

/**
 * Best-effort current position: a recent fix if we have one, otherwise ask the device and give up after a few seconds.
 * Resolves null when location is unavailable or the person refuses; callers carry on without it.
 */
export function currentPosition(maxAgeMs = 60_000, timeoutMs = 4000): Promise<LatLng | null> {
  if (last && Date.now() - last.at < maxAgeMs) return Promise.resolve({ lat: last.lat, lng: last.lng });
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const giveUp = window.setTimeout(() => resolve(null), timeoutMs + 500);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        window.clearTimeout(giveUp);
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        rememberPosition(p);
        resolve(p);
      },
      () => {
        window.clearTimeout(giveUp);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: maxAgeMs },
    );
  });
}
