import type { AppSettings } from './settings';

/** An Indian PIN code: six digits, not starting with 0. */
export const PINCODE = /^[1-9][0-9]{5}$/;

export type ServiceArea = AppSettings['serviceArea'];

/**
 * Whether the install serves a PIN code (interim single-city rule until zones, task L3).
 * Fails closed: no city, no prefixes, a malformed PIN code or a malformed prefix all mean "not served".
 */
export function servesPincode(area: ServiceArea, pincode: string): boolean {
  if (!area.city || !PINCODE.test(pincode) || !Array.isArray(area.pincodePrefixes)) return false;
  return area.pincodePrefixes.some((p) => {
    if (!Number.isInteger(p) || p <= 0) return false;
    const prefix = String(p);
    return prefix.length <= 6 && pincode.startsWith(prefix);
  });
}

/** Carrier-neutral milestone for a trip status, as a booking platform sees it. */
export type PlatformMilestone = 'assigned' | 'at_pickup' | 'picked_up' | 'in_transit' | 'at_drop' | 'delivered' | 'cancelled' | 'info';

const MILESTONES: Record<string, PlatformMilestone> = {
  ASSIGNED: 'assigned',
  AT_PICKUP: 'at_pickup',
  LOADED: 'picked_up',
  IN_TRANSIT: 'in_transit',
  AT_DROP: 'at_drop',
  UNLOADED: 'delivered',
  POD_SUBMITTED: 'delivered',
  POD_VERIFIED: 'delivered',
  CANCELLED: 'cancelled',
};

export function milestoneFor(tripStatus: string | null | undefined): PlatformMilestone {
  return (tripStatus && MILESTONES[tripStatus]) || 'info';
}
