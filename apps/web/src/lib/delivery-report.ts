/**
 * The merchant delivery report (PRD FLT-5; apps/api/src/domain/delivery-report.ts). Pure: its shapes, the same range
 * check the API makes, and how its figures read on screen.
 */
import { FAIL_REASON_TEXT, type FailReason } from './parcels';

export interface DeliveryFigures {
  routes: number;
  drops: number;
  delivered: number;
  failed: number;
  open: number;
  promised: number;
  onTime: number;
  onTimeBps: number | null;
  dropsPerRoute: number | null;
  dropsPerHour: number | null;
  /** Null when the cost is not shown (a storefront of a merchant whose goods the operator carries). */
  costPaise: number | null;
  costPerDropPaise: number | null;
  failReasons: Record<string, number>;
}
export interface DeliveryReportRow extends DeliveryFigures {
  date: string;
  hubId: string;
  hub: { id: string; code: string; name: string } | null;
}
export interface SlotFigures { window: string; delivered: number; failed: number; promised: number; onTime: number; onTimeBps: number | null }
export interface DeliveryReport { from: string; to: string; costShown: boolean; truncated: boolean; rows: DeliveryReportRow[]; slots: SlotFigures[]; totals: DeliveryFigures }

export const MAX_REPORT_DAYS = 31;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Why a range is not allowed, or null; as the API checks it. */
export function rangeError(from: string, to: string): string | null {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!DATE.test(from) || !DATE.test(to) || Number.isNaN(a) || Number.isNaN(b)) return 'Choose both days';
  if (b < a) return 'The first day must be on or before the last';
  if ((b - a) / 86_400_000 + 1 > MAX_REPORT_DAYS) return `A report covers at most ${MAX_REPORT_DAYS} days`;
  return null;
}

/** 8333 → "83.3%"; nothing to rate → "—". */
export const pctText = (bps: number | null): string => (bps == null ? '—' : `${(Math.round(bps / 10) / 10).toFixed(1)}%`);

/** A rate to one decimal, or "—". */
export const rateText = (n: number | null): string => (n == null ? '—' : n.toLocaleString('en-IN', { maximumFractionDigits: 1 }));

/** The reasons drops failed, most first, in words. */
export function failReasonList(reasons: Record<string, number>): { reason: string; text: string; count: number }[] {
  const words: Record<string, string> = { ...FAIL_REASON_TEXT, RETURNED: 'Sent back to the sender', UNKNOWN: 'No reason given' };
  return Object.entries(reasons)
    .map(([reason, count]) => ({ reason, text: words[reason as FailReason] ?? reason, count }))
    .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text));
}

/** The on-time rate's tone: 95% and up is good, under 85% needs a look. */
export function onTimeTone(bps: number | null): 'ok' | 'warn' | 'bad' | 'muted' {
  if (bps == null) return 'muted';
  return bps >= 9500 ? 'ok' : bps >= 8500 ? 'warn' : 'bad';
}
