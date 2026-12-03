/** An Indian PIN code: six digits, not starting with 0. */
export const PINCODE = /^[1-9][0-9]{5}$/;

/** Carrier-neutral milestone for a trip status, as a booking platform sees it. */
export type PlatformMilestone = 'assigned' | 'at_pickup' | 'picked_up' | 'in_transit' | 'at_drop' | 'delivered' | 'held' | 'returning' | 'returned' | 'cancelled' | 'info';

const MILESTONES: Record<string, PlatformMilestone> = {
  ASSIGNED: 'assigned',
  AT_PICKUP: 'at_pickup',
  LOADED: 'picked_up',
  IN_TRANSIT: 'in_transit',
  AT_DROP: 'at_drop',
  UNLOADED: 'delivered',
  POD_SUBMITTED: 'delivered',
  POD_VERIFIED: 'delivered',
  // The receiver was not available (PRD TRP-14).
  HELD: 'held',
  RETURNING: 'returning',
  RETURNED: 'returned',
  CANCELLED: 'cancelled',
};

/** `returned`: the trip took the goods back to the sender, so its proof of delivery is the sender's, not a delivery. */
export function milestoneFor(tripStatus: string | null | undefined, returned = false): PlatformMilestone {
  if (returned && (tripStatus === 'POD_SUBMITTED' || tripStatus === 'POD_VERIFIED')) return 'info';
  return (tripStatus && MILESTONES[tripStatus]) || 'info';
}
