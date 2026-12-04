import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { ApiError, api, errorMessage } from '../lib/api';
import { fmtDateTimeIn } from '../lib/format';
import { formatPaise } from '../lib/money';
import { Modal, useToast } from '../ui';
import type { FormErrors } from './booking';
import { Field } from './Details';
import { dropChangeBody, dropErrorKey, priceChangeKey, type DropChangeForm, type DropChangeView } from './dropChange';
import { LocationField } from './LocationField';
import { fromPlace, refill } from './places';
import { useBookT } from './strings';
import type { BookingOrder } from './types';

const BLANK: DropChangeForm = { dropName: '', dropAddress: '', dropPincode: '', point: null, consigneePhone: '' };
/** Refusals that mean the shown price is gone: the customer asks for a new one. */
const PRICE_GONE = ['DROP_CHANGE_EXPIRED', 'DROP_CHANGE_CLOSED', 'DROP_CHANGE_STALE'];

/** A new drop for a same-city booking: the new price is shown first and nothing changes until the customer accepts it. */
export function ChangeDrop({ order }: { order: BookingOrder }) {
  const { t, lang } = useBookT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<DropChangeForm>(BLANK);
  const [errors, setErrors] = useState<FormErrors<DropChangeForm>>({});
  const [change, setChange] = useState<DropChangeView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The address last filled from the maps provider, replaced by the next one only if the customer kept it. */
  const suggested = useRef<{ address: string | null; pincode: string | null }>({ address: null, pincode: null });
  // Counts edits and closes: a price that comes back after either is for a drop no longer on screen, and is dropped.
  const seq = useRef(0);
  const err = (k: keyof DropChangeForm) => (errors[k] ? t(errors[k]) : undefined);
  // Any edit after the price was shown asks for the price again.
  const set = <K extends keyof DropChangeForm>(k: K, v: DropChangeForm[K]) => {
    seq.current += 1;
    setForm((f) => ({ ...f, [k]: v }));
    setChange(null);
  };
  const explain = (e: unknown) => {
    const key = dropErrorKey(e);
    setProblem(key ? t(key) : errorMessage(e));
  };
  const close = () => {
    seq.current += 1;
    suggested.current = { address: null, pincode: null };
    setOpen(false);
    setForm(BLANK);
    setErrors({});
    setChange(null);
    setProblem(null);
  };

  const ask = async () => {
    const r = dropChangeBody(form, order.dropLat != null);
    setErrors(r.errors ?? {});
    if (!r.body) return;
    const mine = ++seq.current;
    setBusy(true);
    setProblem(null);
    try {
      const priced = await api.post<DropChangeView>(`/booking/orders/${order.id}/drop-change`, r.body);
      if (mine === seq.current) setChange(priced);
    } catch (e) {
      if (mine === seq.current) explain(e);
    } finally {
      setBusy(false);
    }
  };

  const accept = async (c: DropChangeView) => {
    setBusy(true);
    setProblem(null);
    try {
      await api.post(`/booking/orders/${order.id}/drop-change/${c.id}/accept`);
      await queryClient.invalidateQueries({ queryKey: ['booking-orders'] });
      toast.success(t('dropChanged'));
      close();
    } catch (e) {
      if (e instanceof ApiError && PRICE_GONE.includes(e.code)) setChange(null);
      explain(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" className="btn btn-block" onClick={() => setOpen(true)} data-testid="book-change-drop">
        {t('changeDrop')}
      </button>
      {open && (
        <Modal title={t('changeDrop')} onClose={close}>
          <div className="stack">
            <p className="muted">{t('changeDropHint')}</p>
            <LocationField
              label={t('newDropPoint')}
              value={form.point}
              onChange={(p) => set('point', p)}
              onPlace={(p) => {
                // Decided against the form as it is when the answer lands, so what the customer typed meanwhile stays.
                const found = p ? fromPlace(p) : null;
                const last = suggested.current;
                suggested.current = { address: found?.address ?? null, pincode: found?.pincode ?? null };
                seq.current += 1;
                setChange(null);
                setForm((f) => ({
                  ...f,
                  dropAddress: refill(f.dropAddress, last.address, found?.address ?? ''),
                  dropPincode: refill(f.dropPincode, last.pincode, found?.pincode ?? ''),
                }));
              }}
              error={err('point')}
              testId="book-new-drop"
            />
            <Field label={t('dropName')} value={form.dropName} onChange={(v) => set('dropName', v)} error={err('dropName')} maxLength={160} testId="book-new-drop-name" />
            <Field label={t('dropAddress')} value={form.dropAddress} onChange={(v) => set('dropAddress', v)} error={err('dropAddress')} maxLength={300} multiline testId="book-new-drop-address" />
            <Field label={t('pincode')} value={form.dropPincode} onChange={(v) => set('dropPincode', v)} error={err('dropPincode')} inputMode="numeric" maxLength={6} />
            <Field label={t('receiverPhoneNew')} value={form.consigneePhone} onChange={(v) => set('consigneePhone', v)} error={err('consigneePhone')} inputMode="tel" maxLength={16} />
            {change && (
              <div className="dcard" data-testid="book-drop-price">
                <p>
                  <strong>{change.drop.dropName}</strong>, {change.drop.dropAddress}
                </p>
                <p>{t('dropPriceLine', { from: formatPaise(change.oldPricePaise), to: formatPaise(change.newPricePaise) })}</p>
                <p>
                  <strong>{t(priceChangeKey(change.differencePaise), { amount: formatPaise(Math.abs(change.differencePaise)) })}</strong>
                </p>
                <p className="muted small">{t('dropValidUntil', { time: fmtDateTimeIn(change.expiresAt, lang) })}</p>
              </div>
            )}
            {problem && <p className="text-error">{problem}</p>}
            {change ? (
              <button type="button" className="btn btn-primary btn-big btn-block" disabled={busy} onClick={() => void accept(change)} data-testid="book-drop-accept">
                {t('acceptNewDrop')}
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-big btn-block" disabled={busy} onClick={() => void ask()} data-testid="book-drop-quote">
                {t('seeNewPrice')}
              </button>
            )}
            <button type="button" className="btn btn-big btn-block" onClick={close}>
              {t('back')}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
