/** An Indian PIN code: six digits, not starting with 0. */
export const PINCODE = /^[1-9][0-9]{5}$/;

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
