import type { StorageLike } from './api';

export interface LocPoint {
  /** ISO timestamp; the API treats (trip, recordedAt) as unique, so it is also our de-duplication key. */
  recordedAt: string;
  lat: number;
  lng: number;
  speedKmph?: number;
}

export interface FlushResult {
  ok: boolean;
  sent: number;
  error?: unknown;
}

export interface LocationBufferOptions {
  key: string;
  storage?: StorageLike | null;
  /** Oldest points are dropped beyond this, so a phone that is offline for a day cannot fill its storage. */
  cap?: number;
  /** The API accepts at most 500 points per request. */
  batchSize?: number;
}

function isPoint(v: unknown): v is LocPoint {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.recordedAt === 'string' && !Number.isNaN(Date.parse(p.recordedAt)) &&
    typeof p.lat === 'number' && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 &&
    typeof p.lng === 'number' && Number.isFinite(p.lng) && Math.abs(p.lng) <= 180
  );
}

/**
 * Holds GPS points until the server has them. Points survive a failed upload, a page reload and going offline;
 * re-sending is harmless because the API ignores duplicates.
 */
export class LocationBuffer {
  private points: LocPoint[] = [];
  private flushing = false;
  private readonly cap: number;
  private readonly batchSize: number;

  constructor(private readonly opts: LocationBufferOptions) {
    this.cap = opts.cap ?? 500;
    this.batchSize = Math.min(opts.batchSize ?? 500, 500);
    this.load();
  }

  get size(): number {
    return this.points.length;
  }

  get busy(): boolean {
    return this.flushing;
  }

  snapshot(): LocPoint[] {
    return [...this.points];
  }

  /** Returns false when the point was ignored (invalid, or one with the same timestamp is already held). */
  add(point: LocPoint): boolean {
    if (!isPoint(point)) return false;
    if (this.points.some((p) => p.recordedAt === point.recordedAt)) return false;
    this.points.push(point);
    if (this.points.length > this.cap) this.points.splice(0, this.points.length - this.cap);
    this.save();
    return true;
  }

  /**
   * Sends the oldest batch. Points are removed only after `send` resolves; if it rejects everything is kept for the next attempt.
   * Points recorded while the upload is in flight are never lost.
   */
  async flush(send: (points: LocPoint[]) => Promise<unknown>): Promise<FlushResult> {
    if (this.flushing || this.points.length === 0) return { ok: true, sent: 0 };
    this.flushing = true;
    const batch = this.points.slice(0, this.batchSize);
    try {
      await send(batch);
      const sent = new Set(batch.map((p) => p.recordedAt));
      this.points = this.points.filter((p) => !sent.has(p.recordedAt));
      this.save();
      return { ok: true, sent: batch.length };
    } catch (error) {
      return { ok: false, sent: 0, error };
    } finally {
      this.flushing = false;
    }
  }

  clear(): void {
    this.points = [];
    try {
      this.opts.storage?.removeItem(this.opts.key);
    } catch {
      /* nothing to do */
    }
  }

  private load(): void {
    try {
      const raw = this.opts.storage?.getItem(this.opts.key);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const seen = new Set<string>();
      for (const p of parsed) {
        if (!isPoint(p) || seen.has(p.recordedAt)) continue;
        seen.add(p.recordedAt);
        this.points.push({ recordedAt: p.recordedAt, lat: p.lat, lng: p.lng, ...(typeof p.speedKmph === 'number' ? { speedKmph: p.speedKmph } : {}) });
      }
      if (this.points.length > this.cap) this.points.splice(0, this.points.length - this.cap);
    } catch {
      this.points = [];
    }
  }

  private save(): void {
    try {
      if (this.points.length === 0) this.opts.storage?.removeItem(this.opts.key);
      else this.opts.storage?.setItem(this.opts.key, JSON.stringify(this.points));
    } catch {
      /* storage full or blocked: the in-memory buffer still works for this session */
    }
  }
}
