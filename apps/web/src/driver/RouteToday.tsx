import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { fmtDate, fmtTime, toDateInput } from '../lib/format';
import { useLang, type Key } from '../lib/i18n';
import { directionsUrl, nextStopIndex, routesOfDay } from '../lib/parcels';
import type { RouteStop, RouteView, StopStatus } from '../lib/routes';

const STOP_KEY: Record<StopStatus, Key> = { PLANNED: 'stopToDo', PENDING: 'stopToDo', ARRIVED: 'stopArrived', DONE: 'stopDone', FAILED: 'stopFailed', CANCELLED: 'stopCancelled' };
const STOP_TONE: Record<StopStatus, string> = { PLANNED: 'grey', PENDING: 'grey', ARRIVED: 'amber', DONE: 'green', FAILED: 'red', CANCELLED: 'grey' };

function StopCard({ stop, next }: { stop: RouteStop; next: boolean }) {
  const { t } = useLang();
  const url = directionsUrl(stop.place);
  const finished = stop.status === 'DONE' || stop.status === 'FAILED' || stop.status === 'CANCELLED';
  const reason = stop.status === 'FAILED' && stop.trip?.failReason ? t(`fail_${stop.trip.failReason}` as Key) : null;
  return (
    <li className={next ? 'dcard route-stop-next' : 'dcard'} data-testid="driver-stop" data-next={next}>
      <div className="dcard-top">
        <span>
          <strong>{stop.seq}.</strong> {t(stop.kind === 'PICKUP' ? 'stopPickup' : 'stopDrop')} · <span className="mono">{stop.order.orderNo}</span>
        </span>
        <span className={`badge badge-${next ? 'blue' : STOP_TONE[stop.status]}`}>{next ? t('stopNext') : t(STOP_KEY[stop.status])}</span>
      </div>
      <div>
        <strong>{stop.place.name}</strong>
        <div className="muted small">
          {stop.place.address}
          {stop.place.pincode ? `, ${stop.place.pincode}` : ''}
        </div>
      </div>
      <div className="muted small">
        {stop.plannedAt ? fmtTime(stop.plannedAt) : '—'}
        {stop.order.parcels ? ` · ${stop.order.parcels} ${t('parcelsTitle').toLowerCase()}` : ''}
        {stop.parcels ? ` · ${t('scanProgress').replace('{done}', String(stop.kind === 'PICKUP' ? stop.parcels.loaded : stop.parcels.dropped)).replace('{of}', String(stop.parcels.of))}` : ''}
      </div>
      {reason && <div className="small text-error">{reason}</div>}
      {!finished && (
        <div className="row-actions">
          {stop.trip && (
            <Link to={`/trips/${stop.trip.id}`} className={next ? 'btn btn-primary btn-big' : 'btn btn-big'} data-testid="stop-open">
              {t('openStop')}
            </Link>
          )}
          {url && (
            <a href={url} target="_blank" rel="noopener noreferrer" className="btn btn-big" data-testid="stop-navigate">
              {t('navigate')}
            </a>
          )}
        </div>
      )}
    </li>
  );
}

function RouteCard({ route }: { route: RouteView }) {
  const { t } = useLang();
  const next = nextStopIndex(route.stops);
  const done = route.stops.filter((s) => s.status === 'DONE' || s.status === 'FAILED').length;
  return (
    <section className="dstack" data-testid="driver-route">
      <div className="dcard">
        <div className="dcard-top">
          <span className="mono">{route.routeNo}</span>
          <strong>
            {route.from}–{route.to}
          </strong>
        </div>
        <div className="muted">
          {route.hub.name} · {route.vehicle?.regNo ?? '—'}
        </div>
        <div data-testid="route-progress">{t('routeStops').replace('{done}', String(done)).replace('{of}', String(route.stops.length))}</div>
      </div>
      <ol className="dstack scan-list">
        {route.stops.map((s, i) => (
          <StopCard key={s.id} stop={s} next={i === next} />
        ))}
      </ol>
    </section>
  );
}

interface MyShift {
  id: string;
  startsAt: string;
  endsAt: string;
  hub: { name: string };
}

/** An employed driver's shifts from today (PRD FLT-2); nothing for a gig driver, who has none. */
function MyShifts() {
  const { t } = useLang();
  const shifts = useQuery({ queryKey: ['me', 'shifts'], queryFn: () => api.get<{ items: MyShift[] }>('/me/shifts'), staleTime: 300_000 });
  if (!shifts.data?.items.length) return null;
  return (
    <section className="dcard" data-testid="my-shifts">
      <h2 className="dh2">{t('myShifts')}</h2>
      <span className="muted small">{t('myShiftsHint')}</span>
      <ul className="scan-list">
        {shifts.data.items.slice(0, 7).map((s) => (
          <li key={s.id} className="scan-item">
            <span>{fmtDate(s.startsAt)}</span>
            <span className="mono">
              {fmtTime(s.startsAt)}–{fmtTime(s.endsAt)} · {s.hub.name}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The driver's route for today (PRD RTS-2; task L31): its stops in order, the next one marked, each opening its own
 * trip for the steps, scans and proof, with directions in the phone's maps app.
 */
export function RouteToday() {
  const { t } = useLang();
  const today = toDateInput(new Date());
  const query = useQuery({ queryKey: ['routes', 'mine', today], queryFn: () => api.get<{ items: RouteView[] }>('/routes', { date: today }), refetchInterval: 60_000 });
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
  const routes = routesOfDay(query.data.items, today);
  return (
    <div className="dstack">
      <h1 className="dh1">{t('routeToday')}</h1>
      {routes.length === 0 ? (
        <div className="dcard dempty" data-testid="no-route">
          <strong>{t('noRouteToday')}</strong>
          <span className="muted">{t('noRouteTodayHint')}</span>
        </div>
      ) : (
        routes.map((r) => <RouteCard key={r.id} route={r} />)
      )}
      <MyShifts />
    </div>
  );
}
