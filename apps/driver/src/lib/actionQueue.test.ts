import { ActionQueue, QueuedAction, isRetryable, toSendError } from './actionQueue';
import { MemoryStorage } from './storage';

const step = (id: string, tripId: string, to: string): QueuedAction => ({ id, kind: 'transition', tripId, body: { to }, createdAt: '2026-12-04T10:00:00.000Z' });

describe('offline action queue', () => {
  it('keeps steps across restarts and sends them in order', async () => {
    const storage = new MemoryStorage();
    const q = new ActionQueue(storage);
    q.add(step('1', 'A', 'LOADED'));
    q.add(step('2', 'A', 'IN_TRANSIT'));
    q.add(step('1', 'A', 'LOADED')); // the same tap twice
    const again = new ActionQueue(storage);
    expect(again.size).toBe(2);
    const sent: string[] = [];
    const out = await again.flush(async (a) => {
      sent.push(a.id);
    });
    expect(sent).toEqual(['1', '2']);
    expect(out).toEqual({ sent: 2, rejected: [], stalled: false });
    expect(storage.getItem('lms.driver.queue')).toBeNull();
  });

  it('stops on no signal and keeps the rest for the next try', async () => {
    const q = new ActionQueue(new MemoryStorage());
    q.add(step('1', 'A', 'LOADED'));
    q.add(step('2', 'A', 'IN_TRANSIT'));
    let calls = 0;
    const out = await q.flush(async () => {
      calls += 1;
      if (calls === 2) throw { status: 0, code: 'NETWORK', message: 'offline' };
    });
    expect(out).toMatchObject({ sent: 1, stalled: true });
    expect(q.pending().map((a) => a.id)).toEqual(['2']);
  });

  it('takes off a refused step with the later steps of that trip, and carries on with other trips', async () => {
    const q = new ActionQueue(new MemoryStorage());
    q.add(step('1', 'A', 'LOADED'));
    q.add(step('2', 'B', 'LOADED'));
    q.add(step('3', 'A', 'IN_TRANSIT'));
    const sent: string[] = [];
    const out = await q.flush(async (a) => {
      if (a.id === '1') throw { status: 409, code: 'TRIP_CLOSED', message: 'Trip is CANCELLED' };
      sent.push(a.id);
    });
    expect(sent).toEqual(['2']);
    expect(out.rejected).toHaveLength(1);
    expect(out.rejected[0]).toMatchObject({ action: { id: '1' }, error: { code: 'TRIP_CLOSED' }, dropped: [{ id: '3' }] });
    expect(q.size).toBe(0);
  });

  it('retries only what may work later', () => {
    expect([0, 401, 408, 429, 500, 503].every(isRetryable)).toBe(true);
    expect([400, 403, 404, 409, 422].some(isRetryable)).toBe(false);
    expect(toSendError(new Error('boom'))).toEqual({ status: 0, code: 'NETWORK', message: 'boom' });
    expect(toSendError({ status: 422 })).toEqual({ status: 422, code: 'HTTP_422', message: 'Request failed' });
  });

  it('ignores a damaged store and holds at most 200 steps', () => {
    const storage = new MemoryStorage();
    storage.setItem('lms.driver.queue', '{not json');
    expect(new ActionQueue(storage).size).toBe(0);
    storage.setItem('lms.driver.queue', JSON.stringify([{ id: 1 }, step('ok', 'A', 'LOADED')]));
    expect(new ActionQueue(storage).size).toBe(1);
    const q = new ActionQueue(new MemoryStorage());
    for (let i = 0; i < 200; i++) expect(q.add(step(String(i), 'A', 'LOADED'))).toBe(true);
    expect(q.size).toBe(200);
  });

  it('makes room in a full queue by dropping the oldest message, never a step', () => {
    const q = new ActionQueue(new MemoryStorage());
    const msg = (id: string): QueuedAction => ({ id, kind: 'message', tripId: 'A', body: { preset: 'ON_THE_WAY' }, createdAt: '2026-12-04T10:00:00.000Z' });
    q.add(step('s0', 'A', 'LOADED'));
    q.add(msg('m1'));
    q.add(msg('m2'));
    for (let i = 3; i < 200; i++) q.add(step(`s${i}`, 'B', 'LOADED'));
    expect(q.add(step('new', 'C', 'LOADED'))).toBe(true);
    expect(q.pending().map((a) => a.id).slice(0, 3)).toEqual(['s0', 'm2', 's3']);
    expect(q.add(step('new2', 'C', 'IN_TRANSIT'))).toBe(true);
    expect(q.add(step('new3', 'C', 'AT_DROP'))).toBe(false);
    expect(q.size).toBe(200);
    expect(q.pending()[0].id).toBe('s0');
    expect(q.add(step('new2', 'C', 'IN_TRANSIT'))).toBe(true);
  });

  it('does not send twice when a second flush starts during the first', async () => {
    const q = new ActionQueue(new MemoryStorage());
    q.add(step('1', 'A', 'LOADED'));
    let release: () => void = () => undefined;
    const sent: string[] = [];
    const first = q.flush((a) => new Promise<void>((r) => { sent.push(a.id); release = r; }));
    expect(await q.flush(async (a) => { sent.push(a.id); })).toEqual({ sent: 0, rejected: [], stalled: false });
    release();
    await first;
    expect(sent).toEqual(['1']);
  });
});
