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
  AT_DROP: [
    { to: 'UNLOADED', by: ['DRIVER', 'OPS'] },
    // A failed delivery (PRD TRP-14), through its own endpoint.
    { to: 'HELD', by: ['SYSTEM'] },
    { to: 'RETURNING', by: ['SYSTEM'] },
  ],
  UNLOADED: [{ to: 'POD_SUBMITTED', by: ['SYSTEM'] }],
  // Held goods go out again (staff arrange it with the customer) or back to the sender.
  HELD: [
    { to: 'IN_TRANSIT', by: ['OPS'] },
    { to: 'RETURNING', by: ['SYSTEM'] },
    // Booked in another slot (PRD RTS-9), through the rebooking endpoints: this attempt ends, the order waits for a route.
    { to: 'REBOOKED', by: ['SYSTEM'] },
  ],
  RETURNING: [{ to: 'RETURNED', by: ['DRIVER', 'OPS'] }],
  RETURNED: [{ to: 'POD_SUBMITTED', by: ['SYSTEM'] }],
  POD_SUBMITTED: [
    { to: 'POD_VERIFIED', by: ['SYSTEM'] },
    { to: 'UNLOADED', by: ['SYSTEM'] },
    { to: 'RETURNED', by: ['SYSTEM'] },
  ],
  POD_VERIFIED: [{ to: 'SETTLED', by: ['SYSTEM'] }],
  SETTLED: [{ to: 'CLOSED', by: ['SYSTEM'] }],
  CLOSED: [],
  CANCELLED: [],
  REBOOKED: [],
};

/**
 * Trips that are no longer the order's attempt: cancelled, or a missed delivery booked in another slot. Looking for an
 * order's live trip leaves both out; a route's own trips keep a rebooked one, as its failed stop.
 */
export const ENDED_TRIP_STATUSES: TripStatus[] = ['CANCELLED', 'REBOOKED'];

export const ACTIVE_TRIP_STATUSES: TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING', 'RETURNED'];
export const ON_ROAD_STATUSES: TripStatus[] = ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'HELD', 'RETURNING'];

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
  const times = (...s: TripStatus[]) => events.filter((e) => e.toStatus !== null && s.includes(e.toStatus)).map((e) => e.createdAt.getTime()).sort((a, b) => a - b);
  const firstFrom = (list: number[], from: number) => list.find((t) => t >= from);
  const hours = (from: number, to: number | undefined) => Math.max(0, ((to ?? now.getTime()) - from) / HOUR_MS);
  // From arrival at the pickup to the first departure after it; a later departure (held goods sent out again, L21)
  // does not stretch it.
  const lastPickup = times('AT_PICKUP').at(-1);
  const pickup = lastPickup === undefined ? null : hours(lastPickup, firstFrom(times('IN_TRANSIT'), lastPickup));
  // Each wait at the drop ends at unloading, or when a failed delivery is reported (L21); a second attempt after a
  // hold adds its own wait.
  const ends = times('UNLOADED', 'HELD', 'RETURNING');
  const arrivals = times('AT_DROP');
  const drop = arrivals.length === 0 ? null : arrivals.reduce((sum, t, i) => {
    const end = firstFrom(ends, t);
    const next = arrivals[i + 1];
    return sum + hours(t, next !== undefined && (end === undefined || next < end) ? next : end);
  }, 0);
  return {
    pickupWaitHours: pickup === null ? null : round1(pickup),
    dropWaitHours: drop === null ? null : round1(drop),
    billablePickupHours: pickup === null ? 0 : round1(Math.max(0, pickup - free.freeHoursPickup)),
    billableDropHours: drop === null ? 0 : round1(Math.max(0, drop - free.freeHoursDrop)),
  };
}
