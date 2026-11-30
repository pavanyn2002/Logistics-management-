import { describe, expect, it, vi } from 'vitest';
import type { StorageLike } from './api';
import { LocationBuffer, type LocPoint } from './locationBuffer';

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

const T0 = Date.parse('2026-11-30T10:00:00.000Z');
const point = (i: number, over: Partial<LocPoint> = {}): LocPoint => ({ recordedAt: new Date(T0 + i * 10_000).toISOString(), lat: 18.5 + i * 0.0001, lng: 73.8, ...over });

describe('LocationBuffer', () => {
  it('caps the buffer and drops the oldest points first', () => {
    const buf = new LocationBuffer({ key: 'k', cap: 500 });
    for (let i = 0; i < 620; i++) buf.add(point(i));
    expect(buf.size).toBe(500);
    const held = buf.snapshot();
    expect(held[0]).toEqual(point(120));
    expect(held.at(-1)).toEqual(point(619));
  });

  it('de-duplicates by timestamp', () => {
    const buf = new LocationBuffer({ key: 'k' });
    expect(buf.add(point(1))).toBe(true);
    expect(buf.add(point(1))).toBe(false);
    expect(buf.add(point(1, { lat: 19 }))).toBe(false);
    expect(buf.add(point(2))).toBe(true);
    expect(buf.size).toBe(2);
    expect(buf.snapshot()[0]?.lat).toBe(point(1).lat);
  });

  it('ignores invalid points', () => {
    const buf = new LocationBuffer({ key: 'k' });
    expect(buf.add(point(1, { lat: 91 }))).toBe(false);
    expect(buf.add(point(1, { lng: Number.NaN }))).toBe(false);
    expect(buf.add({ recordedAt: 'not a date', lat: 1, lng: 1 })).toBe(false);
    expect(buf.size).toBe(0);
  });

  it('keeps every point when a flush fails, then sends them on the next attempt', async () => {
    const storage = memoryStorage();
    const buf = new LocationBuffer({ key: 'k', storage });
    for (let i = 0; i < 5; i++) buf.add(point(i));

    const failing = vi.fn(async () => { throw new Error('offline'); });
    const failed = await buf.flush(failing);
    expect(failed.ok).toBe(false);
    expect(failed.sent).toBe(0);
    expect((failed.error as Error).message).toBe('offline');
    expect(buf.size).toBe(5);
    expect(JSON.parse(storage.data.get('k') ?? '[]')).toHaveLength(5);

    buf.add(point(5));
    const sent: LocPoint[][] = [];
    const ok = await buf.flush(async (pts) => void sent.push(pts));
    expect(ok).toEqual({ ok: true, sent: 6 });
    expect(sent[0]?.map((p) => p.recordedAt)).toEqual([0, 1, 2, 3, 4, 5].map((i) => point(i).recordedAt));
    expect(buf.size).toBe(0);
    expect(storage.data.has('k')).toBe(false);
  });

  it('does not lose points recorded while an upload is in flight', async () => {
    const buf = new LocationBuffer({ key: 'k' });
    buf.add(point(1));
    buf.add(point(2));
    let finish!: () => void;
    const flushing = buf.flush(() => new Promise<void>((r) => (finish = r)));
    buf.add(point(3));
    // A second flush while one is running must not double-send.
    const second = vi.fn(async () => undefined);
    expect(await buf.flush(second)).toEqual({ ok: true, sent: 0 });
    expect(second).not.toHaveBeenCalled();
    finish();
    expect(await flushing).toEqual({ ok: true, sent: 2 });
    expect(buf.snapshot()).toEqual([point(3)]);
  });

  it('sends in batches no larger than the API accepts', async () => {
    const buf = new LocationBuffer({ key: 'k', cap: 1200, batchSize: 500 });
    for (let i = 0; i < 1200; i++) buf.add(point(i));
    const sizes: number[] = [];
    while (buf.size > 0) await buf.flush(async (pts) => void sizes.push(pts.length));
    expect(sizes).toEqual([500, 500, 200]);
  });

  it('survives a reload through storage, and tolerates corrupt storage', () => {
    const storage = memoryStorage();
    const first = new LocationBuffer({ key: 'trip-1', storage });
    first.add(point(1, { speedKmph: 42 }));
    first.add(point(2));
    const reloaded = new LocationBuffer({ key: 'trip-1', storage });
    expect(reloaded.snapshot()).toEqual([point(1, { speedKmph: 42 }), point(2)]);
    // A different trip never sees these points.
    expect(new LocationBuffer({ key: 'trip-2', storage }).size).toBe(0);

    storage.setItem('bad', '{not json');
    expect(new LocationBuffer({ key: 'bad', storage }).size).toBe(0);
    storage.setItem('mixed', JSON.stringify([point(1), { lat: 'x' }, point(1), null, point(2)]));
    expect(new LocationBuffer({ key: 'mixed', storage }).size).toBe(2);
  });

  it('keeps working when storage is full or blocked', async () => {
    const broken: StorageLike = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('denied'); },
    };
    const buf = new LocationBuffer({ key: 'k', storage: broken });
    expect(buf.add(point(1))).toBe(true);
    expect(await buf.flush(async () => undefined)).toEqual({ ok: true, sent: 1 });
    buf.add(point(2));
    buf.clear();
    expect(buf.size).toBe(0);
  });
});
