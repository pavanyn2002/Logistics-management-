/**
 * Platform drivers' rights (apps/api/src/modules/gig.ts, src/domain/gig.ts; PRD GIG-1, GIG-2). Pure: which actions a
 * deactivation offers, and the checks the API makes on notices, appeals, terms and the State report.
 */

/** The notice for a change to the terms when the settings cannot be read (the API's `gig.termsNoticeDays` decides). */
export const TERMS_NOTICE_DAYS = 14;
export const MAX_REPORT_DAYS = 366;
const DAY = 86_400_000;

export type DeactivationStatus = 'NOTICE' | 'IN_EFFECT' | 'WITHDRAWN' | 'REVERSED';
export const DEACTIVATION_STATUSES: DeactivationStatus[] = ['NOTICE', 'IN_EFFECT', 'WITHDRAWN', 'REVERSED'];

/** The listed grounds (s.14). Only harm to people suspends at once; the rest take effect after the notice period. */
export const DEACTIVATION_GROUNDS = {
  HARM_TO_PEOPLE: { immediate: true, text: 'Violence, harassment or danger to a person' },
  FRAUD: { immediate: false, text: 'Fraud, such as false trips or false receipts' },
  GOODS_THEFT: { immediate: false, text: 'Theft of or deliberate damage to goods' },
  INVALID_DOCUMENTS: { immediate: false, text: 'Licence, registration or other papers false or no longer valid' },
  REPEATED_MISCONDUCT: { immediate: false, text: 'Repeated complaints of misconduct, upheld after review' },
  LEGAL_ORDER: { immediate: false, text: 'An order of a court or authority' },
} as const;
export type DeactivationGround = keyof typeof DEACTIVATION_GROUNDS;
export const DEACTIVATION_GROUND_CODES = Object.keys(DEACTIVATION_GROUNDS) as DeactivationGround[];

export const groundText = (code: string): string => DEACTIVATION_GROUNDS[code as DeactivationGround]?.text ?? code;
export const isImmediate = (code: string): boolean => DEACTIVATION_GROUNDS[code as DeactivationGround]?.immediate ?? false;

export interface Deactivation {
  id: string;
  partyId: string;
  party?: { id: string; name: string; status: string };
  ground: string;
  reasons: string;
  immediate: boolean;
  noticeAt: string;
  effectiveAt: string;
  status: DeactivationStatus;
  createdById: string;
  appliedAt: string | null;
  appealText: string | null;
  appealAt: string | null;
  appealCapturedById: string | null;
  appealDecision: 'UPHELD' | 'REVERSED' | null;
  appealNote: string | null;
  appealDecidedById: string | null;
  appealDecidedAt: string | null;
  closedAt: string | null;
  closedNote: string | null;
  createdAt: string;
}

export interface DeactivationActions {
  /** Write down an appeal the driver made by phone, in writing or in person. */
  recordAppeal: boolean;
  /** Uphold or reverse an appeal that waits for a decision. */
  decideAppeal: boolean;
  withdraw: boolean;
}

/** What staff may do with a deactivation, as the API allows it: only a NOTICE or IN_EFFECT one is open. */
export function deactivationActions(d: Pick<Deactivation, 'status' | 'appealAt' | 'appealDecidedAt'>): DeactivationActions {
  const open = d.status === 'NOTICE' || d.status === 'IN_EFFECT';
  return {
    recordAppeal: open && !d.appealAt,
    decideAppeal: open && !!d.appealAt && !d.appealDecidedAt,
    withdraw: open,
  };
}

/** The API refuses the person who issued the notice (409 SAME_PERSON); the screen says so before they try. */
export const issuedBy = (d: Pick<Deactivation, 'createdById'>, userId: string): boolean => d.createdById === userId;

/** A text whose trimmed length must be within [min, max]; null when acceptable. */
export function lengthError(text: string, min: number, max: number, what = 'Text'): string | null {
  const n = text.trim().length;
  if (n < min) return `${what} needs at least ${min} characters (${n} so far)`;
  if (text.length > max) return `${what} can be at most ${max} characters`;
  return null;
}

export const reasonsError = (text: string): string | null => lengthError(text, 20, 3000, 'The reasons');

// ---------- worker IDs (PRD GIG-1) ----------

export const ESHRAM_UAN = /^[0-9]{12}$/;
export const STATE_WORKER_ID = /^[A-Za-z0-9/-]{3,40}$/;

export function eshramError(raw: string): string | null {
  const s = raw.replace(/\s/g, '');
  if (!s) return null;
  return ESHRAM_UAN.test(s) ? null : 'The e-Shram UAN is 12 digits';
}

export function stateWorkerIdError(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  return STATE_WORKER_ID.test(s) ? null : '3 to 40 letters, digits, / or -';
}

// ---------- driver terms (s.12) ----------

export interface DriverTermsVersion {
  id: string;
  version: string;
  text: { en: string; hi: string; kn: string };
  changeSummary: string;
  publishedAt: string;
  effectiveFrom: string;
  acceptedBy: number;
}

export const TERMS_VERSION = /^v[0-9]{1,3}(\.[0-9]{1,3})?$/;

/** The first moment a new version may start: now for the first one, otherwise `noticeDays` (a setting) from now. */
export function earliestTermsStart(now: Date, isFirst: boolean, noticeDays = TERMS_NOTICE_DAYS): Date {
  return isFirst ? now : new Date(now.getTime() + noticeDays * DAY);
}

/**
 * Why a version cannot take effect then, or null: the API's NOTICE_TOO_SHORT (14 days' notice after the first) and
 * TERMS_ORDER (it must start after every version already published).
 */
export function termsStartError(effectiveFrom: Date | null, now: Date, published: readonly { effectiveFrom: string }[], noticeDays = TERMS_NOTICE_DAYS): string | null {
  if (!effectiveFrom || Number.isNaN(effectiveFrom.getTime())) return 'Enter the date the terms take effect';
  const isFirst = published.length === 0;
  if (isFirst && effectiveFrom.getTime() < now.getTime() - 60_000) return 'The terms cannot start in the past';
  if (!isFirst && effectiveFrom.getTime() < earliestTermsStart(now, false, noticeDays).getTime()) {
    return `A change to the terms takes effect at least ${noticeDays} days after it is published`;
  }
  const latest = Math.max(...published.map((p) => new Date(p.effectiveFrom).getTime()));
  if (!isFirst && effectiveFrom.getTime() <= latest) return 'A version starting on or after that date is already published';
  return null;
}

/** Which version is in force now and which is next (the soonest to start); later ones are scheduled, the rest past. */
export function termsPhase(v: { effectiveFrom: string }, all: readonly { effectiveFrom: string }[], now = Date.now()): 'CURRENT' | 'UPCOMING' | 'SCHEDULED' | 'PAST' {
  const t = new Date(v.effectiveFrom).getTime();
  if (t > now) return t === Math.min(...all.map((x) => new Date(x.effectiveFrom).getTime()).filter((x) => x > now)) ? 'UPCOMING' : 'SCHEDULED';
  const started = all.map((x) => new Date(x.effectiveFrom).getTime()).filter((x) => x <= now);
  return t === Math.max(...started) ? 'CURRENT' : 'PAST';
}

// ---------- State transaction report (s.21) ----------

export interface GigReport {
  from: string;
  to: string;
  items: {
    paidAt: string; workerId: string; workerName: string; eshramUan: string | null; stateWorkerId: string | null; tripNo: string; vehicleType: string;
    state: string | null; deliveredAt: string | null; grossPaise: number; deductionsPaise: number; tdsPaise: number; netPayablePaise: number; paymentReference: string | null;
  }[];
  workers: { workerId: string; workerName: string; eshramUan: string | null; stateWorkerId: string | null; payouts: number; grossPaise: number; netPayablePaise: number }[];
  missingIds: number;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Days from one YYYY-MM-DD to another, counted on the calendar (no clock or daylight-saving drift). */
function calendarDays(from: string, to: string): number | null {
  const a = DATE.exec(from);
  const b = DATE.exec(to);
  if (!a || !b) return null;
  const ta = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const tb = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((tb - ta) / DAY);
}

/**
 * The report covers payouts made from the start of `from` to the end of `to` (both days included). The API takes a
 * half-open range [from, to) of at most 366 days, so `to` is sent as the next midnight.
 */
export function reportRangeError(from: string, to: string): string | null {
  if (!DATE.test(from) || !DATE.test(to)) return 'Choose both dates';
  const days = calendarDays(from, to);
  if (days == null || Number.isNaN(days)) return 'Choose both dates';
  if (days < 0) return 'The end date is before the start date';
  if (days + 1 > MAX_REPORT_DAYS) return `Choose a range of up to ${MAX_REPORT_DAYS} days`;
  return null;
}

/**
 * The from/to query values: midnight in India (IST, which has no daylight saving) at the start of `from`, and the
 * midnight after `to`, whatever time zone the browser is in.
 */
export function reportQuery(from: string, to: string): { from: string; to: string } {
  const start = new Date(`${from}T00:00:00+05:30`);
  const end = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + DAY);
  return { from: start.toISOString(), to: end.toISOString() };
}

export const reportFilename = (from: string, to: string): string => `platform-worker-transactions-${from}-to-${to}.csv`;
