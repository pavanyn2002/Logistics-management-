import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '../auth';
import { api } from '../lib/api';
import { LangProvider } from '../lib/i18n';
import { Account } from './Account';
import { BookingDetail } from './BookingDetail';
import { Bookings } from './Bookings';
import { safeColor } from './booking';
import { HelpDesk, TicketDetail } from './Help';
import { BookLayout } from './Layout';
import { BookLogin } from './Login';
import { NewBooking } from './NewBooking';
import { Receipt } from './Receipt';
import { TestCheckout } from './Pay';
import { useBookT } from './strings';
import type { Branding } from './types';

const DEFAULT_COLOR = '#0b62c4';

/** The install's name, colour and logo (PRD BKG-7), shown before and after sign-in. */
export function useBranding() {
  return useQuery({
    queryKey: ['public-branding'],
    queryFn: () => api.get<Branding>('/public/branding'),
    staleTime: 5 * 60_000,
  });
}

/** Paints the booking app in the install's colour; the value is checked to be a plain hex colour first. */
function useBrandColor(color: string | undefined) {
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--book-primary', safeColor(color, DEFAULT_COLOR));
    root.classList.add('is-dapp');
    return () => {
      root.style.removeProperty('--book-primary');
      root.classList.remove('is-dapp');
    };
  }, [color]);
}

function NotACustomer() {
  const { t } = useBookT();
  const { signOut } = useAuth();
  return (
    <main className="fullpage">
      <p>{t('signedInElsewhere')}</p>
      <button type="button" className="btn btn-primary btn-big" onClick={() => void signOut()}>
        {t('signOut')}
      </button>
    </main>
  );
}

function BookShell() {
  const { status, user, retry } = useAuth();
  const { t } = useBookT();
  const branding = useBranding();
  useBrandColor(branding.data?.primaryColor);
  useEffect(() => {
    if (branding.data?.name) document.title = branding.data.name;
  }, [branding.data?.name]);

  if (status === 'loading') return <main className="fullpage">{t('loading')}</main>;
  if (status === 'offline') {
    return (
      <main className="fullpage">
        <p>{t('err_NETWORK')}</p>
        <button type="button" className="btn btn-primary btn-big" onClick={retry}>
          {t('retry')}
        </button>
      </main>
    );
  }
  if (!user) return <BookLogin branding={branding.data} />;
  if (user.role !== 'CUSTOMER') return <NotACustomer />;
  return (
    <Routes>
      <Route element={<BookLayout branding={branding.data} />}>
        <Route index element={<NewBooking />} />
        <Route path="bookings" element={<Bookings />} />
        <Route path="bookings/:id" element={<BookingDetail />} />
        <Route path="bookings/:id/receipt" element={<Receipt />} />
        <Route path="help" element={<HelpDesk />} />
        <Route path="help/:id" element={<TicketDetail />} />
        <Route path="account" element={<Account />} />
        <Route path="test-pay/:ref" element={<TestCheckout />} />
        <Route path="*" element={<Navigate to="/book" replace />} />
      </Route>
    </Routes>
  );
}

/** The customer booking app (task L10): its own bundle at /book, in the customer's language. */
export default function BookApp() {
  return (
    <LangProvider>
      <BookShell />
    </LangProvider>
  );
}
