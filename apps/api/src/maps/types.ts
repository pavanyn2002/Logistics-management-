import type { RouteProfile } from '../domain/maps';

/**
 * Maps providers (PRD RTE-1, CTL-1; TRD 16.9; task L17): road distance and time, place search and reverse geocoding,
 * behind one interface so the provider can change without touching fares, booking or the console.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/** The road between points: metres and seconds. */
export interface RoadRoute {
  distanceM: number;
  durationS: number;
}

/** A place a search or reverse geocode found. */
export interface Place {
  name: string;
  address: string;
  lat: number;
  lng: number;
  pincode: string | null;
}

/** What the vehicle is, so a provider with a truck profile can route it legally. */
export type { RouteProfile };

export type MapsConfig = Record<string, unknown>;

export interface MapsAdapter {
  readonly code: string;
  readonly name: string;
  /** A test provider: never listed, used or offered in production. */
  readonly testOnly?: boolean;
  /** Checks and normalises the settings an admin saves; throws MapsError(refused) with a reason. */
  checkConfig(config: MapsConfig): MapsConfig;
  /** The road from the first point to the last through the others; null when the provider finds no road. */
  route(points: LatLng[], profile: RouteProfile, config: MapsConfig): Promise<RoadRoute | null>;
  /** Places matching what was typed, nearest to `near` first when given. At most `limit`. */
  search(query: string, near: LatLng | null, limit: number, config: MapsConfig): Promise<Place[]>;
  /** The address at a point, or null. */
  reverse(point: LatLng, config: MapsConfig): Promise<Place | null>;
}

/**
 * A provider's failure. `refused`: the provider answered and said no (a bad key, a limit reached); otherwise it could
 * not be reached. Either way fares fall back to the estimate.
 */
export class MapsError extends Error {
  constructor(
    message: string,
    readonly refused: boolean,
  ) {
    super(message);
  }
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

/** A number from a provider's answer, or null when it is missing or not finite. */
export const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** A point inside India's bounding box (with a margin), so a provider's swapped or empty coordinates are not used. */
export const inIndia = (p: LatLng): boolean => p.lat >= 6 && p.lat <= 37.5 && p.lng >= 68 && p.lng <= 97.5;
