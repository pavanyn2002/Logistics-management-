import type { PublicTrack, TripStatus } from '../lib/types';

const STEPS: TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'POD_VERIFIED'];
/** Statuses a returned trip passes through after the goods are back with the sender (PRD TRP-14). */
const BACK_WITH_SENDER: TripStatus[] = ['RETURNED', 'POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED'];
/** When the receiver can send the driver a preset message from the tracking link (PRD TRP-13). */
const RECEIVER_CAN_MESSAGE: TripStatus[] = ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'HELD'];

/** The status whose headline the tracking page shows: a returned trip never reads as delivered. */
export function headlineStatus(data: Pick<PublicTrack, 'status' | 'returned'>): TripStatus {
  return data.returned && BACK_WITH_SENDER.includes(data.status) ? 'RETURNED' : data.status;
}

/** The delivery steps to show; a returned trip has no unloading or delivery to confirm. */
export function trackSteps(returned: boolean | undefined): TripStatus[] {
  return returned ? STEPS.filter((s) => s !== 'UNLOADED' && s !== 'POD_VERIFIED') : STEPS;
}

export const receiverCanMessage = (status: TripStatus): boolean => RECEIVER_CAN_MESSAGE.includes(status);
