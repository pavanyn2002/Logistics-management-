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
