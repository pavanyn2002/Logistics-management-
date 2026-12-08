import type { Session, StoredFileInfo, User } from './types';

/** Any failed request, in one shape the UI can show: the API's `{ code, message, details }` plus the HTTP status. */
/** The API sets it, to the number of rows shown, on a list it cut at its limit. */
const LIST_CUT_HEADER = 'X-List-Cut';

/** A list read up to a limit: `cutAt` is that limit when there were more rows than it, else null. */
export interface CutList<T> {
  items: T[];
  cutAt: number | null;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

type QueryValue = string | number | boolean | null | undefined;
export type Query = Record<string, QueryValue>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  form?: FormData;
  signal?: AbortSignal;
}

export interface ApiClientOptions {
  fetch: typeof fetch;
  /** Where the refresh token lives. Null keeps it in memory only (private browsing, tests). */
  storage: StorageLike | null;
  baseUrl?: string;
  /** Serialises refreshes across browser tabs, which share one rotating refresh token. */
  lock?: <T>(fn: () => Promise<T>) => Promise<T>;
  now?: () => number;
}

export const REFRESH_TOKEN_KEY = 'lms.refreshToken';
/** Paths whose 401 means "wrong credentials", never "session expired". */
const AUTH_PATHS = ['/auth/login', '/auth/refresh', '/auth/logout', '/auth/otp/request', '/auth/otp/verify', '/booking/auth/otp/request', '/booking/auth/otp/verify'];
/** The only 401 codes that mean the access token itself was rejected. */
const TOKEN_CODES = new Set(['UNAUTHENTICATED', 'TOKEN_INVALID']);
const EARLY_REFRESH_MS = 20_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function buildQuery(query?: Query): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

async function readJson(res: Response): Promise<unknown> {
  try {
    const text = await res.text();
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    return null;
  }
}

export async function toApiError(res: Response): Promise<ApiError> {
  const body = await readJson(res);
  const b = isRecord(body) ? body : {};
  if (res.status === 429) {
    const header = Number(res.headers.get('Retry-After'));
    const secs = Number.isFinite(header) && header > 0 ? Math.ceil(header) : undefined;
    const message = secs ? `Too many requests, try again in ${secs} second${secs === 1 ? '' : 's'}` : 'Too many requests, try again shortly';
    return new ApiError(429, 'RATE_LIMITED', message, b.details, secs);
  }
  const code = typeof b.code === 'string' ? b.code : `HTTP_${res.status}`;
  const fallback = res.status >= 500 ? 'The server had a problem. Please try again.' : `Request failed (${res.status})`;
  const message = typeof b.message === 'string' && b.message ? b.message : fallback;
  return new ApiError(res.status, code, message, b.details);
}

export function createApiClient(opts: ApiClientOptions) {
  const baseUrl = opts.baseUrl ?? '/api/v1';
  const now = opts.now ?? Date.now;
  const lock = opts.lock ?? (<T>(fn: () => Promise<T>) => fn());

  /** Access token lives in memory only, so a stolen localStorage alone cannot call the API. */
  let accessToken: string | null = null;
  let accessExpiresAt = 0;
  let memoryRefreshToken: string | null = null;
  let refreshing: Promise<Session> | null = null;
  let onExpired: (() => void) | null = null;

  function readRefreshToken(): string | null {
    try {
      return opts.storage?.getItem(REFRESH_TOKEN_KEY) ?? memoryRefreshToken;
    } catch {
      return memoryRefreshToken;
    }
  }

  function writeRefreshToken(token: string | null): void {
    memoryRefreshToken = token;
    try {
      if (token) opts.storage?.setItem(REFRESH_TOKEN_KEY, token);
      else opts.storage?.removeItem(REFRESH_TOKEN_KEY);
    } catch {
      /* storage blocked: the in-memory copy keeps this tab working */
    }
  }

  function setSession(session: Session): void {
    accessToken = session.accessToken;
    accessExpiresAt = now() + session.expiresIn * 1000;
    writeRefreshToken(session.refreshToken);
  }

  function clearSession(): void {
    accessToken = null;
    accessExpiresAt = 0;
    writeRefreshToken(null);
  }

  function expire(): void {
    const had = accessToken !== null || readRefreshToken() !== null;
    clearSession();
    if (had) onExpired?.();
  }

  async function send(path: string, init: RequestInit, token: string | null): Promise<Response> {
    const headers = new Headers(init.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    try {
      return await opts.fetch(baseUrl + path, { ...init, headers });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.');
    }
  }

  async function doRefresh(): Promise<Session> {
    return lock(async () => {
      // Read at the last moment: another tab may have rotated the token while we waited for the lock.
      const refreshToken = readRefreshToken();
      if (!refreshToken) {
        expire();
        throw new ApiError(401, 'SESSION_EXPIRED', 'Your session has ended. Please sign in again.');
      }
      const res = await send('/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken }) }, null);
      if (!res.ok) {
        const err = await toApiError(res);
        // A rejected refresh token is final. A flaky network or a rate limit is not: keep the session and let the caller retry.
        if (res.status === 400 || res.status === 401 || res.status === 403) {
          expire();
          throw new ApiError(401, 'SESSION_EXPIRED', 'Your session has ended. Please sign in again.');
        }
        throw err;
      }
      const session = (await res.json()) as Session;
      setSession(session);
      return session;
    });
  }

  /** Single-flight: however many requests hit a 401 at once, only one refresh call is made and they all share it. */
  function refresh(): Promise<Session> {
    if (!refreshing) {
      refreshing = doRefresh().finally(() => {
        refreshing = null;
      });
    }
    return refreshing;
  }

  async function isTokenRejection(res: Response): Promise<boolean> {
    if (res.status !== 401) return false;
    const body = await readJson(res.clone());
    return isRecord(body) && typeof body.code === 'string' && TOKEN_CODES.has(body.code);
  }

  async function execute(method: string, path: string, o: RequestOptions = {}): Promise<Response> {
    const url = path + buildQuery(o.query);
    const init: RequestInit = { method, signal: o.signal };
    if (o.form) init.body = o.form;
    else if (o.body !== undefined) {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(o.body);
    }
    const isAuthPath = AUTH_PATHS.includes(path);

    // Refresh a token that is about to lapse rather than waiting to be told. Failure here is not fatal: the 401 path below decides.
    if (!isAuthPath && accessToken && now() > accessExpiresAt - EARLY_REFRESH_MS) {
      await refresh().catch(() => undefined);
    }

    const used = isAuthPath ? null : accessToken;
    let res = await send(url, init, used);
    if (!isAuthPath && (await isTokenRejection(res))) {
      // If another request already refreshed while this one was in flight, just use the new token.
      const token = accessToken && accessToken !== used ? accessToken : (await refresh()).accessToken;
      res = await send(url, init, token);
      if (await isTokenRejection(res)) {
        expire();
        throw new ApiError(401, 'SESSION_EXPIRED', 'Your session has ended. Please sign in again.');
      }
    }
    if (!res.ok) throw await toApiError(res);
    return res;
  }

  async function request<T>(method: string, path: string, o?: RequestOptions): Promise<T> {
    const res = await execute(method, path, o);
    return (await readJson(res)) as T;
  }

  async function list<T>(path: string, query?: Query, signal?: AbortSignal): Promise<CutList<T>> {
    const res = await execute('GET', path, { query, signal });
    const limit = Number(res.headers.get(LIST_CUT_HEADER));
    return { items: (await readJson(res)) as T[], cutAt: Number.isInteger(limit) && limit > 0 ? limit : null };
  }

  return {
    get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>('GET', path, { query, signal }),
    /** A list the API reads up to a fixed number of rows, with whether rows were left out. */
    list,
    post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, { body }),
    put: <T>(path: string, body: unknown = {}) => request<T>('PUT', path, { body }),
    patch: <T>(path: string, body: unknown = {}) => request<T>('PATCH', path, { body }),
    del: <T>(path: string) => request<T>('DELETE', path),

    /** A booking customer's own upload (photos or a PDF for a help request), task L10. */
    uploadBookingFile(file: Blob, filename: string): Promise<StoredFileInfo> {
      const form = new FormData();
      form.append('file', file, filename);
      return request<StoredFileInfo>('POST', '/booking/files', { form });
    },

    /** Multipart upload to POST /files. Passing tripId ties the file to a trip so the other side of the trip can view it. */
    upload(file: Blob, filename: string, tripId?: string): Promise<StoredFileInfo> {
      const form = new FormData();
      form.append('file', file, filename);
      return request<StoredFileInfo>('POST', '/files', { form, query: { tripId } });
    },

    /** Files need the bearer header, so they cannot be plain <img src>. Fetch as a blob and show via an object URL. */
    async blob(path: string, signal?: AbortSignal): Promise<Blob> {
      const res = await execute('GET', path, { signal });
      return res.blob();
    },

    async login(email: string, password: string): Promise<User> {
      const session = await request<Session>('POST', '/auth/login', { body: { email, password } });
      setSession(session);
      return session.user;
    },

    /** `language`: the one chosen on this phone, so the code comes in it. */
    requestOtp: (phone: string, language?: string) => request<{ sent: boolean; devCode?: string }>('POST', '/auth/otp/request', { body: language ? { phone, language } : { phone } }),

    async verifyOtp(phone: string, code: string): Promise<User> {
      const session = await request<Session>('POST', '/auth/otp/verify', { body: { phone, code } });
      setSession(session);
      return session.user;
    },

    /** The booking app's sign-in (task L10): a customer's code, with the terms version and name on a first sign-in. */
    requestBookingOtp: (phone: string, language?: string) =>
      request<{ sent: boolean; devCode?: string }>('POST', '/booking/auth/otp/request', { body: language ? { phone, language } : { phone } }),

    async verifyBookingOtp(body: { phone: string; code: string; name?: string; termsVersion?: string; language?: string }): Promise<User> {
      const session = await request<Session>('POST', '/booking/auth/otp/verify', { body });
      setSession(session);
      return session.user;
    },

    /** On page load the access token is gone; trade the stored refresh token for a new session. */
    async restore(): Promise<User | null> {
      if (!readRefreshToken()) return null;
      try {
        return (await refresh()).user;
      } catch (err) {
        if (err instanceof ApiError && err.code === 'SESSION_EXPIRED') return null;
        throw err;
      }
    },

    async logout(): Promise<void> {
      const refreshToken = readRefreshToken();
      clearSession();
      if (refreshToken) {
        await request('POST', '/auth/logout', { body: { refreshToken } }).catch(() => undefined);
      }
    },

    refresh,
    clearSession,
    hasSession: () => accessToken !== null,
    hasRefreshToken: () => readRefreshToken() !== null,
    /** Called once whenever the session is found to be dead (refresh rejected). The app logs out and shows the login page. */
    onSessionExpired(handler: (() => void) | null): void {
      onExpired = handler;
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function browserLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks) {
    return navigator.locks.request('lms-token-refresh', fn) as Promise<T>;
  }
  return fn();
}

/** The app-wide client. */
export const api = createApiClient({
  fetch: (input, init) => globalThis.fetch(input, init),
  storage: browserStorage(),
  lock: browserLock,
});

/** One line of text for any thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong';
}

/**
 * A write refused because the record changed under the page (409: another person moved the trip, the document was
 * already verified). What the page shows is out of date, so it is read again.
 */
export function isStaleRefusal(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409;
}

/** Validation failures carry a list of field messages in `details`. */
export function errorDetails(err: unknown): string[] {
  if (!(err instanceof ApiError) || !Array.isArray(err.details)) return [];
  return err.details.filter((d): d is string => typeof d === 'string');
}
