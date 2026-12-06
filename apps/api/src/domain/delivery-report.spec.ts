import { bySlot, deliveryReport, figuresOf, isOnTime, reportRangeProblem, workingMinutes, type ReportDrop, type ReportRoute } from './delivery-report';
import { perUnitPaise } from './money';

const at = (hhmm: string) => new Date(`2026-12-08T${hhmm}:00+05:30`);
const drop = (over: Partial<ReportDrop> = {}): ReportDrop => ({ outcome: 'DONE', doneAt: at('11:00'), dueBy: at('12:00'), window: '10:00-12:00', failReason: null, ...over });
const route = (over: Partial<ReportRoute> = {}): ReportRoute => ({ hubId: 'h1', date: '2026-12-08', startsAt: at('09:00'), costPaise: 900_00, drops: [], ...over });

describe('the merchant delivery report (PRD FLT-5)', () => {
  it('counts a drop on time only when delivered by its promise', () => {
    expect(isOnTime(drop())).toBe(true);
    expect(isOnTime(drop({ doneAt: at('12:00') }))).toBe(true);
    expect(isOnTime(drop({ doneAt: at('12:01') }))).toBe(false);
    expect(isOnTime(drop({ outcome: 'FAILED' }))).toBe(false);
    expect(isOnTime(drop({ dueBy: null }))).toBe(false);
  });

  it('adds up drops, the on-time rate, drops per route and per hour, failure reasons and the cost per delivered drop', () => {
    const r1 = route({
      drops: [
        drop({ doneAt: at('10:30') }),
        drop({ doneAt: at('12:30') }), // late
        drop({ outcome: 'FAILED', doneAt: at('12:00'), failReason: 'RECEIVER_ABSENT' }),
        drop({ outcome: 'OPEN', doneAt: null }),
        drop({ window: null, dueBy: null, doneAt: at('11:00') }), // no promise: not in the rate
      ],
    });
    const r2 = route({ startsAt: at('14:00'), costPaise: 600_00, drops: [drop({ window: '14:00-16:00', dueBy: at('16:00'), doneAt: at('15:00') }), drop({ outcome: 'FAILED', window: '14:00-16:00', dueBy: at('16:00'), doneAt: at('15:30'), failReason: null })] });
    const f = figuresOf([r1, r2]);
    expect(f).toMatchObject({ routes: 2, drops: 7, delivered: 4, failed: 2, open: 1, promised: 5, onTime: 2, onTimeBps: 4000, costPaise: 1500_00, costPerDropPaise: 375_00 });
    expect(f.failReasons).toEqual({ RECEIVER_ABSENT: 1, UNKNOWN: 1 });
    // 6 finished drops over 2 routes; working time 09:00-12:30 (210 min) and 14:00-15:30 (90 min): 6 drops in 5 hours.
    expect(f.dropsPerRoute).toBe(3);
    expect(f.dropsPerHour).toBe(1.2);
  });

  it('gives no rates when there is nothing to divide by', () => {
    expect(figuresOf([])).toMatchObject({ routes: 0, onTimeBps: null, dropsPerRoute: null, dropsPerHour: null, costPerDropPaise: null, costPaise: 0 });
    const planned = route({ drops: [drop({ outcome: 'OPEN', doneAt: null })] });
    expect(workingMinutes(planned)).toBe(0);
    expect(figuresOf([planned])).toMatchObject({ dropsPerRoute: 0, dropsPerHour: null, costPerDropPaise: null });
  });

  it('groups on-time figures by slot window, leaving out orders without a slot', () => {
    const r = route({ drops: [drop({ window: '14:00-16:00', dueBy: at('16:00'), doneAt: at('16:30') }), drop(), drop({ window: null, dueBy: at('18:00') })] });
    expect(bySlot([r])).toEqual([
      { window: '10:00-12:00', delivered: 1, failed: 0, promised: 1, onTime: 1, onTimeBps: 10000 },
      { window: '14:00-16:00', delivered: 1, failed: 0, promised: 1, onTime: 0, onTimeBps: 0 },
    ]);
  });

  it('gives a row per hub and day, newest day first, with totals', () => {
    const report = deliveryReport([
      route({ hubId: 'h2', drops: [drop()] }),
      route({ hubId: 'h1', drops: [drop()] }),
      route({ hubId: 'h1', date: '2026-12-09', startsAt: new Date('2026-12-09T03:30:00Z'), drops: [drop({ doneAt: new Date('2026-12-09T05:00:00Z'), dueBy: new Date('2026-12-09T06:30:00Z') })] }),
      route({ hubId: 'h1', drops: [drop()] }),
    ]);
    expect(report.rows.map((r) => [r.date, r.hubId, r.routes])).toEqual([['2026-12-09', 'h1', 1], ['2026-12-08', 'h1', 2], ['2026-12-08', 'h2', 1]]);
    expect(report.totals.routes).toBe(4);
  });

  it('takes a range of real dates, in order, of at most 31 days', () => {
    expect(reportRangeProblem('2026-12-01', '2026-12-31')).toBeNull();
    expect(reportRangeProblem('2026-12-08', '2026-12-08')).toBeNull();
    expect(reportRangeProblem('2026-12-01', '2027-01-01')).toMatch(/31 days/);
    expect(reportRangeProblem('2026-12-09', '2026-12-08')).toMatch(/on or before/);
    expect(reportRangeProblem('2026-02-30', '2026-03-01')).toMatch(/YYYY-MM-DD/);
  });

  it('averages paise to whole paise and refuses dividing by no units', () => {
    expect(perUnitPaise(1000_00, 3)).toBe(33333);
    expect(perUnitPaise(5, 2)).toBe(3);
    expect(() => perUnitPaise(100, 0)).toThrow(RangeError);
  });
});
