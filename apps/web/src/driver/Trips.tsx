import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { tripStatusKey, useLang } from '../lib/i18n';
import { ACTIVE_TRIP_STATUSES, type Page, type TripListItem } from '../lib/types';
import { toneFor } from '../lib/format';

export function StatusPill({ status }: { status: TripListItem['status'] }) {
  const { t } = useLang();
  return (
    <span className={`badge badge-big badge-${toneFor(status)}`} data-testid="driver-trip-status" data-status={status}>
      {t(tripStatusKey(status))}
    </span>
  );
}

function TripCard({ trip, current }: { trip: TripListItem; current: boolean }) {
  const { t } = useLang();
  return (
    <Link to={`/trips/${trip.id}`} className={current ? 'dcard dcard-link dcard-current' : 'dcard dcard-link'} data-testid={current ? 'current-trip' : 'past-trip'}>
      <div className="dcard-top">
        <span className="mono">{trip.tripNo}</span>
        <StatusPill status={trip.status} />
      </div>
      <div className="droute">
        {trip.order.pickupCity} <span aria-hidden="true">→</span> {trip.order.dropCity}
      </div>
      <div className="muted">
        {trip.vehicle?.regNo ?? 'Carrier'} · {trip.order.material}, {trip.order.weightKg.toLocaleString('en-IN')} kg
      </div>
      {current && (
        <div className="muted">
          {t('reportBy')}: {fmtDateTime(trip.plannedStartAt)}
        </div>
      )}
      {current && <span className="btn btn-primary btn-big btn-block">{t('openTrip')}</span>}
    </Link>
  );
}

export function MyTrips() {
  const { t } = useLang();
  const [size, setSize] = useState(30);
  const query = useQuery({
    queryKey: ['trips', 'mine', size],
    queryFn: () => api.get<Page<TripListItem>>('/trips', { pageSize: size }),
    refetchInterval: 60_000,
    placeholderData: (prev) => prev,
  });
  if (query.isPending) return <div className="dstate">{t('loading')}</div>;
  if (query.isError) {
    return (
      <div className="dstate">
        <p className="text-error">{errorMessage(query.error)}</p>
        <button type="button" className="btn btn-big" onClick={() => void query.refetch()}>
          {t('retry')}
        </button>
      </div>
    );
  }
  const isCurrent = (trip: TripListItem) => ACTIVE_TRIP_STATUSES.includes(trip.status) || trip.status === 'POD_SUBMITTED';
  const current = query.data.items.filter(isCurrent);
  const past = query.data.items.filter((trip) => !isCurrent(trip));
  return (
    <div className="dstack">
      <h1 className="dh1">{t('myTrips')}</h1>
      <section className="dstack" aria-label={t('activeTrip')}>
        <h2 className="dh2">{t('activeTrip')}</h2>
        {current.length === 0 ? (
          <div className="dcard dempty">
            <strong>{t('noActiveTrip')}</strong>
            <span className="muted">{t('noActiveTripHint')}</span>
          </div>
        ) : (
          current.map((trip) => <TripCard key={trip.id} trip={trip} current />)
        )}
      </section>
      <section className="dstack" aria-label={t('history')}>
        <h2 className="dh2">{t('history')}</h2>
        {past.length === 0 ? <p className="muted">{t('noHistory')}</p> : past.map((trip) => <TripCard key={trip.id} trip={trip} current={false} />)}
        {query.data.total > query.data.items.length && size < 200 && (
          <button type="button" className="btn btn-big btn-block" onClick={() => setSize((s) => Math.min(200, s + 50))} disabled={query.isFetching}>
            {t('more')}
          </button>
        )}
      </section>
    </div>
  );
}
