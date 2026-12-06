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

/** How near the delivery is, as the receiver reads it (task L36): next, a count before it, or nothing yet. */
export function nearness(d: { status: TripStatus; dropsBefore: number | null; reversePickup?: boolean }): { key: 'trNextUp' } | { key: 'trAhead'; n: number } | null {
  // A delivery is near once loaded; a reverse pickup while the driver is on the way to collect it (L43).
  const onTheWay = d.reversePickup ? d.status === 'ASSIGNED' : d.status === 'LOADED' || d.status === 'IN_TRANSIT';
  if (d.dropsBefore == null || !onTheWay) return null;
  return d.dropsBefore === 0 ? { key: 'trNextUp' } : { key: 'trAhead', n: d.dropsBefore };
}

/** A slot as the receiver chooses it: "Tue, 8 Dec, 10:00–12:00", the day in India time. */
export function slotLabel(s: { date: string; from: string; to: string }, lang: string): string {
  const day = new Intl.DateTimeFormat(`${lang}-IN`, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(`${s.date}T12:00:00+05:30`));
  return `${day}, ${s.from}–${s.to}`;
}

/** The receiver's note as the server keeps it, and whether it is long enough to send. */
export const noteReady = (text: string): boolean => text.trim().length >= 2 && text.trim().length <= 300;
