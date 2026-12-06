/**
 * The merchant's delivery report (PRD FLT-5): on-time rate by slot, drops per route and per hour, why drops failed, and
 * what each delivered drop cost, by hub and day. Pure: the service gathers the routes, this adds them up.
 *
 * - A drop is on time when it was delivered by its promise: the slot's end, or the expected delivery time when the order
 *   has no slot. The rate counts every finished drop that had a promise; a failed drop is not on time.
 * - Drops per hour are the drops finished (delivered or failed) over the time from the route's start to its last one.
 * - The cost is the hire of the route's trips plus its own costs (wage, vehicle, fuel, tolls), over the drops delivered.
 */
import { perUnitPaise } from './money';

export type DropOutcome = 'DONE' | 'FAILED' | 'OPEN';

export interface ReportDrop {
  outcome: DropOutcome;
  doneAt: Date | null;
  /** The slot's end, or the order's expected delivery; null when nothing was promised. */
  dueBy: Date | null;
  /** The slot's window as "HH:MM-HH:MM"; null for an order without a slot. */
  window: string | null;
  failReason: string | null;
}

export interface ReportRoute {
  hubId: string;
  /** The route's local date, YYYY-MM-DD. */
  date: string;
  startsAt: Date;
  costPaise: number;
  drops: readonly ReportDrop[];
}

export interface DeliveryFigures {
  routes: number;
  drops: number;
  delivered: number;
  failed: number;
  open: number;
  /** Finished drops that had a promise, and those delivered by it. */
  promised: number;
  onTime: number;
  /** onTime over promised in basis points; null when nothing finished had a promise. */
  onTimeBps: number | null;
  /** Finished drops per route and per working hour, to one decimal; null when there is nothing to divide by. */
  dropsPerRoute: number | null;
  dropsPerHour: number | null;
  costPaise: number;
  /** Cost over drops delivered; null when none were. */
  costPerDropPaise: number | null;
  failReasons: Record<string, number>;
}

export interface SlotFigures {
  window: string;
  delivered: number;
  failed: number;
  promised: number;
  onTime: number;
  onTimeBps: number | null;
}

/** Rounded to one decimal from whole numbers: `num` over `den`, or null when `den` is 0. */
const oneDecimal = (num: number, den: number): number | null => (den > 0 ? Math.round((num * 10) / den) / 10 : null);
const bps = (num: number, den: number): number | null => (den > 0 ? Math.round((num * 10_000) / den) : null);

export const isOnTime = (d: ReportDrop): boolean => d.outcome === 'DONE' && d.dueBy != null && d.doneAt != null && d.doneAt <= d.dueBy;
const isPromised = (d: ReportDrop): boolean => d.outcome !== 'OPEN' && d.dueBy != null;

/** Minutes from the route's start to its last finished drop; 0 when none finished after the start. */
export function workingMinutes(route: Pick<ReportRoute, 'startsAt' | 'drops'>): number {
  const last = route.drops.map((d) => (d.outcome !== 'OPEN' && d.doneAt ? d.doneAt.getTime() : 0)).reduce((a, b) => Math.max(a, b), 0);
  return last > route.startsAt.getTime() ? Math.round((last - route.startsAt.getTime()) / 60_000) : 0;
}

/** The figures of a set of routes. */
export function figuresOf(routes: readonly ReportRoute[]): DeliveryFigures {
  const drops = routes.flatMap((r) => r.drops);
  const delivered = drops.filter((d) => d.outcome === 'DONE').length;
  const failed = drops.filter((d) => d.outcome === 'FAILED').length;
  const promised = drops.filter(isPromised).length;
  const onTime = drops.filter(isOnTime).length;
  const minutes = routes.reduce((sum, r) => sum + workingMinutes(r), 0);
  const costPaise = routes.reduce((sum, r) => sum + r.costPaise, 0);
  const failReasons: Record<string, number> = {};
  for (const d of drops) if (d.outcome === 'FAILED') failReasons[d.failReason ?? 'UNKNOWN'] = (failReasons[d.failReason ?? 'UNKNOWN'] ?? 0) + 1;
  return {
    routes: routes.length, drops: drops.length, delivered, failed, open: drops.length - delivered - failed,
    promised, onTime, onTimeBps: bps(onTime, promised),
    dropsPerRoute: oneDecimal(delivered + failed, routes.length), dropsPerHour: oneDecimal((delivered + failed) * 60, minutes),
    costPaise, costPerDropPaise: delivered > 0 ? perUnitPaise(costPaise, delivered) : null, failReasons,
  };
}

/** On-time figures per slot window, earliest window first; orders without a slot are left out. */
export function bySlot(routes: readonly ReportRoute[]): SlotFigures[] {
  const groups = new Map<string, ReportDrop[]>();
  for (const d of routes.flatMap((r) => r.drops)) if (d.window) groups.set(d.window, [...(groups.get(d.window) ?? []), d]);
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([window, ds]) => {
      const promised = ds.filter(isPromised).length;
      const onTime = ds.filter(isOnTime).length;
      return { window, delivered: ds.filter((d) => d.outcome === 'DONE').length, failed: ds.filter((d) => d.outcome === 'FAILED').length, promised, onTime, onTimeBps: bps(onTime, promised) };
    });
}

/** The report: a row per hub and day (newest day first, then hub), the slots, and the totals. */
export function deliveryReport(routes: readonly ReportRoute[]) {
  const keyed = new Map<string, ReportRoute[]>();
  for (const r of routes) keyed.set(`${r.date}|${r.hubId}`, [...(keyed.get(`${r.date}|${r.hubId}`) ?? []), r]);
  const rows = [...keyed.entries()]
    .map(([key, rs]) => {
      const [date, hubId] = key.split('|');
      return { date, hubId, ...figuresOf(rs) };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || a.hubId.localeCompare(b.hubId));
  return { rows, slots: bySlot(routes), totals: figuresOf(routes) };
}

/** The longest span a report covers, in days. */
export const MAX_REPORT_DAYS = 31;

/** Why a date range is not allowed, or null: from no later than to, both real dates, at most MAX_REPORT_DAYS days. */
export function reportRangeProblem(from: string, to: string): string | null {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b) || new Date(a).toISOString().slice(0, 10) !== from || new Date(b).toISOString().slice(0, 10) !== to) return 'from and to are dates as YYYY-MM-DD';
  if (b < a) return 'from must be on or before to';
  if ((b - a) / 86_400_000 + 1 > MAX_REPORT_DAYS) return `A report covers at most ${MAX_REPORT_DAYS} days`;
  return null;
}
