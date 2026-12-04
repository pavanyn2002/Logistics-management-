import { createContext, ReactNode, useCallback, useContext, useMemo, useState } from 'react';
import { Language, StringKey, translate } from './i18n/strings';
import type { User } from './lib/api';

/** Where the driver is in the app. A small stack is enough for five screens. */
export type Route =
  | { name: 'home' }
  | { name: 'trip'; tripId: string }
  | { name: 'payouts' }
  | { name: 'help' }
  | { name: 'terms' };

interface AppState {
  lang: Language;
  setLang: (l: Language) => void;
  t: (key: StringKey, params?: Record<string, string | number>) => string;
  user: User | null;
  setUser: (u: User | null) => void;
  route: Route;
  go: (r: Route) => void;
  back: () => void;
  /** Back to the home screen, forgetting the stack (sign-out). */
  reset: () => void;
}

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ initialLang, initialUser, children }: { initialLang: Language; initialUser: User | null; children: ReactNode }) {
  const [lang, setLang] = useState<Language>(initialLang);
  const [user, setUser] = useState<User | null>(initialUser);
  const [stack, setStack] = useState<Route[]>([{ name: 'home' }]);
  const t = useCallback((key: StringKey, params?: Record<string, string | number>) => translate(lang, key, params), [lang]);
  const go = useCallback((r: Route) => setStack((s) => [...s, r]), []);
  const back = useCallback(() => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s)), []);
  const reset = useCallback(() => setStack([{ name: 'home' }]), []);
  const value = useMemo<AppState>(() => ({ lang, setLang, t, user, setUser, route: stack[stack.length - 1], go, back, reset }), [lang, t, user, stack, go, back, reset]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}

/** Rupees from paise, Indian grouping. */
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
