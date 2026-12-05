/**
 * The own fleet in the console (PRD FLT-1 to FLT-3; task L32): employed drivers' shifts at hubs, and what routes cost.
 */
import { errs } from '../ui';
import { parseRupees, rupeesError } from './money';

export type Employment = 'GIG' | 'EMPLOYED';

export interface Shift {
  id: string;
  startsAt: string;
  endsAt: string;
  note: string | null;
  driver: { id: string; name: string };
  hub: { id: string; name: string; code: string };
}

export type RouteCostKind = 'DRIVER' | 'VEHICLE' | 'FUEL' | 'TOLL' | 'OTHER';
export const COST_KINDS: readonly RouteCostKind[] = ['DRIVER', 'VEHICLE', 'FUEL', 'TOLL', 'OTHER'];
export const COST_KIND_TEXT: Record<RouteCostKind, string> = { DRIVER: "Driver's wage", VEHICLE: 'Vehicle', FUEL: 'Fuel', TOLL: 'Tolls and parking', OTHER: 'Other' };

export interface RouteCostEntry {
  id: string;
  kind: RouteCostKind;
  amountPaise: number;
  note: string | null;
  createdAt: string;
}

export interface RouteCosts {
  route: { id: string; routeNo: string };
  entries: RouteCostEntry[];
  entriesPaise: number;
  hirePaise: number;
  totalPaise: number;
  perOrder: { orderId: string; orderNo: string; customer: string; costPaise: number }[];
}

export interface CostReport {
  from: string;
  to: string;
  totalPaise: number;
  merchants: { customerId: string; name: string; orders: number; costPaise: number; perOrderPaise: number }[];
  routes: { id: string; routeNo: string; date: string; hub: { id: string; name: string }; orders: number; totalPaise: number }[];
}

/** Sunday first, as the API counts weekdays (0 to 6). */
export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface ShiftForm {
  driverId: string;
  hubId: string;
  from: string;
  to: string;
  weekdays: number[];
  start: string;
  end: string;
  note: string;
}

export const blankShiftForm = (today: string): ShiftForm => ({ driverId: '', hubId: '', from: today, to: today, weekdays: [], start: '08:00', end: '18:00', note: '' });

export function validateShiftForm(v: ShiftForm): Partial<Record<keyof ShiftForm, string>> {
  return errs<ShiftForm>({
    driverId: !v.driverId && 'Choose an employed driver',
    hubId: !v.hubId && 'Choose the hub',
    from: !DATE.test(v.from) && 'Choose the first day',
    to: (!DATE.test(v.to) && 'Choose the last day') || (v.to < v.from && 'The last day comes after the first'),
    start: !TIME.test(v.start) && 'A time as HH:MM',
    end: (!TIME.test(v.end) && 'A time as HH:MM') || (v.end <= v.start && 'The shift ends after it starts, the same day'),
  });
}

export function shiftBody(v: ShiftForm): Record<string, unknown> {
  return {
    driverId: v.driverId, hubId: v.hubId, from: v.from, to: v.to, start: v.start, end: v.end,
    ...(v.weekdays.length ? { weekdays: [...v.weekdays].sort() } : {}),
    ...(v.note.trim() ? { note: v.note.trim() } : {}),
  };
}

/** Adds or removes a weekday, leaving the list sorted. */
export const toggleWeekday = (days: readonly number[], day: number): number[] => (days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort());

/** A cost entry as the API takes it, or why not: a negative amount reverses one and says why. */
export function costEntry(kind: RouteCostKind, amount: string, note: string): { kind: RouteCostKind; amountPaise: number; note?: string } | { error: string } {
  const negative = amount.trim().startsWith('-');
  const plain = negative ? amount.trim().slice(1) : amount;
  const problem = rupeesError(plain);
  if (problem) return { error: problem };
  const paise = parseRupees(plain)!;
  const n = note.trim();
  if (negative && n.length < 2) return { error: 'Say why this is taken off' };
  if (n.length === 1) return { error: 'A note is at least 2 characters' };
  return { kind, amountPaise: negative ? -paise : paise, ...(n ? { note: n } : {}) };
}
