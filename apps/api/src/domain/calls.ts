/**
 * Masked calling rules (PRD CTL-5; task L15b). Pure functions: who may call whom, and how a call's status moves.
 */

export type CallParty = 'DRIVER' | 'CUSTOMER' | 'CONSIGNEE';
export type CallStatus = 'REQUESTED' | 'RINGING' | 'IN_PROGRESS' | 'COMPLETED' | 'NO_ANSWER' | 'BUSY' | 'FAILED' | 'REFUSED';

/** Calls are possible from assignment until the goods are unloaded; after that the numbers are no longer shared. */
export const CALLABLE_TRIP_STATUSES = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING', 'RETURNED'] as const;

/** Once the goods are on board, the driver's counterpart is the consignee (where there is one), before that the customer. */
const WITH_GOODS = ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED'];

export const isCallable = (tripStatus: string): boolean => (CALLABLE_TRIP_STATUSES as readonly string[]).includes(tripStatus);

/** Whom an inbound caller is connected to on a live trip. */
export function calleeFor(caller: CallParty, tripStatus: string, hasConsignee: boolean): CallParty {
  if (caller !== 'DRIVER') return 'DRIVER';
  return WITH_GOODS.includes(tripStatus) && hasConsignee ? 'CONSIGNEE' : 'CUSTOMER';
}

const RANK: Record<CallStatus, number> = { REQUESTED: 0, RINGING: 1, IN_PROGRESS: 2, COMPLETED: 3, NO_ANSWER: 3, BUSY: 3, FAILED: 3, REFUSED: 3 };

export const isFinal = (s: CallStatus): boolean => RANK[s] === 3;

/** A provider report moves a call forward only: a late "ringing" never undoes "completed", and a final status stays. */
export const advances = (current: CallStatus, reported: CallStatus): boolean => RANK[reported] > RANK[current];
