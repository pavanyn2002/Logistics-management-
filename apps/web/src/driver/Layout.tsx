import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { fmtTime } from '../lib/format';
import { LANGS, LANG_NAMES, useLang, type Key } from '../lib/i18n';
import { useChooseLanguage, useSavedLanguage } from './language';
import type { Page, TripListItem } from '../lib/types';
import { Modal } from '../ui';
import { useLocationSharing, type SharingState } from './useLocationSharing';

const SharingContext = createContext<SharingState | null>(null);
export const useSharing = (): SharingState | null => useContext(SharingContext);

const INDICATOR: Record<SharingState['status'], { key: Key; cls: string }> = {
  off: { key: 'sharingOff', cls: 'share share-off' },
  waiting: { key: 'waitingGps', cls: 'share share-wait' },
  on: { key: 'sharingOn', cls: 'share share-on' },
  denied: { key: 'sharingDenied', cls: 'share share-denied' },
  unavailable: { key: 'sharingOff', cls: 'share share-off' },
};

/** Always-visible indicator of whether the phone is sharing its position; tap it for the details. */
function SharingIndicator({ sharing }: { sharing: SharingState }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const ind = INDICATOR[sharing.status];
  return (
    <>
      <button type="button" className={ind.cls} onClick={() => setOpen(true)} data-testid="sharing-indicator" data-status={sharing.status}>
        <span className="share-dot" aria-hidden="true" />
        {t(ind.key)}
      </button>
      {open && (
        <Modal title={t('sharingTitle')} onClose={() => setOpen(false)}>
          <div className="stack-tight">
            <p>
              <strong>{t(ind.key)}</strong>
            </p>
            <p>{sharing.status === 'off' ? t('sharingNoTrip') : t('sharingWhy')}</p>
            {sharing.status === 'denied' && <p className="text-error">{t('sharingDeniedHelp')}</p>}
            {sharing.status === 'unavailable' && <p className="text-error">{t('sharingUnavailable')}</p>}
            {sharing.status !== 'off' && (
              <dl className="kv">
                <div>
                  <dt>{t('sharingLastSent')}</dt>
                  <dd>{sharing.lastSentAt ? fmtTime(new Date(sharing.lastSentAt).toISOString()) : t('sharingNever')}</dd>
                </div>
                <div>
                  <dt>{t('sharingQueued')}</dt>
                  <dd>
                    {sharing.queued} {t('sharingPoints')}
                  </dd>
                </div>
              </dl>
            )}
            {sharing.lastError && sharing.status !== 'off' && <p className="muted small">{sharing.lastError}</p>}
            <button type="button" className="btn btn-big btn-block" onClick={() => setOpen(false)}>
              {t('close')}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function DriverLayout() {
  const user = useUser();
  const { t, lang } = useLang();
  const choose = useChooseLanguage();
  useSavedLanguage();
  const nextLang = LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length];
  const online = useOnline();
  // Location is shared only for a trip this person is driving themselves, and only while it is active.
  const active = useQuery({
    queryKey: ['trips', 'active-own'],
    queryFn: () => api.get<Page<TripListItem>>('/trips', { active: 'true', pageSize: 50 }),
    refetchInterval: 60_000,
  });
  const own = active.data?.items.find((trip) => trip.driverId === user.partyId);
  const sharing = useLocationSharing(active.isSuccess ? (own?.id ?? null) : undefined);
  const supplier = user.role === 'SUPPLIER';
  // Lets the stylesheet place app-wide pieces (toasts) for a phone while this layout is shown.
  useEffect(() => {
    document.documentElement.classList.add('is-dapp');
    return () => document.documentElement.classList.remove('is-dapp');
  }, []);
  const tab = ({ isActive }: { isActive: boolean }) => (isActive ? 'tabbar-link tabbar-active' : 'tabbar-link');

  return (
    <SharingContext.Provider value={sharing}>
      <div className="dapp" lang={lang}>
        <header className="dapp-top">
          <span className="dapp-title">{t('appName')}</span>
          <SharingIndicator sharing={sharing} />
          <button type="button" className="lang-btn" lang={nextLang} onClick={() => choose(nextLang)} aria-label={`${t('language')}: ${LANG_NAMES[nextLang]}`} data-testid="lang-toggle">
            {LANG_NAMES[nextLang]}
          </button>
        </header>
        {!online && <div className="dapp-offline">{t('offline')}</div>}
        <main className="dapp-main">
          <Outlet />
        </main>
        <nav className="tabbar" aria-label="Main">
          <NavLink to="/" end className={tab}>
            {t('navTrips')}
          </NavLink>
          <NavLink to="/route" className={tab} data-testid="tab-route">
            {t('myRoute')}
          </NavLink>
          {supplier && (
            <NavLink to="/offers" className={tab}>
              {t('navOffers')}
            </NavLink>
          )}
          {supplier && (
            <NavLink to="/payments" className={tab}>
              {t('navPayments')}
            </NavLink>
          )}
          <NavLink to="/account" className={tab}>
            {t('navAccount')}
          </NavLink>
        </nav>
      </div>
    </SharingContext.Provider>
  );
}
