import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { fmtDateTimeIn, toneFor } from '../lib/format';
import { formatPaise } from '../lib/money';
import type { Page } from '../lib/types';
import { isFinished } from './booking';
import { useBookT, type BookKey } from './strings';
import type { BookingMe, BookingOrder, OrderStatus } from './types';
import { useLiveBookings } from './useLive';

export const statusKey = (s: OrderStatus): BookKey => `st_${s}` as BookKey;

export function useMe() {
  return useQuery({ queryKey: ['booking-me'], queryFn: () => api.get<BookingMe>('/booking/me') });
}

/** Fees owed or credit from cancellations, settled on the next booking (PRD FARE-5). */
export function BalanceNote() {
  const { t } = useBookT();
  const me = useMe();
  const balance = me.data?.account.balancePaise ?? 0;
  if (!balance) return null;
  return <p className="banner banner-info">{balance > 0 ? t('balanceOwed', { amount: formatPaise(balance) }) : t('balanceCredit', { amount: formatPaise(-balance) })}</p>;
}

function OrderCard({ o }: { o: BookingOrder }) {
  const { t, lang } = useBookT();
  return (
    <Link to={`/book/bookings/${o.id}`} className={isFinished(o) ? 'dcard dcard-link' : 'dcard dcard-link dcard-current'} data-testid="book-order">
      <div className="dcard-top">
        <span className="mono">{o.orderNo}</span>
        <span className={`badge badge-big badge-${toneFor(o.status)}`} data-status={o.status}>
          {t(statusKey(o.status))}
        </span>
      </div>
      <div className="droute">
        {o.pickupName} <span aria-hidden="true">→</span> {o.dropName}
      </div>
      {o.paymentStatus === 'AWAITING' && o.status === 'OPEN' && <span className="badge badge-amber" data-testid="book-order-pay">{t('payNow')}</span>}
      <div className="muted">
        {fmtDateTimeIn(o.reportingAt ?? o.createdAt, lang)} · {formatPaise(o.pricePaise)}
      </div>
    </Link>
  );
}

/** Booking history (PRD BKG-5), newest first, kept up to date by the live stream. */
export function Bookings() {
  const { t } = useBookT();
  const [size, setSize] = useState(20);
  const { live } = useLiveBookings(true);
  const query = useQuery({
    queryKey: ['booking-orders', 'list', size],
    queryFn: () => api.get<Page<BookingOrder>>('/booking/orders', { pageSize: size }),
    refetchInterval: live ? false : 60_000,
    placeholderData: (prev) => prev,
  });
  return (
    <div className="stack">
      <h1>
        {t('bookingsTitle')} {live && <span className="badge badge-green">{t('liveOn')}</span>}
      </h1>
      <BalanceNote />
      {query.isPending && <p>{t('loading')}</p>}
      {query.isError && (
        <div className="dstate">
          <p className="text-error">{errorMessage(query.error)}</p>
          <button type="button" className="btn btn-big" onClick={() => void query.refetch()}>
            {t('retry')}
          </button>
        </div>
      )}
      {query.data && query.data.items.length === 0 && (
        <div className="dstate">
          <p>{t('noBookings')}</p>
          <Link to="/book" className="btn btn-primary btn-big">
            {t('bookFirst')}
          </Link>
        </div>
      )}
      {query.data?.items.map((o) => <OrderCard key={o.id} o={o} />)}
      {query.data && query.data.total > query.data.items.length && (
        <button type="button" className="btn btn-block" onClick={() => setSize((s) => Math.min(200, s + 20))}>
          …
        </button>
      )}
    </div>
  );
}
