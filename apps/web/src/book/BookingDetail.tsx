import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError, api, errorMessage } from '../lib/api';
import { fmtAgo, fmtDateTimeIn, mapsUrl, toneFor } from '../lib/format';
import { formatPaise } from '../lib/money';
import type { TripMessages } from '../lib/types';
import { Modal, useToast } from '../ui';
import { canCall, canMessage, cancelAction, detail, errorKey, mayCancel, progress, safeTrackingUrl, type Step } from './booking';
import { statusKey } from './Bookings';
import { ChangeDrop } from './ChangeDrop';
import { mayChangeDrop } from './dropChange';
import { PaymentCard } from './Pay';
import { useBookT, type BookKey } from './strings';
import type { BookingCharge, BookingOrder, Cancellation } from './types';
import { useLiveBookings } from './useLive';

const stepKey = (s: Step): BookKey => `step_${s}` as BookKey;

function Progress({ order }: { order: BookingOrder }) {
  const { t } = useBookT();
  const p = progress(order);
  return (
    <>
      <ol className="book-steps" data-testid="book-steps">
        {p.steps.map((s, i) => (
          <li key={s} className={i <= p.reached ? 'book-step book-step-done' : 'book-step'} aria-current={i === p.reached ? 'step' : undefined}>
            {t(stepKey(s))}
          </li>
        ))}
      </ol>
      {p.ended && <p className="banner banner-warn">{t(p.ended === 'CANCELLED' ? 'endedCancelled' : 'endedReturned')}</p>}
    </>
  );
}

function TrackingLink({ url }: { url: string }) {
  const { t } = useBookT();
  const [copied, setCopied] = useState(false);
  const share = async () => {
    if (navigator.share) {
      await navigator.share({ url }).catch(() => undefined);
      return;
    }
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    setCopied(true);
  };
  return (
    <div className="book-row">
      <a href={url} target="_blank" rel="noopener noreferrer" className="btn">
        {t('tracking')}
      </a>
      <button type="button" className="btn" onClick={() => void share()}>
        {copied ? t('copied') : t('share')}
      </button>
    </div>
  );
}

function Messages({ order }: { order: BookingOrder }) {
  const { t, lang } = useBookT();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const thread = useQuery({
    queryKey: ['booking-orders', order.id, 'messages', lang],
    queryFn: () => api.get<TripMessages>(`/booking/orders/${order.id}/messages`, { lang }),
    refetchInterval: 20_000,
  });
  const send = async (preset: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await api.post(`/booking/orders/${order.id}/messages`, { preset });
      await queryClient.invalidateQueries({ queryKey: ['booking-orders', order.id, 'messages'] });
    } catch (e) {
      const key = errorKey(e);
      setProblem(key ? t(key) : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="dcard">
      <h2>{t('messages')}</h2>
      <ul className="book-thread">
        {thread.data?.items.length === 0 && <li className="muted">{t('noMessages')}</li>}
        {thread.data?.items.map((m) => (
          <li key={m.id} className={m.mine ? 'book-msg book-msg-mine' : 'book-msg'}>
            <strong>{m.mine ? t('you') : m.from}</strong> {m.text} <span className="muted small">{fmtAgo(m.at, Date.now(), lang)}</span>
          </li>
        ))}
      </ul>
      <div className="book-presets">
        {thread.data?.presets.map((p) => (
          <button key={p.code} type="button" className="btn" disabled={busy} onClick={() => void send(p.code)}>
            {p.text}
          </button>
        ))}
      </div>
      {problem && <p className="text-error">{problem}</p>}
    </section>
  );
}

function CallDriver({ order }: { order: BookingOrder }) {
  const { t } = useBookT();
  const [state, setState] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const call = async () => {
    setBusy(true);
    try {
      await api.post(`/booking/orders/${order.id}/call`);
      setState({ ok: true, text: t('calling') });
    } catch (e) {
      const key = errorKey(e);
      setState({ ok: false, text: key ? t(key) : errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className="btn btn-big btn-block" disabled={busy} onClick={() => void call()} data-testid="book-call">
        {t('callDriver')}
      </button>
      {state && <p className={state.ok ? 'muted' : 'text-error'}>{state.text}</p>}
    </>
  );
}

/** Cancelling shows the fee for the stage first and sends the fee the customer agreed to (PRD BKG-6, FARE-5). */
function CancelBooking({ order }: { order: BookingOrder }) {
  const { t } = useBookT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = useQuery({
    queryKey: ['booking-orders', order.id, 'cancellation'],
    queryFn: () => api.get<Cancellation>(`/booking/orders/${order.id}/cancellation`),
    enabled: open,
    staleTime: 0,
  });
  const action = check.data ? cancelAction(check.data) : null;
  const confirm = async (feePaise: number) => {
    setBusy(true);
    setProblem(null);
    try {
      await api.post(`/booking/orders/${order.id}/cancel`, feePaise > 0 ? { feePaise } : {});
      await queryClient.invalidateQueries({ queryKey: ['booking-orders'] });
      await queryClient.invalidateQueries({ queryKey: ['booking-me'] });
      toast.success(t('cancelled'));
      setOpen(false);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'FEE_NOT_CONFIRMED') {
        setProblem(t('feeChanged', { amount: formatPaise(detail<number>(e, 'feePaise')) }));
        void check.refetch();
      } else {
        const key = errorKey(e);
        setProblem(key ? t(key) : errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className="btn btn-danger btn-block" onClick={() => setOpen(true)} data-testid="book-cancel">
        {t('cancelBooking')}
      </button>
      {open && (
        <Modal title={t('cancelBooking')} onClose={() => setOpen(false)}>
          {check.isPending && <p>{t('loading')}</p>}
          {check.isError && <p className="text-error">{errorMessage(check.error)}</p>}
          {action?.kind === 'FREE' && <p>{t('cancelFree')}</p>}
          {action?.kind === 'FEE' && <p data-testid="book-cancel-fee">{t('cancelFee', { amount: formatPaise(action.feePaise) })}</p>}
          {action?.kind === 'CALL' && <p>{t('cancelCall')}</p>}
          {problem && <p className="text-error">{problem}</p>}
          <div className="stack-tight">
            {action && action.kind !== 'CALL' && (
              <button type="button" className="btn btn-danger btn-big btn-block" disabled={busy || check.isFetching} onClick={() => void confirm(action.kind === 'FEE' ? action.feePaise : 0)} data-testid="book-cancel-confirm">
                {t('confirmCancel')}
              </button>
            )}
            <button type="button" className="btn btn-big btn-block" onClick={() => setOpen(false)}>
              {t('back')}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

function Charges({ order }: { order: BookingOrder }) {
  const { t, lang } = useBookT();
  const charges = useQuery({ queryKey: ['booking-orders', order.id, 'charges'], queryFn: () => api.get<BookingCharge[]>(`/booking/orders/${order.id}/charges`) });
  const open = async (c: BookingCharge) => {
    const blob = await api.blob(`/booking/orders/${order.id}/charges/${c.id}/receipt`);
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  if (!charges.data?.length) return null;
  return (
    <section className="dcard">
      <h2>{t('charges')}</h2>
      <ul className="book-list">
        {charges.data.map((c) => (
          <li key={c.id}>
            {c.note ?? c.kind} · {formatPaise(c.amountPaise)} <span className="muted small">{fmtDateTimeIn(c.at, lang)}</span>{' '}
            {c.hasReceipt && (
              <button type="button" className="linklike" onClick={() => void open(c)}>
                {t('receiptPhoto')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One booking: its progress, the vehicle, the pickup code, tracking, messages, cancelling and the receipt. */
export function BookingDetail() {
  const { t, lang } = useBookT();
  const { id = '' } = useParams();
  const { live, position } = useLiveBookings(true);
  const query = useQuery({
    queryKey: ['booking-orders', id],
    queryFn: () => api.get<BookingOrder>(`/booking/orders/${encodeURIComponent(id)}`),
    refetchInterval: live ? false : 30_000,
  });
  if (query.isPending) return <p>{t('loading')}</p>;
  if (query.isError) {
    return (
      <div className="dstate">
        <p className="text-error">{errorMessage(query.error)}</p>
        <Link to="/book/bookings" className="btn btn-big">
          {t('back')}
        </Link>
      </div>
    );
  }
  const o = query.data;
  const tracking = safeTrackingUrl(o.trip?.trackingUrl, window.location.origin);
  const here = position?.orderId === o.id ? position : null;
  return (
    <div className="stack" data-testid="book-detail">
      <Link to="/book/bookings" className="linklike">
        ← {t('navBookings')}
      </Link>
      <div className="dcard-top">
        <h1 className="mono">{o.orderNo}</h1>
        <span className={`badge badge-big badge-${toneFor(o.status)}`} data-testid="book-status" data-status={o.status}>
          {t(statusKey(o.status))}
        </span>
      </div>
      <Progress order={o} />
      {o.trip && (
        <section className="dcard">
          <dl className="kv">
            {o.trip.driverName && (
              <div>
                <dt>{t('driver')}</dt>
                <dd>{o.trip.driverName}</dd>
              </div>
            )}
            {o.trip.vehicleRegNo && (
              <div>
                <dt>{t('vehicle')}</dt>
                <dd className="mono">{o.trip.vehicleRegNo}</dd>
              </div>
            )}
          </dl>
          {o.trip.pickupCode && (
            <div className="book-code" data-testid="book-pickup-code">
              <span>{t('pickupCode')}</span>
              <strong className="mono">{o.trip.pickupCode}</strong>
              <span className="muted small">{t('pickupCodeHint')}</span>
            </div>
          )}
          {here && (
            <p className="muted small">
              <a href={mapsUrl(here.lat, here.lng)} target="_blank" rel="noopener noreferrer">
                {t('openMap')}
              </a>{' '}
              · {fmtAgo(here.at, Date.now(), lang)}
            </p>
          )}
          {tracking && <TrackingLink url={tracking} />}
          {canCall(o) && <CallDriver order={o} />}
        </section>
      )}
      {canMessage(o) && <Messages order={o} />}
      <section className="dcard">
        <dl className="kv">
          <div>
            <dt>{t('pickup')}</dt>
            <dd>
              {o.pickupName}, {o.pickupAddress}
            </dd>
          </div>
          <div>
            <dt>{t('drop')}</dt>
            <dd>
              {o.dropName}, {o.dropAddress}
            </dd>
          </div>
          <div>
            <dt>{t('goods')}</dt>
            <dd>
              {o.material}, {o.weightKg.toLocaleString('en-IN')} kg
            </dd>
          </div>
          {o.reportingAt && (
            <div>
              <dt>{t('pickupAt')}</dt>
              <dd>{fmtDateTimeIn(o.reportingAt, lang)}</dd>
            </div>
          )}
          <div>
            <dt>{t('fare')}</dt>
            <dd>
              {formatPaise(o.pricePaise)} · {t(o.fareAtDrop ? 'payReceiverMode' : o.paymentMode === 'ONLINE' ? 'payOnlineMode' : 'payCash')}
            </dd>
          </div>
          {o.liabilityCapPaise != null && (
            <div>
              <dt>{t('liabilityCap', { amount: formatPaise(o.liabilityCapPaise) })}</dt>
              <dd />
            </div>
          )}
        </dl>
      </section>
      <PaymentCard order={o} />
      <Charges order={o} />
      {o.status !== 'CANCELLED' && (
        <Link to={`/book/bookings/${o.id}/receipt`} className="btn btn-block">
          {t('receipt')}
        </Link>
      )}
      <Link to={`/book/help?orderId=${o.id}`} className="btn btn-block">
        {t('getHelp')}
      </Link>
      {mayChangeDrop(o) && <ChangeDrop key={o.dropAddress} order={o} />}
      {mayCancel(o) && <CancelBooking order={o} />}
    </div>
  );
}
