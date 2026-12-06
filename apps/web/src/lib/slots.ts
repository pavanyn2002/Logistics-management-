/**
 * Delivery slots (apps/api/src/modules/slots.ts, src/domain/slots.ts). Pure: the same checks the API makes on a template,
 * and how slots read on screen.
 */
import { WEEKDAYS, WEEKDAY_NAMES, type Weekday } from './hubs';
import { formatPaise, parseRupees } from './money';

export interface SlotTemplate {
  id: string;
  hubId: string;
  weekday: Weekday;
  from: string;
  to: string;
  capacity: number;
  cutoffMinutes: number;
  /** The delivery fee a place adds to the order's fare (PRD SLT-5); 0 is free. */
  feePaise: number;
  validFrom: string;
  validTo: string | null;
  /** Not yet ended. */
  current: boolean;
}

export type SlotState = 'OPEN' | 'FULL' | 'CLOSED';

/** A slot of a hub on a date, as staff see it. */
export interface HubSlot {
  slotId: string;
  date: string;
  weekday: Weekday;
  from: string;
  to: string;
  startsAt: string;
  endsAt: string;
  cutoffAt: string;
  capacity: number;
  taken: number;
  state: SlotState;
  feePaise: number;
}

/** The slot an order is booked in. */
export interface BookedSlot { slotId: string; date: string; from: string; to: string; startsAt: string; endsAt: string }

export interface TemplateForm { weekday: Weekday; from: string; to: string; capacity: string; cutoffMinutes: string; fee: string }
export type TemplateErrors = Partial<Record<keyof TemplateForm, string>>;

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
export const MAX_SLOT_CAPACITY = 10_000;
export const MAX_CUTOFF_MINUTES = 7 * 1440;
/** As the API caps it: Rs 2,000. */
export const MAX_SLOT_FEE_PAISE = 2_000_00;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export const blankTemplate = (): TemplateForm => ({ weekday: 'mon', from: '10:00', to: '12:00', capacity: '20', cutoffMinutes: '60', fee: '' });

export function validateTemplate(v: TemplateForm): TemplateErrors {
  const out: TemplateErrors = {};
  if (!(WEEKDAYS as readonly string[]).includes(v.weekday)) out.weekday = 'Choose a weekday';
  const from = v.from.trim();
  const to = v.to.trim();
  if (!TIME.test(from)) out.from = 'A time as HH:MM (24-hour)';
  if (!TIME.test(to)) out.to = 'A time as HH:MM (24:00 for midnight)';
  else if (TIME.test(from) && minutes(to) <= minutes(from)) out.to = 'Must end after it starts';
  const capacity = v.capacity.trim();
  if (!/^\d+$/.test(capacity) || Number(capacity) < 1 || Number(capacity) > MAX_SLOT_CAPACITY) out.capacity = `Orders the slot takes: 1 to ${MAX_SLOT_CAPACITY.toLocaleString('en-IN')}`;
  const cutoff = v.cutoffMinutes.trim();
  if (!/^\d+$/.test(cutoff) || Number(cutoff) > MAX_CUTOFF_MINUTES) out.cutoffMinutes = `Minutes before the start: 0 to ${MAX_CUTOFF_MINUTES.toLocaleString('en-IN')} (a week)`;
  const fee = feeOf(v.fee);
  if (fee == null || fee > MAX_SLOT_FEE_PAISE) out.fee = `A fee in rupees up to ${formatPaise(MAX_SLOT_FEE_PAISE)}; empty is free`;
  return out;
}

/** The fee typed in rupees, in paise: empty is free (0); null when it is not an amount. */
const feeOf = (input: string): number | null => (input.trim() === '' ? 0 : parseRupees(input));

export function templateBody(v: TemplateForm): Record<string, unknown> {
  return { weekday: v.weekday, from: v.from.trim(), to: v.to.trim(), capacity: Number(v.capacity.trim()), cutoffMinutes: Number(v.cutoffMinutes.trim()), feePaise: feeOf(v.fee) ?? 0 };
}

/** "Free" or "₹49.00". */
export const feeText = (feePaise: number): string => (feePaise > 0 ? formatPaise(feePaise) : 'Free');

const DAY_LABEL = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** "Sun, 6 Dec" for a slot's local date (YYYY-MM-DD). */
export function slotDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : DAY_LABEL.format(d);
}

/** "Sun, 6 Dec, 10:00–12:00". */
export const slotLabel = (s: Pick<BookedSlot, 'date' | 'from' | 'to'>): string => `${slotDay(s.date)}, ${s.from}–${s.to}`;

/** "2 h before", "90 min before", "none". */
export function cutoffText(minutesBefore: number): string {
  if (minutesBefore === 0) return 'up to the start';
  if (minutesBefore % 1440 === 0) return `${minutesBefore / 1440} day${minutesBefore === 1440 ? '' : 's'} before`;
  if (minutesBefore % 60 === 0) return `${minutesBefore / 60} h before`;
  return `${minutesBefore} min before`;
}

export const weekdayName = (w: Weekday): string => WEEKDAY_NAMES[w];

/** Why a booked order's slot no longer runs (task L39). */
export type StrandedReason = 'HUB_CLOSED' | 'HOLIDAY' | 'SLOT_ENDED';
export interface StrandedBooking {
  orderId: string; orderNo: string; externalRef: string | null; status: string; date: string; from: string; to: string; reason: StrandedReason;
}
export const STRANDED_REASON_TEXT: Record<StrandedReason, string> = {
  HUB_CLOSED: 'The hub is closed',
  HOLIDAY: 'A holiday at the hub',
  SLOT_ENDED: 'The slot was ended',
};

/** The warning over the list, or null when no booked order is affected. */
export function strandedText(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? 'One booked order is in a slot that no longer runs: move it to another slot or tell the customer.'
    : `${count.toLocaleString('en-IN')} booked orders are in slots that no longer run: move them to other slots or tell the customers.`;
}
