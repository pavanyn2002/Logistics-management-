/**
 * The receiver's day (PRD RTS-8, RTS-9, SLT-4; task L36): the delivery window told on the day, "you are next" from the
 * route's progress, instructions, and another slot after a missed delivery. Pure rules; the service applies them.
 */
import { localDate } from './slots';
import { ETA_CHANGE_MIN } from './webhooks';

const IST_MS = 330 * 60_000;
const FIVE_MIN = 5 * 60_000;

export interface Window {
  from: Date;
  to: Date;
}

/**
 * The window the receiver is told: the order's slot when it has one; otherwise `windowMinutes` around the stop's
 * planned arrival, rounded out to five minutes. A slot the route is now planned to miss is not told as the window: the
 * window around the planned arrival is (task L41). Null when neither is known.
 */
export function deliveryWindow(slot: Window | null, plannedAt: Date | null, windowMinutes: number): Window | null {
  if (slot && (!plannedAt || plannedAt.getTime() <= slot.to.getTime())) return { from: slot.from, to: slot.to };
  if (!plannedAt) return null;
  const half = (windowMinutes * 60_000) / 2;
  return {
    from: new Date(Math.floor((plannedAt.getTime() - half) / FIVE_MIN) * FIVE_MIN),
    to: new Date(Math.ceil((plannedAt.getTime() + half) / FIVE_MIN) * FIVE_MIN),
  };
}

/** "2:05 pm" in India time. */
export function clockText(d: Date): string {
  const t = new Date(d.getTime() + IST_MS);
  const h = t.getUTCHours();
  const m = String(t.getUTCMinutes()).padStart(2, '0');
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'am' : 'pm'}`;
}

/**
 * Whether a re-planned window differs enough from the one the receiver was told to tell them again (task L41): either
 * end moved by `minMinutes` or more, the same threshold as a platform's `order.eta_changed`.
 */
export function windowMoved(told: Window, next: Window, minMinutes = ETA_CHANGE_MIN): boolean {
  const apart = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) >= minMinutes * 60_000;
  return apart(told.from, next.from) || apart(told.to, next.to);
}

/** "2:00 pm to 3:00 pm". */
export const windowText = (w: Window): string => `${clockText(w.from)} to ${clockText(w.to)}`;

/** Minutes past midnight in India time. */
export function minuteOfDay(now: Date): number {
  const t = new Date(now.getTime() + IST_MS);
  return t.getUTCHours() * 60 + t.getUTCMinutes();
}

/** Whether the day's window message is due for a route on `routeDate`: that day, from `fromMinute` (India time). */
export const windowNoticeDue = (routeDate: string, now: Date, fromMinute: number): boolean => localDate(now) === routeDate && minuteOfDay(now) >= fromMinute;

export type StopState = 'PLANNED' | 'PENDING' | 'ARRIVED' | 'DONE' | 'FAILED' | 'CANCELLED';

const finished = (s: StopState) => s === 'DONE' || s === 'FAILED' || s === 'CANCELLED';

/**
 * Whether a stop is where the order's customer waits for the driver: its drop, or for a reverse pickup (`toHub`) its
 * pickup at the customer's address (task L43).
 */
export const isVisit = (s: { kind: 'PICKUP' | 'DROP'; toHub?: boolean }): boolean => s.kind === (s.toHub ? 'PICKUP' : 'DROP');

/** The index of the next visit to be made on a route (stops in order), or -1 when every visit is done. */
export function nextVisitIndex(stops: readonly { kind: 'PICKUP' | 'DROP'; toHub?: boolean; status: StopState }[]): number {
  return stops.findIndex((s) => isVisit(s) && !finished(s.status));
}

/** How many visits (drops, reverse pickups) are still to be made before the stop at `index`. */
export function visitsBefore(stops: readonly { kind: 'PICKUP' | 'DROP'; toHub?: boolean; status: StopState }[], index: number): number {
  return stops.slice(0, Math.max(0, index)).filter((s) => isVisit(s) && !finished(s.status)).length;
}

/** Whole minutes until `etaAt`, at least 1 (a driver "arriving in 0 minutes" reads as wrong). */
export const minutesUntil = (etaAt: Date, now: Date): number => Math.max(1, Math.ceil((etaAt.getTime() - now.getTime()) / 60_000));

/** Why a receiver's note cannot be kept, or null. Plain text, 2 to 300 characters, no control characters. */
export function receiverNoteProblem(raw: string): string | null {
  const text = raw.trim();
  if (text.length < 2) return 'Write a few words for the driver';
  if (text.length > 300) return 'Keep the note to 300 characters';
  // Tabs and new lines are kept as spaces by the caller; anything else unprintable is refused.
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) return 'The note has characters that cannot be shown';
  return null;
}

/** The note as kept: trimmed, with runs of white space as one space. */
export const cleanNote = (raw: string): string => raw.trim().replace(/\s+/g, ' ');

/** Trip states in which the receiver may still leave a note for the driver. */
export const NOTE_OPEN = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'HELD'] as const;

/**
 * Whether a missed delivery can be booked in another slot: the goods are held, the order ships from a hub, and it has
 * attempts left (`maxAttempts` in all). Otherwise staff send the goods back.
 */
export function rebookProblem(
  trip: { status: string }, order: { hubId: string | null; toHub: boolean; transferToHubId?: string | null; attempts: number }, maxAttempts: number,
): { code: 'NOT_HELD' | 'REBOOK_NEEDS_HUB' | 'ATTEMPTS_USED'; message: string } | null {
  if (trip.status !== 'HELD') return { code: 'NOT_HELD', message: 'Only a held delivery is booked again' };
  // A reverse pickup and a transfer between hubs (HUB-5) are delivered to a hub, which has no slots to choose.
  if (!order.hubId || order.toHub || order.transferToHubId) return { code: 'REBOOK_NEEDS_HUB', message: 'Only a delivery from a hub to a customer is booked in another slot' };
  if (order.attempts >= maxAttempts) {
    return { code: 'ATTEMPTS_USED', message: `This order has had ${order.attempts} delivery attempts, the most allowed: send the goods back to the sender` };
  }
  return null;
}
