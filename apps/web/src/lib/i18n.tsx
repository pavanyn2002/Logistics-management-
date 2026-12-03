import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { en, type Key } from './i18n/en';
import { hi } from './i18n/hi';
import { kn } from './i18n/kn';
import type { TripStatus } from './types';

export type { Key };

/** The languages of the screens, the same as the API's (`src/domain/languages.ts`; PRD CTL-7, task L20). */
export const LANGS = ['en', 'hi', 'kn'] as const;
export type Lang = (typeof LANGS)[number];
export const LANG_NAMES: Record<Lang, string> = { en: 'English', hi: 'हिन्दी', kn: 'ಕನ್ನಡ' };
export const isLang = (v: unknown): v is Lang => typeof v === 'string' && (LANGS as readonly string[]).includes(v);

export const DICT: Record<Lang, Record<Key, string>> = { en, hi, kn };
const LANG_KEY = 'lms.lang';

/** The language chosen on this device, if one was. */
export function storedLang(): Lang | null {
  try {
    const v = localStorage.getItem(LANG_KEY);
    return isLang(v) ? v : null;
  } catch {
    return null;
  }
}
const readLang = (): Lang => storedLang() ?? 'en';

interface LangValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: Key) => string;
}

const LangContext = createContext<LangValue | null>(null);

/** `initial` (a page's `?lang=`) wins over the choice remembered on this device. */
export function LangProvider({ children, initial }: { children: ReactNode; initial?: string | null }) {
  const [lang, setLangState] = useState<Lang>(() => (isLang(initial) ? initial : readLang()));
  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      localStorage.setItem(LANG_KEY, next);
    } catch {
      /* the choice still applies for this visit */
    }
  }, []);
  const value = useMemo<LangValue>(() => ({ lang, setLang, t: (key) => DICT[lang][key] ?? en[key] }), [lang, setLang]);
  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useLang(): LangValue {
  const ctx = useContext(LangContext);
  if (!ctx) throw new Error('useLang must be used inside LangProvider');
  return ctx;
}

export const tripStatusKey = (s: TripStatus): Key => `st_${s}` as Key;
