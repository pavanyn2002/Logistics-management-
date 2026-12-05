import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfig, CONFIG } from '../config';
import { PlanProblem, PlanResult, fromVroom, planGreedy, splitUnplannable, toVroom, vroomCannot } from '../domain/route-plan';

/** A planner may think this long; the planner's page waits for it. */
const VROOM_TIMEOUT_MS = 30_000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;

export type SolverCode = 'VROOM' | 'BUILTIN';
export interface PlannerAnswer extends PlanResult {
  solver: SolverCode;
  /** Why the built-in planner answered when VROOM is set up; null otherwise. */
  note: string | null;
}

/** A route solver behind one interface (PRD RTS-4): the self-hosted one first; a commercial one may be added. */
export interface RouteSolver {
  readonly code: SolverCode;
  solve(problem: PlanProblem): Promise<PlanResult>;
}

/** The built-in planner: no service to run, used when VROOM is not set up or does not answer. */
export class BuiltinSolver implements RouteSolver {
  readonly code = 'BUILTIN' as const;
  async solve(problem: PlanProblem): Promise<PlanResult> {
    return planGreedy(problem);
  }
}

/** VROOM through vroom-express (BSD licence), given our own travel matrix, so it needs no road engine of its own. */
export class VroomSolver implements RouteSolver {
  readonly code = 'VROOM' as const;
  constructor(
    private readonly url: string,
    private readonly http: FetchLike = (u, init) => fetch(u, init),
  ) {}

  async solve(problem: PlanProblem): Promise<PlanResult> {
    const res = await this.http(`${this.url}/`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(toVroom(problem)), signal: AbortSignal.timeout(VROOM_TIMEOUT_MS),
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok && !(body && typeof body === 'object' && 'code' in body)) throw new Error(`VROOM answered ${res.status}`);
    return fromVroom(body, problem);
  }
}

@Injectable()
export class RoutePlannerService {
  private readonly logger = new Logger('RoutePlanner');
  private readonly builtin = new BuiltinSolver();
  /** Replaced in tests. */
  vroom: RouteSolver | null;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.vroom = config.routePlannerUrl ? new VroomSolver(config.routePlannerUrl) : null;
  }

  /** Plans with VROOM when it is set up, else (or when it fails) with the built-in planner, saying why. */
  async plan(input: PlanProblem): Promise<PlannerAnswer> {
    if (input.vehicles.length === 0) return { routes: [], unassigned: input.orders.map((o) => ({ orderId: o.id, reason: 'NO_FIT' as const })), solver: 'BUILTIN', note: null };
    // What no vehicle could carry is left out first, with its reason, whichever solver plans the rest.
    const { problem, unassigned } = splitUnplannable(input);
    const merge = (r: PlanResult) => ({ routes: r.routes, unassigned: [...unassigned, ...r.unassigned] });
    if (problem.orders.length === 0) return { routes: [], unassigned, solver: 'BUILTIN', note: null };
    if (this.vroom) {
      const cannot = vroomCannot(problem);
      if (cannot) return { ...merge(await this.builtin.solve(problem)), solver: 'BUILTIN', note: `Planned with the built-in planner: ${cannot}.` };
      try {
        return { ...merge(await this.vroom.solve(problem)), solver: this.vroom.code, note: null };
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        this.logger.warn(`VROOM failed, planning with the built-in planner: ${why}`);
        return { ...merge(await this.builtin.solve(problem)), solver: 'BUILTIN', note: `The route planner did not answer (${why}); planned with the built-in planner instead.` };
      }
    }
    return { ...merge(await this.builtin.solve(problem)), solver: 'BUILTIN', note: null };
  }
}
