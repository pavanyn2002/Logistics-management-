import type { StorageLike } from './storage';

/**
 * The driver app's API client (task L12). The same session rules as the web client (apps/web/src/lib/api.ts): the
 * access token in memory, the rotating refresh token in the phone's secure store, one refresh at a time, and every
 * failure as an ApiError with the server's `{code, message, details}`.
 */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface Session {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: User;
}

export interface User {
  id: string;
  role: string;
  name: string;
  phone: string | null;
  partyId: string | null;
  language?: string | null;
}

/** A photo on the phone, as the camera or picker gives it. */
export interface PhoneFile {
  uri: string;
  name: string;
  type: string;
}

export interface ApiClientOptions {
  fetch: typeof fetch;
  storage: StorageLike;
  baseUrl: string;
  now?: () => number;
  /** Resolves once the stored session has reached the phone's keystore. */
  persist?: () => Promise<void>;
}

export const REFRESH_TOKEN_KEY = 'lms.refreshToken';
const AUTH_PATHS = ['/auth/refresh', '/auth/logout', '/auth/otp/request', '/auth/otp/verify'];
const TOKEN_CODES = new Set(['UNAUTHENTICATED', 'TOKEN_INVALID']);
const EARLY_REFRESH_MS = 20_000;
const TIMEOUT_MS = 20_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

async function readJson(res: Response): Promise<unknown> {
  try {
    const text = await res.text();
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    return null;
  }
}

export async function toApiError(res: Response): Promise<ApiError> {
  const b = (await readJson(res)) ?? {};
  const body = isRecord(b) ? b : {};
  if (res.status === 429) return new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again shortly', body.details);
  const code = typeof body.code === 'string' ? body.code : `HTTP_${res.status}`;
  const message = typeof body.message === 'string' && body.message ? body.message : res.status >= 500 ? 'The server had a problem. Please try again.' : `Request failed (${res.status})`;
  return new ApiError(res.status, code, message, body.details);
}

export function buildQuery(query?: Record<string, string | number | boolean | null | undefined>): string {
  if (!query) return '';
  const parts = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

export function createApiClient(opts: ApiClientOptions) {
  const now = opts.now ?? Date.now;
  let accessToken: string | null = null;
  let accessExpiresAt = 0;
  let refreshing: Promise<Session> | null = null;
  let onExpired: (() => void) | null = null;

  const readRefresh = () => opts.storage.getItem(REFRESH_TOKEN_KEY);
  function setSession(s: Session) {
    accessToken = s.accessToken;
    accessExpiresAt = now() + s.expiresIn * 1000;
    opts.storage.setItem(REFRESH_TOKEN_KEY, s.refreshToken);
  }
  function clearSession() {
    accessToken = null;
    accessExpiresAt = 0;
    opts.storage.removeItem(REFRESH_TOKEN_KEY);
  }
  function expire() {
    const had = accessToken !== null || readRefresh() !== null;
    clearSession();
    if (had) onExpired?.();
  }
  const sessionEnded = () => new ApiError(401, 'SESSION_EXPIRED', 'Your session has ended. Please sign in again.');

  async function send(path: string, init: RequestInit, token: string | null): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json', ...((init.headers as Record<string, string>) ?? {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      return await opts.fetch(opts.baseUrl + path, { ...init, headers, signal: controller.signal });
    } catch {
      throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.');
    } finally {
      clearTimeout(timer);
    }
  }

  async function doRefresh(): Promise<Session> {
    const refreshToken = readRefresh();
    if (!refreshToken) {
      expire();
      throw sessionEnded();
    }
    const res = await send('/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken }) }, null);
    if (!res.ok) {
      // A rejected refresh token is final; a flaky network or a rate limit is not.
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        expire();
        throw sessionEnded();
      }
      throw await toApiError(res);
    }
    const session = (await res.json()) as Session;
    setSession(session);
    // The old refresh token is spent: the new one must be on the phone before anything else, or a restart now
    // would sign the driver out.
    await opts.persist?.();
    return session;
  }

  function refresh(): Promise<Session> {
    if (!refreshing) refreshing = doRefresh().finally(() => (refreshing = null));
    return refreshing;
  }

  async function isTokenRejection(res: Response): Promise<boolean> {
    if (res.status !== 401) return false;
    const body = await readJson(res.clone());
    return isRecord(body) && typeof body.code === 'string' && TOKEN_CODES.has(body.code);
  }

  async function request<T>(method: string, path: string, o: { query?: Record<string, string | number | boolean | null | undefined>; body?: unknown; form?: FormData } = {}): Promise<T> {
    const url = path + buildQuery(o.query);
    const init: RequestInit = { method };
    if (o.form) init.body = o.form;
    else if (o.body !== undefined) {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(o.body);
    }
    const isAuth = AUTH_PATHS.includes(path);
    if (!isAuth && accessToken && now() > accessExpiresAt - EARLY_REFRESH_MS) await refresh().catch(() => undefined);
    if (!isAuth && !accessToken && readRefresh()) await refresh().catch(() => undefined);
    const used = isAuth ? null : accessToken;
    let res = await send(url, init, used);
    if (!isAuth && (await isTokenRejection(res))) {
      const token = accessToken && accessToken !== used ? accessToken : (await refresh()).accessToken;
      res = await send(url, init, token);
      if (await isTokenRejection(res)) {
        expire();
        throw sessionEnded();
      }
    }
    if (!res.ok) throw await toApiError(res);
    return (await readJson(res)) as T;
  }

  return {
    get: <T>(path: string, query?: Record<string, string | number | boolean | null | undefined>) => request<T>('GET', path, { query }),
    post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, { body }),
    put: <T>(path: string, body: unknown = {}) => request<T>('PUT', path, { body }),
    del: <T>(path: string, body?: unknown) => request<T>('DELETE', path, { body }),

    /** Uploads a photo from the phone to POST /files, tied to the trip. */
    upload(file: PhoneFile, tripId?: string): Promise<{ id: string; mime: string }> {
      const form = new FormData();
      // React Native's FormData takes {uri, name, type} for a file on the phone.
      form.append('file', file as unknown as Blob);
      return request('POST', '/files', { form, query: { tripId } });
    },

    requestOtp: (phone: string, language?: string) => request<{ sent: boolean; devCode?: string }>('POST', '/auth/otp/request', { body: language ? { phone, language } : { phone } }),

    async verifyOtp(phone: string, code: string): Promise<User> {
      const session = await request<Session>('POST', '/auth/otp/verify', { body: { phone, code } });
      setSession(session);
      await opts.persist?.();
      return session.user;
    },

    /** At start the access token is gone; trade the stored refresh token for a new session. */
    async restore(): Promise<User | null> {
      if (!readRefresh()) return null;
      try {
        return (await refresh()).user;
      } catch (err) {
        if (err instanceof ApiError && err.code === 'SESSION_EXPIRED') return null;
        throw err;
      }
    },

    async logout(): Promise<void> {
      const refreshToken = readRefresh();
      clearSession();
      if (refreshToken) await request('POST', '/auth/logout', { body: { refreshToken } }).catch(() => undefined);
    },

    hasSession: () => accessToken !== null,
    onSessionExpired(handler: (() => void) | null) {
      onExpired = handler;
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong';
}
