import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useAuth } from '../auth';
import { api, errorMessage } from '../lib/api';
import { LANGS, LANG_NAMES } from '../lib/i18n';
import { useToast } from '../ui';
import { BalanceNote, useMe } from './Bookings';
import { useBookT } from './strings';

/** The customer's name, language and account (PRD BKG-1, CTL-7). */
export function Account() {
  const { t, lang, setLang } = useBookT();
  const { signOut } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const me = useMe();
  const [name, setName] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = name ?? me.data?.name ?? '';

  const saveName = async () => {
    if (shown.trim().length < 2 || shown.trim().length > 160) return setProblem(t('errName'));
    setBusy(true);
    setProblem(null);
    try {
      await api.patch('/booking/me', { name: shown.trim() });
      await queryClient.invalidateQueries({ queryKey: ['booking-me'] });
      setName(null);
      toast.success(t('saved'));
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  // The language of the screens and of the SMS and WhatsApp messages this login gets.
  const chooseLanguage = async (next: (typeof LANGS)[number]) => {
    setLang(next);
    await api.put('/auth/me/language', { language: next }).catch((e: unknown) => toast.error(errorMessage(e)));
  };

  return (
    <div className="stack">
      <h1>{t('accountTitle')}</h1>
      <BalanceNote />
      {me.isError && <p className="text-error">{errorMessage(me.error)}</p>}
      <form
        noValidate
        className="dcard stack-tight"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void saveName();
        }}
      >
        <label className="field">
          <span className="field-label">{t('name')}</span>
          <input className="input" value={shown} maxLength={160} onChange={(e) => setName(e.target.value)} />
        </label>
        {problem && <p className="text-error">{problem}</p>}
        <button type="submit" className="btn btn-primary" disabled={busy || name === null}>
          {t('save')}
        </button>
        <dl className="kv">
          <div>
            <dt>{t('phone')}</dt>
            <dd>{me.data?.phone}</dd>
          </div>
          <div>
            <dt>{t('accountName')}</dt>
            <dd>{me.data?.account.name}</dd>
          </div>
        </dl>
      </form>
      <fieldset className="fieldset">
        <legend>{t('language')}</legend>
        <div className="book-row">
          {LANGS.map((l) => (
            <button key={l} type="button" lang={l} className={l === lang ? 'btn btn-primary' : 'btn'} aria-pressed={l === lang} onClick={() => void chooseLanguage(l)}>
              {LANG_NAMES[l]}
            </button>
          ))}
        </div>
      </fieldset>
      <button type="button" className="btn btn-big btn-block" onClick={() => void signOut()} data-testid="book-sign-out">
        {t('signOut')}
      </button>
    </div>
  );
}
