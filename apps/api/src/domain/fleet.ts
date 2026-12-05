/**
 * The own fleet (PRD FLT-1 to FLT-3; task L32): drivers employed by the client or by a merchant work shifts at a hub
 * and are given routes; gig drivers are offered jobs and carry the gig-worker duties. A merchant's own goods raise no
 * transport invoice, and what a route cost is shared out over its orders.
 */
import { splitPaise } from './money';
import { shiftOf } from './routes';
import { localInstant } from './slots';

export type Employment = 'GIG' | 'EMPLOYED';

export interface Span {
  startsAt: Date;
  endsAt: Date;
}

/** Most days one request may add shifts for, so a slip of the date does not add a year of them. */
export const MAX_SHIFT_DAYS = 62;

/** A shift on a local day from HH:MM to HH:MM (same day, as route shifts are), or why not. */
export function shiftSpan(date: string, from: string, to: string, maxMinutes: number): { ok: true; span: Span } | { ok: false; message: string } {
  const shift = shiftOf(from, to);
  if (!shift.ok) return shift;
  if (shift.endMin - shift.startMin > maxMinutes) return { ok: false, message: `A shift is at most ${maxMinutes / 60} hours from start to end` };
  try {
    return { ok: true, span: { startsAt: localInstant(date, shift.startMin), endsAt: localInstant(date, shift.endMin) } };
  } catch {
    return { ok: false, message: `${date} is not a date` };
  }
}

const DAY_MS = 86_400_000;

/** The local dates from `from` to `to` (inclusive) on the weekdays given (0 Sunday to 6 Saturday), or why not. */
export function shiftDates(from: string, to: string, weekdays: readonly number[]): { ok: true; dates: string[] } | { ok: false; message: string } {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return { ok: false, message: 'from and to are dates as YYYY-MM-DD' };
  if (b < a) return { ok: false, message: 'The last day comes after the first' };
  const days = (b - a) / DAY_MS + 1;
  if (days > MAX_SHIFT_DAYS) return { ok: false, message: `Add shifts for at most ${MAX_SHIFT_DAYS} days at a time` };
  const on = new Set(weekdays);
  const dates: string[] = [];
  for (let t = a; t <= b; t += DAY_MS) {
    const d = new Date(t);
    if (on.size === 0 || on.has(d.getUTCDay())) dates.push(d.toISOString().slice(0, 10));
  }
  if (dates.length === 0) return { ok: false, message: 'None of those days falls on the weekdays chosen' };
  return { ok: true, dates };
}

/** The first span that overlaps this one (touching ends do not overlap). */
export function overlapping<T extends Span>(spans: readonly T[], span: Span): T | undefined {
  return spans.find((s) => s.startsAt < span.endsAt && span.startsAt < s.endsAt);
}

/** The span that holds the whole of this one, if any: a route goes to an employed driver only inside a shift. */
export function covering<T extends Span>(spans: readonly T[], span: Span): T | undefined {
  return spans.find((s) => s.startsAt <= span.startsAt && span.endsAt <= s.endsAt);
}

export interface Crew {
  employment: Employment;
  employerId: string | null;
}

/**
 * Why an employed driver cannot carry this order, or null. A merchant's own driver carries that merchant's orders only;
 * an employed driver is paid a wage, so the trip has no hire.
 */
export function crewProblem(driver: Crew, order: { customerId: string }, hirePaise: number | null | undefined): { code: string; message: string } | null {
  if (driver.employment !== 'EMPLOYED') return null;
  if (driver.employerId && driver.employerId !== order.customerId) return { code: 'NOT_EMPLOYER_ORDER', message: "This driver is employed by a merchant and carries only that merchant's orders" };
  if (hirePaise != null && hirePaise > 0) return { code: 'OWN_FLEET_NO_HIRE', message: 'An employed driver is paid a wage: give no hire for their trips' };
  return null;
}

/**
 * Whether delivering this order raises a transport invoice (PRD FLT-3): not for the client's own store's goods, nor for
 * a merchant's goods carried by the merchant's own driver; the delivery fee is part of the store's sale. Others are
 * billed as before (TAX-1). Decided from what was fixed on the order and the trip, not from the parties as they are now.
 */
export function transportInvoiceDue(a: { customerId: string; ownGoods: boolean; ownFleet: boolean; ownFleetEmployerId: string | null }): boolean {
  if (a.ownGoods) return false;
  return !(a.ownFleet && a.ownFleetEmployerId === a.customerId);
}

/** A route's cost shared out over its orders in whole paise, the odd paise on the first (by the order given). */
export function costPerOrder(totalPaise: number, orderIds: readonly string[]): Map<string, number> {
  if (orderIds.length === 0) return new Map();
  if (totalPaise < 0) throw new RangeError('A route cannot cost less than nothing');
  const shares = splitPaise(totalPaise, orderIds.length);
  return new Map(orderIds.map((id, i) => [id, shares[i]]));
}
