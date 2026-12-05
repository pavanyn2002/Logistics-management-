import { ActionQueue, MAX_ACTIONS, QueuedAction, isRetryable, toSendError } from './actionQueue';
import { MemoryStorage } from './storage';

const step = (id: string, tripId: string, to: string): QueuedAction => ({ id, kind: 'transition', tripId, body: { to }, createdAt: '2026-12-04T10:00:00.000Z' });
const scan = (id: string, tripId: string, code: string, stage: 'LOAD' | 'DROP' = 'LOAD'): QueuedAction => ({ id, kind: 'scan', tripId, body: { code, stage }, createdAt: '2026-12-04T10:00:00.000Z' });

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

  it('ignores a damaged store and holds at most MAX_ACTIONS steps', () => {
    const storage = new MemoryStorage();
    storage.setItem('lms.driver.queue', '{not json');
    expect(new ActionQueue(storage).size).toBe(0);
    storage.setItem('lms.driver.queue', JSON.stringify([{ id: 1 }, step('ok', 'A', 'LOADED')]));
    expect(new ActionQueue(storage).size).toBe(1);
    const q = new ActionQueue(new MemoryStorage());
    for (let i = 0; i < MAX_ACTIONS; i++) expect(q.add(step(String(i), 'A', 'LOADED'))).toBe(true);
    expect(q.size).toBe(MAX_ACTIONS);
  });

  it('makes room in a full queue by dropping the oldest message, never a step', () => {
    const q = new ActionQueue(new MemoryStorage());
    const msg = (id: string): QueuedAction => ({ id, kind: 'message', tripId: 'A', body: { preset: 'ON_THE_WAY' }, createdAt: '2026-12-04T10:00:00.000Z' });
    q.add(step('s0', 'A', 'LOADED'));
    q.add(msg('m1'));
    q.add(msg('m2'));
    for (let i = 3; i < MAX_ACTIONS; i++) q.add(step(`s${i}`, 'B', 'LOADED'));
    expect(q.add(step('new', 'C', 'LOADED'))).toBe(true);
    expect(q.pending().map((a) => a.id).slice(0, 3)).toEqual(['s0', 'm2', 's3']);
    expect(q.add(step('new2', 'C', 'IN_TRANSIT'))).toBe(true);
    expect(q.add(step('new3', 'C', 'AT_DROP'))).toBe(false);
    expect(q.size).toBe(MAX_ACTIONS);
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
  it('keeps a whole pickup of parcels scanned offline, each parcel once, and the step after it', () => {
    const q = new ActionQueue(new MemoryStorage());
    for (let i = 1; i <= 500; i++) expect(q.add(scan(`s${i}`, 'A', `ORD-1-${i}`))).toBe(true);
    expect(q.add(scan('again', 'A', 'ORD-1-7'))).toBe(true);
    expect(q.add(step('load', 'A', 'LOADED'))).toBe(true);
    expect(q.size).toBe(501);
  });

  it('keeps parcel scans across restarts and sends them in order with the steps', async () => {
    const storage = new MemoryStorage();
    const q = new ActionQueue(storage);
    q.add(scan('s1', 'A', 'ORD-1-1'));
    q.add(scan('s2', 'A', 'ORD-1-2'));
    q.add(step('1', 'A', 'LOADED'));
    const again = new ActionQueue(storage);
    expect(again.pending().map((a) => a.kind)).toEqual(['scan', 'scan', 'transition']);
    const sent: string[] = [];
    expect(await again.flush(async (a) => { sent.push(a.id); })).toEqual({ sent: 3, rejected: [], stalled: false });
    expect(sent).toEqual(['s1', 's2', '1']);
  });

  it('takes off a wrong scan with its reason and keeps the trip\'s later steps', async () => {
    const q = new ActionQueue(new MemoryStorage());
    q.add(scan('s1', 'A', 'ORD-9-1'));
    q.add(scan('s2', 'A', 'ORD-1-1'));
    q.add(step('1', 'A', 'LOADED'));
    const sent: string[] = [];
    const out = await q.flush(async (a) => {
      if (a.id === 's1') throw { status: 422, code: 'WRONG_PARCEL', message: 'Parcel ORD-9-1 belongs to order ORD-9 on this route' };
      sent.push(a.id);
    });
    expect(sent).toEqual(['s2', '1']);
    expect(out.rejected).toEqual([{ action: expect.objectContaining({ id: 's1' }), error: { status: 422, code: 'WRONG_PARCEL', message: 'Parcel ORD-9-1 belongs to order ORD-9 on this route' }, dropped: [] }]);
    expect(q.size).toBe(0);
  });

  it('drops a trip\'s later scans with a refused step, since they depended on it', async () => {
    const q = new ActionQueue(new MemoryStorage());
    q.add(step('1', 'A', 'UNLOADED'));
    q.add(scan('s1', 'A', 'ORD-1-1', 'DROP'));
    q.add(scan('s2', 'B', 'ORD-2-1', 'DROP'));
    const out = await q.flush(async (a) => {
      if (a.id === '1') throw { status: 409, code: 'TRIP_CLOSED', message: 'Trip is CANCELLED' };
    });
    expect(out.rejected[0]).toMatchObject({ action: { id: '1' }, dropped: [{ id: 's1' }] });
    expect(out.sent).toBe(1);
  });
});
