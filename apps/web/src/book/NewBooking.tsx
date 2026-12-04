import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { bpsToPercent } from '../lib/money';
import { type QuoteBody, type QuoteForm, errorKey, quoteBody, type FormErrors } from './booking';
import { BookingDetailsStep } from './Details';
import { LocationField } from './LocationField';
import { type Place, fromPlace, refill } from './places';
import { useBookT } from './strings';
import { useBookingRules } from './Terms';
import type { BookingQuote, BookingVehicleType } from './types';

const BLANK: QuoteForm = { pickup: null, drop: null, pickupPincode: '', dropPincode: '', weightKg: '', vehicleType: '', helpers: '', when: 'NOW', at: '', declaredValue: '', carrierRisk: false };

function VehiclePicker({ when, value, onChange }: { when: QuoteForm['when']; value: string; onChange: (code: string) => void }) {
  const { t } = useBookT();
  const serviceType = when === 'LATER' ? 'CITY_SCHEDULED' : 'CITY_ON_DEMAND';
  const types = useQuery({ queryKey: ['booking-vehicle-types', serviceType], queryFn: () => api.get<BookingVehicleType[]>('/booking/vehicle-types', { serviceType }) });
  return (
    <fieldset className="fieldset">
      <legend>{t('vehicleType')}</legend>
      <div className="book-vehicles" role="radiogroup">
        <label className={value === '' ? 'book-vehicle book-vehicle-on' : 'book-vehicle'}>
          <input type="radio" name="vehicle" checked={value === ''} onChange={() => onChange('')} />
          <span className="book-vehicle-name">{t('anyVehicle')}</span>
        </label>
        {types.data?.map((v) => (
          <label key={v.code} className={value === v.code ? 'book-vehicle book-vehicle-on' : 'book-vehicle'} data-testid={`vehicle-${v.code}`}>
            <input type="radio" name="vehicle" checked={value === v.code} onChange={() => onChange(v.code)} />
            {v.photoPath && <img src={`/api/v1${v.photoPath}`} alt="" width="72" height="48" loading="lazy" />}
            <span className="book-vehicle-name">{v.name}</span>
            <span className="muted small">{t('payload', { kg: v.payloadKg.toLocaleString('en-IN') })}</span>
          </label>
        ))}
      </div>
      {types.isError && <p className="text-error">{errorMessage(types.error)}</p>}
    </fieldset>
  );
}

/** The addresses the maps provider found for the two ends, to start the details step with. */
export interface FoundAddresses {
  pickup: string | null;
  drop: string | null;
}

function TripStep({ initial, onQuoted, onAddress }: { initial: QuoteForm; onQuoted: (form: QuoteForm, sent: QuoteBody, quote: BookingQuote) => void; onAddress: (end: 'pickup' | 'drop', address: string | null) => void }) {
  const { t } = useBookT();
  const rules = useBookingRules();
  const [f, setF] = useState<QuoteForm>(initial);
  const [errors, setErrors] = useState<FormErrors<QuoteForm>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof QuoteForm>(k: K, v: QuoteForm[K]) => setF((prev) => ({ ...prev, [k]: v }));
  const err = (k: keyof QuoteForm) => (errors[k] ? t(errors[k]) : undefined);
  const riskOffered = rules.data?.liability.carrierRiskOffered ?? false;
  /** The PIN codes last filled from a place, so a typed one is never replaced. */
  const filledPin = useRef<Record<'pickup' | 'drop', string | null>>({ pickup: null, drop: null });
  /**
   * A place found for one end: its PIN code fills the field, and its address is kept for the details step. Null (the
   * point moved and no address is known yet) lets go of both.
   */
  const placed = (end: 'pickup' | 'drop') => (p: Place | null) => {
    const found = p ? fromPlace(p) : null;
    const key = end === 'pickup' ? 'pickupPincode' : 'dropPincode';
    const last = filledPin.current[end];
    const next = found?.pincode ?? '';
    filledPin.current[end] = next || null;
    setF((prev) => ({ ...prev, [key]: refill(prev[key], last, next) }));
    onAddress(end, found?.address ?? null);
  };

  async function submit() {
    const r = quoteBody({ ...f, carrierRisk: riskOffered && f.carrierRisk });
    setErrors(r.errors ?? {});
    if (!r.body) return;
    setBusy(true);
    setProblem(null);
    try {
      onQuoted(f, r.body, await api.post<BookingQuote>('/booking/quotes', r.body));
    } catch (e) {
      const key = errorKey(e);
      setProblem(key ? t(key) : errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void submit();
      }}
    >
      <h1>{t('bookTitle')}</h1>
      <LocationField label={t('pickupPoint')} value={f.pickup} onChange={(p) => set('pickup', p)} onPlace={placed('pickup')} error={err('pickup')} testId="book-pickup" />
      <label className="field">
        <span className="field-label">{t('pincode')}</span>
        <input className="input" inputMode="numeric" maxLength={6} value={f.pickupPincode} onChange={(e) => set('pickupPincode', e.target.value.replace(/\D/g, ''))} data-testid="book-pickup-pin" />
        {err('pickupPincode') && <span className="field-error">{err('pickupPincode')}</span>}
      </label>
      <LocationField label={t('dropPoint')} value={f.drop} onChange={(p) => set('drop', p)} onPlace={placed('drop')} near={f.pickup} error={err('drop')} testId="book-drop" />
      <label className="field">
        <span className="field-label">{t('pincode')}</span>
        <input className="input" inputMode="numeric" maxLength={6} value={f.dropPincode} onChange={(e) => set('dropPincode', e.target.value.replace(/\D/g, ''))} data-testid="book-drop-pin" />
        {err('dropPincode') && <span className="field-error">{err('dropPincode')}</span>}
      </label>
      <fieldset className="fieldset">
        <legend>{t('when')}</legend>
        <div className="book-row">
          {(['NOW', 'LATER'] as const).map((w) => (
            <label key={w} className="check">
              <input type="radio" name="when" checked={f.when === w} onChange={() => set('when', w)} data-testid={`book-when-${w}`} />
              <span>{t(w === 'NOW' ? 'now' : 'later')}</span>
            </label>
          ))}
        </div>
        {f.when === 'LATER' && (
          <label className="field">
            <span className="field-label">{t('pickupTime')}</span>
            <input className="input" type="datetime-local" value={f.at} onChange={(e) => set('at', e.target.value)} />
            {err('at') && <span className="field-error">{err('at')}</span>}
          </label>
        )}
      </fieldset>
      <VehiclePicker when={f.when} value={f.vehicleType} onChange={(code) => set('vehicleType', code)} />
      <div className="form-grid">
        <label className="field">
          <span className="field-label">{t('weightKg')}</span>
          <input className="input" inputMode="numeric" value={f.weightKg} onChange={(e) => set('weightKg', e.target.value)} data-testid="book-weight" />
          {err('weightKg') && <span className="field-error">{err('weightKg')}</span>}
        </label>
        <label className="field">
          <span className="field-label">{t('helpers')}</span>
          <input className="input" inputMode="numeric" value={f.helpers} placeholder="0" onChange={(e) => set('helpers', e.target.value)} />
          {err('helpers') && <span className="field-error">{err('helpers')}</span>}
        </label>
      </div>
      <label className="field">
        <span className="field-label">{t('declaredValue')}</span>
        <input className="input" inputMode="numeric" value={f.declaredValue} onChange={(e) => set('declaredValue', e.target.value)} />
        <span className="hint">{t('declaredHint')}</span>
        {err('declaredValue') && <span className="field-error">{err('declaredValue')}</span>}
      </label>
      {/* Carrier's risk is offered only once a rate is set, and never ticked for the customer (BKG-12). */}
      {riskOffered && rules.data && (
        <label className="check">
          <input type="checkbox" checked={f.carrierRisk} onChange={(e) => set('carrierRisk', e.target.checked)} />
          <span>{t('carrierRisk', { rate: bpsToPercent(rules.data.liability.carrierRiskRateBps) })}</span>
        </label>
      )}
      {problem && (
        <p className="text-error" role="alert" data-testid="book-quote-error">
          {problem}
        </p>
      )}
      <button type="submit" className="btn btn-primary btn-big btn-block" disabled={busy} data-testid="book-get-price">
        {t('getPrice')}
      </button>
    </form>
  );
}

/** Book a vehicle (PRD BKG-2, BKG-3): the trip and its price first, then who and where exactly. */
export function NewBooking() {
  const [trip, setTrip] = useState<QuoteForm>(BLANK);
  const [quoted, setQuoted] = useState<{ sent: QuoteBody; quote: BookingQuote } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [found, setFound] = useState<FoundAddresses>({ pickup: null, drop: null });
  if (!quoted) {
    return (
      <>
        {notice && (
          <p className="text-error" role="alert">
            {notice}
          </p>
        )}
        <TripStep
          initial={trip}
          onQuoted={(form, sent, quote) => {
            setTrip(form);
            setQuoted({ sent, quote });
            setNotice(null);
          }}
          onAddress={(end, address) => setFound((prev) => ({ ...prev, [end]: address }))}
        />
      </>
    );
  }
  return (
    <BookingDetailsStep
      sent={quoted.sent}
      quote={quoted.quote}
      found={found}
      onBack={(why) => {
        setQuoted(null);
        setNotice(why ?? null);
      }}
    />
  );
}
