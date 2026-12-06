import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, api, errorMessage } from '../lib/api';
import { fmtDateTimeIn } from '../lib/format';
import { formatPaise } from '../lib/money';
import { Modal, useToast } from '../ui';
import { type Payer, PayChoice, openCheckout } from './Pay';
import { type DetailsForm, type FormErrors, type QuoteBody, contactLine, detail, errorKey, orderBody, priceRows } from './booking';
import { useBookingRules } from './Terms';
import { useBookT } from './strings';
import type { BookingOrder, BookingQuote, BookingTerms } from './types';

const BLANK: DetailsForm = { pickupName: '', pickupAddress: '', dropName: '', dropAddress: '', consigneePhone: '', material: '', packages: '', notes: '', goodsAccepted: false };

/** The whole price before booking (PRD BKG-10): fare lines, carrier's risk, earlier cancellations, GST and the total. */
export function QuoteCard({ quote }: { quote: BookingQuote }) {
  const { t, lang } = useBookT();
  return (
    <section className="dcard book-quote" data-testid="book-quote">
      <h2>{t('priceTitle')}</h2>
      <p className="muted">
        {quote.vehicleName} · {quote.city}
        {quote.distanceKm != null && quote.durationMin != null && ` · ${t('distance', { km: quote.distanceKm, min: quote.durationMin })}`}
      </p>
      <dl className="book-lines">
        {priceRows(quote).map((r) => (
          <div key={r.id} data-testid={`book-line-${r.id}`}>
            <dt>{typeof r.label === 'string' ? r.label : t(r.label.key)}</dt>
            <dd>{formatPaise(r.amountPaise)}</dd>
          </div>
        ))}
        <div className="book-total">
          <dt>{t('total')}</dt>
          <dd data-testid="book-total">{formatPaise(quote.totalPayablePaise)}</dd>
        </div>
      </dl>
      <p>
        <strong>{t('payWaysNote')}</strong>
      </p>
      <p className="muted small">{t('liabilityCap', { amount: formatPaise(quote.liability.capPaise) })}</p>
      {quote.liability.riskChargePaise === 0 && quote.liability.capPaise === quote.liability.standardCapPaise && (
        <p className="muted small">{t('liabilityStandard', { amount: formatPaise(quote.liability.standardCapPaise) })}</p>
      )}
      <p className="muted small">{t('priceValidUntil', { time: fmtDateTimeIn(quote.expiresAt, lang) })}</p>
    </section>
  );
}

/** What cancelling costs and who the customer books with, shown before booking (PRD BKG-10, FARE-5). */
export function BookingTermsNote({ terms }: { terms: BookingTerms }) {
  const { t } = useBookT();
  const c = terms.cancellation;
  const b = terms.business;
  const g = b.grievanceOfficer;
  return (
    <section className="dcard stack-tight" data-testid="book-terms-note">
      <h2>{t('cancelTermsTitle')}</h2>
      {c.afterAssignedPaise === 0 && c.afterArrivedPaise === 0 ? (
        <p>{t('cancelTermsNoFee')}</p>
      ) : (
        <ul className="book-goods">
          <li>{t('cancelTermsFree', { min: c.graceMinutes })}</li>
          {c.afterAssignedPaise > 0 && <li>{t('cancelTermsAssigned', { amount: formatPaise(c.afterAssignedPaise) })}</li>}
          {c.afterArrivedPaise > 0 && <li>{t('cancelTermsArrived', { amount: formatPaise(c.afterArrivedPaise) })}</li>}
          {c.operatorCancelCredit && <li>{t('cancelTermsOperator')}</li>}
        </ul>
      )}
      <h2>{t('operatorTitle')}</h2>
      <p className="small">
        <strong>{b.legalName}</strong>
        {b.gstin && <> · GSTIN {b.gstin}</>}
        {b.address && (
          <>
            <br />
            {b.address}
          </>
        )}
      </p>
      {g && <p className="muted small">{t('grievanceOfficer', { contact: contactLine(g) })}</p>}
    </section>
  );
}

export function Field({ label, value, onChange, error, testId, ...rest }: { label: string; value: string; onChange: (v: string) => void; error?: string; testId?: string; inputMode?: 'tel' | 'numeric'; maxLength?: number; multiline?: boolean }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {rest.multiline ? (
        <textarea className="input" rows={2} value={value} maxLength={rest.maxLength} onChange={(e) => onChange(e.target.value)} data-testid={testId} />
      ) : (
        <input className="input" value={value} inputMode={rest.inputMode} maxLength={rest.maxLength} onChange={(e) => onChange(e.target.value)} data-testid={testId} />
      )}
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}

export function BookingDetailsStep({ sent, quote, found, onBack }: { sent: QuoteBody; quote: BookingQuote; found?: { pickup: string | null; drop: string | null }; onBack: (why?: string) => void }) {
  const { t } = useBookT();
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const rules = useBookingRules();
  // Addresses the maps provider found start the form; the customer adds the shop number or landmark (task L17).
  const [f, setF] = useState<DetailsForm>(() => ({ ...BLANK, pickupAddress: found?.pickup ?? '', dropAddress: found?.drop ?? '' }));
  const [errors, setErrors] = useState<FormErrors<DetailsForm>>({});
  const [materialWord, setMaterialWord] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<{ orderId: string; orderNo: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const onlineOffered = quote.paymentModes?.includes('ONLINE') ?? false;
  const [payer, setPayer] = useState<Payer>('CASH');
  const set = <K extends keyof DetailsForm>(k: K, v: DetailsForm[K]) => setF((prev) => ({ ...prev, [k]: v }));
  const err = (k: keyof DetailsForm) => (errors[k] ? t(errors[k]) : undefined);

  // The declared value and carrier's risk are the ones this price was asked with, never the trip form read again later.
  // Whether the price has expired is the server's to say (QUOTE_EXPIRED): a phone clock that is off must not block booking.
  async function book(confirmDuplicate = false) {
    if (!rules.data) return;
    const r = orderBody(f, quote, { goodsVersion: rules.data.restrictedGoods.version, declaredValueRupees: sent.declaredValueRupees, carrierRisk: sent.carrierRisk, confirmDuplicate, payOnline: onlineOffered && payer === 'ONLINE', receiverPays: payer === 'RECEIVER' });
    setErrors(r.errors ?? {});
    setMaterialWord(null);
    if (!r.body) return;
    setBusy(true);
    setProblem(null);
    let leaving = false;
    try {
      const order = await api.post<BookingOrder>('/booking/orders', r.body);
      await queryClient.invalidateQueries({ queryKey: ['booking-orders'] });
      await queryClient.invalidateQueries({ queryKey: ['booking-me'] });
      toast.success(`${t('booked')}: ${order.orderNo}`);
      // An online booking goes straight to the checkout; if it cannot open, the booking page has the pay button.
      if (order.paymentMode === 'ONLINE') {
        const why = await openCheckout(order.id, t);
        // The page is going to the checkout: keep the button off so the booking is not made twice.
        if (!why) {
          leaving = true;
          return;
        }
        toast.error(why);
      }
      navigate(`/book/bookings/${order.id}`);
    } catch (e) {
      handleRefusal(e);
    } finally {
      if (!leaving) setBusy(false);
    }
  }

  function handleRefusal(e: unknown) {
    const code = e instanceof ApiError ? e.code : '';
    if (code === 'POSSIBLE_DUPLICATE') {
      const orderId = detail<string>(e, 'orderId');
      const orderNo = detail<string>(e, 'orderNo');
      if (orderId && orderNo) return setDuplicate({ orderId, orderNo });
    }
    // The server's amount is before GST, so it is not shown against the total the card showed; a new quote shows it whole.
    if (code === 'PRICE_CHANGED') return onBack(t('priceChanged'));
    if (code === 'QUOTE_EXPIRED' || code === 'QUOTE_USED') return onBack(t(code === 'QUOTE_USED' ? 'err_QUOTE_USED' : 'err_QUOTE_EXPIRED'));
    if (code === 'GOODS_TERMS_OUTDATED') {
      set('goodsAccepted', false);
      void rules.refetch();
      return setProblem(t('goodsOutdated'));
    }
    if (code === 'RESTRICTED_GOODS') return setMaterialWord(detail<string>(e, 'word') ?? f.material);
    const key = errorKey(e);
    setProblem(key ? t(key) : errorMessage(e));
  }

  const goods = rules.data?.restrictedGoods;
  return (
    <div className="stack">
      <QuoteCard quote={quote} />
      <button type="button" className="btn btn-block" onClick={() => onBack()}>
        {t('changeTrip')}
      </button>
      <form
        noValidate
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void book();
        }}
      >
        <h2>{t('detailsTitle')}</h2>
        <Field label={t('pickupName')} value={f.pickupName} onChange={(v) => set('pickupName', v)} error={err('pickupName')} maxLength={160} testId="book-pickup-name" />
        <Field label={t('pickupAddress')} value={f.pickupAddress} onChange={(v) => set('pickupAddress', v)} error={err('pickupAddress')} maxLength={300} multiline testId="book-pickup-address" />
        <Field label={t('dropName')} value={f.dropName} onChange={(v) => set('dropName', v)} error={err('dropName')} maxLength={160} testId="book-drop-name" />
        <Field label={t('dropAddress')} value={f.dropAddress} onChange={(v) => set('dropAddress', v)} error={err('dropAddress')} maxLength={300} multiline testId="book-drop-address" />
        <Field label={t('consigneePhone')} value={f.consigneePhone} onChange={(v) => set('consigneePhone', v)} error={err('consigneePhone')} inputMode="tel" maxLength={16} testId="book-consignee" />
        <Field
          label={t('material')}
          value={f.material}
          onChange={(v) => { set('material', v); setMaterialWord(null); }}
          error={materialWord ? t('restrictedWord', { word: materialWord }) : err('material')}
          maxLength={160}
          testId="book-material"
        />
        <Field label={t('packages')} value={f.packages} onChange={(v) => set('packages', v)} error={err('packages')} inputMode="numeric" maxLength={6} />
        <Field label={t('notes')} value={f.notes} onChange={(v) => set('notes', v)} error={err('notes')} maxLength={500} multiline />
        <fieldset className={errors.goodsAccepted ? 'fieldset field-invalid' : 'fieldset'}>
          <legend>{t('restrictedTitle')}</legend>
          {goods ? (
            <ul className="book-goods" data-testid="book-restricted">
              {goods.items.map((g) => (
                <li key={g.code}>{g.name}</li>
              ))}
            </ul>
          ) : (
            <p>{rules.isError ? errorMessage(rules.error) : t('loading')}</p>
          )}
          {/* The customer ticks this themselves; it is never ticked for them. */}
          <label className="check">
            <input type="checkbox" checked={f.goodsAccepted} onChange={(e) => set('goodsAccepted', e.target.checked)} data-testid="book-accept-goods" />
            <span>{t('acceptGoods')}</span>
          </label>
          {err('goodsAccepted') && <p className="field-error">{err('goodsAccepted')}</p>}
        </fieldset>
        <PayChoice value={payer} onChange={setPayer} onlineOffered={onlineOffered} receiverOffered={quote.earlierCancellationsPaise <= 0} />
        {rules.data && <BookingTermsNote terms={rules.data} />}
        {problem && (
          <p className="text-error" role="alert" data-testid="book-order-error">
            {problem}
          </p>
        )}
        <button type="submit" className="btn btn-primary btn-big btn-block" disabled={busy || !rules.data} data-testid="book-confirm">
          {t('confirmBooking')} · {formatPaise(quote.totalPayablePaise)}
        </button>
      </form>
      {duplicate && (
        <Modal title={t('duplicateTitle')} onClose={() => setDuplicate(null)}>
          <p>{t('duplicateText', { orderNo: duplicate.orderNo })}</p>
          <div className="stack-tight">
            <button type="button" className="btn btn-big btn-block" onClick={() => navigate(`/book/bookings/${duplicate.orderId}`)}>
              {t('viewExisting')}
            </button>
            <button type="button" className="btn btn-primary btn-big btn-block" disabled={busy} onClick={() => { setDuplicate(null); void book(true); }} data-testid="book-second">
              {t('bookAnother')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
