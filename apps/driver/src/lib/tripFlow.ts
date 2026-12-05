/**
 * What the driver does next on a trip (task L12), mirroring the server's transitions for the driver
 * (apps/api/src/domain/trip-state.ts) and the checks each step carries (docs/DRIVER_API.md, "Trip steps").
 */
export type TripStatus =
  | 'ASSIGNED' | 'AT_PICKUP' | 'LOADED' | 'IN_TRANSIT' | 'AT_DROP' | 'UNLOADED' | 'HELD' | 'RETURNING' | 'RETURNED'
  | 'POD_SUBMITTED' | 'POD_VERIFIED' | 'SETTLED' | 'CLOSED' | 'CANCELLED' | 'REBOOKED';

export type StepKind =
  /** A plain transition. */
  | 'MOVE'
  /** A transition that sends the phone's position (an arrival), checked against the site. */
  | 'ARRIVE'
  /** Loading: needs the sender's four-digit code when the trip asks for it. */
  | 'LOAD'
  /** Proof of delivery: receiver name, photo and the receiver's code. */
  | 'POD';

export interface Step {
  kind: StepKind;
  /** The status the step moves to; null for proof of delivery, which has its own call. */
  to: TripStatus | null;
  /** Key of the button label in the strings. */
  label: string;
  /** Can be queued with no signal. Arrivals cannot: the position must be fresh when the server sees it. */
  offline: boolean;
}

const STEPS: Partial<Record<TripStatus, Step>> = {
  ASSIGNED: { kind: 'ARRIVE', to: 'AT_PICKUP', label: 'step.atPickup', offline: false },
  AT_PICKUP: { kind: 'LOAD', to: 'LOADED', label: 'step.loaded', offline: true },
  LOADED: { kind: 'MOVE', to: 'IN_TRANSIT', label: 'step.inTransit', offline: true },
  IN_TRANSIT: { kind: 'ARRIVE', to: 'AT_DROP', label: 'step.atDrop', offline: false },
  AT_DROP: { kind: 'MOVE', to: 'UNLOADED', label: 'step.unloaded', offline: true },
  UNLOADED: { kind: 'POD', to: null, label: 'step.pod', offline: false },
  RETURNING: { kind: 'ARRIVE', to: 'RETURNED', label: 'step.returned', offline: false },
  RETURNED: { kind: 'POD', to: null, label: 'step.podReturn', offline: false },
};

/** The driver's next step, or null when the trip waits on someone else (held goods, the office, the customer). */
export function nextStep(status: TripStatus): Step | null {
  return STEPS[status] ?? null;
}

/** A loading step whose code is required but not given yet. */
export function needsPickupCode(status: TripStatus, pickupCode: { required: boolean } | null | undefined, code: string): boolean {
  return status === 'AT_PICKUP' && !!pickupCode?.required && !/^\d{4}$/.test(code);
}

/** The driver can report the receiver missing at the drop once the wait is over (the server checks the minutes). */
export function canReportFailedDelivery(status: TripStatus): boolean {
  return status === 'AT_DROP';
}

/** Statuses during which the driver may add parking or tolls paid for the customer. */
export function canAddPassThrough(status: TripStatus): boolean {
  return ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED'].includes(status);
}

/** A trip the driver is still working on (shown first; keeps location sharing on). */
export function isLive(status: TripStatus): boolean {
  return ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING', 'RETURNED'].includes(status);
}

/** The position fields an arrival sends: the fix and when the phone took it. */
export function arrivalBody(to: TripStatus, fix: { lat: number; lng: number; at: number; mocked?: boolean }): { to: TripStatus; lat: number; lng: number; positionAt: string; mock?: boolean } {
  return { to, lat: fix.lat, lng: fix.lng, positionAt: new Date(fix.at).toISOString(), ...(fix.mocked ? { mock: true } : {}) };
}

/** The main line of a trip, in order. Held and return trips branch off at the drop. */
const ORDER: readonly TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED'];
const BRANCH_AT: Partial<Record<TripStatus, TripStatus>> = { HELD: 'AT_DROP', RETURNING: 'AT_DROP', RETURNED: 'AT_DROP' };

/**
 * True when a trip now at `current` has already been through `target`: a step sent with no answer (the signal went
 * mid-request) arrived after all, so sending it again is refused as a bad transition but nothing is lost.
 */
export function statusReached(current: TripStatus, target: TripStatus): boolean {
  if (current === target) return true;
  const c = ORDER.indexOf(BRANCH_AT[current] ?? current);
  const g = ORDER.indexOf(target);
  return c >= 0 && g >= 0 && c >= g;
}

/** A step refused for a reason the driver can act on, in their words (string keys). */
export function arrivalProblem(code: string): string | null {
  switch (code) {
    case 'CAMERA_DENIED': return 'error.camera';
    case 'NO_FIX': return 'error.noFix';
    case 'QUEUE_FULL': return 'error.queueFull';
    case 'TOO_FAR_FROM_SITE': return 'error.tooFar';
    case 'POSITION_STALE': return 'error.stale';
    case 'POSITION_REQUIRED': return 'error.noPosition';
    case 'MOCK_LOCATION': return 'error.mock';
    case 'COD_NOT_COLLECTED': return 'error.codFirst';
    case 'FARE_NOT_COLLECTED': return 'error.fareFirst';
    case 'COD_AMOUNT_MISMATCH': return 'error.codChanged';
    case 'NOT_AT_DROP': return 'error.notAtDrop';
    case 'DOOR_PAYMENT_TAKEN': return 'error.doorPaid';
    case 'UPI_REFERENCE_USED': return 'error.upiUsed';
    case 'FARE_AMOUNT_MISMATCH': return 'error.wholeFare';
    case 'UPI_REFUND_BY_OFFICE': return 'error.upiRefund';
    default: return null;
  }
}

/** Why a drop failed (PRD RTS-3; task L31), as the server takes it on POST /trips/:id/delivery-failed. */
export type FailReason = 'RECEIVER_ABSENT' | 'PREMISES_CLOSED' | 'REFUSED' | 'WRONG_ADDRESS' | 'NO_ACCESS' | 'OTHER';
export const FAIL_REASONS: readonly FailReason[] = ['RECEIVER_ABSENT', 'PREMISES_CLOSED', 'REFUSED', 'WRONG_ADDRESS', 'NO_ACCESS', 'OTHER'];

/** Nobody there or the place shut: the driver waits the set time first. The other reasons are taken at once. */
export function failNeedsWait(reason: FailReason): boolean {
  return reason === 'RECEIVER_ABSENT' || reason === 'PREMISES_CLOSED';
}

/** A reason reported without waiting must say what happened, as the server asks (at least two characters). */
export function failNeedsNote(reason: FailReason, note: string): boolean {
  return !failNeedsWait(reason) && note.trim().length < 2;
}

/** The string key of a failure reason the server sent, or null for one this build does not know. */
export function failReasonKey(reason: string | null | undefined): `fail.${FailReason}` | null {
  return reason && (FAIL_REASONS as readonly string[]).includes(reason) ? (`fail.${reason}` as `fail.${FailReason}`) : null;
}

/** The minutes still to wait from a WAIT_NOT_OVER refusal's details, or null when they are not there. */
export function waitMinutesLeft(details: unknown): number | null {
  const m = typeof details === 'object' && details !== null ? (details as { minutesLeft?: unknown }).minutesLeft : undefined;
  return typeof m === 'number' && Number.isFinite(m) ? Math.max(0, Math.ceil(m)) : null;
}
