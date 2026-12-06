// Delivery slots (PRD SLT-1 to SLT-4, task L28). Pure: the module loads templates, holidays and bookings and calls these.
//
// A hub offers slot templates per weekday ("Tuesday 10:00–12:00, 20 orders, booked up to 90 minutes before"). Each
// template, on each date it applies, is one slot, named by `slotId` = `<templateId>@<date>`. Dates and times are local
// (IST). A slot is offered while it has room and its cut-off has not passed; a hub holiday closes every slot that day.

import { IST_OFFSET_MIN } from './fares';
import { WEEKDAYS, type Weekday } from './hubs';

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;

/** No slot holds more orders than this; a hub that delivers more splits the day into more slots. */
export const MAX_SLOT_CAPACITY = 10_000;
/** A cut-off of up to a week before the slot starts. */
export const MAX_CUTOFF_MINUTES = 7 * 1440;
/** A slot's delivery fee: up to Rs 2,000 (PRD SLT-5). */
export const MAX_SLOT_FEE_PAISE = 2_000_00;

type Checked<T> = ({ ok: true } & T) | { ok: false; message: string };

export interface SlotTemplateInput {
  weekday: string;
  from: string;
  to: string;
  capacity: number;
  cutoffMinutes: number;
  /** The delivery fee for the slot; 0 or left out is free. */
  feePaise?: number;
}

/** A template as stored: times in minutes after local midnight. */
export interface SlotTemplateRule {
  id: string;
  weekday: string;
  startMin: number;
  endMin: number;
  capacity: number;
  cutoffMin: number;
  feePaise: number;
  validFrom: Date;
  validTo: Date | null;
}

/** One template on one date. */
export interface Slot {
  slotId: string;
  templateId: string;
  date: string;
  weekday: Weekday;
  from: string;
  to: string;
  startsAt: Date;
  endsAt: Date;
  cutoffAt: Date;
  capacity: number;
  /** The delivery fee a place in it adds to the order's fare (PRD SLT-5). */
  feePaise: number;
}

const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** "HH:MM" for minutes after midnight; 1440 is "24:00". */
export const timeOf = (min: number): string => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export function validateSlotTemplate(input: SlotTemplateInput): Checked<{ weekday: Weekday; startMin: number; endMin: number; capacity: number; cutoffMin: number; feePaise: number }> {
  if (!(WEEKDAYS as readonly string[]).includes(input.weekday)) return { ok: false, message: `weekday is one of ${WEEKDAYS.join(', ')}` };
  if (!TIME.test(input.from) || !TIME.test(input.to)) return { ok: false, message: 'from and to are times as HH:MM (24-hour, 24:00 for midnight)' };
  const startMin = toMinutes(input.from);
  const endMin = toMinutes(input.to);
  if (endMin <= startMin) return { ok: false, message: `A slot must end after it starts (${input.from}–${input.to})` };
  if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > MAX_SLOT_CAPACITY) {
    return { ok: false, message: `capacity is a whole number of orders from 1 to ${MAX_SLOT_CAPACITY}` };
  }
  if (!Number.isInteger(input.cutoffMinutes) || input.cutoffMinutes < 0 || input.cutoffMinutes > MAX_CUTOFF_MINUTES) {
    return { ok: false, message: `cutoffMinutes is a whole number of minutes from 0 to ${MAX_CUTOFF_MINUTES} (a week)` };
  }
  const fee = slotFeeProblem(input.feePaise ?? 0);
  if (fee) return { ok: false, message: fee };
  return { ok: true, weekday: input.weekday as Weekday, startMin, endMin, capacity: input.capacity, cutoffMin: input.cutoffMinutes, feePaise: input.feePaise ?? 0 };
}

/** Why a slot fee is not allowed, or null: whole paise from 0 to MAX_SLOT_FEE_PAISE. */
export function slotFeeProblem(feePaise: number): string | null {
  return Number.isInteger(feePaise) && feePaise >= 0 && feePaise <= MAX_SLOT_FEE_PAISE ? null : `feePaise is whole paise from 0 to ${MAX_SLOT_FEE_PAISE} (Rs ${MAX_SLOT_FEE_PAISE / 100})`;
}

/**
 * The order's fare with its slot's delivery fee added as a line of its own (PRD SLT-5). A price entered by hand has no
 * lines: it becomes the freight line, so the lines still add up to the price. A free slot changes nothing.
 */
export function withSlotFee<L extends { code: string; label: string; amountPaise: number }>(
  price: { pricePaise: number; fareLines: L[] | null },
  feePaise: number,
): { pricePaise: number; fareLines: (L | { code: 'FREIGHT' | 'SLOT_FEE'; label: string; amountPaise: number })[] | null } {
  if (feePaise <= 0) return price;
  const lines = price.fareLines ?? [{ code: 'FREIGHT' as const, label: 'Freight', amountPaise: price.pricePaise }];
  return { pricePaise: price.pricePaise + feePaise, fareLines: [...lines, { code: 'SLOT_FEE' as const, label: 'Delivery slot fee', amountPaise: feePaise }] };
}

/** The slot fee an order was priced with: its SLOT_FEE lines, 0 when none. */
export function paidSlotFee(fareLines: unknown): number {
  const lines = Array.isArray(fareLines) ? (fareLines as { code?: string; amountPaise?: number }[]) : [];
  return lines.filter((l) => l.code === 'SLOT_FEE').reduce((sum, l) => sum + (l.amountPaise ?? 0), 0);
}

/** A real calendar date as YYYY-MM-DD, or null. */
function dateParts(date: string): { y: number; m: number; d: number } | null {
  const match = DATE.exec(date);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d ? { y, m, d } : null;
}

/** The instant a local date and minute of the day stand for. */
export function localInstant(date: string, minute: number, offsetMin = IST_OFFSET_MIN): Date {
  const p = dateParts(date);
  if (!p) throw new RangeError(`Not a date: ${date}`);
  return new Date(Date.UTC(p.y, p.m - 1, p.d) + (minute - offsetMin) * 60_000);
}

/** The local date (YYYY-MM-DD) of an instant. */
export function localDate(at: Date, offsetMin = IST_OFFSET_MIN): string {
  return new Date(at.getTime() + offsetMin * 60_000).toISOString().slice(0, 10);
}

export function weekdayOf(date: string): Weekday {
  const p = dateParts(date);
  if (!p) throw new RangeError(`Not a date: ${date}`);
  // getUTCDay: 0 is Sunday; WEEKDAYS starts on Monday.
  return WEEKDAYS[(new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() + 6) % 7];
}

export const slotIdOf = (templateId: string, date: string): string => `${templateId}@${date}`;

/** `<templateId>@<YYYY-MM-DD>`, or null when it is not one. */
export function parseSlotId(slotId: string): { templateId: string; date: string } | null {
  const at = slotId.lastIndexOf('@');
  if (at < 0) return null;
  const templateId = slotId.slice(0, at);
  const date = slotId.slice(at + 1);
  return UUID.test(templateId) && dateParts(date) ? { templateId: templateId.toLowerCase(), date } : null;
}

/** The template's slot on a date, or null when the template does not run that day (weekday, dates in force, holiday). */
export function slotOn(template: SlotTemplateRule, date: string, holidays: readonly string[]): Slot | null {
  if (!dateParts(date) || weekdayOf(date) !== template.weekday || holidays.includes(date)) return null;
  const startsAt = localInstant(date, template.startMin);
  // In force when it starts: a template ended from a date offers nothing from then on.
  if (startsAt < template.validFrom || (template.validTo && startsAt >= template.validTo)) return null;
  return {
    slotId: slotIdOf(template.id, date), templateId: template.id, date, weekday: template.weekday as Weekday,
    from: timeOf(template.startMin), to: timeOf(template.endMin), startsAt, endsAt: localInstant(date, template.endMin),
    cutoffAt: new Date(startsAt.getTime() - template.cutoffMin * 60_000), capacity: template.capacity, feePaise: template.feePaise,
  };
}

/** Every slot of the templates on `days` local dates from `fromDate`, in time order. */
export function slotsBetween(templates: readonly SlotTemplateRule[], fromDate: string, days: number, holidays: readonly string[]): Slot[] {
  const first = localInstant(fromDate, 0).getTime();
  const out: Slot[] = [];
  for (let i = 0; i < days; i++) {
    const date = localDate(new Date(first + i * DAY_MS));
    for (const t of templates) {
      const slot = slotOn(t, date, holidays);
      if (slot) out.push(slot);
    }
  }
  return out.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.endsAt.getTime() - b.endsAt.getTime() || a.templateId.localeCompare(b.templateId));
}

/** Why a booked slot no longer runs (task L39): the hub closed, a holiday added, or the template ended or not in force. */
export type StrandedReason = 'HUB_CLOSED' | 'HOLIDAY' | 'SLOT_ENDED';

/**
 * Why an order booked in the template's slot on `date` is left in a slot that no longer runs, or null when the slot
 * still runs. A booking keeps its place through such changes (staff move it or tell the customer), so this names them.
 */
export function strandedReason(template: SlotTemplateRule, date: string, holidays: readonly string[], hubActive: boolean): StrandedReason | null {
  if (!hubActive) return 'HUB_CLOSED';
  if (holidays.includes(date)) return 'HOLIDAY';
  return slotOn(template, date, []) ? null : 'SLOT_ENDED';
}

export type SlotState = 'OPEN' | 'FULL' | 'CLOSED';

/** Whether a slot can still be booked: CLOSED once its cut-off has passed, FULL when every place is taken. */
export function slotState(slot: Pick<Slot, 'cutoffAt' | 'capacity'>, used: number, now: Date): SlotState {
  if (slot.cutoffAt <= now) return 'CLOSED';
  return used >= slot.capacity ? 'FULL' : 'OPEN';
}
