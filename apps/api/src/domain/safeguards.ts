/**
 * Trip safeguards (PRD TRP-11, TRP-12, TRP-14; task L21). Pure rules: the pickup handover code, whether an arrival
 * is accepted, and the return charge after a failed delivery.
 */
import { randomInt } from 'node:crypto';
import { haversineKm } from './eway';

/** A four-digit code the sender gives the driver when the goods are handed over. */
export const newPickupCode = (): string => String(randomInt(0, 10_000)).padStart(4, '0');

/** Phone clocks drift: a fix this far "in the future" is still taken as current. */
const CLOCK_SKEW_MS = 60_000;

export interface ArrivalFix {
  lat?: number;
  lng?: number;
  /** When the phone took the fix (its GPS time). */
  positionAt?: Date;
  /** The phone reports the position as coming from a mock-location app or a tampered device. */
  mock?: boolean;
}

export interface ArrivalRules {
  arrivalRadiusM: number;
  positionMaxAgeSec: number;
}

export type ArrivalRefusalCode = 'MOCK_LOCATION' | 'POSITION_REQUIRED' | 'POSITION_STALE' | 'TOO_FAR_FROM_SITE';

export interface ArrivalRefusal {
  code: ArrivalRefusalCode;
  message: string;
  distanceM?: number;
}

/**
 * Why a driver's arrival is refused, or null when it is accepted (PRD TRP-12): a position is needed, from a real
 * device, no older than the limit, and within the radius of the site when the site's coordinates are known.
 */
export function arrivalProblem(fix: ArrivalFix, site: { lat: number | null; lng: number | null }, rules: ArrivalRules, now: Date): ArrivalRefusal | null {
  if (fix.mock) return { code: 'MOCK_LOCATION', message: 'Your phone reports a fake (mock) location. Turn off any location app and try again, or call the office.' };
  if (fix.lat === undefined || fix.lng === undefined || !fix.positionAt) {
    return { code: 'POSITION_REQUIRED', message: 'Turn on location so your arrival can be checked, or call the office.' };
  }
  const age = now.getTime() - fix.positionAt.getTime();
  if (age > rules.positionMaxAgeSec * 1000 || age < -CLOCK_SKEW_MS) {
    return { code: 'POSITION_STALE', message: `Your position is out of date. Wait for a fresh GPS fix (under ${rules.positionMaxAgeSec} seconds old) and try again.` };
  }
  if (site.lat == null || site.lng == null) return null;
  const distanceM = Math.round(haversineKm(fix.lat, fix.lng, site.lat, site.lng) * 1000);
  if (distanceM > rules.arrivalRadiusM) {
    return { code: 'TOO_FAR_FROM_SITE', message: `You are ${distanceM} m from the site; arrival can be marked within ${rules.arrivalRadiusM} m.`, distanceM };
  }
  return null;
}

/** The customer's return charge: the fare rule's share of the fare (PRD TRP-14). */
export const returnChargePaise = (farePaise: number, returnChargeBps: number): number => Math.round((farePaise * returnChargeBps) / 10_000);

/** What the driver earns for taking the goods back: the same share of the return charge as of the fare. */
export const supplierReturnPaise = (chargePaise: number, hirePaise: number, customerPricePaise: number): number =>
  customerPricePaise > 0 ? Math.round((chargePaise * hirePaise) / customerPricePaise) : 0;
