/**
 * Trip safeguards (PRD TRP-11, TRP-12, TRP-14; task L21). Pure rules: the pickup handover code, whether an arrival
 * is accepted, and the return charge after a failed delivery.
 */
import { randomInt } from 'node:crypto';
import { haversineKm } from './eway';
import { localDate } from './slots';

/**
 * One mock-location alert for a trip or a driver each India day: the key the alert is deduplicated on. The UTC day
 * turns at 05:30 in India, which raised a second alert in the middle of a morning shift.
 */
export const mockAlertKey = (subject: 'TRIP' | 'DRIVER', id: string, at: Date): string =>
  `${subject === 'TRIP' ? 'mock' : 'mock-driver'}:${id}:${localDate(at)}`;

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

// ---------- failed delivery reasons (PRD RTS-2; task L31) ----------

export type FailReasonCode = 'RECEIVER_ABSENT' | 'PREMISES_CLOSED' | 'REFUSED' | 'WRONG_ADDRESS' | 'NO_ACCESS' | 'OTHER';
export const FAIL_REASONS: readonly FailReasonCode[] = ['RECEIVER_ABSENT', 'PREMISES_CLOSED', 'REFUSED', 'WRONG_ADDRESS', 'NO_ACCESS', 'OTHER'];

/**
 * Whether a driver must wait out the waiting time before reporting this: someone may still come when nobody answered or
 * the place was shut; a refusal, a wrong address or a place the vehicle cannot reach is known at once.
 */
export const failNeedsWait = (reason: FailReasonCode): boolean => reason === 'RECEIVER_ABSENT' || reason === 'PREMISES_CLOSED';

/**
 * Why a driver's report cannot be taken as given, or null. A reason reported without waiting (refused, wrong address,
 * no way in, other) needs a note saying what happened: it skips the wait that guards against a driver giving up early,
 * and a return charges the customer (review of L31).
 */
export function failReasonProblem(reason: FailReasonCode, note: string | undefined): string | null {
  if (failNeedsWait(reason) || (note?.trim().length ?? 0) >= 2) return null;
  return reason === 'OTHER' ? 'Say what happened at the drop' : 'Say what happened at the drop: who refused, what was wrong with the address, or what kept you out';
}

/**
 * Every file that is part of a proof of delivery: the photos or scans, and the receiver's signature drawn on the
 * driver's phone (kept apart on the record, PRD RTS-2). A proof may be the signature alone.
 */
export function proofFileIds(pod: { fileIds: readonly string[]; signatureFileId: string | null }): string[] {
  return [...new Set([...pod.fileIds, ...(pod.signatureFileId ? [pod.signatureFileId] : [])])];
}
