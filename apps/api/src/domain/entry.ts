/**
 * City goods-vehicle entry rules (PRD CTY-1; task L30b), as pure functions: which rules are in force on a day, which
 * vehicles they bind (by gross vehicle weight), where (the whole city or a zone) and when, as times a vehicle may not be
 * at a stop. Values come from the operator's rule pack; a rule built from news or a draft carries `verify`.
 */
import type { Blocks } from './route-plan';
import { localInstant } from './slots';
import { PlaceRef, ZoneRef, zoneContains } from './zones';

export interface EntryRuleRef {
  id: string;
  name: string;
  /** The zone the rule covers; null for the whole city. */
  zone: ZoneRef | null;
  /** Goods vehicles of at least this gross weight; null binds every goods vehicle. */
  minGvwKg: number | null;
  /** ISO weekdays, 1 Monday to 7 Sunday. */
  weekdays: number[];
  fromMinute: number;
  toMinute: number;
  validFrom: string;
  validTo: string | null;
  verify: boolean;
}

/** ISO weekday of a local date (YYYY-MM-DD): 1 Monday to 7 Sunday. */
export function isoWeekday(date: string): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/** Rules in force on a local date: started, not ended, and for its weekday. */
export function rulesOn<R extends EntryRuleRef>(rules: readonly R[], date: string): R[] {
  const weekday = isoWeekday(date);
  return rules.filter((r) => r.validFrom <= date && (!r.validTo || r.validTo > date) && r.weekdays.includes(weekday));
}

/**
 * Whether a rule binds a vehicle of this gross weight. A vehicle whose weight is not known is bound by every rule, as
 * an unknown compliance check fails closed: enter the vehicle type's gross weight to plan it past weight bands.
 */
export const binds = (rule: EntryRuleRef, gvwKg: number | null): boolean => rule.minGvwKg == null || gvwKg == null || gvwKg >= rule.minGvwKg;

/** The key of the rules binding a vehicle: vehicles with the same key are kept out at the same times. */
export function entryClass(rules: readonly EntryRuleRef[], gvwKg: number | null): string {
  return rules.filter((r) => binds(r, gvwKg)).map((r) => r.id).sort().join(',');
}

const covers = (rule: EntryRuleRef, place: PlaceRef) => !rule.zone || zoneContains(rule.zone, place);

/**
 * When a vehicle bound by these rules (already filtered to the day and the vehicle) may not be at a place, in seconds
 * from the shift's start, merged and in order.
 */
export function blocksAt(rules: readonly EntryRuleRef[], place: PlaceRef, date: string, shiftStart: Date): Blocks {
  const s = (minute: number) => Math.round((localInstant(date, minute).getTime() - shiftStart.getTime()) / 1000);
  const raw = rules.filter((r) => covers(r, place)).map((r): [number, number] => [s(r.fromMinute), s(r.toMinute)]).sort((a, b) => a[0] - b[0]);
  const merged: Blocks = [];
  for (const [from, to] of raw) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/**
 * The rule that keeps a vehicle of this weight out of a place for a stop from this local minute, taking this long, or
 * null (route warnings). The whole stop counts, as the planner counts it: a stop that runs into a ban breaches it.
 */
export function breachAt<R extends EntryRuleRef>(rules: readonly R[], place: PlaceRef, gvwKg: number | null, date: string, minute: number, serviceMinutes = 0): R | null {
  const until = minute + Math.max(serviceMinutes, 1);
  return rulesOn(rules, date).find((r) => binds(r, gvwKg) && covers(r, place) && minute < r.toMinute && until > r.fromMinute) ?? null;
}

export interface EntryRuleInput {
  name: string;
  minGvwKg?: number | null;
  weekdays: number[];
  fromMinute: number;
  toMinute: number;
  validFrom: string;
  validTo?: string | null;
}

/** Why a rule cannot be saved, or null. */
export function entryRuleProblem(r: EntryRuleInput): string | null {
  if (!r.weekdays.length || r.weekdays.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) return 'weekdays are 1 (Monday) to 7 (Sunday)';
  if (new Set(r.weekdays).size !== r.weekdays.length) return 'a weekday is listed twice';
  if (r.toMinute <= r.fromMinute) return 'the ban must end after it starts (a ban past midnight is two rules)';
  if (r.validTo && r.validTo <= r.validFrom) return 'validTo must be after validFrom';
  return null;
}

/** A heavy goods vehicle in the Motor Vehicles Act, 1988 s.2(16): gross vehicle weight above 12,000 kg. */
export const HEAVY_GVW_KG = 12_001;

/**
 * Bengaluru's city-wide heavy goods vehicle ban (Bengaluru Traffic Police, from 3 Aug 2024; Compliance §0.5, "Bengaluru
 * goods-vehicle entry"): Monday to Friday and Sunday 7–11 am and 4–10 pm; Saturday 10 am–2:30 pm and 4:30–9 pm. The
 * weight threshold is not published: heavy is taken as the Act's above 12,000 kg. ⚠ verify: each rule carries `verify`.
 * The 2026 corridor bans (elevated roads, flyovers) bind roads, not stops, and are left to truck routing.
 */
export const BENGALURU_PACK: (EntryRuleInput & { source: string })[] = [
  { name: 'Heavy goods vehicles, weekday and Sunday morning', minGvwKg: HEAVY_GVW_KG, weekdays: [1, 2, 3, 4, 5, 7], fromMinute: 7 * 60, toMinute: 11 * 60, validFrom: '2024-08-03', source: 'Bengaluru Traffic Police, 3 Aug 2024 (news); weight threshold unconfirmed' },
  { name: 'Heavy goods vehicles, weekday and Sunday evening', minGvwKg: HEAVY_GVW_KG, weekdays: [1, 2, 3, 4, 5, 7], fromMinute: 16 * 60, toMinute: 22 * 60, validFrom: '2024-08-03', source: 'Bengaluru Traffic Police, 3 Aug 2024 (news); weight threshold unconfirmed' },
  { name: 'Heavy goods vehicles, Saturday midday', minGvwKg: HEAVY_GVW_KG, weekdays: [6], fromMinute: 10 * 60, toMinute: 14 * 60 + 30, validFrom: '2024-08-03', source: 'Bengaluru Traffic Police, 3 Aug 2024 (news); weight threshold unconfirmed' },
  { name: 'Heavy goods vehicles, Saturday evening', minGvwKg: HEAVY_GVW_KG, weekdays: [6], fromMinute: 16 * 60 + 30, toMinute: 21 * 60, validFrom: '2024-08-03', source: 'Bengaluru Traffic Police, 3 Aug 2024 (news); weight threshold unconfirmed' },
];
