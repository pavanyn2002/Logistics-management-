import { applyBps } from './money';
import { haversineKm } from './eway';

/**
 * Same-city fares (PRD FARE-1, FARE-2, FARE-4). All amounts are integer paise; rates are basis points.
 * Pure functions: the fare rule, distance, time and pickup time go in, priced lines come out.
 */

/** India has one time zone; city rules in other countries would carry their own offset. */
export const IST_OFFSET_MIN = 330;
/** Straight-line distance times this, until a routing provider gives road distance (TRD 16.6). */
export const ROAD_FACTOR = 1.3;

export interface FareTerms {
  baseFarePaise: number;
  /** Whole kilometres the base fare covers. */
  includedKm: number;
  perKmPaise: number;
  perMinPaise: number;
  minFarePaise: number;
  /** Loading or unloading, per helper, per trip. */
  helperPaise: number;
  waitingFreeMin: number;
  waitingPerMinPaise: number;
  /** Minutes after local midnight; both null means no night surcharge. The window may cross midnight (22:00–06:00). */
  nightStartMin: number | null;
  nightEndMin: number | null;
  nightSurchargeBps: number;
}

export type FareLineCode = 'FREIGHT' | 'BASE' | 'DISTANCE' | 'TIME' | 'MINIMUM' | 'NIGHT' | 'HELPERS' | 'WAITING' | 'CARRIER_RISK' | 'CANCELLATION_FEE' | 'CANCELLATION_CREDIT' | 'SLOT_FEE';

export interface FareLine {
  code: FareLineCode;
  label: string;
  amountPaise: number;
}

export interface FareInput {
  distanceM: number;
  durationMin: number;
  helpers: number;
  /** When the trip starts (the pickup or reporting time): decides the night surcharge. */
  at: Date;
}

export interface FareQuote {
  lines: FareLine[];
  totalPaise: number;
  atNight: boolean;
}

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const km = (metres: number) => `${(metres / 1000).toLocaleString('en-IN', { maximumFractionDigits: 1 })} km`;

/** Minutes after local midnight. */
export function localMinuteOfDay(at: Date, offsetMin = IST_OFFSET_MIN): number {
  const minutes = Math.floor(at.getTime() / 60_000) + offsetMin;
  return ((minutes % 1440) + 1440) % 1440;
}

/** Whether a minute of the day falls in [start, end); a window whose end is before its start crosses midnight. */
export function inWindow(minute: number, start: number | null, end: number | null): boolean {
  if (start == null || end == null || start === end) return false;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/**
 * The fare for one trip, line by line:
 * base (covering the included km) + distance beyond it + trip time = the ride; the ride is topped up to the minimum
 * fare; the night surcharge is a share of the ride after that top-up; helpers are added last. Lines that come to
 * nothing are left out, except the base. Waiting and tolls are not here: they are added at trip end.
 */
export function quoteFare(rule: FareTerms, input: FareInput): FareQuote {
  if (input.distanceM < 0 || input.durationMin < 0 || input.helpers < 0) throw new RangeError('Distance, duration and helpers cannot be negative');
  const lines: FareLine[] = [{ code: 'BASE', label: rule.includedKm > 0 ? `Base fare, first ${rule.includedKm} km` : 'Base fare', amountPaise: rule.baseFarePaise }];

  const chargeableM = Math.max(0, Math.round(input.distanceM) - rule.includedKm * 1000);
  const distancePaise = Math.round((rule.perKmPaise * chargeableM) / 1000);
  if (distancePaise > 0) lines.push({ code: 'DISTANCE', label: `${km(chargeableM)} at ${rupees(rule.perKmPaise)}/km`, amountPaise: distancePaise });

  const minutes = Math.ceil(input.durationMin);
  const timePaise = rule.perMinPaise * minutes;
  if (timePaise > 0) lines.push({ code: 'TIME', label: `${minutes} min at ${rupees(rule.perMinPaise)}/min`, amountPaise: timePaise });

  let ride = rule.baseFarePaise + distancePaise + timePaise;
  if (ride < rule.minFarePaise) {
    lines.push({ code: 'MINIMUM', label: `Minimum fare ${rupees(rule.minFarePaise)}`, amountPaise: rule.minFarePaise - ride });
    ride = rule.minFarePaise;
  }

  const atNight = inWindow(localMinuteOfDay(input.at), rule.nightStartMin, rule.nightEndMin);
  const nightPaise = atNight ? applyBps(ride, rule.nightSurchargeBps) : 0;
  if (nightPaise > 0) lines.push({ code: 'NIGHT', label: `Night surcharge ${rule.nightSurchargeBps / 100}%`, amountPaise: nightPaise });

  const helperPaise = rule.helperPaise * input.helpers;
  if (helperPaise > 0) lines.push({ code: 'HELPERS', label: `${input.helpers} helper${input.helpers === 1 ? '' : 's'} at ${rupees(rule.helperPaise)}`, amountPaise: helperPaise });

  return { lines, totalPaise: lines.reduce((s, l) => s + l.amountPaise, 0), atNight };
}

/** Waiting beyond the free minutes, added as a charge at trip end; null when nothing is billable. */
export function waitingCharge(rule: Pick<FareTerms, 'waitingFreeMin' | 'waitingPerMinPaise'>, waitedMin: number): FareLine | null {
  const billable = Math.max(0, Math.ceil(waitedMin) - rule.waitingFreeMin);
  const amountPaise = billable * rule.waitingPerMinPaise;
  if (amountPaise <= 0) return null;
  return { code: 'WAITING', label: `Waiting ${billable} min after ${rule.waitingFreeMin} free at ${rupees(rule.waitingPerMinPaise)}/min`, amountPaise };
}

/** A line for a price from the customer's rate card, so every quote reads the same way. */
export const freightLine = (amountPaise: number, label: string): FareLine => ({ code: 'FREIGHT', label, amountPaise });

export interface EarningTerms {
  kind: 'SHARE' | 'FIXED_PLUS_KM';
  shareBps: number | null;
  fixedPaise: number | null;
  perKmPaise: number | null;
}

/**
 * What the driver earns for a trip (PRD FARE-4): a share of the fare, or a fixed amount plus a rate per km.
 * Null when the rule needs the distance and the order has none. The operator's commission is the fare minus this.
 */
export function driverEarning(rule: EarningTerms, farePaise: number, distanceKm: number | null): number | null {
  if (rule.kind === 'SHARE') return applyBps(farePaise, rule.shareBps ?? 0);
  if (distanceKm == null) return null;
  return (rule.fixedPaise ?? 0) + Math.round((rule.perKmPaise ?? 0) * distanceKm);
}

/** Road distance in metres from straight-line distance, while no routing provider is connected. */
export const estimateRoadMetres = (lat1: number, lng1: number, lat2: number, lng2: number): number =>
  Math.round(haversineKm(lat1, lng1, lat2, lng2) * ROAD_FACTOR * 1000);

/** Trip minutes at an average city speed; at least one minute. */
export function estimateMinutes(distanceM: number, speedKmph: number): number {
  if (speedKmph <= 0) throw new RangeError('Speed must be positive');
  return Math.max(1, Math.ceil((distanceM / 1000 / speedKmph) * 60));
}
