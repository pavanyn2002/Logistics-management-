import type { TripStatus } from '@prisma/client';
import { shareOutPaise, splitPaise } from './money';
import { OrderedStop, minutesLate, peakLoadKg, routeStatus, shiftOf, stopDoneAt, stopOrderProblem, stopStatus, loadsAtHub } from './routes';

const trip = (status: TripStatus, returnToSender = false) => ({ status, returnToSender });

describe('route shifts', () => {
  it('reads a shift on one day, up to midnight', () => {
    expect(shiftOf('08:00', '20:00')).toEqual({ ok: true, startMin: 480, endMin: 1200 });
    expect(shiftOf('18:00', '24:00')).toEqual({ ok: true, startMin: 1080, endMin: 1440 });
  });

  it('refuses a backwards, empty, overnight or malformed shift', () => {
    expect(shiftOf('20:00', '08:00').ok).toBe(false);
    expect(shiftOf('10:00', '10:00').ok).toBe(false);
    expect(shiftOf('24:00', '24:00').ok).toBe(false);
    expect(shiftOf('8:00', '12:00').ok).toBe(false);
  });
});

describe('a stop reads its status from its order trip', () => {
  it('is PLANNED before the route has a driver, and CANCELLED with its trip', () => {
    expect(stopStatus('DROP', null)).toBe('PLANNED');
    expect(stopStatus('PICKUP', trip('CANCELLED'))).toBe('CANCELLED');
    expect(stopStatus('DROP', trip('CANCELLED'))).toBe('CANCELLED');
  });

  it('a pickup is pending, then arrived, then done from loading on', () => {
    expect(stopStatus('PICKUP', trip('ASSIGNED'))).toBe('PENDING');
    expect(stopStatus('PICKUP', trip('AT_PICKUP'))).toBe('ARRIVED');
    for (const s of ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'HELD', 'RETURNED', 'POD_VERIFIED', 'CLOSED'] as const) expect(stopStatus('PICKUP', trip(s))).toBe('DONE');
  });

  it('a drop is pending until the driver is there, done once unloaded, and failed when held or sent back', () => {
    for (const s of ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT'] as const) expect(stopStatus('DROP', trip(s))).toBe('PENDING');
    expect(stopStatus('DROP', trip('AT_DROP'))).toBe('ARRIVED');
    for (const s of ['UNLOADED', 'POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED'] as const) expect(stopStatus('DROP', trip(s))).toBe('DONE');
    for (const s of ['HELD', 'RETURNING', 'RETURNED'] as const) expect(stopStatus('DROP', trip(s, s !== 'HELD'))).toBe('FAILED');
    // A missed drop booked in another slot stays failed on this route; its pickup was made (L36).
    expect(stopStatus('DROP', trip('REBOOKED'))).toBe('FAILED');
    expect(stopStatus('PICKUP', trip('REBOOKED'))).toBe('DONE');
  });

  it('a drop that went back to its hub stays failed after its return is proven', () => {
    expect(stopStatus('DROP', trip('POD_SUBMITTED', true))).toBe('FAILED');
    expect(stopStatus('DROP', trip('POD_VERIFIED', true))).toBe('FAILED');
  });
});

describe('the route status', () => {
  const stops = (...s: [OrderedStop['kind'], OrderedStop['status']][]) => s.map(([kind, status]) => ({ kind, status }));

  it('is the stored one before assignment and after cancelling', () => {
    expect(routeStatus('PLANNED', stops(['PICKUP', 'PLANNED'], ['DROP', 'PLANNED']))).toBe('PLANNED');
    expect(routeStatus('CANCELLED', [])).toBe('CANCELLED');
  });

  it('goes from assigned to in progress at the first move, and completes when every drop is finished', () => {
    expect(routeStatus('ASSIGNED', stops(['PICKUP', 'PENDING'], ['DROP', 'PENDING']))).toBe('ASSIGNED');
    expect(routeStatus('ASSIGNED', stops(['PICKUP', 'ARRIVED'], ['DROP', 'PENDING']))).toBe('IN_PROGRESS');
    expect(routeStatus('ASSIGNED', stops(['PICKUP', 'DONE'], ['DROP', 'DONE'], ['PICKUP', 'DONE'], ['DROP', 'ARRIVED']))).toBe('IN_PROGRESS');
    expect(routeStatus('ASSIGNED', stops(['PICKUP', 'DONE'], ['DROP', 'DONE'], ['PICKUP', 'DONE'], ['DROP', 'FAILED'], ['PICKUP', 'CANCELLED'], ['DROP', 'CANCELLED']))).toBe('COMPLETED');
  });
});

describe('reordering stops', () => {
  const s = (id: string, orderId: string, kind: OrderedStop['kind'], status: OrderedStop['status'] = 'PENDING'): OrderedStop => ({ id, orderId, kind, status });
  const current = [s('p1', 'o1', 'PICKUP'), s('p2', 'o2', 'PICKUP'), s('d1', 'o1', 'DROP'), s('d2', 'o2', 'DROP')];

  it('accepts any order that picks up before it drops', () => {
    expect(stopOrderProblem(current, ['p2', 'p1', 'd2', 'd1'])).toBeNull();
    expect(stopOrderProblem(current, ['p1', 'd1', 'p2', 'd2'])).toBeNull();
  });

  it('refuses a drop before its pickup, a missing, extra or repeated stop', () => {
    expect(stopOrderProblem(current, ['d1', 'p1', 'p2', 'd2'])).toMatch(/picked up before/);
    expect(stopOrderProblem(current, ['p1', 'p2', 'd1'])).toMatch(/every stop/);
    expect(stopOrderProblem(current, ['p1', 'p2', 'd1', 'd1'])).toMatch(/every stop/);
    expect(stopOrderProblem(current, ['p1', 'p2', 'd1', 'x9'])).toMatch(/every stop/);
  });

  it('keeps a stop the driver reached or finished where it is', () => {
    const started = [s('p1', 'o1', 'PICKUP', 'DONE'), s('p2', 'o2', 'PICKUP', 'ARRIVED'), s('d1', 'o1', 'DROP'), s('d2', 'o2', 'DROP')];
    expect(stopOrderProblem(started, ['p1', 'p2', 'd2', 'd1'])).toBeNull();
    expect(stopOrderProblem(started, ['p2', 'p1', 'd1', 'd2'])).toMatch(/stays where it is/);
  });
});

describe('splitting a route hire over its orders', () => {
  it('gives whole paise that add up to the total, the remainder first', () => {
    expect(splitPaise(100_000, 3)).toEqual([33_334, 33_333, 33_333]);
    expect(splitPaise(5, 5)).toEqual([1, 1, 1, 1, 1]);
    expect(splitPaise(7, 1)).toEqual([7]);
  });

  it('refuses nothing to split into, or a fraction', () => {
    expect(() => splitPaise(100, 0)).toThrow(RangeError);
    expect(() => splitPaise(10.5, 2)).toThrow(RangeError);
  });
});

describe('the load a route puts on its vehicle', () => {
  const st = (kind: 'PICKUP' | 'DROP', orderId: string, weightKg: number) => ({ kind, orderId, weightKg });

  it('is everything at once for a van loaded at its hub', () => {
    expect(peakLoadKg([st('PICKUP', 'a', 40), st('PICKUP', 'b', 60), st('DROP', 'a', 40), st('DROP', 'b', 60)])).toBe(100);
  });

  it('is the heaviest moment for a van that picks up on the way', () => {
    expect(peakLoadKg([st('PICKUP', 'a', 40), st('DROP', 'a', 40), st('PICKUP', 'b', 60), st('DROP', 'b', 60)])).toBe(60);
    expect(peakLoadKg([st('PICKUP', 'a', 40), st('PICKUP', 'b', 60), st('DROP', 'a', 40), st('PICKUP', 'c', 30), st('DROP', 'b', 60), st('DROP', 'c', 30)])).toBe(100);
    expect(peakLoadKg([])).toBe(0);
  });
});

describe('keeping a fixed route hire whole', () => {
  it('shares the leaving trip hire out over the trips left, keeping their differences', () => {
    expect(shareOutPaise(33_334, [33_333, 33_333])).toEqual([50_000, 50_000]);
    expect(shareOutPaise(10_000, [20_000, 45_000, 30_000])).toEqual([23_334, 48_333, 33_333]);
    const before = [33_334, 33_333, 33_333];
    expect(shareOutPaise(before[1], [before[0], before[2]]).reduce((a, b) => a + b, 0)).toBe(100_000);
  });

  it('gives nothing out when no trip is left, and leaves amounts as they are for a zero share', () => {
    expect(shareOutPaise(500, [])).toEqual([]);
    expect(shareOutPaise(0, [100, 200])).toEqual([100, 200]);
  });
});

describe('the route board', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 8, 4, 0) + min * 60_000);
  const ev = (toStatus: TripStatus, min: number) => ({ toStatus, createdAt: at(min) });

  it('reads when a stop was finished from its trip', () => {
    const events = [ev('ASSIGNED', 0), ev('AT_PICKUP', 10), ev('LOADED', 20), ev('IN_TRANSIT', 21), ev('AT_DROP', 50), ev('UNLOADED', 55), ev('POD_SUBMITTED', 56)];
    expect(stopDoneAt('PICKUP', events)).toEqual(at(20));
    expect(stopDoneAt('DROP', events)).toEqual(at(55));
    expect(stopDoneAt('DROP', [ev('ASSIGNED', 0), ev('LOADED', 20), ev('HELD', 70)])).toEqual(at(70));
    expect(stopDoneAt('DROP', events.slice(0, 4))).toBeNull();
  });

  it('calls a stop late past its planned time and the grace, finished or not', () => {
    expect(minutesLate(at(60), at(70), at(200), 15)).toBe(0);
    expect(minutesLate(at(60), at(80), at(200), 15)).toBe(20);
    expect(minutesLate(at(60), null, at(75), 15)).toBe(0);
    expect(minutesLate(at(60), null, at(100), 15)).toBe(40);
    expect(minutesLate(null, null, at(500), 15)).toBe(0);
  });
});

describe("reverse pickups on a hub's routes (L36)", () => {
  it("loads a hub's own orders at the hub, never a reverse pickup or another hub's order", () => {
    expect(loadsAtHub({ hubId: 'h1', toHub: false }, 'h1')).toBe(true);
    expect(loadsAtHub({ hubId: 'h1', toHub: true }, 'h1')).toBe(false);
    expect(loadsAtHub({ hubId: 'h2', toHub: false }, 'h1')).toBe(false);
    expect(loadsAtHub({ hubId: null, toHub: false }, 'h1')).toBe(false);
  });
});
