import { describe, expect, it, vi } from 'vitest';
import { ApiError, REFRESH_TOKEN_KEY, buildQuery, createApiClient, isStaleRefusal, type StorageLike } from './api';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const user = { id: 'u1', name: 'Admin', email: 'a@b.c', phone: null, role: 'ADMIN', partyId: null };
const session = (n: number) => ({ accessToken: `access-${n}`, refreshToken: `refresh-${n}-${'x'.repeat(30)}`, expiresIn: 900, user });

interface Call {
  url: string;
  method: string;
  auth: string | null;
  body: string | null;
}

/**
 * A fake API: `/auth/refresh` rotates tokens, every other path accepts only the newest access token.
 * `refreshGate` lets a test hold the refresh open so that several requests pile up behind it.
 */
function fakeServer(opts: { refreshStatus?: number; refreshGate?: Promise<void> } = {}) {
  const calls: Call[] = [];
  let generation = 1;
  let validRefresh = session(1).refreshToken;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const call: Call = { url, method: init?.method ?? 'GET', auth: headers.get('Authorization'), body: typeof init?.body === 'string' ? init.body : null };
    calls.push(call);
    if (url.endsWith('/auth/login')) return json(200, session(generation));
    if (url.endsWith('/auth/refresh')) {
      if (opts.refreshGate) await opts.refreshGate;
      if (opts.refreshStatus && opts.refreshStatus !== 200) {
        return opts.refreshStatus === 401 ? json(401, { code: 'INVALID_CREDENTIALS', message: 'Incorrect login details' }) : json(opts.refreshStatus, { code: 'INTERNAL', message: 'boom' });
      }
      const sent = (JSON.parse(call.body ?? '{}') as { refreshToken?: string }).refreshToken;
      // A replayed refresh token kills the session, exactly like the real API.
      if (sent !== validRefresh) return json(401, { code: 'INVALID_CREDENTIALS', message: 'Incorrect login details' });
      generation += 1;
      validRefresh = session(generation).refreshToken;
      return json(200, session(generation));
    }
    if (call.auth !== `Bearer access-${generation}`) return json(401, { code: 'TOKEN_INVALID', message: 'Session expired or invalid' });
    return json(200, { ok: true, url });
  });
  return {
    calls,
    fetchMock,
    refreshCalls: () => calls.filter((c) => c.url.endsWith('/auth/refresh')),
    /** Simulates the 15-minute access token lapsing on the server; the refresh token stays valid. */
    expireAccessToken: () => {
      generation += 100;
    },
    get generation() {
      return generation;
    },
  };
}

async function loggedIn(server: ReturnType<typeof fakeServer>, storage = memoryStorage()) {
  const client = createApiClient({ fetch: server.fetchMock as unknown as typeof fetch, storage });
  await client.login('a@b.c', 'pw');
  return { client, storage };
}

describe('api client', () => {
  it('attaches the bearer token and keeps only the refresh token in storage', async () => {
    const server = fakeServer();
    const { client, storage } = await loggedIn(server);
    await client.get('/orders', { page: 2, q: '', status: undefined });
    const last = server.calls.at(-1)!;
    expect(last.url).toBe('/api/v1/orders?page=2');
    expect(last.auth).toBe('Bearer access-1');
    expect([...storage.data.keys()]).toEqual([REFRESH_TOKEN_KEY]);
    expect(storage.data.get(REFRESH_TOKEN_KEY)).toBe(session(1).refreshToken);
    expect(JSON.stringify([...storage.data.values()])).not.toContain('access-');
  });

  it('refreshes once on a 401 and retries the request with the new token', async () => {
    const server = fakeServer();
    const { client, storage } = await loggedIn(server);
    server.expireAccessToken();
    // The fake now only accepts access-101+, which the refresh hands out as access-102.
    const res = await client.get<{ ok: boolean }>('/trips');
    expect(res.ok).toBe(true);
    expect(server.refreshCalls()).toHaveLength(1);
    const tripCalls = server.calls.filter((c) => c.url.endsWith('/trips'));
    expect(tripCalls.map((c) => c.auth)).toEqual(['Bearer access-1', `Bearer access-${server.generation}`]);
    expect(storage.data.get(REFRESH_TOKEN_KEY)).toBe(session(server.generation).refreshToken);
  });

  it('single-flight: concurrent 401s share one refresh call', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const server = fakeServer({ refreshGate: gate });
    const { client } = await loggedIn(server);
    server.expireAccessToken();

    const pending = Promise.all([client.get('/a'), client.get('/b'), client.post('/c', { x: 1 }), client.get('/d'), client.get('/e')]);
    // Let every request reach its 401 and queue up behind the one refresh.
    await vi.waitFor(() => {
      expect(server.calls.filter((c) => !c.url.includes('/auth/')).length).toBe(5);
      expect(server.refreshCalls()).toHaveLength(1);
    });
    // Give any stray second refresh a chance to show up before the first one is allowed to finish.
    await new Promise((r) => setTimeout(r, 20));
    expect(server.refreshCalls()).toHaveLength(1);
    release();
    const results = await pending;

    expect(results).toHaveLength(5);
    expect(server.refreshCalls()).toHaveLength(1);
    const retried = server.calls.filter((c) => c.auth === `Bearer access-${server.generation}`);
    expect(retried.map((c) => c.url).sort()).toEqual(['/api/v1/a', '/api/v1/b', '/api/v1/c', '/api/v1/d', '/api/v1/e']);
    // The POST body survives the retry.
    expect(retried.find((c) => c.url.endsWith('/c'))?.body).toBe('{"x":1}');
  });

  it('a slow request whose 401 arrives after another request already refreshed reuses the new token', async () => {
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((r) => (releaseSlow = r));
    let token = 1;
    const refreshes: string[] = [];
    const slowAuth: (string | null)[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('Authorization');
      if (url.endsWith('/auth/login')) return json(200, session(1));
      if (url.endsWith('/auth/refresh')) {
        refreshes.push(url);
        token = 2;
        return json(200, session(2));
      }
      if (url.endsWith('/slow')) {
        slowAuth.push(auth);
        // The first attempt is answered late, after the token has been rotated by the other request.
        if (slowAuth.length === 1) await slowGate;
      }
      return auth === `Bearer access-${token}` ? json(200, { ok: true }) : json(401, { code: 'TOKEN_INVALID', message: 'Session expired or invalid' });
    });
    const client = createApiClient({ fetch: fetchMock as unknown as typeof fetch, storage: memoryStorage() });
    await client.login('a@b.c', 'pw');
    token = 99; // the server no longer accepts access-1
    const slow = client.get('/slow');
    await vi.waitFor(() => expect(slowAuth).toHaveLength(1));
    token = 99;
    await client.get('/fast'); // 401 -> refresh -> retried with access-2
    expect(refreshes).toHaveLength(1);
    releaseSlow();
    await expect(slow).resolves.toEqual({ ok: true });
    expect(refreshes).toHaveLength(1);
    expect(slowAuth).toEqual(['Bearer access-1', 'Bearer access-2']);
  });

  it('retries only once: a second 401 ends the session', async () => {
    const storage = memoryStorage();
    let n = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/login')) return json(200, session(1));
      if (url.endsWith('/auth/refresh')) return json(200, session(++n + 1));
      return json(401, { code: 'TOKEN_INVALID', message: 'Session expired or invalid' });
    });
    const client = createApiClient({ fetch: fetchMock as unknown as typeof fetch, storage });
    const expired = vi.fn();
    client.onSessionExpired(expired);
    await client.login('a@b.c', 'pw');
    await expect(client.get('/trips')).rejects.toMatchObject({ status: 401, code: 'SESSION_EXPIRED' });
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/trips'))).toHaveLength(2);
    expect(n).toBe(1);
    expect(expired).toHaveBeenCalledTimes(1);
    expect(storage.data.has(REFRESH_TOKEN_KEY)).toBe(false);
  });

  it('logs out once when the refresh token is rejected, however many requests were waiting', async () => {
    const server = fakeServer({ refreshStatus: 401 });
    const { client, storage } = await loggedIn(server);
    const expired = vi.fn();
    client.onSessionExpired(expired);
    server.expireAccessToken();
    const results = await Promise.allSettled([client.get('/a'), client.get('/b'), client.get('/c')]);
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    for (const r of results) expect((r as PromiseRejectedResult).reason).toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(server.refreshCalls()).toHaveLength(1);
    expect(expired).toHaveBeenCalledTimes(1);
    expect(storage.data.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(client.hasSession()).toBe(false);
  });

  it('keeps the session when the refresh fails for a reason other than rejection', async () => {
    const server = fakeServer({ refreshStatus: 500 });
    const { client, storage } = await loggedIn(server);
    const expired = vi.fn();
    client.onSessionExpired(expired);
    server.expireAccessToken();
    await expect(client.get('/a')).rejects.toMatchObject({ status: 500 });
    expect(expired).not.toHaveBeenCalled();
    expect(storage.data.has(REFRESH_TOKEN_KEY)).toBe(true);
  });

  it('does not treat a wrong-password 401 as an expired session', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/login')) return json(200, session(1));
      return json(401, { code: 'INVALID_CREDENTIALS', message: 'Incorrect login details' });
    });
    const client = createApiClient({ fetch: fetchMock as unknown as typeof fetch, storage: memoryStorage() });
    const expired = vi.fn();
    client.onSessionExpired(expired);
    await client.login('a@b.c', 'pw');
    await expect(client.post('/auth/change-password', { currentPassword: 'x', newPassword: 'y' })).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS', message: 'Incorrect login details' });
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/auth/refresh'))).toBe(false);
    expect(expired).not.toHaveBeenCalled();
    expect(client.hasSession()).toBe(true);
  });

  it('never tries to refresh for a failed login', async () => {
    const fetchMock = vi.fn(async () => json(401, { code: 'INVALID_CREDENTIALS', message: 'Incorrect login details' }));
    const client = createApiClient({ fetch: fetchMock as unknown as typeof fetch, storage: memoryStorage({ [REFRESH_TOKEN_KEY]: 'stale' }) });
    await expect(client.login('a@b.c', 'bad')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refreshes ahead of time when the access token is about to lapse', async () => {
    const server = fakeServer();
    let clock = 1_000_000;
    const client = createApiClient({ fetch: server.fetchMock as unknown as typeof fetch, storage: memoryStorage(), now: () => clock });
    await client.login('a@b.c', 'pw');
    clock += 890_000; // 10 seconds left of 900
    await client.get('/orders');
    expect(server.refreshCalls()).toHaveLength(1);
    expect(server.calls.at(-1)?.auth).toBe('Bearer access-2');
  });

  it('restore() trades a stored refresh token for a session, and reports none when there is nothing stored', async () => {
    const server = fakeServer();
    const storage = memoryStorage({ [REFRESH_TOKEN_KEY]: session(1).refreshToken });
    const client = createApiClient({ fetch: server.fetchMock as unknown as typeof fetch, storage });
    // React StrictMode mounts twice in development; both calls must share one refresh.
    const [a, b] = await Promise.all([client.restore(), client.restore()]);
    expect(a).toEqual(user);
    expect(b).toEqual(user);
    expect(server.refreshCalls()).toHaveLength(1);

    const empty = createApiClient({ fetch: server.fetchMock as unknown as typeof fetch, storage: memoryStorage() });
    expect(await empty.restore()).toBeNull();
    expect(server.refreshCalls()).toHaveLength(1);
  });

  it('surfaces API errors as { status, code, message, details }', async () => {
    const fetchMock = vi.fn(async () => json(422, { code: 'COMPLIANCE_BLOCKED', message: 'This vehicle and driver cannot be dispatched', details: [{ ruleCode: 'RC' }] }));
    const client = createApiClient({ fetch: fetchMock as unknown as typeof fetch, storage: null });
    const err = await client.post('/orders/1/assign').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, code: 'COMPLIANCE_BLOCKED', message: 'This vehicle and driver cannot be dispatched', details: [{ ruleCode: 'RC' }] });
  });

  it('turns a 429 into a wait message using Retry-After', async () => {
    const fetchMock = vi.fn(async () => json(429, { code: 'RATE_LIMITED', message: 'Too many requests. Try again in 42 seconds.' }, { 'Retry-After': '42' }));
    const client = createApiClient({ fetch: fetchMock as unknown as typeof fetch, storage: null });
    await expect(client.post('/auth/otp/request', { phone: '9876543210' })).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED', retryAfterSec: 42, message: 'Too many requests, try again in 42 seconds' });
  });

  it('reads whether a list was cut at the API\'s limit from its header', async () => {
    const cut = createApiClient({ fetch: (async () => json(200, [{ id: 'a' }], { 'X-List-Cut': '200' })) as unknown as typeof fetch, storage: null });
    expect(await cut.list<{ id: string }>('/approvals')).toEqual({ items: [{ id: 'a' }], cutAt: 200 });
    const whole = createApiClient({ fetch: (async () => json(200, [{ id: 'a' }])) as unknown as typeof fetch, storage: null });
    expect(await whole.list<{ id: string }>('/approvals')).toEqual({ items: [{ id: 'a' }], cutAt: null });
  });

  it('reports a network failure without throwing away the session', async () => {
    const storage = memoryStorage({ [REFRESH_TOKEN_KEY]: 'kept' });
    const client = createApiClient({ fetch: (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch, storage });
    await expect(client.get('/orders')).rejects.toMatchObject({ status: 0, code: 'NETWORK' });
    expect(storage.data.get(REFRESH_TOKEN_KEY)).toBe('kept');
  });

  it('works when storage throws (private browsing)', async () => {
    const broken: StorageLike = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    };
    const server = fakeServer();
    const client = createApiClient({ fetch: server.fetchMock as unknown as typeof fetch, storage: broken });
    await client.login('a@b.c', 'pw');
    server.expireAccessToken();
    await expect(client.get('/trips')).resolves.toMatchObject({ ok: true });
    expect(server.refreshCalls()).toHaveLength(1);
  });

  it('uploads as multipart with the trip id in the query', async () => {
    const seen: { url: string; body: unknown }[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), body: init?.body });
      return json(201, { id: 'f1', originalName: 'pod.jpg', mime: 'image/jpeg', size: 3, createdAt: '' });
    });
    const client = createApiClient({ fetch: fetchMock as unknown as typeof fetch, storage: null });
    const file = await client.upload(new Blob(['abc']), 'pod.jpg', 'trip-1');
    expect(file.id).toBe('f1');
    expect(seen[0]?.url).toBe('/api/v1/files?tripId=trip-1');
    expect(seen[0]?.body).toBeInstanceOf(FormData);
    expect((seen[0]?.body as FormData).get('file')).toBeInstanceOf(Blob);
  });
});

describe('buildQuery', () => {
  it('skips empty values and encodes the rest', () => {
    expect(buildQuery({ q: 'MH 12', page: 1, active: true, status: '', role: undefined, x: null })).toBe('?q=MH+12&page=1&active=true');
    expect(buildQuery({})).toBe('');
    expect(buildQuery()).toBe('');
  });
});

describe('isStaleRefusal', () => {
  it('is true only for a 409 from the API', () => {
    expect(isStaleRefusal(new ApiError(409, 'STALE_TRIP', 'The trip has moved on'))).toBe(true);
    expect(isStaleRefusal(new ApiError(422, 'VALIDATION', 'x'))).toBe(false);
    expect(isStaleRefusal(new ApiError(500, 'INTERNAL', 'x'))).toBe(false);
    expect(isStaleRefusal(new Error('offline'))).toBe(false);
  });
});
