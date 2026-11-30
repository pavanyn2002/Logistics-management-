import { Role, TripStatus } from '@prisma/client';

type Actor = 'DRIVER' | 'OPS' | 'SYSTEM';

interface Transition {
  to: TripStatus;
  /** Who may trigger it through the generic transition endpoint. SYSTEM transitions only happen as side effects. */
  by: Actor[];
}

/** The only legal moves. Anything not listed here is rejected. */
export const TRIP_TRANSITIONS: Record<TripStatus, Transition[]> = {
  ASSIGNED: [
    { to: 'AT_PICKUP', by: ['DRIVER', 'OPS'] },
    { to: 'CANCELLED', by: ['OPS'] },
  ],
  AT_PICKUP: [
    { to: 'LOADED', by: ['DRIVER', 'OPS'] },
    { to: 'CANCELLED', by: ['OPS'] },
  ],
  LOADED: [{ to: 'IN_TRANSIT', by: ['DRIVER', 'OPS'] }],
  IN_TRANSIT: [{ to: 'AT_DROP', by: ['DRIVER', 'OPS'] }],
  AT_DROP: [{ to: 'UNLOADED', by: ['DRIVER', 'OPS'] }],
  UNLOADED: [{ to: 'POD_SUBMITTED', by: ['SYSTEM'] }],
  POD_SUBMITTED: [
    { to: 'POD_VERIFIED', by: ['SYSTEM'] },
    { to: 'UNLOADED', by: ['SYSTEM'] },
  ],
  POD_VERIFIED: [{ to: 'SETTLED', by: ['SYSTEM'] }],
  SETTLED: [{ to: 'CLOSED', by: ['SYSTEM'] }],
  CLOSED: [],
  CANCELLED: [],
};

export const ACTIVE_TRIP_STATUSES: TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED'];
export const ON_ROAD_STATUSES: TripStatus[] = ['LOADED', 'IN_TRANSIT', 'AT_DROP'];

export function actorFor(role: Role): Actor | null {
  // A supplier (owner-driver, or an agency acting for its driver) updates trips the same way a driver does.
  if (role === 'DRIVER' || role === 'SUPPLIER') return 'DRIVER';
  if (role === 'ADMIN' || role === 'OPS') return 'OPS';
  return null;
}

export function canTransition(from: TripStatus, to: TripStatus, actor: Actor): boolean {
  return TRIP_TRANSITIONS[from].some((t) => t.to === to && t.by.includes(actor));
}

export function nextStatuses(from: TripStatus, actor: Actor): TripStatus[] {
  return TRIP_TRANSITIONS[from].filter((t) => t.by.includes(actor)).map((t) => t.to);
}

export interface DetentionSummary {
  pickupWaitHours: number | null;
  dropWaitHours: number | null;
  billablePickupHours: number;
  billableDropHours: number;
}

const HOUR_MS = 3_600_000;
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Waiting time at each end, from the trip's own status history.
 * Pickup: arrival until the vehicle leaves. Drop: arrival until unloading finishes. A wait still in progress runs to "now".
 */
export function detentionSummary(
  events: Array<{ toStatus: TripStatus | null; createdAt: Date }>,
  free: { freeHoursPickup: number; freeHoursDrop: number },
  now: Date,
): DetentionSummary {
  // Last occurrence wins, so a trip that was cancelled back and re-run uses its latest times.
  const at = (s: TripStatus) => events.filter((e) => e.toStatus === s).map((e) => e.createdAt.getTime()).sort((a, b) => b - a)[0];
  const span = (from: number | undefined, to: number | undefined) => (from === undefined ? null : Math.max(0, ((to ?? now.getTime()) - from) / HOUR_MS));
  const pickup = span(at('AT_PICKUP'), at('IN_TRANSIT'));
  const drop = span(at('AT_DROP'), at('UNLOADED'));
  return {
    pickupWaitHours: pickup === null ? null : round1(pickup),
    dropWaitHours: drop === null ? null : round1(drop),
    billablePickupHours: pickup === null ? 0 : round1(Math.max(0, pickup - free.freeHoursPickup)),
    billableDropHours: drop === null ? 0 : round1(Math.max(0, drop - free.freeHoursDrop)),
  };
}
