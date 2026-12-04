import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../auth';
import { api, errorMessage } from '../lib/api';
import { useToast } from '../ui';
import { LANGS, LANG_NAMES, isLang } from '../lib/i18n';
import { useBookT } from './strings';
import { TermsModal } from './Terms';
import type { Branding } from './types';

/** The screen language; once signed in, also the language of the SMS and WhatsApp messages (PRD CTL-7). */
export function LanguageSelect() {
  const { t, lang, setLang } = useBookT();
  const { user } = useAuth();
  const toast = useToast();
  const choose = (next: string) => {
    if (!isLang(next)) return;
    setLang(next);
    // The screens change at once; the messages follow once the server has it.
    if (user) void api.put('/auth/me/language', { language: next }).catch((e: unknown) => toast.error(errorMessage(e)));
  };
  return (
    <select className="book-lang" aria-label={t('language')} value={lang} onChange={(e) => choose(e.target.value)} data-testid="book-lang">
      {LANGS.map((l) => (
        <option key={l} value={l} lang={l}>
          {LANG_NAMES[l]}
        </option>
      ))}
    </select>
  );
}

export function BrandMark({ branding }: { branding: Branding | undefined }) {
  return (
    <span className="book-brand">
      {branding?.logoPath && <img src={`/api/v1${branding.logoPath}`} alt="" className="book-logo" />}
      <span className="dapp-title">{branding?.name ?? ''}</span>
    </span>
  );
}

/** Customer care and the terms, on every screen (PRD BKG-7, BKG-10). */
export function CareFooter({ branding }: { branding: Branding | undefined }) {
  const { t } = useBookT();
  const [open, setOpen] = useState(false);
  return (
    <footer className="book-foot">
      {(branding?.carePhone || branding?.careEmail) && (
        <span>
          {t('customerCare')}: {branding.carePhone && <a href={`tel:${branding.carePhone.replace(/[^\d+]/g, '')}`}>{branding.carePhone}</a>}
          {branding.carePhone && branding.careEmail && ' · '}
          {branding.careEmail && <a href={`mailto:${branding.careEmail}`}>{branding.careEmail}</a>}
        </span>
      )}
      <button type="button" className="linklike" onClick={() => setOpen(true)} data-testid="book-terms-link">
        {t('termsLink')}
      </button>
      {open && <TermsModal onClose={() => setOpen(false)} />}
    </footer>
  );
}

export function BookLayout({ branding }: { branding: Branding | undefined }) {
  const { t, lang } = useBookT();
  const tab = ({ isActive }: { isActive: boolean }) => (isActive ? 'tabbar-link tabbar-active' : 'tabbar-link');
  return (
    <div className="dapp bapp" lang={lang}>
      <header className="dapp-top">
        <BrandMark branding={branding} />
        <LanguageSelect />
      </header>
      <main className="dapp-main">
        <Outlet />
        <CareFooter branding={branding} />
      </main>
      <nav className="tabbar" aria-label="Main">
        <NavLink to="/book" end className={tab}>
          {t('navBook')}
        </NavLink>
        <NavLink to="/book/bookings" className={tab}>
          {t('navBookings')}
        </NavLink>
        <NavLink to="/book/help" className={tab}>
          {t('navHelp')}
        </NavLink>
        <NavLink to="/book/account" className={tab}>
          {t('navAccount')}
        </NavLink>
      </nav>
    </div>
  );
}
