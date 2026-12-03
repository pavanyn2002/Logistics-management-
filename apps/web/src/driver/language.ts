import { useCallback, useEffect, useRef } from 'react';
import { useAuth, useUser } from '../auth';
import { api } from '../lib/api';
import { isLang, storedLang, useLang, type Lang } from '../lib/i18n';
import type { User } from '../lib/types';
import { useToast } from '../ui';

/** Set while a choice made on this device has not reached the account (offline, say). */
const UNSAVED_KEY = 'lms.lang.unsaved';
const flag = (on: boolean) => {
  try {
    if (on) localStorage.setItem(UNSAVED_KEY, '1');
    else localStorage.removeItem(UNSAVED_KEY);
  } catch {
    /* without storage the choice is simply sent again next time */
  }
};
const unsaved = () => {
  try {
    return localStorage.getItem(UNSAVED_KEY) === '1';
  } catch {
    return false;
  }
};

// Saves go one after another, so two quick taps cannot reach the server in the wrong order.
let queue: Promise<unknown> = Promise.resolve();

/** Saves a choice to the login; resolves to the login as the API returns it, or null if it could not be saved. */
function save(language: Lang): Promise<User | null> {
  const run = queue.then(() => api.put<User>('/auth/me/language', { language }));
  queue = run.catch(() => undefined);
  return run.then(
    (user) => {
      flag(false);
      return user;
    },
    () => {
      flag(true);
      return null;
    },
  );
}

/**
 * The language a person chooses follows them: it is saved to their login, so their messages go in it and another
 * phone opens in it (PRD CTL-7, task L20). Changing it works offline too; the saving is tried again on the next start.
 */
export function useChooseLanguage(): (next: Lang) => void {
  const { setLang, t } = useLang();
  const { updateUser } = useAuth();
  const toast = useToast();
  return useCallback(
    (next: Lang) => {
      setLang(next);
      void save(next).then((user) => (user ? updateUser(user) : toast.error(t('langSaveFailed'))));
    },
    [setLang, t, toast, updateUser],
  );
}

/**
 * At sign-in: a choice made on this device that never reached the account (or made before the account kept one) is
 * saved now; otherwise the app opens in the language saved to the login.
 */
export function useSavedLanguage(): void {
  const user = useUser();
  const { updateUser } = useAuth();
  const { lang, setLang } = useLang();
  const applied = useRef<string | null>(null);
  useEffect(() => {
    if (applied.current === user.id) return;
    applied.current = user.id;
    const device = storedLang();
    if (device && (unsaved() || !isLang(user.language))) {
      if (device !== user.language) void save(device).then((saved) => saved && updateUser(saved));
      return;
    }
    if (isLang(user.language) && user.language !== lang) setLang(user.language);
  }, [user.id, user.language, lang, setLang, updateUser]);
}
