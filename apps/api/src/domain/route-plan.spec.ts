import {
  Matrix, PlanOrder, PlanProblem, PlanVehicle, ReplanStop, estimateMatrix, fromVroom, haversineM, planGreedy, planStopsProblem, replanRoute, timeline, toVroom,
} from './route-plan';

/** Points on a line, 1 km and 10 minutes apart: point i is i km from the hub (point 0). */
function line(n: number): Matrix {
  const idx = Array.from({ length: n }, (_v, i) => i);
  return { distances: idx.map((a) => idx.map((b) => Math.abs(a - b) * 1000)), durations: idx.map((a) => idx.map((b) => Math.abs(a - b) * 600)) };
}

const HOUR = 3600;
const SHIFT: [number, number] = [0, 8 * HOUR];
const order = (id: string, drop: number, over: Partial<PlanOrder> = {}): PlanOrder => ({ id, weightKg: 100, parcels: 1, pickup: 0, drop, pickupFrom: 0, dropWindow: SHIFT, ...over });
const van = (key: string, over: Partial<PlanVehicle> = {}): PlanVehicle => ({ key, payloadKg: 1000, maxParcels: null, window: SHIFT, ...over });
const problem = (orders: PlanOrder[], vehicles: PlanVehicle[], n = 10): PlanProblem => ({ orders, vehicles, matrix: line(n), serviceS: 300 });

describe('travel estimates', () => {
  it('measures straight lines and stretches them into roads at the city speed', () => {
    const peenya = { lat: 13.0285, lng: 77.5197 };
    const malleswaram = { lat: 13.0035, lng: 77.5709 };
    expect(Math.round(haversineM(peenya, malleswaram) / 100) / 10).toBe(6.2);
    const m = estimateMatrix([peenya, malleswaram], 18, 13_000);
    expect(m.distances[0][0]).toBe(0);
    expect(m.distances[0][1]).toBe(Math.round(haversineM(peenya, malleswaram) * 1.3));
    expect(m.durations[0][1]).toBe(Math.round(m.distances[0][1] / 5));
    expect(m.distances[1][0]).toBe(m.distances[0][1]);
  });
});

describe('a route timeline', () => {
  it('drives the stops, waits for a window to open, serves each stop and comes back', () => {
    const p = problem([order('a', 2), order('b', 4, { dropWindow: [2 * HOUR, 3 * HOUR] })], [van('v')]);
    const tl = timeline([{ orderId: 'a', kind: 'PICKUP' }, { orderId: 'b', kind: 'PICKUP' }, { orderId: 'a', kind: 'DROP' }, { orderId: 'b', kind: 'DROP' }], van('v'), p);
    // Both loaded at the hub (5 min each), a at 2 km (+20 min), b at 4 km waits for 2 h.
    expect(tl.arrivals).toEqual([0, 300, 600 + 1200, 2 * HOUR]);
    expect(tl.lateS).toBe(0);
    expect(tl.distanceM).toBe(8000);
    expect(tl.durationS).toBe(2 * HOUR + 300 + 2400);
    expect(tl).toMatchObject({ fits: true, peakKg: 200 });
  });

  it('leaves from another point and later when told, as when re-timing a route on the road', () => {
    const p = problem([order('a', 2), order('b', 5)], [van('v')]);
    const tl = timeline([{ orderId: 'b', kind: 'DROP' }], van('v', { start: 2, window: [HOUR, 8 * HOUR] }), p);
    expect(tl.arrivals).toEqual([HOUR + 3 * 600]);
  });

  it('reports lateness and an overload rather than refusing them', () => {
    const p = problem([order('a', 6, { dropWindow: [0, 1800], weightKg: 800 }), order('b', 1, { weightKg: 300 })], [van('v')]);
    const tl = timeline([{ orderId: 'a', kind: 'PICKUP' }, { orderId: 'b', kind: 'PICKUP' }, { orderId: 'a', kind: 'DROP' }, { orderId: 'b', kind: 'DROP' }], van('v'), p);
    expect(tl.lateS).toBe(600 + 3600 - 1800);
    expect(tl).toMatchObject({ fits: false, peakKg: 1100 });
    expect(timeline([], van('v'), p)).toMatchObject({ arrivals: [], distanceM: 0, durationS: 0, lateS: 0 });
  });

  it('counts parcels against a vehicle that limits them', () => {
    const p = problem([order('a', 1, { parcels: 3 }), order('b', 2, { parcels: 3 })], [van('v')]);
    const both = [{ orderId: 'a', kind: 'PICKUP' as const }, { orderId: 'b', kind: 'PICKUP' as const }, { orderId: 'a', kind: 'DROP' as const }, { orderId: 'b', kind: 'DROP' as const }];
    expect(timeline(both, van('v', { maxParcels: 5 }), p).fits).toBe(false);
    expect(timeline(both, van('v', { maxParcels: 6 }), p).fits).toBe(true);
  });
});

describe('the built-in solver', () => {
  it('fills one vehicle in order along the way, loading hub orders at the start', () => {
    const plan = planGreedy(problem([order('far', 5), order('near', 2), order('mid', 3)], [van('v1'), van('v2')]));
    expect(plan.unassigned).toEqual([]);
    expect(plan.routes).toHaveLength(1);
    const seq = plan.routes[0].stops.map((s) => `${s.kind[0]}:${s.orderId}`);
    expect(seq.slice(0, 3).every((s) => s.startsWith('P:'))).toBe(true);
    expect(seq.slice(3)).toEqual(['D:near', 'D:mid', 'D:far']);
    expect(plan.routes[0].distanceM).toBe(10_000);
  });

  it('opens a second vehicle when the first is full, and leaves out what no vehicle carries', () => {
    const plan = planGreedy(problem([order('a', 2, { weightKg: 700 }), order('b', 3, { weightKg: 700 }), order('huge', 4, { weightKg: 5000 })], [van('v1'), van('v2')]));
    expect(plan.routes.map((r) => r.stops.length)).toEqual([2, 2]);
    expect(plan.unassigned).toEqual([{ orderId: 'huge', reason: 'TOO_HEAVY' }]);
    expect(planGreedy(problem([order('box', 1, { parcels: 9 })], [van('v', { maxParcels: 5 })])).unassigned).toEqual([{ orderId: 'box', reason: 'TOO_MANY_PARCELS' }]);
  });

  it('keeps drops in their windows, and leaves out an order whose window cannot be met', () => {
    const plan = planGreedy(problem([
      order('late', 1, { dropWindow: [3 * HOUR, 4 * HOUR] }), order('early', 6, { dropWindow: [0, 2 * HOUR] }), order('never', 9, { dropWindow: [0, 600] }),
    ], [van('v')]));
    expect(plan.unassigned).toEqual([{ orderId: 'never', reason: 'NO_FIT' }]);
    const drops = plan.routes[0].stops.filter((s) => s.kind === 'DROP');
    expect(drops.map((s) => s.orderId)).toEqual(['early', 'late']);
    expect(drops[0].arrival).toBeLessThanOrEqual(2 * HOUR);
    expect(drops[1].arrival).toBeGreaterThanOrEqual(3 * HOUR);
  });

  it('picks up an order away from the hub on the way, and respects the shift end', () => {
    const plan = planGreedy(problem([order('shop', 6, { pickup: 3, pickupFrom: HOUR })], [van('v')]));
    expect(plan.routes[0].stops.map((s) => [s.kind, s.arrival])).toEqual([['PICKUP', HOUR], ['DROP', HOUR + 300 + 1800]]);
    expect(planGreedy(problem([order('far', 9)], [van('v', { window: [0, HOUR] })])).unassigned).toEqual([{ orderId: 'far', reason: 'NO_FIT' }]);
  });

  it('never puts more orders on a vehicle than a route carries, opening the next vehicle instead (bug 246)', () => {
    // Light orders along one road all fit the first van by weight; the order limit spreads them.
    const orders = Array.from({ length: 7 }, (_v, i) => order(`o${i}`, 1 + (i % 4), { weightKg: 1 }));
    const plan = planGreedy(problem(orders, [van('v1', { maxOrders: 3 }), van('v2', { maxOrders: 3 }), van('v3', { maxOrders: 3 })]));
    expect(plan.routes.map((r) => r.stops.length / 2)).toEqual([3, 3, 1]);
    expect(planGreedy(problem(orders, [van('v1', { maxOrders: 3 }), van('v2', { maxOrders: 3 })])).unassigned).toEqual([{ orderId: 'o6', reason: 'NO_FIT' }]);
  });

  it('plans a full plan of orders picked up away from the hub in moments (bug 246)', () => {
    // 200 orders, each picked up and dropped somewhere on a 400-point line, on 3 vehicles of 80 orders each.
    const orders = Array.from({ length: 200 }, (_v, i) => order(`o${String(i).padStart(3, '0')}`, 1 + ((i * 7) % 399), { weightKg: 1, pickup: 1 + ((i * 13) % 399) }));
    const started = Date.now();
    const plan = planGreedy({ ...problem(orders, [van('v1', { maxOrders: 80 }), van('v2', { maxOrders: 80 }), van('v3', { maxOrders: 80 })], 400), matrix: { distances: line(400).distances, durations: line(400).distances.map((r) => r.map(() => 0)) } });
    const took = Date.now() - started;
    expect(took).toBeLessThan(2000);
    expect(plan.routes.flatMap((r) => r.stops).length + plan.unassigned.length * 2).toBe(400);
    for (const r of plan.routes) for (const s of r.stops.filter((x) => x.kind === 'DROP')) {
      expect(r.stops.findIndex((x) => x.orderId === s.orderId && x.kind === 'PICKUP')).toBeLessThan(r.stops.indexOf(s));
    }
  });

  it('gives the same plan for the same problem', () => {
    const p = problem([order('a', 4), order('b', 2), order('c', 7), order('d', 1)], [van('v1', { payloadKg: 250 }), van('v2', { payloadKg: 250 })]);
    expect(planGreedy(p)).toEqual(planGreedy(p));
  });
});

describe('re-planning one route', () => {
  const stop = (orderId: string, kind: 'PICKUP' | 'DROP', over: Partial<ReplanStop> = {}): ReplanStop => ({ orderId, kind, reached: false, locked: false, ...over });
  const p = problem([order('a', 5), order('b', 1), order('c', 3)], [van('v')]);
  const show = (seq: { orderId: string; kind: string }[]) => seq.map((s) => `${s.kind[0]}:${s.orderId}`);

  it('puts the free stops in the cheapest order', () => {
    const seq = replanRoute([stop('a', 'PICKUP'), stop('b', 'PICKUP'), stop('c', 'PICKUP'), stop('a', 'DROP'), stop('b', 'DROP'), stop('c', 'DROP')], van('v'), p);
    expect(show(seq).slice(3)).toEqual(['D:b', 'D:c', 'D:a']);
  });

  it('keeps reached stops first and a locked stop among the fixed ones', () => {
    const seq = replanRoute([
      stop('a', 'PICKUP', { reached: true }), stop('b', 'PICKUP', { reached: true }), stop('c', 'PICKUP', { reached: true }),
      stop('a', 'DROP', { locked: true }), stop('b', 'DROP'), stop('c', 'DROP'),
    ], van('v'), p);
    expect(show(seq).slice(0, 3)).toEqual(['P:a', 'P:b', 'P:c']);
    expect(show(seq).slice(3)).toEqual(['D:b', 'D:c', 'D:a']);
    // A driver who went to a drop out of order: that drop stays among the reached ones.
    const outOfOrder = replanRoute([stop('a', 'PICKUP', { reached: true }), stop('b', 'PICKUP'), stop('a', 'DROP', { reached: true }), stop('b', 'DROP')], van('v'), problem([order('a', 5), order('b', 1)], [van('v')]));
    expect(show(outOfOrder)).toEqual(['P:a', 'D:a', 'P:b', 'D:b']);
  });

  it('puts a free pickup before its locked drop, and never loses a stop', () => {
    const seq = replanRoute([stop('b', 'PICKUP'), stop('b', 'DROP', { locked: true }), stop('a', 'PICKUP'), stop('a', 'DROP')], van('v'), problem([order('a', 5, { pickup: 4 }), order('b', 1)], [van('v')]));
    expect(seq).toHaveLength(4);
    expect(planStopsProblem(seq)).toBeNull();
    const tooHeavy = replanRoute([stop('a', 'PICKUP'), stop('a', 'DROP')], van('v', { payloadKg: 10 }), p);
    expect(show(tooHeavy)).toEqual(['P:a', 'D:a']);
  });
});

describe('checking a plan sent back', () => {
  it('needs each order picked up once and dropped once, after its pickup', () => {
    const P = (orderId: string) => ({ orderId, kind: 'PICKUP' as const });
    const D = (orderId: string) => ({ orderId, kind: 'DROP' as const });
    expect(planStopsProblem([P('a'), P('b'), D('b'), D('a')])).toBeNull();
    expect(planStopsProblem([D('a'), P('a')])).toMatch(/before its pickup/);
    expect(planStopsProblem([P('a'), P('a'), D('a')])).toMatch(/picked up twice/);
    expect(planStopsProblem([P('a'), D('a'), D('a')])).toMatch(/dropped twice/);
    expect(planStopsProblem([P('a')])).toMatch(/pickup and a drop/);
  });
});

describe('VROOM', () => {
  const p = problem([order('a', 2, { weightKg: 300, parcels: 2, dropWindow: [HOUR, 2 * HOUR] }), order('b', 4, { pickup: 3, pickupFrom: 600 })], [van('v1', { maxParcels: 20 }), van('v2')], 5);

  it('sends shipments with capacity in kg and parcels, and our own matrix', () => {
    const input = toVroom(p);
    expect(input.vehicles).toEqual([
      { id: 1, profile: 'car', start_index: 0, end_index: 0, capacity: [1000, 20], time_window: SHIFT },
      { id: 2, profile: 'car', start_index: 0, end_index: 0, capacity: [1000, 1_000_000], time_window: SHIFT },
    ]);
    // The orders a route carries reach VROOM as tasks, two an order (bug 246).
    expect(toVroom({ ...p, vehicles: [van('v1', { maxOrders: 80 })] }).vehicles[0]).toMatchObject({ max_tasks: 160 });
    expect(input.shipments[0]).toEqual({
      amount: [300, 2],
      pickup: { id: 1, location_index: 0, service: 300, time_windows: [[0, 2 * HOUR]] },
      delivery: { id: 2, location_index: 2, service: 300, time_windows: [[HOUR, 2 * HOUR]] },
    });
    expect(input.shipments[1].pickup).toMatchObject({ id: 3, location_index: 3, time_windows: [[600, 8 * HOUR]] });
    expect(input.matrices.car.durations).toBe(p.matrix.durations);
  });

  it('reads its routes and unassigned orders back, timed by our own timeline', () => {
    const output = {
      code: 0,
      routes: [{ vehicle: 2, steps: [{ type: 'start' }, { type: 'pickup', id: 1 }, { type: 'delivery', id: 2 }, { type: 'end' }] }],
      unassigned: [{ id: 3, type: 'pickup' }, { id: 4, type: 'delivery' }],
    };
    const plan = fromVroom(output, p);
    expect(plan.routes).toEqual([{ vehicle: 'v2', stops: [{ orderId: 'a', kind: 'PICKUP', arrival: 0 }, { orderId: 'a', kind: 'DROP', arrival: HOUR }], distanceM: 4000, durationS: HOUR + 300 + 1200 }]);
    expect(plan.unassigned).toEqual([{ orderId: 'b', reason: 'NO_FIT' }]);
  });

  it('refuses an error, an answer that is not a solution, or stops and vehicles we did not send', () => {
    expect(() => fromVroom({ code: 2, error: 'Invalid shipment' }, p)).toThrow(/Invalid shipment/);
    expect(() => fromVroom('nonsense', p)).toThrow(/no solution/);
    expect(() => fromVroom({ code: 0, routes: [{ vehicle: 9, steps: [] }] }, p)).toThrow(/vehicle we did not send/);
    expect(() => fromVroom({ code: 0, routes: [{ vehicle: 1, steps: [{ type: 'pickup', id: 99 }] }] }, p)).toThrow(/stop we did not send/);
    expect(() => fromVroom({ code: 0, routes: [{ vehicle: 1, steps: [{ type: 'delivery', id: 2 }, { type: 'pickup', id: 1 }] }] }, p)).toThrow(/not valid/);
  });
});
