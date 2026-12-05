/**
 * Parcels, labels and the driver's route (PRD RTS-2, RTS-3; task L31): what the console prints and the driver scans,
 * and which stop of a route is next.
 */
import type { RouteStop, RouteView } from './routes';

export type ScanStage = 'LOAD' | 'DROP';

export interface ParcelItem {
  id: string;
  seq: number;
  code: string;
  loadedAt: string | null;
  droppedAt: string | null;
}

export interface ParcelProgress {
  of: number;
  loaded: number;
  dropped: number;
}

export interface TripParcels {
  items: ParcelItem[];
  progress: ParcelProgress | null;
}

export interface ScanResult extends TripParcels {
  code: string;
  seq: number;
  stage: ScanStage;
  already: boolean;
  missing: string[];
}

export interface Labels {
  order: { id: string; orderNo: string; packages: number | null; dropName: string; dropAddress: string; dropCity: string; dropPincode: string | null; pickupCity: string };
  items: ParcelItem[];
}

export type FailReason = 'RECEIVER_ABSENT' | 'PREMISES_CLOSED' | 'REFUSED' | 'WRONG_ADDRESS' | 'NO_ACCESS' | 'OTHER';
export const FAIL_REASONS: readonly FailReason[] = ['RECEIVER_ABSENT', 'PREMISES_CLOSED', 'REFUSED', 'WRONG_ADDRESS', 'NO_ACCESS', 'OTHER'];

/** For the console; the driver's screens use their own language's words. */
export const FAIL_REASON_TEXT: Record<FailReason, string> = {
  RECEIVER_ABSENT: 'Receiver not there',
  PREMISES_CLOSED: 'Closed',
  REFUSED: 'Refused',
  WRONG_ADDRESS: 'Wrong address',
  NO_ACCESS: 'Could not reach',
  OTHER: 'Other',
};

/** Whether the driver waits out the waiting time first, as the API asks: someone may still come. */
export const failNeedsWait = (r: FailReason): boolean => r === 'RECEIVER_ABSENT' || r === 'PREMISES_CLOSED';

/** A failed-drop report the API takes, or why not: a reason reported without waiting says what happened. */
export function failReport(reason: FailReason, note: string): { reason: FailReason; note?: string } | { error: 'noteNeeded' } {
  const n = note.trim();
  if (!failNeedsWait(reason) && n.length < 2) return { error: 'noteNeeded' };
  return n.length >= 2 ? { reason, note: n } : { reason };
}

/** A stop's parcels for the console: "2 of 3 loaded, 1 dropped". */
export function parcelText(p: ParcelProgress): string {
  if (p.dropped) return `${p.dropped} of ${p.of} dropped`;
  return `${p.loaded} of ${p.of} loaded`;
}

/** The stage a trip's parcels are scanned at now, or null when they are not scanned in its present state. */
export function scanStageOf(status: string): ScanStage | null {
  if (status === 'AT_PICKUP') return 'LOAD';
  if (status === 'AT_DROP' || status === 'UNLOADED') return 'DROP';
  return null;
}

/** A code as a scanner read it or the driver typed it, as the API reads it. */
export const normaliseCode = (raw: string): string => raw.trim().toUpperCase().replace(/\s+/g, '');

const FINISHED: readonly string[] = ['DONE', 'FAILED', 'CANCELLED'];

/** The first stop still to work on, in route order, or -1 when the route is done. */
export function nextStopIndex(stops: readonly Pick<RouteStop, 'status'>[]): number {
  return stops.findIndex((s) => !FINISHED.includes(s.status));
}

/** Directions to a point in the phone's maps app, or null without a point. */
export function directionsUrl(place: { lat: number | null; lng: number | null }): string | null {
  if (place.lat == null || place.lng == null) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lng}&travelmode=driving`;
}

/** The routes a driver works today: not cancelled, by their shift's start. */
export function routesOfDay(routes: readonly RouteView[], date: string): RouteView[] {
  return routes.filter((r) => r.date === date && r.status !== 'CANCELLED').sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}
