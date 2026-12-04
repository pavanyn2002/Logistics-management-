/**
 * Fare rules and driver earning rules (apps/api/src/modules/fares.ts). Pure: the pages call these to check what was
 * typed the way the API's DTOs do and to build the request bodies. Money is integer paise, rates are basis points.
 */
import { localInputToIso } from './format';
import { MAX_PAISE, formatPaise, parseRupees, percentToBps } from './money';

export type ServiceType = 'INTERCITY_FTL' | 'CITY_ON_DEMAND' | 'CITY_SCHEDULED';
/** Fare rules price same-city service types only; intercity orders use rate cards (API: SAME_CITY_ONLY). */
export const FARE_SERVICE_TYPES: ServiceType[] = ['CITY_ON_DEMAND', 'CITY_SCHEDULED'];
export type EarningKind = 'SHARE' | 'FIXED_PLUS_KM';
export const EARNING_KINDS: EarningKind[] = ['SHARE', 'FIXED_PLUS_KM'];

const MINUTES_IN_DAY = 1440;
const MAX_INCLUDED_KM = 500;

export interface FareRule {
  id: string;
  cityId: string;
  city: { code: string; name: string };
  vehicleType: string;
  serviceType: ServiceType;
  baseFarePaise: number;
  includedKm: number;
  perKmPaise: number;
  perMinPaise: number;
  minFarePaise: number;
  helperPaise: number;
  waitingFreeMin: number;
  waitingPerMinPaise: number;
  nightStartMin: number | null;
  nightEndMin: number | null;
  nightSurchargeBps: number;
  returnChargeBps: number;
  validFrom: string;
  validTo: string | null;
  createdAt: string;
}

export interface EarningRule {
  id: string;
  vehicleType: string;
  kind: EarningKind;
  shareBps: number | null;
  fixedPaise: number | null;
  perKmPaise: number | null;
  validFrom: string;
  validTo: string | null;
  createdAt: string;
}

// ---------- small converters ----------

const HHMM = /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/;

/** "22:30" -> 1350 minutes after midnight; null unless it is a time of day from 00:00 to 23:59. */
export function hhmmToMinutes(input: string): number | null {
  const m = HHMM.exec(input.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** 1350 -> "22:30". */
export function minutesToHhmm(minutes: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** A rupee amount that may be zero (the rule DTOs use @Min(0)); null when acceptable. */
export function amountError(input: string, required = true): string | null {
  if (!input.trim()) return required ? 'Enter an amount (0 is allowed)' : null;
  const paise = parseRupees(input);
  if (paise == null) return 'Enter rupees with at most two decimals, e.g. 12 or 12.50';
  if (paise > MAX_PAISE) return `Cannot exceed ${formatPaise(MAX_PAISE)}`;
  return null;
}

/** A percentage stored as basis points within [minBps, 10000]; null when acceptable. */
export function percentError(input: string, opts: { required?: boolean; minBps?: number } = {}): string | null {
  if (!input.trim()) return opts.required ? 'Enter a percentage' : null;
  const bps = percentToBps(input);
  if (bps == null) return 'Enter a percentage from 0 to 100, with at most two decimals';
  const min = opts.minBps ?? 0;
  if (bps < min) return `Must be at least ${min / 100}%`;
  return null;
}

/** A whole number within a range, or blank when optional. */
export function wholeError(input: string, min: number, max: number, required = false): string | null {
  const s = input.trim();
  if (!s) return required ? 'Required' : null;
  if (!/^\d+$/.test(s)) return 'Enter a whole number';
  const n = Number(s);
  if (n < min || n > max) return `Enter ${min} to ${max}`;
  return null;
}

/** The night window rules createFareRule enforces (BAD_NIGHT_WINDOW). Keys name the field the message belongs to. */
export function nightWindowErrors(start: string, end: string, surcharge: string): { nightStart?: string; nightEnd?: string; nightSurcharge?: string } {
  const out: { nightStart?: string; nightEnd?: string; nightSurcharge?: string } = {};
  const s = start.trim() ? hhmmToMinutes(start) : null;
  const e = end.trim() ? hhmmToMinutes(end) : null;
  if (start.trim() && s == null) out.nightStart = 'Enter a time as HH:MM, from 00:00 to 23:59';
  if (end.trim() && e == null) out.nightEnd = 'Enter a time as HH:MM, from 00:00 to 23:59';
  if (out.nightStart || out.nightEnd) return out;
  if (!!start.trim() !== !!end.trim()) {
    if (!start.trim()) out.nightStart = 'Give both the start and the end of the night window, or neither';
    else out.nightEnd = 'Give both the start and the end of the night window, or neither';
    return out;
  }
  if (s != null && s === e) out.nightEnd = 'The night window cannot start and end at the same minute';
  const pct = percentError(surcharge);
  if (pct) out.nightSurcharge = pct;
  else if ((percentToBps(surcharge) ?? 0) > 0 && s == null) out.nightSurcharge = 'A night surcharge needs a night window';
  return out;
}

/** validFrom required; validTo optional and after validFrom (API: BAD_DATES). Inputs are datetime-local values. */
export function validityErrors(from: string, to: string): { validFrom?: string; validTo?: string } {
  const f = localInputToIso(from);
  if (!f) return { validFrom: 'Enter when the rule starts' };
  if (!to) return {};
  const t = localInputToIso(to);
  if (!t) return { validTo: 'Enter a valid date and time' };
  return t > f ? {} : { validTo: 'The end must be after the start' };
}

// ---------- fare rule form ----------

export interface FareRuleForm {
  cityId: string;
  vehicleType: string;
  serviceType: string;
  baseFare: string;
  includedKm: string;
  perKm: string;
  perMin: string;
  minFare: string;
  helper: string;
  waitingFreeMin: string;
  waitingPerMin: string;
  nightStart: string;
  nightEnd: string;
  nightSurcharge: string;
  returnCharge: string;
  validFrom: string;
  validTo: string;
}

export type FormErrors<T> = Partial<Record<keyof T, string>>;

const clean = <T>(e: Record<string, string | null | undefined>): FormErrors<T> =>
  Object.fromEntries(Object.entries(e).filter(([, v]) => !!v)) as FormErrors<T>;

export function validateFareRule(v: FareRuleForm): FormErrors<FareRuleForm> {
  return clean<FareRuleForm>({
    cityId: v.cityId ? null : 'Choose a city',
    vehicleType: v.vehicleType ? null : 'Choose a vehicle type',
    serviceType: FARE_SERVICE_TYPES.includes(v.serviceType as ServiceType) ? null : 'Choose a same-city service type',
    baseFare: amountError(v.baseFare),
    includedKm: wholeError(v.includedKm, 0, MAX_INCLUDED_KM),
    perKm: amountError(v.perKm),
    perMin: amountError(v.perMin, false),
    minFare: amountError(v.minFare, false),
    helper: amountError(v.helper, false),
    waitingFreeMin: wholeError(v.waitingFreeMin, 0, MINUTES_IN_DAY),
    waitingPerMin: amountError(v.waitingPerMin, false),
    returnCharge: percentError(v.returnCharge),
    ...nightWindowErrors(v.nightStart, v.nightEnd, v.nightSurcharge),
    ...validityErrors(v.validFrom, v.validTo),
  });
}

/** The POST /fare-rules body. Call only after validateFareRule passes; blank optional fields are left out. */
export function fareRuleBody(v: FareRuleForm): Record<string, unknown> {
  const body: Record<string, unknown> = {
    cityId: v.cityId, vehicleType: v.vehicleType, serviceType: v.serviceType,
    baseFarePaise: parseRupees(v.baseFare), perKmPaise: parseRupees(v.perKm), validFrom: localInputToIso(v.validFrom),
  };
  const money: [keyof FareRuleForm, string][] = [['perMin', 'perMinPaise'], ['minFare', 'minFarePaise'], ['helper', 'helperPaise'], ['waitingPerMin', 'waitingPerMinPaise']];
  for (const [field, key] of money) if (v[field].trim()) body[key] = parseRupees(v[field]);
  if (v.includedKm.trim()) body.includedKm = Number(v.includedKm.trim());
  if (v.waitingFreeMin.trim()) body.waitingFreeMin = Number(v.waitingFreeMin.trim());
  if (v.nightStart.trim()) {
    body.nightStartMin = hhmmToMinutes(v.nightStart);
    body.nightEndMin = hhmmToMinutes(v.nightEnd);
  }
  if (v.nightSurcharge.trim()) body.nightSurchargeBps = percentToBps(v.nightSurcharge);
  if (v.returnCharge.trim()) body.returnChargeBps = percentToBps(v.returnCharge);
  if (v.validTo) body.validTo = localInputToIso(v.validTo);
  return body;
}

// ---------- earning rule form ----------

export interface EarningRuleForm {
  vehicleType: string;
  kind: string;
  share: string;
  fixed: string;
  perKm: string;
  validFrom: string;
  validTo: string;
}

/** A share rule takes a share only; a fixed-plus-km rule takes a fixed amount and/or a per-km rate above zero (API: BAD_EARNING_RULE). */
export function validateEarningRule(v: EarningRuleForm): FormErrors<EarningRuleForm> {
  const dates = validityErrors(v.validFrom, v.validTo);
  if (v.kind === 'SHARE') {
    return clean<EarningRuleForm>({ vehicleType: v.vehicleType ? null : 'Choose a vehicle type', share: percentError(v.share, { required: true, minBps: 1 }), ...dates });
  }
  if (v.kind !== 'FIXED_PLUS_KM') return clean<EarningRuleForm>({ kind: 'Choose how the driver is paid', ...dates });
  const fixed = amountError(v.fixed, false);
  const perKm = amountError(v.perKm, false);
  const positive = (parseRupees(v.fixed) ?? 0) > 0 || (parseRupees(v.perKm) ?? 0) > 0;
  return clean<EarningRuleForm>({
    vehicleType: v.vehicleType ? null : 'Choose a vehicle type',
    fixed: fixed ?? (positive ? null : 'Enter a fixed amount, a per-km rate, or both, above zero'),
    perKm,
    ...dates,
  });
}

/** The POST /earning-rules body. Call only after validateEarningRule passes. */
export function earningRuleBody(v: EarningRuleForm): Record<string, unknown> {
  const body: Record<string, unknown> = { vehicleType: v.vehicleType, kind: v.kind, validFrom: localInputToIso(v.validFrom) };
  if (v.kind === 'SHARE') body.shareBps = percentToBps(v.share);
  else {
    if (v.fixed.trim()) body.fixedPaise = parseRupees(v.fixed);
    if (v.perKm.trim()) body.perKmPaise = parseRupees(v.perKm);
  }
  if (v.validTo) body.validTo = localInputToIso(v.validTo);
  return body;
}

// ---------- showing rules ----------

export type RuleState = 'CURRENT' | 'UPCOMING' | 'ENDED';

/** Rules apply from validFrom up to, not including, validTo. A rule withdrawn before it started has validTo = validFrom. */
export function ruleState(rule: { validFrom: string; validTo: string | null }, now = Date.now()): RuleState {
  const to = rule.validTo ? new Date(rule.validTo).getTime() : null;
  if (to !== null && (to <= now || to <= new Date(rule.validFrom).getTime())) return 'ENDED';
  return new Date(rule.validFrom).getTime() > now ? 'UPCOMING' : 'CURRENT';
}

/** "22:00–06:00 +25%", or "—" without a window. */
export function nightText(r: Pick<FareRule, 'nightStartMin' | 'nightEndMin' | 'nightSurchargeBps'>): string {
  if (r.nightStartMin == null || r.nightEndMin == null) return '—';
  return `${minutesToHhmm(r.nightStartMin)}–${minutesToHhmm(r.nightEndMin)} +${r.nightSurchargeBps / 100}%`;
}

/** "70% of the fare" or "₹200.00 + ₹12.00/km". */
export function earningText(r: Pick<EarningRule, 'kind' | 'shareBps' | 'fixedPaise' | 'perKmPaise'>): string {
  if (r.kind === 'SHARE') return `${(r.shareBps ?? 0) / 100}% of the fare`;
  const parts = [r.fixedPaise ? formatPaise(r.fixedPaise) : '', r.perKmPaise ? `${formatPaise(r.perKmPaise)}/km` : ''].filter(Boolean);
  return parts.join(' + ') || '—';
}
