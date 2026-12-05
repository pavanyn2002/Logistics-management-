/**
 * A city's goods-vehicle entry rules (apps/api/src/modules/entry-rules.ts; PRD CTY-1). Pure: the form's checks (as the
 * API makes them) and how rules read on screen.
 */

export interface EntryRule {
  id: string;
  name: string;
  zone: { id: string; name: string } | null;
  minGvwKg: number | null;
  weekdays: number[];
  fromMinute: number;
  toMinute: number;
  validFrom: string;
  validTo: string | null;
  source: string | null;
  verify: boolean;
}

export interface EntryRuleForm {
  name: string;
  zoneId: string;
  minGvwKg: string;
  weekdays: number[];
  from: string;
  to: string;
  validFrom: string;
  source: string;
  verify: boolean;
}

export const WEEKDAYS: { value: number; label: string }[] = [
  { value: 1, label: 'Mon' }, { value: 2, label: 'Tue' }, { value: 3, label: 'Wed' }, { value: 4, label: 'Thu' }, { value: 5, label: 'Fri' }, { value: 6, label: 'Sat' }, { value: 7, label: 'Sun' },
];

export const blankEntryRule = (today: string): EntryRuleForm => ({ name: '', zoneId: '', minGvwKg: '', weekdays: [1, 2, 3, 4, 5], from: '08:00', to: '11:00', validFrom: today, source: '', verify: true });

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const minuteOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** HH:MM of a minute of the day (1440 is 24:00). */
export const timeOfMinute = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** The weekdays as words: "Mon–Fri, Sun", "Every day". */
export function weekdaysText(days: readonly number[]): string {
  const set = [...new Set(days)].sort((a, b) => a - b);
  if (set.length === 7) return 'Every day';
  const runs: number[][] = [];
  for (const d of set) {
    const last = runs[runs.length - 1];
    if (last && d === last[last.length - 1] + 1) last.push(d);
    else runs.push([d]);
  }
  const name = (d: number) => WEEKDAYS[d - 1].label;
  return runs.map((r) => (r.length >= 3 ? `${name(r[0])}–${name(r[r.length - 1])}` : r.map(name).join(', '))).join(', ');
}

/** Which vehicles a rule binds, in words. */
export const bindsText = (r: Pick<EntryRule, 'minGvwKg'>): string => (r.minGvwKg == null ? 'Every goods vehicle' : `Goods vehicles of ${r.minGvwKg.toLocaleString('en-IN')} kg gross and over`);

export function validateEntryRule(f: EntryRuleForm): Partial<Record<keyof EntryRuleForm, string>> {
  const e: Partial<Record<keyof EntryRuleForm, string>> = {};
  const name = f.name.trim();
  if (name.length < 3 || name.length > 120) e.name = '3 to 120 characters';
  if (f.minGvwKg.trim() && !(/^\d+$/.test(f.minGvwKg.trim()) && Number(f.minGvwKg) >= 1 && Number(f.minGvwKg) <= 100_000)) e.minGvwKg = 'Empty for every goods vehicle, or 1 to 100,000 kg';
  if (f.weekdays.length === 0) e.weekdays = 'Choose at least one day';
  if (!TIME.test(f.from.trim())) e.from = 'A time as HH:MM';
  if (!TIME.test(f.to.trim())) e.to = 'A time as HH:MM (24:00 for midnight)';
  else if (!e.from && minuteOf(f.to.trim()) <= minuteOf(f.from.trim())) e.to = 'After the start (a ban past midnight is two rules)';
  if (!DATE.test(f.validFrom)) e.validFrom = 'A date';
  if (f.source.length > 300) e.source = 'At most 300 characters';
  return e;
}

export function entryRuleBody(f: EntryRuleForm): Record<string, unknown> {
  return {
    name: f.name.trim(),
    ...(f.zoneId ? { zoneId: f.zoneId } : {}),
    ...(f.minGvwKg.trim() ? { minGvwKg: Number(f.minGvwKg) } : {}),
    weekdays: [...new Set(f.weekdays)].sort((a, b) => a - b),
    from: f.from.trim(),
    to: f.to.trim(),
    validFrom: f.validFrom,
    ...(f.source.trim() ? { source: f.source.trim() } : {}),
    verify: f.verify,
  };
}

/** Whether a rule is in force on a date (started and not ended). */
export const inForce = (r: Pick<EntryRule, 'validFrom' | 'validTo'>, date: string): boolean => r.validFrom <= date && (!r.validTo || r.validTo > date);
