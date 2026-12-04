import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { firstFix, Fix, PingResult, PresencePinger, rejoinIfLive } from './lib/presence';
import { api, PING_KEY, prefs, ready, VEHICLE_KEY } from './services';

/**
 * Location while the app is in the background (task L12). Android shows a lasting notification while the driver is
 * online, as the law on foreground services requires; the driver turns it off by going offline.
 */
export const LOCATION_TASK = 'lms-presence';
const pinger = new PresencePinger(api);
const listeners = new Set<(r: PingResult) => void>();

/** Screens listen for what the pings answer (taken offline, outside the area). */
export function onPing(listener: (r: PingResult) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

TaskManager.defineTask<{ locations: Location.LocationObject[] }>(LOCATION_TASK, async ({ data, error }) => {
  if (error || !data) return;
  await ready();
  const fixes: Fix[] = data.locations.map((l) => ({ lat: l.coords.latitude, lng: l.coords.longitude, at: l.timestamp, speed: l.coords.speed ?? null, mocked: l.mocked }));
  let result = await pinger.onFixes(fixes);
  // Timed out in a tunnel during a trip: back online at once, or the customer loses the truck.
  if (result.kind === 'OFFLINE' && (await rejoinIfLive(api, fixes, prefs.get(VEHICLE_KEY)))) result = { kind: 'REJOINED' };
  // Also when the screens are gone (the app swiped away): an ended session must not ping for ever.
  if (result.kind === 'OFFLINE' || result.kind === 'MOCK' || result.kind === 'ENDED') await stopSharing();
  const final = result;
  listeners.forEach((l) => l(final));
});

/** Asks for location "all the time"; false if the driver refused. */
export async function askLocationPermission(): Promise<boolean> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') return false;
  const bg = await Location.requestBackgroundPermissionsAsync();
  return bg.status === 'granted';
}

const toFix = (l: Location.LocationObject): Fix => ({ lat: l.coords.latitude, lng: l.coords.longitude, at: l.timestamp, speed: l.coords.speed ?? null, mocked: l.mocked });

/** A fresh fix within `timeoutMs`, else the last known one (the server judges whether it is fresh enough). */
export async function currentFix(timeoutMs = 8_000): Promise<Fix> {
  return firstFix(
    async () => toFix(await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High })),
    async () => {
      const l = await Location.getLastKnownPositionAsync({ maxAge: 5 * 60_000 });
      return l ? toFix(l) : null;
    },
    timeoutMs,
  );
}

/** Whether the phone is sending positions: Android can stop the service (battery savers) while the app was away. */
export async function isSharing(): Promise<boolean> {
  return Location.hasStartedLocationUpdatesAsync(LOCATION_TASK);
}

export async function startSharing(intervalSec: number, notice: { title: string; body: string }) {
  pinger.setInterval(intervalSec);
  prefs.set(PING_KEY, String(intervalSec));
  if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) await Location.stopLocationUpdatesAsync(LOCATION_TASK);
  await Location.startLocationUpdatesAsync(LOCATION_TASK, {
    accuracy: Location.Accuracy.High,
    timeInterval: intervalSec * 1000,
    distanceInterval: 0,
    showsBackgroundLocationIndicator: true,
    pausesUpdatesAutomatically: false,
    foregroundService: { notificationTitle: notice.title, notificationBody: notice.body, killServiceOnDestroy: false },
  });
}

export async function stopSharing() {
  if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) await Location.stopLocationUpdatesAsync(LOCATION_TASK);
}
