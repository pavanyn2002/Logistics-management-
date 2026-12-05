import { ApiClient, ApiError } from '../lib/api';
import { ActionQueue, QueuedAction } from '../lib/actionQueue';
import { MemoryStorage } from '../lib/storage';
import { flushQueue, queuedStatus, sendQueued } from './queue';

const mockQueue = new ActionQueue(new MemoryStorage());
jest.mock('../services', () => ({ actionQueue: () => mockQueue }));

const step = (id: string, to: string): QueuedAction => ({ id, kind: 'transition', tripId: 't1', body: { to }, createdAt: '2026-12-04T10:00:00.000Z' });
const t = (k: string, p?: Record<string, string | number>) => `${k} ${JSON.stringify(p ?? {})}`;

function fakeApi(status: string, refuse: (body: { to: string }) => ApiError | null) {
  const posts: unknown[] = [];
  const api = {
    get: jest.fn(async () => ({ status })),
    post: jest.fn(async (_path: string, body: { to: string }) => { const e = refuse(body); if (e) throw e; posts.push(body); return {}; }),
  } as unknown as ApiClient;
  return { api, posts };
}

beforeEach(() => mockQueue.clear());

describe('sending what waited for signal', () => {
  it('counts a step as sent when an earlier try arrived but its answer was lost', async () => {
    const { api } = fakeApi('IN_TRANSIT', () => new ApiError(409, 'BAD_TRANSITION', 'Cannot move'));
    await expect(sendQueued(api, step('a', 'LOADED'))).resolves.toBeUndefined();
    await expect(sendQueued(api, step('b', 'IN_TRANSIT'))).resolves.toBeUndefined();
  });

  it('still reports a refused step when the trip never got there', async () => {
    const { api } = fakeApi('CANCELLED', () => new ApiError(409, 'BAD_TRANSITION', 'Trip cancelled'));
    mockQueue.add(step('a', 'LOADED'));
    mockQueue.add(step('b', 'IN_TRANSIT'));
    const out = await flushQueue(api, t);
    expect(out).toContain('Trip cancelled');
    expect(mockQueue.size).toBe(0);
  });

  it('keeps steps whose check could not reach the server', async () => {
    const api = {
      get: jest.fn(async () => { throw new ApiError(0, 'NETWORK', 'offline'); }),
      post: jest.fn(async () => { throw new ApiError(409, 'BAD_TRANSITION', 'Cannot move'); }),
    } as unknown as ApiClient;
    mockQueue.add(step('a', 'LOADED'));
    expect(await flushQueue(api, t)).toBeNull();
    expect(mockQueue.size).toBe(1);
  });

  it('gives the status the trip will have once its steps arrive', () => {
    expect(queuedStatus('t1')).toBeNull();
    mockQueue.add(step('a', 'LOADED'));
    mockQueue.add({ id: 'm', kind: 'message', tripId: 't1', body: { preset: 'ON_THE_WAY' }, createdAt: '2026-12-04T10:00:00.000Z' });
    mockQueue.add(step('b', 'IN_TRANSIT'));
    expect(queuedStatus('t1')).toBe('IN_TRANSIT');
    expect(queuedStatus('t2')).toBeNull();
  });
  it('sends a queued scan to the scans endpoint', async () => {
    const posts: Array<[string, unknown]> = [];
    const api = { get: jest.fn(), post: jest.fn(async (path: string, body: unknown) => { posts.push([path, body]); return {}; }) } as unknown as ApiClient;
    mockQueue.add({ id: 't1:scan:LOAD:ORD-1-1', kind: 'scan', tripId: 't1', body: { code: 'ORD-1-1', stage: 'LOAD' }, createdAt: '2026-12-04T10:00:00.000Z' });
    expect(await flushQueue(api, t)).toBeNull();
    expect(posts).toEqual([['/trips/t1/scans', { code: 'ORD-1-1', stage: 'LOAD' }]]);
    expect(mockQueue.size).toBe(0);
  });

  it('reports a wrong scan by its code and reason, and still sends the steps after it', async () => {
    const posts: string[] = [];
    const api = {
      get: jest.fn(),
      post: jest.fn(async (path: string) => {
        if (path.endsWith('/scans')) throw new ApiError(422, 'WRONG_PARCEL', 'This parcel is for ORD-9');
        posts.push(path);
        return {};
      }),
    } as unknown as ApiClient;
    mockQueue.add({ id: 'sc', kind: 'scan', tripId: 't1', body: { code: 'ORD-9-1', stage: 'LOAD' }, createdAt: '2026-12-04T10:00:00.000Z' });
    mockQueue.add(step('a', 'LOADED'));
    const out = await flushQueue(api, t);
    expect(out).toBe('error.rejected {"step":"ORD-9-1","reason":"This parcel is for ORD-9"}');
    expect(posts).toEqual(['/trips/t1/transition']);
  });
});
