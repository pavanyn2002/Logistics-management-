/**
 * Rules for maps and the live view (PRD RTE-1, CTL-1; task L17), as pure functions.
 */

export type RouteProfile = 'TRUCK' | 'CAR' | 'TWO_WHEELER';

/** Where the payload bands split (settings `routing`): up to the first a two-wheeler's, from the second a truck's. */
export interface ProfileBands {
  twoWheelerMaxPayloadKg: number;
  truckMinPayloadKg: number;
}

/**
 * How a vehicle type is routed: two-wheelers as bikes, small goods vehicles as cars, larger ones as trucks (heavy-vehicle
 * restrictions, where the provider knows them).
 */
export function routeProfile(vehicle: { code: string; payloadKg: number }, bands: ProfileBands): RouteProfile {
  if (vehicle.code === 'TWO_WHEELER' || vehicle.payloadKg <= bands.twoWheelerMaxPayloadKg) return 'TWO_WHEELER';
  return vehicle.payloadKg >= bands.truckMinPayloadKg ? 'TRUCK' : 'CAR';
}

/** Minutes from a provider's seconds, rounded up: a trip of 61 seconds is two minutes. */
export const minutesOf = (durationS: number): number => Math.max(1, Math.ceil(durationS / 60));

/** Whole kilometres from metres, rounded up, for per-km prices. */
export const kmOf = (distanceM: number): number => Math.max(1, Math.ceil(distanceM / 1000));

/**
 * The key a road is cached under: points rounded to about 11 metres (4 decimals), and the profile. Two quotes for the
 * same addresses share it; a move of a few metres does not ask the provider again.
 */
export function roadKey(points: { lat: number; lng: number }[], profile: RouteProfile): string {
  return `${profile}:${points.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join(';')}`;
}

// ---------- the live view (CTL-1) ----------

/** Trip statuses on the road: the vehicle is going to the pickup, loading, or carrying the goods. */
export const LIVE_STATUSES = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING'] as const;
export type LiveStatus = (typeof LIVE_STATUSES)[number];

/** Settings `tracking`: not at the pickup this long after the reporting time is late; no position this long is a stale signal. */
export interface LiveRules {
  pickupGraceMinutes: number;
  staleSignalMinutes: number;
}

export type RiskReason = 'LATE_TO_PICKUP' | 'PAST_DELIVERY' | 'WILL_BE_LATE' | 'STALE_SIGNAL' | 'NO_SIGNAL';
export type RiskLevel = 'HIGH' | 'MEDIUM' | 'OK';

export interface LiveTripFacts {
  status: LiveStatus;
  /** When the vehicle was to report at the pickup. */
  reportingAt: Date;
  /** When the goods are to be delivered, if known. */
  deliverBy: Date | null;
  lastLocationAt: Date | null;
  /** When the trip was assigned: a vehicle assigned a minute ago has had no chance to report a position. */
  assignedAt: Date;
  /** Road seconds from the last position to the drop, when a maps provider could say. */
  secondsToDrop: number | null;
}

const BEFORE_PICKUP: LiveStatus[] = ['ASSIGNED'];
const CARRYING: LiveStatus[] = ['LOADED', 'IN_TRANSIT'];
const HIGH: RiskReason[] = ['LATE_TO_PICKUP', 'PAST_DELIVERY'];

/**
 * Why a trip on the road may be late (CTL-1), most serious first, and its level: HIGH when it already is late, MEDIUM
 * when it will be or cannot be seen.
 */
export function delayRisk(t: LiveTripFacts, now: Date, rules: LiveRules): { level: RiskLevel; reasons: RiskReason[] } {
  const reasons: RiskReason[] = [];
  const minutesSince = (d: Date) => (now.getTime() - d.getTime()) / 60_000;
  if (BEFORE_PICKUP.includes(t.status) && minutesSince(t.reportingAt) > rules.pickupGraceMinutes) reasons.push('LATE_TO_PICKUP');
  // Unloaded is delivered, waiting only for its proof: not late however long that takes.
  const delivering = !BEFORE_PICKUP.includes(t.status) && t.status !== 'RETURNING' && t.status !== 'UNLOADED';
  if (delivering && t.deliverBy && now > t.deliverBy) reasons.push('PAST_DELIVERY');
  else if (CARRYING.includes(t.status) && t.deliverBy && t.secondsToDrop != null && now.getTime() + t.secondsToDrop * 1000 > t.deliverBy.getTime()) {
    reasons.push('WILL_BE_LATE');
  }
  if (t.lastLocationAt == null) {
    if (minutesSince(t.assignedAt) > rules.staleSignalMinutes) reasons.push('NO_SIGNAL');
  } else if (minutesSince(t.lastLocationAt) > rules.staleSignalMinutes) {
    reasons.push('STALE_SIGNAL');
  }
  const level: RiskLevel = reasons.some((r) => HIGH.includes(r)) ? 'HIGH' : reasons.length ? 'MEDIUM' : 'OK';
  return { level, reasons };
}

const LEVEL_ORDER: Record<RiskLevel, number> = { HIGH: 0, MEDIUM: 1, OK: 2 };

/** The live list's order: the most at risk first, then the earliest due. */
export function byRisk<T extends { risk: { level: RiskLevel }; due: Date }>(a: T, b: T): number {
  return LEVEL_ORDER[a.risk.level] - LEVEL_ORDER[b.risk.level] || a.due.getTime() - b.due.getTime();
}
