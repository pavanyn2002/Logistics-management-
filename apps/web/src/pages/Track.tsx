import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { ApiError, api, errorMessage } from '../lib/api';
import { fmtAgo, fmtDateTime, mapsUrl } from '../lib/format';
import type { PublicTrack, TripStatus } from '../lib/types';
import { Loading } from '../ui';

const STEPS: { status: TripStatus; label: string }[] = [
  { status: 'ASSIGNED', label: 'Vehicle assigned' },
  { status: 'AT_PICKUP', label: 'Reached pickup point' },
  { status: 'LOADED', label: 'Goods loaded' },
  { status: 'IN_TRANSIT', label: 'On the way' },
  { status: 'AT_DROP', label: 'Reached destination' },
  { status: 'UNLOADED', label: 'Goods unloaded' },
  { status: 'POD_VERIFIED', label: 'Delivery confirmed' },
];

const HEADLINE: Record<TripStatus, string> = {
  ASSIGNED: 'Vehicle assigned',
  AT_PICKUP: 'At the pickup point',
  LOADED: 'Loaded, about to leave',
  IN_TRANSIT: 'On the way',
  AT_DROP: 'At the destination',
  UNLOADED: 'Unloaded',
  POD_SUBMITTED: 'Delivered, awaiting confirmation',
  POD_VERIFIED: 'Delivered',
  SETTLED: 'Delivered',
  CLOSED: 'Delivered',
  CANCELLED: 'Trip cancelled',
};

/** Public page behind the link sent to customers and consignees. No login, no prices, no phone numbers. */
export function Track() {
  const { token = '' } = useParams();
  const query = useQuery({
    queryKey: ['public-track', token],
    queryFn: () => api.get<PublicTrack>(`/public/track/${encodeURIComponent(token)}`),
    refetchInterval: (q) => (q.state.error instanceof ApiError && q.state.error.status === 404 ? false : 60_000),
    retry: false,
  });

  return (
    <main className="track">
      <header className="track-brand">
        <img src="/icon.svg" alt="" width="28" height="28" />
        <span>Shipment tracking</span>
      </header>
      {query.isPending && <Loading />}
      {query.isError && query.error instanceof ApiError && query.error.status === 404 && (
        <section className="track-card track-expired">
          <h1>This link has expired</h1>
          <p>Tracking links stop working shortly after delivery, or when a trip is cancelled. Please ask the sender for an update.</p>
        </section>
      )}
      {query.isError && !(query.error instanceof ApiError && query.error.status === 404) && (
        <section className="track-card">
          <h1>Tracking is unavailable right now</h1>
          <p>{errorMessage(query.error)}</p>
          <button type="button" className="btn btn-primary" onClick={() => void query.refetch()}>
            Try again
          </button>
        </section>
      )}
      {query.data && <TrackBody data={query.data} updatedAt={query.dataUpdatedAt} />}
      <footer className="track-foot">This page refreshes every minute.</footer>
    </main>
  );
}

function TrackBody({ data, updatedAt }: { data: PublicTrack; updatedAt: number }) {
  const times = new Map<TripStatus, string>();
  for (const m of data.milestones) if (m.toStatus && !times.has(m.toStatus)) times.set(m.toStatus, m.createdAt);
  const cancelled = data.status === 'CANCELLED';
  // The furthest step that has happened; later steps are still to come.
  let reached = -1;
  STEPS.forEach((s, i) => {
    if (times.has(s.status)) reached = i;
  });
  const loc = data.lastLocation;
  return (
    <>
      <section className="track-card">
        <div className="track-top">
          <div>
            <div className="muted small">Trip</div>
            <h1 data-testid="track-trip-no">{data.tripNo}</h1>
          </div>
          <span className={`badge badge-big ${cancelled ? 'badge-red' : 'badge-blue'}`} data-testid="track-status" data-status={data.status}>
            {HEADLINE[data.status]}
          </span>
        </div>
        <div className="track-route">
          <span>{data.from}</span>
          <span className="track-arrow" aria-label="to">
            →
          </span>
          <span>{data.to}</span>
        </div>
        <dl className="info-grid">
          <div className="info">
            <dt>Vehicle</dt>
            <dd className="mono">{data.vehicleRegNo}</dd>
          </div>
          <div className="info">
            <dt>Expected by</dt>
            <dd>{fmtDateTime(data.expectedBy)}</dd>
          </div>
          <div className="info">
            <dt>Last location</dt>
            <dd>
              {loc ? (
                <>
                  {fmtAgo(loc.at, updatedAt)}{' '}
                  <a href={mapsUrl(loc.lat, loc.lng)} target="_blank" rel="noopener noreferrer">
                    Open in maps
                  </a>
                </>
              ) : (
                'Not received yet'
              )}
            </dd>
          </div>
        </dl>
      </section>
      <section className="track-card">
        <h2>Progress</h2>
        <ol className="stepper">
          {STEPS.map((s, i) => {
            const at = times.get(s.status);
            const state = at ? 'done' : i === reached + 1 && !cancelled ? 'next' : 'todo';
            return (
              <li key={s.status} className={`step step-${state}`}>
                <span className="step-dot" aria-hidden="true" />
                <span className="step-label">{s.label}</span>
                <span className="step-time">{at ? fmtDateTime(at) : ''}</span>
              </li>
            );
          })}
          {cancelled && (
            <li className="step step-cancelled">
              <span className="step-dot" aria-hidden="true" />
              <span className="step-label">Trip cancelled</span>
              <span className="step-time">{fmtDateTime(times.get('CANCELLED'))}</span>
            </li>
          )}
        </ol>
      </section>
    </>
  );
}
