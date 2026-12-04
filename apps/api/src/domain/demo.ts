/**
 * Demo mode (PRD ADM-5; task L26): simulated drivers for sales demonstrations and staff training, as pure functions.
 */
import type { TripStatus } from '@prisma/client';
import { haversineKm } from './eway';

export interface Point {
  lat: number;
  lng: number;
}

/** Demo drivers at most, and by default. */
export const DEMO_MAX_DRIVERS = 20;
export const DEMO_DEFAULT_DRIVERS = 5;
/** How far a demo vehicle moves each tick (every 5 seconds): quick enough for a trip across town in a few minutes. */
export const DEMO_STEP_M = 400;
/** A demo driver takes an offer this long after it arrives, so staff see it offered first. */
export const DEMO_ACCEPT_AFTER_MS = 6_000;
/** Demo drivers start this far from the city centre at most. */
export const DEMO_SPREAD_M = 4_000;
/** Close enough to a site to report arriving. */
export const DEMO_ARRIVED_M = 40;

const M_PER_DEG_LAT = 111_320;

/**
 * One step from `from` toward `to`, at most `stepM`: the point reached and whether it is the destination. Moves along
 * the straight line, which is enough for a demonstration.
 */
export function stepToward(from: Point, to: Point, stepM: number): Point & { arrived: boolean } {
  const metres = haversineKm(from.lat, from.lng, to.lat, to.lng) * 1000;
  if (metres <= Math.max(stepM, DEMO_ARRIVED_M)) return { lat: to.lat, lng: to.lng, arrived: true };
  const f = stepM / metres;
  return { lat: round6(from.lat + (to.lat - from.lat) * f), lng: round6(from.lng + (to.lng - from.lng) * f), arrived: false };
}

/** Where the `i`-th of `n` demo drivers starts: spread on rings around the centre, the same place each time. */
export function startingPoint(centre: Point, i: number, n: number, spreadM = DEMO_SPREAD_M): Point {
  const ring = 0.35 + 0.65 * ((i % 3) + 1) / 3;
  const angle = (2 * Math.PI * i) / Math.max(1, n);
  const north = Math.cos(angle) * spreadM * ring;
  const east = Math.sin(angle) * spreadM * ring;
  return {
    lat: round6(centre.lat + north / M_PER_DEG_LAT),
    lng: round6(centre.lng + east / (M_PER_DEG_LAT * Math.cos((centre.lat * Math.PI) / 180))),
  };
}

/** A small wander for an idle demo vehicle, so its position stays fresh and it is seen moving on the map. */
export function wander(p: Point, tick: number): Point {
  const d = 0.0004 * Math.sin(tick / 3);
  return { lat: round6(p.lat + d), lng: round6(p.lng + d / 2) };
}

/**
 * What a demo driver does next on a trip in this status: drive to a site, or report the next step. Statuses it leaves
 * to staff (held, returning, waiting for the proof's review) are null.
 */
export type DemoStep = { drive: 'pickup' | 'drop'; then: TripStatus } | { report: TripStatus } | { pod: true } | null;

export function demoStep(status: TripStatus): DemoStep {
  switch (status) {
    case 'ASSIGNED':
      return { drive: 'pickup', then: 'AT_PICKUP' };
    case 'AT_PICKUP':
      return { report: 'LOADED' };
    case 'LOADED':
      return { report: 'IN_TRANSIT' };
    case 'IN_TRANSIT':
      return { drive: 'drop', then: 'AT_DROP' };
    case 'AT_DROP':
      return { report: 'UNLOADED' };
    case 'UNLOADED':
      return { pod: true };
    default:
      return null;
  }
}

/** A demo driver's phone number: 555 and seven digits, which no Indian mobile starts with, so nothing reaches a person. */
export const demoPhone = (i: number): string => `555${String(i).padStart(7, '0')}`;

/** A demo vehicle's registration number. */
export const demoRegNo = (i: number): string => `KA00DM${String(i).padStart(4, '0')}`;

/** Two letters standing for a vehicle type in a demo registration number (types sharing a prefix get different ones). */
export function demoTypeTag(code: string): string {
  let h = 0;
  for (const c of code) h = (h * 31 + c.charCodeAt(0)) % 676;
  return String.fromCharCode(65 + Math.floor(h / 26), 65 + (h % 26));
}

/** A demo driver's PAN, in the right shape and different for each, so reports never take two demo drivers for one. */
export const demoPan = (i: number): string => `DMOPD${String(i).padStart(4, '0')}Z`;

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
