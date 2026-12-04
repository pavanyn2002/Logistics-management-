import type { StorageLike } from './storage';

/**
 * Trip steps and messages the driver makes with no signal (task L12). They are kept on the phone, in order, and sent
 * when the connection is back. A step the server refuses (the trip was cancelled, an arrival position is now too
 * old) is taken off with the reason, and the later steps of that trip with it, since they depended on it.
 */
export type QueuedAction =
  | { id: string; kind: 'transition'; tripId: string; body: { to: string; lat?: number; lng?: number; positionAt?: string; code?: string; note?: string }; createdAt: string }
  | { id: string; kind: 'message'; tripId: string; body: { preset: string }; createdAt: string };

export interface SendError {
  /** HTTP status; 0 when the server could not be reached. */
  status: number;
  code: string;
  message: string;
}

export interface Rejected {
  action: QueuedAction;
  error: SendError;
  /** Later steps of the same trip dropped with it. */
  dropped: QueuedAction[];
}

export interface FlushOutcome {
  sent: number;
  rejected: Rejected[];
  /** True when sending stopped on a network or server problem; the rest waits for the next try. */
  stalled: boolean;
}

/** Statuses worth trying again later: no connection, rate limited, a server fault, or the session being renewed. */
export function isRetryable(status: number): boolean {
  return status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;
}

export const MAX_ACTIONS = 200;

function isAction(v: unknown): v is QueuedAction {
  if (typeof v !== 'object' || v === null) return false;
  const a = v as Record<string, unknown>;
  return typeof a.id === 'string' && typeof a.tripId === 'string' && typeof a.createdAt === 'string' && (a.kind === 'transition' || a.kind === 'message') && typeof a.body === 'object' && a.body !== null;
}

export class ActionQueue {
  private actions: QueuedAction[] = [];
  private flushing = false;

  constructor(
    private readonly storage: StorageLike,
    private readonly key = 'lms.driver.queue',
  ) {
    this.load();
  }

  get size(): number {
    return this.actions.length;
  }

  pending(tripId?: string): QueuedAction[] {
    return this.actions.filter((a) => !tripId || a.tripId === tripId);
  }

  /**
   * Adds an action; false when it cannot be kept. A full queue makes room by dropping its oldest message; trip steps
   * are never dropped, since the later ones depend on them, so with only steps waiting the new one is refused.
   */
  add(action: QueuedAction): boolean {
    if (!isAction(action)) return false;
    if (this.actions.some((a) => a.id === action.id)) return true;
    let kept = this.actions;
    if (kept.length >= MAX_ACTIONS) {
      const i = kept.findIndex((a) => a.kind === 'message');
      if (i < 0) return false;
      kept = [...kept.slice(0, i), ...kept.slice(i + 1)];
    }
    this.actions = [...kept, action];
    this.save();
    return true;
  }

  /** Sends in order until one fails to arrive. `send` throws a SendError-shaped value on failure. */
  async flush(send: (a: QueuedAction) => Promise<void>): Promise<FlushOutcome> {
    if (this.flushing) return { sent: 0, rejected: [], stalled: false };
    this.flushing = true;
    const outcome: FlushOutcome = { sent: 0, rejected: [], stalled: false };
    try {
      while (this.actions.length) {
        const action = this.actions[0];
        try {
          await send(action);
          this.actions = this.actions.slice(1);
          outcome.sent += 1;
        } catch (raw) {
          const error = toSendError(raw);
          if (isRetryable(error.status)) {
            outcome.stalled = true;
            break;
          }
          const dropped = this.actions.slice(1).filter((a) => a.tripId === action.tripId);
          this.actions = this.actions.slice(1).filter((a) => a.tripId !== action.tripId);
          outcome.rejected.push({ action, error, dropped });
        }
        this.save();
      }
    } finally {
      this.flushing = false;
      this.save();
    }
    return outcome;
  }

  clear(): void {
    this.actions = [];
    this.save();
  }

  private load(): void {
    try {
      const raw = this.storage.getItem(this.key);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      this.actions = Array.isArray(parsed) ? parsed.filter(isAction).slice(-MAX_ACTIONS) : [];
    } catch {
      this.actions = [];
    }
  }

  private save(): void {
    try {
      if (this.actions.length) this.storage.setItem(this.key, JSON.stringify(this.actions));
      else this.storage.removeItem(this.key);
    } catch {
      /* the in-memory queue still works for this run */
    }
  }
}

export function toSendError(raw: unknown): SendError {
  if (typeof raw === 'object' && raw !== null) {
    const r = raw as Record<string, unknown>;
    if (typeof r.status === 'number') {
      return { status: r.status, code: typeof r.code === 'string' ? r.code : `HTTP_${r.status}`, message: typeof r.message === 'string' ? r.message : 'Request failed' };
    }
  }
  return { status: 0, code: 'NETWORK', message: raw instanceof Error ? raw.message : 'Cannot reach the server' };
}
