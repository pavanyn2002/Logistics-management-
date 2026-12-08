import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api } from '../lib/api';
import { type DoorMode, type TripCod, type TripFare, stillToTake, upiRefError } from '../lib/cod';
import { useLang } from '../lib/i18n';
import { formatPaise } from '../lib/money';
import type { TripDetail, TripStatus } from '../lib/types';
import { Button, SelectField, TextField, useAction } from '../ui';
import { DriverError } from './errors';

/** States in which the driver is at the drop with the goods: the only time money for the goods is taken. */
const AT_DROP: TripStatus[] = ['AT_DROP', 'UNLOADED'];
/** States in which a cash fare paid by the sender can be taken: once the goods are loaded, as the server allows. */
const FARE_LIVE: TripStatus[] = ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED'];

/** One payment the driver takes: the amount is fixed by the order; the driver says how it was paid. */
function TakePayment({ title, amountPaise, testId, onTake }: { title: string; amountPaise: number; testId: string; onTake: (mode: DoorMode, reference?: string) => Promise<unknown> }) {
  const { t } = useLang();
  const [mode, setMode] = useState<DoorMode>('CASH');
  const [reference, setReference] = useState('');
  const [tried, setTried] = useState(false);
  const ref = reference.replace(/\s/g, '');
  const refError = mode === 'UPI' ? upiRefError(reference) : undefined;
  const take = useAction(() => onTake(mode, mode === 'UPI' ? ref : undefined), { success: t('doorTaken') });
  return (
    <form
      noValidate
      className="dstack"
      data-testid={testId}
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (refError) return;
        take.run();
      }}
    >
      <p>
        {title}: <strong>{formatPaise(amountPaise)}</strong>
      </p>
      <SelectField
        label={t('doorMode')} value={mode} onChange={(e) => setMode(e.target.value as DoorMode)}
        options={[{ value: 'CASH', label: t('doorCash') }, { value: 'UPI', label: t('doorUpi') }]} data-testid={`${testId}-mode`}
      />
      {mode === 'UPI' && (
        <TextField
          label={t('doorUpiRef')} hint={t('doorUpiRefHint')} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={40} autoComplete="off"
          error={tried ? refError : undefined} data-testid={`${testId}-ref`}
        />
      )}
      <DriverError error={take.error} />
      <Button type="submit" className="btn btn-primary btn-block" pending={take.pending} data-testid={`${testId}-save`}>
        {t('doorTake').replace('{amount}', formatPaise(amountPaise))}
      </Button>
    </form>
  );
}

/**
 * The server already holds this payment: an earlier try got through and only its answer was lost. It is taken, so the
 * card shows it as taken instead of an error.
 */
const orAlreadyTaken = (sent: Promise<unknown>): Promise<unknown> =>
  sent.catch((err: unknown) => {
    if (!(err instanceof ApiError && err.code === 'ALREADY_COLLECTED')) throw err;
    return null;
  });

/** Hands cash back to a receiver who refused the goods after paying, so the delivery can then be reported as failed. */
function GiveBack({ path, testId }: { path: string; testId: string }) {
  const { t } = useLang();
  const back = useAction(() => api.post(path, {}), { success: t('doorGivenBack') });
  return (
    <>
      <Button className="btn btn-small" pending={back.pending} onClick={() => back.run()} data-testid={testId}>
        {t('doorGiveBack')}
      </Button>
      <DriverError error={back.error} />
    </>
  );
}

/**
 * Money the driver takes at the door (PRD BKG-13, BKG-14; L35): the goods' value for the sender, and the fare when the
 * receiver pays it. Both must be taken before the proof of delivery; the server refuses it otherwise.
 */
export function DoorPayments({ trip }: { trip: TripDetail }) {
  const { t } = useLang();
  const cod = useQuery({ queryKey: ['trip-cod', trip.id], queryFn: () => api.get<TripCod>(`/trips/${trip.id}/cod`), retry: false });
  const fare = useQuery({ queryKey: ['trip-cash', trip.id], queryFn: () => api.get<TripFare>(`/trips/${trip.id}/cash`), retry: false });
  const atDrop = AT_DROP.includes(trip.status);
  const due = stillToTake(cod.data, fare.data);
  // A cash fare the sender pays (not at the drop) can be taken once the goods are loaded.
  const senderFare = fare.data && fare.data.paymentMode === 'CASH' && !fare.data.atDrop && fare.data.toCollectPaise && !fare.data.collection && FARE_LIVE.includes(trip.status) ? fare.data.toCollectPaise : 0;
  const fareNow = atDrop ? due.farePaise || senderFare : senderFare;
  const taken = [
    cod.data?.collection ? { key: 'cod', text: t('doorGoods'), c: cod.data.collection, refund: `/trips/${trip.id}/cod/refund` } : null,
    fare.data?.collection ? { key: 'fare', text: t('doorFare'), c: fare.data.collection, refund: fare.data.atDrop ? `/trips/${trip.id}/cash/refund` : null } : null,
  ].filter(
    (x): x is NonNullable<typeof x> => x !== null,
  );
  if (due.codPaise === 0 && due.farePaise === 0 && senderFare === 0 && taken.length === 0) return null;
  return (
    <section className="dcard" data-testid="door-payments">
      <h2 className="dh2">{t('doorTitle')}</h2>
      {!atDrop && (due.codPaise > 0 || due.farePaise > 0) && (
        <p className="muted" data-testid="door-later">
          {t('doorAtDrop').replace('{amount}', formatPaise(due.codPaise + due.farePaise))}
        </p>
      )}
      {atDrop && due.codPaise > 0 && (
        <TakePayment
          title={t('doorGoods')} amountPaise={due.codPaise} testId="door-cod"
          onTake={(mode, reference) => orAlreadyTaken(api.post(`/trips/${trip.id}/cod`, { amountPaise: due.codPaise, mode, ...(reference ? { reference } : {}) }))}
        />
      )}
      {fareNow > 0 && (
        <TakePayment
          title={t('doorFare')} amountPaise={fareNow} testId="door-fare"
          onTake={(mode, reference) => orAlreadyTaken(api.post(`/trips/${trip.id}/cash`, { amountPaise: fareNow, mode, ...(reference ? { reference } : {}) }))}
        />
      )}
      {taken.map((x) => (
        <p key={x.key} className="small" data-testid={`door-taken-${x.key}`}>
          ✓ {x.text}: {formatPaise(x.c.amountPaise)} {x.c.mode === 'UPI' ? t('doorByUpi') : t('doorInCash')}{' '}
          {/* Cash the driver still holds goes back by hand; a UPI payment is refunded by the office. */}
          {atDrop && x.refund && x.c.mode !== 'UPI' && <GiveBack path={x.refund} testId={`door-give-back-${x.key}`} />}
        </p>
      ))}
      {(due.codPaise > 0 || due.farePaise > 0) && <p className="muted small">{t('doorBeforePod')}</p>}
    </section>
  );
}
