/** Paying a booking online (task L16): the choice when booking, the payment card, and the test checkout page. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { fmtDateTimeIn } from '../lib/format';
import { formatPaise } from '../lib/money';
import { errorKey } from './booking';
import { PAYMENT_POLL_MS, checkoutTarget, payState, refundsOf, safeBack } from './payment';
import { useBookT, type BookKey, type BookT } from './strings';
import type { BookingOrder, BookingPayment } from './types';

/**
 * Opens the aggregator's checkout for a booking. The server gives back the same attempt when asked twice, so a double
 * tap does not make two payments. Returns the text to show when it cannot open.
 */
export async function openCheckout(orderId: string, t: BookT): Promise<string | null> {
  try {
    const p = await api.post<BookingPayment>(`/booking/orders/${orderId}/payment`);
    const target = checkoutTarget(p.checkout, window.location.origin);
    if (!target) return t('payUnsupported');
    window.location.assign(target);
    return null;
  } catch (e) {
    const key = errorKey(e);
    return key ? t(key) : errorMessage(e);
  }
}

/** Who pays and how: the customer in cash to the driver, the receiver at the drop, or online now (offered only when the install takes online payments). */
export type Payer = 'CASH' | 'RECEIVER' | 'ONLINE';

/**
 * The receiver option is left out while the customer owes earlier cancellation fees: they ride on this booking's price,
 * and a receiver must not be asked for the sender's fees.
 */
export function PayChoice({ value, onChange, onlineOffered, receiverOffered }: { value: Payer; onChange: (payer: Payer) => void; onlineOffered: boolean; receiverOffered: boolean }) {
  const { t } = useBookT();
  return (
    <fieldset className="fieldset" data-testid="book-pay-choice">
      <legend>{t('payHowTitle')}</legend>
      <label className="check">
        <input type="radio" name="pay" checked={value === 'CASH'} onChange={() => onChange('CASH')} />
        <span>{t('payCash')}</span>
      </label>
      {receiverOffered && (
        <label className="check">
          <input type="radio" name="pay" checked={value === 'RECEIVER'} onChange={() => onChange('RECEIVER')} data-testid="book-pay-receiver" />
          <span>{t('payReceiver')}</span>
        </label>
      )}
      {onlineOffered && (
        <label className="check">
          <input type="radio" name="pay" checked={value === 'ONLINE'} onChange={() => onChange('ONLINE')} data-testid="book-pay-online" />
          <span>{t('payOnlineOption')}</span>
        </label>
      )}
      {value === 'RECEIVER' && <p className="muted small">{t('payReceiverHint')}</p>}
      {value === 'ONLINE' && <p className="muted small">{t('payOnlineHint')}</p>}
    </fieldset>
  );
}

/** The payment of an online booking: pay now while it waits, what was paid, and any refunds. */
export function PaymentCard({ order }: { order: BookingOrder }) {
  const { t, lang } = useBookT();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const waiting = order.paymentStatus === 'AWAITING' && order.status === 'OPEN';
  const payments = useQuery({
    queryKey: ['booking-orders', order.id, 'payments'],
    queryFn: () => api.get<BookingPayment[]>(`/booking/orders/${order.id}/payments`),
    refetchInterval: waiting ? PAYMENT_POLL_MS : false,
  });
  const list = payments.data ?? [];
  const state = payState(order, list);
  // The aggregator told the server after the customer came back: read the booking again so the rest of the page follows.
  const paidSeen = list.some((p) => p.status === 'PAID');
  useEffect(() => {
    if (waiting && paidSeen) void queryClient.invalidateQueries({ queryKey: ['booking-orders', order.id], exact: true });
  }, [waiting, paidSeen, order.id, queryClient]);
  if (state.kind === 'NONE') return null;
  const pay = async () => {
    setBusy(true);
    setProblem(null);
    const why = await openCheckout(order.id, t);
    // On success the page is leaving; keep the button off so it is not tapped again.
    if (why) {
      setProblem(why);
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['booking-orders', order.id] });
    }
  };
  const refunds = refundsOf(list);
  return (
    <section className="dcard" data-testid="book-payment" data-state={state.kind}>
      <h2>{t('payTitle')}</h2>
      {state.kind === 'DUE' && (
        <>
          <p>{t('payDue', { time: fmtDateTimeIn(state.payBy, lang) })}</p>
          <button type="button" className="btn btn-primary btn-big btn-block" disabled={busy} onClick={() => void pay()} data-testid="book-pay-now">
            {t('payNow')}
          </button>
        </>
      )}
      {state.kind === 'PAID' && (
        <p>
          {state.amountPaise > 0 ? t('paidOnline', { amount: formatPaise(state.amountPaise) }) : t('paidOnlineShort')}
          {state.method && ` · ${state.method}`}
          {state.paidAt && <span className="muted small"> · {fmtDateTimeIn(state.paidAt, lang)}</span>}
        </p>
      )}
      {state.kind === 'NOT_PAID' && <p className="muted">{t('notPaid')}</p>}
      {refunds.length > 0 && (
        <>
          <h3>{t('refundsTitle')}</h3>
          <ul className="book-list" data-testid="book-refunds">
            {refunds.map((r, i) => (
              <li key={`${r.createdAt}-${i}`} className={r.status === 'FAILED' ? 'text-error' : undefined}>
                {t(`refund_${r.status}` as BookKey, { amount: formatPaise(r.amountPaise) })}
              </li>
            ))}
          </ul>
        </>
      )}
      {problem && (
        <p className="text-error" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

/**
 * The test aggregator's checkout (task L16). The API answers only while the test gateway is switched on and never in
 * production, so on a live install this page can only show the refusal.
 */
export function TestCheckout() {
  const { t } = useBookT();
  const { ref = '' } = useParams();
  const [params] = useSearchParams();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const amount = Number(params.get('amount'));
  const back = safeBack(params.get('back'), window.location.origin);
  const finish = async (outcome: 'PAID' | 'FAILED') => {
    setBusy(true);
    setProblem(null);
    try {
      await api.post(`/payments/test-checkout/${encodeURIComponent(ref)}`, { outcome });
      window.location.assign(back);
    } catch (e) {
      setProblem(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <section className="dcard stack" data-testid="book-test-pay">
      <h1>{t('testPayTitle')}</h1>
      <p className="banner banner-warn">{t('testPayNote')}</p>
      {Number.isSafeInteger(amount) && amount > 0 && <p>{t('testPayAmount', { amount: formatPaise(amount) })}</p>}
      <button type="button" className="btn btn-primary btn-big btn-block" disabled={busy} onClick={() => void finish('PAID')} data-testid="book-test-pay-ok">
        {t('testPaySucceed')}
      </button>
      <button type="button" className="btn btn-big btn-block" disabled={busy} onClick={() => void finish('FAILED')} data-testid="book-test-pay-fail">
        {t('testPayFail')}
      </button>
      {problem && (
        <p className="text-error" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
