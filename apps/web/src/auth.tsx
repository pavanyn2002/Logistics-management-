import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { REFRESH_TOKEN_KEY, api } from './lib/api';
import { STAFF_ROLES, type User } from './lib/types';

interface AuthState {
  /** loading: restoring a session on page load. offline: could not reach the API to restore it. */
  status: 'loading' | 'ready' | 'offline';
  user: User | null;
  notice: string | null;
}

interface AuthValue extends AuthState {
  isStaff: boolean;
  signIn: (user: User) => void;
  signOut: (notice?: string) => Promise<void>;
  retry: () => void;
  clearNotice: () => void;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<AuthState>({ status: 'loading', user: null, notice: null });

  const restore = useCallback(() => {
    setState((s) => ({ ...s, status: 'loading' }));
    api
      .restore()
      .then((user) => setState((s) => ({ ...s, status: 'ready', user })))
      .catch(() => setState((s) => ({ ...s, status: 'offline', user: null })));
  }, []);

  useEffect(() => {
    restore();
  }, [restore]);

  useEffect(() => {
    api.onSessionExpired(() => {
      queryClient.clear();
      setState({ status: 'ready', user: null, notice: 'Your session has ended. Please sign in again.' });
    });
    // Signing out in one tab signs out the others.
    const onStorage = (e: StorageEvent) => {
      if (e.key === REFRESH_TOKEN_KEY && e.newValue === null) {
        api.clearSession();
        queryClient.clear();
        setState((s) => (s.user ? { status: 'ready', user: null, notice: null } : s));
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      api.onSessionExpired(null);
      window.removeEventListener('storage', onStorage);
    };
  }, [queryClient]);

  const value = useMemo<AuthValue>(
    () => ({
      ...state,
      isStaff: !!state.user && STAFF_ROLES.includes(state.user.role),
      signIn: (user) => {
        queryClient.clear();
        setState({ status: 'ready', user, notice: null });
      },
      signOut: async (notice) => {
        await api.logout();
        queryClient.clear();
        setState({ status: 'ready', user: null, notice: notice ?? null });
      },
      retry: restore,
      clearNotice: () => setState((s) => (s.notice ? { ...s, notice: null } : s)),
    }),
    [state, queryClient, restore],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** The signed-in user; only call below a route that requires login. */
export function useUser(): User {
  const { user } = useAuth();
  if (!user) throw new Error('No signed-in user');
  return user;
}
