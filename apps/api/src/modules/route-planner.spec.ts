import { PlanProblem } from '../domain/route-plan';
import { FetchLike, RoutePlannerService, VroomSolver } from './route-planner';

const problem: PlanProblem = {
  orders: [{ id: 'a', weightKg: 100, parcels: 1, pickup: 0, drop: 1, pickupFrom: 0, dropWindow: [0, 28_800] }],
  vehicles: [{ key: 'v1', payloadKg: 500, maxParcels: null, window: [0, 28_800] }],
  matrix: { durations: [[0, 600], [600, 0]], distances: [[0, 1000], [1000, 0]] },
  serviceS: 300,
};
const solved = { code: 0, routes: [{ vehicle: 1, steps: [{ type: 'start' }, { type: 'pickup', id: 1 }, { type: 'delivery', id: 2 }, { type: 'end' }] }], unassigned: [] };
const reply = (status: number, body: unknown): FetchLike => async () => ({ ok: status < 400, status, json: async () => body });
const service = (http: FetchLike | null) => {
  const s = new RoutePlannerService({ routePlannerUrl: null } as never);
  s.vroom = http ? new VroomSolver('http://vroom:3000', http) : null;
  return s;
};

describe('RoutePlannerService', () => {
  it('asks VROOM with the problem in its own terms when it is set up', async () => {
    let sent: { url: string; body: { vehicles: unknown[]; shipments: unknown[] } } | null = null;
    const s = service(async (url, init) => {
      sent = { url, body: JSON.parse(String(init.body)) };
      return { ok: true, status: 200, json: async () => solved };
    });
    const answer = await s.plan(problem);
    expect(sent!.url).toBe('http://vroom:3000/');
    expect(sent!.body.vehicles).toHaveLength(1);
    expect(sent!.body.shipments).toHaveLength(1);
    expect(answer).toMatchObject({ solver: 'VROOM', note: null, unassigned: [] });
    expect(answer.routes[0].stops.map((x) => x.kind)).toEqual(['PICKUP', 'DROP']);
  });

  it('plans with the built-in planner, saying why, when VROOM fails, errs or cannot be reached', async () => {
    for (const http of [reply(500, 'oops'), reply(400, { code: 2, error: 'Invalid input' }), (async () => { throw new Error('connect ECONNREFUSED'); }) as FetchLike]) {
      const answer = await service(http).plan(problem);
      expect(answer.solver).toBe('BUILTIN');
      expect(answer.note).toMatch(/did not answer/);
      expect(answer.routes).toHaveLength(1);
    }
  });

  it('leaves out what no vehicle carries before asking VROOM, with the reason', async () => {
    let asked = 0;
    const heavy = { ...problem, orders: [...problem.orders, { ...problem.orders[0], id: 'huge', weightKg: 5000 }] };
    const answer = await service(async () => { asked++; return { ok: true, status: 200, json: async () => solved }; }).plan(heavy);
    expect(asked).toBe(1);
    expect(answer.unassigned).toEqual([{ orderId: 'huge', reason: 'TOO_HEAVY' }]);
    expect((await service(async () => { asked++; return { ok: true, status: 200, json: async () => solved }; }).plan({ ...heavy, orders: [heavy.orders[1]] })).unassigned).toEqual([{ orderId: 'huge', reason: 'TOO_HEAVY' }]);
    expect(asked).toBe(1);
  });

  it('uses the built-in planner without a note when VROOM is not set up, and plans nothing from nothing', async () => {
    expect(await service(null).plan(problem)).toMatchObject({ solver: 'BUILTIN', note: null });
    expect(await service(reply(200, solved)).plan({ ...problem, vehicles: [] })).toMatchObject({ routes: [], unassigned: [{ orderId: 'a', reason: 'NO_FIT' }] });
  });
});

describe('RoutePlannerService with entry rules', () => {
  it('plans with the built-in planner, saying why, when the rules keep vehicles out at different times', async () => {
    let asked = 0;
    const s = service(async () => { asked++; return { ok: true, status: 200, json: async () => solved }; });
    const bound: PlanProblem = {
      ...problem,
      vehicles: [{ ...problem.vehicles[0], key: 'heavy', entry: 'hgv' }, { ...problem.vehicles[0], key: 'light' }],
      blocked: { hgv: { 1: [[3600, 7200]] } },
    };
    const answer = await s.plan(bound);
    expect(asked).toBe(0);
    expect(answer).toMatchObject({ solver: 'BUILTIN', note: expect.stringMatching(/entry rules/) });
    expect(answer.routes).toHaveLength(1);
    // One class only: VROOM still plans it, with the bans as time windows.
    await s.plan({ ...bound, vehicles: [bound.vehicles[0]] });
    expect(asked).toBe(1);
  });
});
