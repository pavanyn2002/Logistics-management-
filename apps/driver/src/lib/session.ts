import type { User } from './api';

/** A user kept on the phone, or null when there is none or it is damaged. */
export function parseUser(raw: string | null): User | null {
  if (!raw) return null;
  try {
    const u = JSON.parse(raw) as Partial<User>;
    return typeof u.id === 'string' && typeof u.role === 'string' ? (u as User) : null;
  } catch {
    return null;
  }
}

/**
 * The user at start. With no connection (or a server fault) the session is not over: the driver keeps working with
 * the user kept on the phone, steps go to the queue, and the session is renewed when the signal is back. Only a
 * refused or missing refresh token (restore answers null) signs the driver out.
 */
export async function bootUser(restore: () => Promise<User | null>, cached: string | null): Promise<User | null> {
  try {
    return await restore();
  } catch {
    return parseUser(cached);
  }
}
