import { useQuery } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router-dom';
import { ApiError, api, errorMessage } from '../lib/api';
import { fmtAgo, fmtDateTimeIn, mapsUrl } from '../lib/format';
import { LANGS, LANG_NAMES, LangProvider, isLang, useLang, type Key } from '../lib/i18n';
import type { PublicTrack, TripMessages, TripStatus } from '../lib/types';
import { ErrorBanner, Loading, useAction } from '../ui';
import { TrackDeliveryCard } from './TrackDelivery';
import { headlineStatus, receiverCanMessage, trackSteps } from './trackView';

const stepKey = (s: TripStatus) => `step_${s}` as Key;
const headlineKey = (s: TripStatus) => `hl_${s}` as Key;

/**
 * Public page behind the link sent to customers and consignees. No login, no prices, no phone numbers. Opens in the
 * link's `?lang=`, else the language last chosen on this device (task L20).
 */
export function Track() {
  const [params] = useSearchParams();
  return (
    <LangProvider initial={params.get('lang')}>
      <TrackPage />
    </LangProvider>
  );
}

function LanguagePicker() {
  const { t, lang, setLang } = useLang();
  return (
    <select className="track-lang" aria-label={t('language')} value={lang} onChange={(e) => isLang(e.target.value) && setLang(e.target.value)} data-testid="track-lang">
      {LANGS.map((l) => (
        <option key={l} value={l} lang={l}>
          {LANG_NAMES[l]}
        </option>
      ))}
    </select>
  );
}

function TrackPage() {
  const { t, lang } = useLang();
  const { token = '' } = useParams();
  const query = useQuery({
    queryKey: ['public-track', token],
    queryFn: () => api.get<PublicTrack>(`/public/track/${encodeURIComponent(token)}`),
    refetchInterval: (q) => (q.state.error instanceof ApiError && q.state.error.status === 404 ? false : 60_000),
    retry: false,
  });

  return (
    <main className="track" lang={lang}>
      <header className="track-brand">
        <img src="/icon.svg" alt="" width="28" height="28" />
        <span>{t('trBrand')}</span>
        <LanguagePicker />
      </header>
      {query.isPending && <Loading text={t('loading')} />}
      {query.isError && query.error instanceof ApiError && query.error.status === 404 && (
        <section className="track-card track-expired">
          <h1>{t('trExpired')}</h1>
          <p>{t('trExpiredText')}</p>
        </section>
      )}
      {query.isError && !(query.error instanceof ApiError && query.error.status === 404) && (
        <section className="track-card">
          <h1>{t('trUnavailable')}</h1>
          <p>{errorMessage(query.error)}</p>
          <button type="button" className="btn btn-primary" onClick={() => void query.refetch()}>
            {t('retry')}
          </button>
        </section>
      )}
      {query.data && <TrackBody data={query.data} updatedAt={query.dataUpdatedAt} />}
      {query.data && <TrackDeliveryCard token={token} />}
      <footer className="track-foot">{t('trRefresh')}</footer>
    </main>
  );
}

function TrackBody({ data, updatedAt }: { data: PublicTrack; updatedAt: number }) {
  const { t, lang } = useLang();
  const fmtDateTime = (v: string | null | undefined) => fmtDateTimeIn(v, lang);
  const times = new Map<TripStatus, string>();
  for (const m of data.milestones) if (m.toStatus && !times.has(m.toStatus)) times.set(m.toStatus, m.createdAt);
  const cancelled = data.status === 'CANCELLED';
  // This attempt is over: cancelled, or a missed delivery booked in another slot (L36).
  const ended = cancelled || data.status === 'REBOOKED';
  const STEPS = trackSteps(data.returned);
  // The furthest step that has happened; later steps are still to come.
  let reached = -1;
  STEPS.forEach((s, i) => {
    if (times.has(s)) reached = i;
  });
  const loc = data.lastLocation;
  return (
    <>
      <section className="track-card">
        <div className="track-top">
          <div>
            <div className="muted small">{t('trTrip')}</div>
            <h1 data-testid="track-trip-no">{data.tripNo}</h1>
          </div>
          <span className={`badge badge-big ${cancelled ? 'badge-red' : ended ? 'badge-amber' : 'badge-blue'}`} data-testid="track-status" data-status={data.status}>
            {t(headlineKey(headlineStatus(data)))}
          </span>
        </div>
        <div className="track-route">
          <span>{data.from}</span>
          <span className="track-arrow" aria-label={t('trTo')}>
            →
          </span>
          <span>{data.to}</span>
        </div>
        <dl className="info-grid">
          <div className="info">
            <dt>{t('vehicle')}</dt>
            <dd className="mono">{data.vehicleRegNo}</dd>
          </div>
          <div className="info">
            <dt>{t('trExpectedBy')}</dt>
            <dd>{fmtDateTime(data.expectedBy)}</dd>
          </div>
          <div className="info">
            <dt>{t('trLastLocation')}</dt>
            <dd>
              {loc ? (
                <>
                  {fmtAgo(loc.at, updatedAt, lang)}{' '}
                  <a href={mapsUrl(loc.lat, loc.lng)} target="_blank" rel="noopener noreferrer">
                    {t('openMaps')}
                  </a>
                </>
              ) : (
                t('trNoLocation')
              )}
            </dd>
          </div>
        </dl>
      </section>
      <section className="track-card">
        <h2>{t('trProgress')}</h2>
        <ol className="stepper">
          {STEPS.map((s, i) => {
            const at = times.get(s);
            const state = at ? 'done' : i === reached + 1 && !ended ? 'next' : 'todo';
            return (
              <li key={s} className={`step step-${state}`}>
                <span className="step-dot" aria-hidden="true" />
                <span className="step-label">{t(stepKey(s))}</span>
                <span className="step-time">{at ? fmtDateTime(at) : ''}</span>
              </li>
            );
          })}
          {(['HELD', 'REBOOKED', 'RETURNING', 'RETURNED'] as TripStatus[])
            .filter((s) => times.has(s))
            .map((s) => (
              <li key={s} className="step step-cancelled" data-testid={`track-step-${s}`}>
                <span className="step-dot" aria-hidden="true" />
                <span className="step-label">{t(stepKey(s))}</span>
                <span className="step-time">{fmtDateTime(times.get(s))}</span>
              </li>
            ))}
          {cancelled && (
            <li className="step step-cancelled">
              <span className="step-dot" aria-hidden="true" />
              <span className="step-label">{t('hl_CANCELLED')}</span>
              <span className="step-time">{fmtDateTime(times.get('CANCELLED'))}</span>
            </li>
          )}
        </ol>
      </section>
      {receiverCanMessage(data.status) && <ReceiverMessages />}
    </>
  );
}

/** The receiver's preset messages to the driver (task L21): no typing, and nobody's number is shown. */
function ReceiverMessages() {
  const { t, lang } = useLang();
  const { token = '' } = useParams();
  const path = `/public/track/${encodeURIComponent(token)}/messages`;
  const thread = useQuery({ queryKey: ['public-track-messages', token, lang], queryFn: () => api.get<TripMessages>(`${path}?lang=${lang}`), refetchInterval: 60_000, retry: false });
  const send = useAction((preset: string) => api.post(path, { preset }), { success: t('msgSent') });
  if (!thread.data) return null;
  return (
    <section className="track-card" data-testid="track-messages">
      <h2>{t('msgTitle')}</h2>
      <p className="muted small">{t('msgHint')}</p>
      {thread.data.items.length > 0 && (
        <ul className="plain-list msg-list">
          {thread.data.items.slice(-6).map((m) => (
            <li key={m.id} className={m.mine ? 'msg msg-mine' : 'msg'}>
              <strong>{m.mine ? t('msgYou') : m.from}:</strong> {m.text} <span className="muted small">{fmtDateTimeIn(m.at, lang)}</span>
            </li>
          ))}
        </ul>
      )}
      <ErrorBanner error={send.error} />
      <div className="msg-presets">
        {thread.data.presets.map((p) => (
          <button key={p.code} type="button" className="btn" disabled={send.pending} onClick={() => send.run(p.code)} data-testid={`track-preset-${p.code}`}>
            {p.text}
          </button>
        ))}
      </div>
    </section>
  );
}
