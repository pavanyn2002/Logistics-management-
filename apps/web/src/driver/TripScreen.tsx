import { useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { fileError, shrinkImage } from '../files';
import { ApiError, api, errorMessage } from '../lib/api';
import { RE, fmtDateTime, label, localInputToIso, mapsUrl } from '../lib/format';
import { useLang, type Key } from '../lib/i18n';
import { en } from '../lib/i18n/en';
import { bpsToPercent, formatPaise, parseRupees } from '../lib/money';
import { ACTIVE_TRIP_STATUSES, ARRIVAL_STATUSES, type TripDetail, type TripMessages, type TripStatus } from '../lib/types';
import { Button, ErrorBanner, Modal, SelectField, TextAreaField, TextField, useAction } from '../ui';
import { currentPosition } from './geo';
import { StatusPill } from './Trips';

const GO_KEY: Partial<Record<TripStatus, Key>> = {
  AT_PICKUP: 'go_AT_PICKUP',
  LOADED: 'go_LOADED',
  IN_TRANSIT: 'go_IN_TRANSIT',
  AT_DROP: 'go_AT_DROP',
  UNLOADED: 'go_UNLOADED',
  RETURNED: 'go_RETURNED',
};

/** The driver's own words for a refusal the server explains in English (L21); null for anything else. */
function useDriverError() {
  const { t } = useLang();
  return (err: unknown): string | null => {
    if (!(err instanceof ApiError)) return null;
    const key = `err_${err.code}`;
    if (!Object.hasOwn(en, key)) return null;
    const left = (err.details as { attemptsLeft?: number } | undefined)?.attemptsLeft;
    return `${t(key as Key)}${typeof left === 'number' ? ` ${t('attemptsLeft').replace('{n}', String(left))}` : ''}`;
  };
}

function DriverError({ error }: { error: unknown }) {
  const own = useDriverError()(error);
  if (!error) return null;
  if (!own) return <ErrorBanner error={error} />;
  return (
    <div className="banner banner-error" role="alert" data-testid="driver-error">
      <div>{own}</div>
    </div>
  );
}

function Place({ title, name, address, city, phone, lat, lng }: { title: string; name: string; address: string; city: string; phone?: string | null; lat?: number | null; lng?: number | null }) {
  const { t } = useLang();
  // Exact coordinates when the office recorded them, otherwise a search for the address.
  const maps = lat != null && lng != null ? mapsUrl(lat, lng) : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name}, ${address}, ${city}`)}`;
  return (
    <div className="dplace">
      <div className="dplace-title">{title}</div>
      <div className="dplace-name">{name}</div>
      <div className="muted">
        {address}, {city}
      </div>
      <a href={maps} target="_blank" rel="noopener noreferrer" className="dmaps">
        {t('openMaps')}
      </a>
      {phone && (
        <a href={`tel:${phone}`} className="btn btn-big dcall">
          {t('call')} {phone}
        </a>
      )}
    </div>
  );
}

function NextStep({ trip }: { trip: TripDetail }) {
  const { t } = useLang();
  const next = trip.allowedTransitions.find((s) => s !== 'CANCELLED');
  const [code, setCode] = useState('');
  const [tried, setTried] = useState(false);
  const needsCode = next === 'LOADED' && !!trip.pickupCode?.required;
  const locked = needsCode && trip.pickupCode?.attemptsLeft === 0;
  const go = useAction(
    async (to: TripStatus) => {
      // An arrival is checked against the site, so it needs a fresh fix (L21); other steps attach one if there is one.
      const pos = await currentPosition(ARRIVAL_STATUSES.includes(to) ? 30_000 : 60_000);
      return api.post(`/trips/${trip.id}/transition`, {
        to,
        ...(pos ? { lat: pos.lat, lng: pos.lng, positionAt: new Date(pos.at).toISOString() } : {}),
        ...(needsCode ? { code } : {}),
      });
    },
    { success: t('statusUpdated'), onSuccess: () => setCode('') },
  );
  if (!next) return null;
  const needsEway = next === 'LOADED' && trip.ewayRequired && !trip.ewayBillNo;
  const key = GO_KEY[next];
  const codeError = needsCode && !/^\d{4}$/.test(code) ? t('pickupCodeInvalid') : undefined;
  const run = () => {
    setTried(true);
    if (!codeError) go.run(next);
  };
  return (
    <div className="dnext">
      {needsCode && !locked && (
        <TextField
          label={t('pickupCode')}
          hint={t('pickupCodeHint')}
          inputMode="numeric"
          autoComplete="off"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
          error={tried ? codeError : undefined}
          data-testid="pickup-code"
        />
      )}
      {locked && <p className="text-error" data-testid="pickup-locked">{t('pickupCodeLocked')}</p>}
      <DriverError error={go.error} />
      <Button className="btn btn-primary btn-huge btn-block" pending={go.pending} disabled={needsEway || locked} onClick={run} data-testid="next-step" data-next={next}>
        {key ? t(key) : label(next)}
      </Button>
      {needsEway && <p className="muted">{t('ewayNeeded')}</p>}
    </div>
  );
}

function Eway({ trip }: { trip: TripDetail }) {
  const { t } = useLang();
  const [number, setNumber] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [tried, setTried] = useState(false);
  const save = useAction(() => api.post(`/trips/${trip.id}/eway-bill`, { number, ...(validUntil && localInputToIso(validUntil) ? { validUntil: localInputToIso(validUntil) } : {}) }), { success: t('ewaySaved') });
  // The office works out validity from the distance; only ask the driver when there is none.
  const askValidity = !trip.order.distanceKm || (save.error instanceof ApiError && save.error.code === 'VALIDITY_REQUIRED');
  const bad = !RE.eway.test(number);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!bad) save.run();
  };
  return (
    <section className="dcard dcard-warn" data-testid="driver-eway">
      <h2 className="dh2">{t('ewayTitle')}</h2>
      <p>{t('ewayNeeded')}</p>
      <form onSubmit={submit} noValidate className="dstack">
        <TextField label={t('ewayNumber')} inputMode="numeric" value={number} onChange={(e) => setNumber(e.target.value.replace(/\D/g, '').slice(0, 12))} error={tried && bad ? t('ewayInvalid') : undefined} />
        {askValidity && <TextField label={t('ewayValidUntil')} type="datetime-local" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} hint={t('ewayValidUntilHint')} />}
        <ErrorBanner error={save.error} />
        <Button type="submit" className="btn btn-primary btn-big btn-block" pending={save.pending}>
          {t('ewaySave')}
        </Button>
      </form>
    </section>
  );
}

interface Photo {
  id: string;
  name: string;
}

function PodSection({ trip }: { trip: TripDetail }) {
  const { t } = useLang();
  const [sent, setSent] = useState<{ to: string; devCode?: string } | null>(null);
  const [receiver, setReceiver] = useState('');
  const [code, setCode] = useState('');
  const [shortage, setShortage] = useState('');
  const [remarks, setRemarks] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const sendCode = useAction(() => api.post<{ sent: boolean; to: string; devCode?: string }>(`/trips/${trip.id}/pod/otp`), { success: t('podCodeSent'), onSuccess: (res) => setSent({ to: res.to, devCode: res.devCode }) });
  const submitPod = useAction(
    () =>
      api.post(`/trips/${trip.id}/pod`, {
        receiverName: receiver.trim(),
        ...(code ? { otp: code } : {}),
        ...(photos.length ? { fileIds: photos.map((p) => p.id) } : {}),
        ...(shortage.trim() ? { shortageNote: shortage.trim() } : {}),
        ...(remarks.trim() ? { remarks: remarks.trim() } : {}),
      }),
    { success: t('podSubmitted') },
  );

  const onFiles = async (files: FileList | null) => {
    const file = files?.[0];
    if (fileInput.current) fileInput.current.value = '';
    if (!file) return;
    setUploadError(null);
    if (photos.length >= 10) return setUploadError(t('tooManyPhotos'));
    const problem = file.type.startsWith('image/') && file.size > 8 * 1024 * 1024 ? null : fileError(file);
    if (problem) return setUploadError(problem);
    setUploading(true);
    try {
      const small = await shrinkImage(file);
      const stored = await api.upload(small, file.name || 'pod.jpg', trip.id);
      setPhotos((p) => [...p, { id: stored.id, name: stored.originalName }]);
    } catch (err) {
      setUploadError(`${t('uploadFailed')}: ${errorMessage(err)}`);
    } finally {
      setUploading(false);
    }
  };

  const nameError = receiver.trim().length < 2 ? t('podNameNeeded') : undefined;
  const codeError = code && !RE.otp.test(code) ? t('podCodeInvalid') : undefined;
  const proofError = !code && photos.length === 0 ? t('podNeedProof') : undefined;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (nameError || codeError || proofError || uploading) return;
    submitPod.run();
  };
  // On a return the sender confirms with a code sent to the customer's number (L21).
  const hasPhone = trip.returnToSender || !!trip.order.consigneePhone;
  const ready = trip.status === 'UNLOADED' || trip.status === 'RETURNED';

  return (
    <section className="dcard" data-testid="driver-pod">
      <h2 className="dh2">{trip.returnToSender ? t('returnTitle') : t('podTitle')}</h2>
      {trip.pod?.rejectedNote && (
        <div className="banner banner-error" data-testid="pod-rejected">
          <div>
            <strong>{t('podRejected')}</strong> {trip.pod.rejectedNote}
          </div>
        </div>
      )}
      {hasPhone ? (
        <>
          <Button className="btn btn-big btn-block" pending={sendCode.pending} onClick={() => sendCode.run()}>
            {t('podSendCode')}
          </Button>
          <ErrorBanner error={sendCode.error} />
          {sent && (
            <div className="banner banner-success">
              <div>
                {t('codeSentTo')} {sent.to}
                {sent.devCode && (
                  <div>
                    {t('devCode')}{' '}
                    <strong className="dev-code" data-testid="pod-dev-code">
                      {sent.devCode}
                    </strong>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      ) : (
        <p className="muted">{t('noReceiverPhone')}</p>
      )}
      {!ready ? (
        <p className="muted">{t('podUnloadFirst')}</p>
      ) : (
        <form onSubmit={submit} noValidate className="dstack">
          <TextField label={t('podReceiver')} value={receiver} onChange={(e) => setReceiver(e.target.value)} error={tried ? nameError : undefined} maxLength={120} autoComplete="off" />
          {hasPhone && <TextField label={t('podCode')} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} error={tried ? codeError : undefined} />}
          <div className="field">
            <input ref={fileInput} id="pod-photo" className="visually-hidden" type="file" accept="image/*" capture="environment" onChange={(e) => void onFiles(e.target.files)} disabled={uploading} />
            <label htmlFor="pod-photo" className={uploading ? 'btn btn-big btn-block btn-disabled' : 'btn btn-big btn-block'}>
              {uploading ? t('podUploading') : photos.length ? t('podAddPhoto') : t('podPhoto')}
            </label>
            {uploadError && <div className="field-error">{uploadError}</div>}
            {photos.length > 0 && (
              <ul className="photo-list">
                {photos.map((p, i) => (
                  <li key={p.id}>
                    <span>
                      ✓ {i + 1}. {p.name}
                    </span>
                    <button type="button" className="link" onClick={() => setPhotos((list) => list.filter((x) => x.id !== p.id))}>
                      {t('podRemove')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <TextField label={t('podShortage')} value={shortage} onChange={(e) => setShortage(e.target.value)} maxLength={500} />
          <TextField label={t('podRemarks')} value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={500} />
          {tried && proofError && <div className="field-error">{proofError}</div>}
          <ErrorBanner error={submitPod.error} />
          <Button type="submit" className="btn btn-primary btn-huge btn-block" pending={submitPod.pending} disabled={uploading}>
            {t('podSubmit')}
          </Button>
        </form>
      )}
    </section>
  );
}

/** At the drop with nobody to take the goods (L21): after the wait, the driver says what happens to them. */
function FailedDelivery({ trip }: { trip: TripDetail }) {
  const { t } = useLang();
  const [choice, setChoice] = useState<'RETURN' | 'HOLD' | null>(null);
  const report = useAction((action: 'RETURN' | 'HOLD') => api.post(`/trips/${trip.id}/delivery-failed`, { action }), { success: t('failedDone'), onSuccess: () => setChoice(null) });
  return (
    <section className="dcard" data-testid="failed-delivery">
      <h2 className="dh2">{t('failedTitle')}</h2>
      <p className="muted small">{t('failedHint')}</p>
      <DriverError error={report.error} />
      {choice ? (
        <div className="dstack">
          <Button className="btn btn-danger btn-big btn-block" pending={report.pending} onClick={() => report.run(choice)} data-testid="failed-confirm">
            {t('failedConfirm')}
          </Button>
          <button type="button" className="btn btn-big btn-block" onClick={() => setChoice(null)} disabled={report.pending}>
            {t('cancel')}
          </button>
        </div>
      ) : (
        <div className="dstack">
          <button type="button" className="btn btn-big btn-block" onClick={() => setChoice('RETURN')} data-testid="failed-return">
            {t('failedReturn')}
          </button>
          <button type="button" className="btn btn-big btn-block" onClick={() => setChoice('HOLD')} data-testid="failed-hold">
            {t('failedHold')}
          </button>
        </div>
      )}
    </section>
  );
}

/** Where a driver may add a charge they paid for the customer (FARE-8): from arriving at the pickup to unloading. */
const PAID_LIVE: TripStatus[] = ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED'];
const PAID_KINDS = [
  { value: 'PARKING', key: 'paidParking' },
  { value: 'TOLL', key: 'paidToll' },
  { value: 'OTHER_PAID', key: 'paidOther' },
] as const;

/** Parking, a toll or another fee the driver paid for the customer, with the receipt photo (L22). */
function PaidForCustomer({ trip }: { trip: TripDetail }) {
  const { t } = useLang();
  const [kind, setKind] = useState<string>('PARKING');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [receipt, setReceipt] = useState<Photo | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const paise = parseRupees(amount);
  const add = useAction(
    () => api.post(`/trips/${trip.id}/pass-through`, { kind, amountPaise: paise, fileId: receipt?.id, ...(note.trim() ? { note: note.trim() } : {}) }),
    {
      success: t('paidAdded'),
      onSuccess: () => {
        setAmount('');
        setNote('');
        setReceipt(null);
        setTried(false);
      },
    },
  );

  const onFiles = async (files: FileList | null) => {
    const file = files?.[0];
    if (fileInput.current) fileInput.current.value = '';
    if (!file) return;
    setUploadError(null);
    const problem = file.type.startsWith('image/') ? null : (fileError(file) ?? t('paidPhotoNeeded'));
    if (problem) return setUploadError(problem);
    setUploading(true);
    try {
      const small = await shrinkImage(file);
      const stored = await api.upload(small, file.name || 'receipt.jpg', trip.id);
      setReceipt({ id: stored.id, name: stored.originalName });
    } catch (err) {
      setUploadError(`${t('uploadFailed')}: ${errorMessage(err)}`);
    } finally {
      setUploading(false);
    }
  };

  const amountError = paise == null || paise < 1 ? t('paidAmountInvalid') : undefined;
  const photoError = receipt ? undefined : t('paidPhotoNeeded');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (amountError || photoError || uploading) return;
    add.run();
  };
  return (
    <section className="dcard" data-testid="paid-for-customer">
      <h2 className="dh2">{t('paidTitle')}</h2>
      <p className="muted small">{t('paidHint')}</p>
      <form onSubmit={submit} noValidate className="dstack">
        <SelectField label={t('paidKind')} value={kind} onChange={(e) => setKind(e.target.value)} options={PAID_KINDS.map((k) => ({ value: k.value, label: t(k.key) }))} />
        <TextField label={t('paidAmount')} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={tried ? amountError : undefined} maxLength={9} autoComplete="off" data-testid="paid-amount" />
        <div className="field">
          <input ref={fileInput} id="paid-photo" className="visually-hidden" type="file" accept="image/*" capture="environment" onChange={(e) => void onFiles(e.target.files)} disabled={uploading} />
          <label htmlFor="paid-photo" className={uploading ? 'btn btn-big btn-block btn-disabled' : 'btn btn-big btn-block'}>
            {uploading ? t('podUploading') : receipt ? t('paidPhotoAgain') : t('paidPhoto')}
          </label>
          {receipt && <div className="small">✓ {receipt.name}</div>}
          {uploadError && <div className="field-error">{uploadError}</div>}
          {tried && photoError && !uploadError && <div className="field-error">{photoError}</div>}
        </div>
        <TextField label={t('paidNote')} value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
        <DriverError error={add.error} />
        <Button type="submit" className="btn btn-primary btn-big btn-block" pending={add.pending} disabled={uploading} data-testid="paid-add">
          {t('paidAdd')}
        </Button>
      </form>
    </section>
  );
}

const MESSAGE_LIVE: TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'HELD', 'RETURNING'];

/** Preset messages to the sender or receiver (L21): no typing, and nobody's number is shown. */
function QuickMessages({ trip }: { trip: TripDetail }) {
  const { t } = useLang();
  const thread = useQuery({ queryKey: ['trip-messages', trip.id], queryFn: () => api.get<TripMessages>(`/trips/${trip.id}/messages`), refetchInterval: 30_000 });
  const send = useAction((preset: string) => api.post(`/trips/${trip.id}/messages`, { preset }), { success: t('msgSent'), onSuccess: () => void thread.refetch() });
  if (!thread.data) return null;
  return (
    <section className="dcard" data-testid="quick-messages">
      <h2 className="dh2">{t('msgTitle')}</h2>
      <p className="muted small">{t('msgHint')}</p>
      {thread.data.items.length === 0 ? (
        <p className="muted">{t('msgEmpty')}</p>
      ) : (
        <ul className="plain-list msg-list">
          {thread.data.items.slice(-6).map((m) => (
            <li key={m.id} className={m.mine ? 'msg msg-mine' : 'msg'}>
              <strong>{m.mine ? t('msgYou') : m.from}:</strong> {m.text} <span className="muted small">{fmtDateTime(m.at)}</span>
            </li>
          ))}
        </ul>
      )}
      <ErrorBanner error={send.error} />
      <div className="msg-presets">
        {thread.data.presets.map((p) => (
          <button key={p.code} type="button" className="btn" disabled={send.pending} onClick={() => send.run(p.code)} data-testid={`preset-${p.code}`}>
            {p.text}
          </button>
        ))}
      </div>
    </section>
  );
}

/** Emergency button, kept apart from the routine buttons and behind a confirm step so it is not pressed by accident. */
function Sos({ trip }: { trip: TripDetail }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [done, setDone] = useState(false);
  const send = useAction(
    async () => {
      const pos = await currentPosition(120_000, 3000);
      return api.post<{ ok: boolean; controlRoomNotified: boolean }>(`/trips/${trip.id}/sos`, { ...(pos ? { lat: pos.lat, lng: pos.lng } : {}), ...(note.trim() ? { note: note.trim() } : {}) });
    },
    {
      onSuccess: () => {
        setDone(true);
        setOpen(false);
        setNote('');
      },
    },
  );
  return (
    <section className="sos" data-testid="sos">
      {done && (
        <div className="banner banner-success" role="status" data-testid="sos-done">
          <div>
            <strong>{t('sosDone')}</strong>
            <div>{t('sosDoneHint')}</div>
          </div>
        </div>
      )}
      <button
        type="button"
        className="btn btn-sos btn-block"
        onClick={() => {
          send.reset();
          setOpen(true);
        }}
      >
        {t('sosButton')}
      </button>
      <p className="muted small">{t('sosHint')}</p>
      {open && (
        <Modal title={t('sosTitle')} onClose={() => setOpen(false)}>
          <form
            className="dstack"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              send.run();
            }}
          >
            <p>{t('sosConfirmText')}</p>
            <TextAreaField label={t('sosNote')} rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
            <ErrorBanner error={send.error} />
            <Button type="submit" className="btn btn-sos btn-huge btn-block" pending={send.pending} data-testid="sos-confirm">
              {t('sosSend')}
            </Button>
            <button type="button" className="btn btn-big btn-block" onClick={() => setOpen(false)} disabled={send.pending}>
              {t('cancel')}
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}

/** Shown only to the supplier who owns the vehicle; a hired driver never sees prices. */
function SupplierMoney({ trip }: { trip: TripDetail }) {
  const { t } = useLang();
  if (trip.hirePricePaise === undefined) return null;
  const s = trip.settlement;
  const advanced = trip.advances.reduce((sum, a) => sum + a.amountPaise, 0);
  return (
    <section className="dcard" data-testid="supplier-money">
      <dl className="kv">
        <div>
          <dt>{t('hirePrice')}</dt>
          <dd>{formatPaise(trip.hirePricePaise)}</dd>
        </div>
        <div>
          <dt>{t('advances')}</dt>
          <dd>{trip.advances.length ? formatPaise(advanced) : t('noAdvances')}</dd>
        </div>
      </dl>
      {trip.advances.length > 0 && (
        <ul className="plain-list small muted">
          {trip.advances.map((a) => (
            <li key={a.id}>
              {fmtDateTime(a.paidAt)} · {label(a.mode)} · {formatPaise(a.amountPaise)}
              {a.reference ? ` · ${a.reference}` : ''}
            </li>
          ))}
        </ul>
      )}
      {s && (
        <>
          <h2 className="dh2">
            {t('settlement')} · {t(`pay_${s.status}` as Key)}
          </h2>
          <dl className="kv">
            <div>
              <dt>{t('hirePrice')}</dt>
              <dd>{formatPaise(s.hirePaise)}</dd>
            </div>
            <div>
              <dt>{t('additions')}</dt>
              <dd>+{formatPaise(s.additionsPaise)}</dd>
            </div>
            <div>
              <dt>{t('deductions')}</dt>
              <dd>−{formatPaise(s.deductionsPaise)}</dd>
            </div>
            <div>
              <dt>
                {t('tds')} ({bpsToPercent(s.tdsRateBps)}%)
              </dt>
              <dd>−{formatPaise(s.tdsPaise)}</dd>
            </div>
            <div>
              <dt>{t('advances')}</dt>
              <dd>−{formatPaise(s.advancesPaise)}</dd>
            </div>
            <div className="kv-total">
              <dt>{t('netPayable')}</dt>
              <dd>{formatPaise(s.netPayablePaise)}</dd>
            </div>
            {s.paidAt && (
              <div>
                <dt>{t('paidOn')}</dt>
                <dd>
                  {fmtDateTime(s.paidAt)}
                  {s.paymentReference ? ` · ${s.paymentReference}` : ''}
                </dd>
              </div>
            )}
          </dl>
        </>
      )}
    </section>
  );
}

export function TripScreen() {
  const { id = '' } = useParams();
  const { t } = useLang();
  const query = useQuery({ queryKey: ['trip', id], queryFn: () => api.get<TripDetail>(`/trips/${id}`), refetchInterval: 30_000 });
  if (query.isPending) return <div className="dstate">{t('loading')}</div>;
  if (query.isError) {
    const gone = query.error instanceof ApiError && query.error.status === 404;
    return (
      <div className="dstate">
        <p className="text-error">{gone ? t('tripNotFound') : errorMessage(query.error)}</p>
        {!gone && (
          <button type="button" className="btn btn-big" onClick={() => void query.refetch()}>
            {t('retry')}
          </button>
        )}
        <Link to="/" className="btn btn-big">
          {t('back')}
        </Link>
      </div>
    );
  }
  const trip = query.data;
  const o = trip.order;
  const active = ACTIVE_TRIP_STATUSES.includes(trip.status);
  const showEway = trip.ewayRequired && !trip.ewayBillNo && (trip.status === 'ASSIGNED' || trip.status === 'AT_PICKUP');
  const showPod = trip.status === 'AT_DROP' || trip.status === 'UNLOADED' || trip.status === 'RETURNED';
  return (
    <div className="dstack" data-testid="driver-trip">
      <Link to="/" className="dback">
        ← {t('myTrips')}
      </Link>
      <section className="dcard">
        <div className="dcard-top">
          <span className="mono">{trip.tripNo}</span>
          <StatusPill status={trip.status} />
        </div>
        <div className="droute">
          {o.pickupCity} <span aria-hidden="true">→</span> {o.dropCity}
        </div>
        <Place title={t('pickup')} name={o.pickupName} address={o.pickupAddress} city={o.pickupCity} lat={o.pickupLat} lng={o.pickupLng} />
        <Place title={`${t('drop')} · ${t('consignee')}`} name={o.dropName} address={o.dropAddress} city={o.dropCity} phone={o.consigneePhone} lat={o.dropLat} lng={o.dropLng} />
        <dl className="kv">
          <div>
            <dt>{t('material')}</dt>
            <dd>{o.material}</dd>
          </div>
          <div>
            <dt>{t('weight')}</dt>
            <dd>{o.weightKg.toLocaleString('en-IN')} kg</dd>
          </div>
          <div>
            <dt>{t('vehicle')}</dt>
            <dd className="mono">{trip.vehicle?.regNo ?? '—'}</dd>
          </div>
          <div>
            <dt>{t('driver')}</dt>
            <dd>{trip.driver?.name ?? '—'}</dd>
          </div>
          <div>
            <dt>{t('reportBy')}</dt>
            <dd>{fmtDateTime(trip.plannedStartAt)}</dd>
          </div>
          <div>
            <dt>{t('deliverBy')}</dt>
            <dd>{fmtDateTime(trip.plannedEndAt)}</dd>
          </div>
          {trip.lrNumber && (
            <div>
              <dt>{t('lrNumber')}</dt>
              <dd className="mono" data-testid="driver-lr">
                {trip.lrNumber}
              </dd>
            </div>
          )}
          {trip.ewayBillNo && (
            <div>
              <dt>{t('ewayTitle')}</dt>
              <dd className="mono">{trip.ewayBillNo}</dd>
            </div>
          )}
        </dl>
      </section>
      {showEway && <Eway trip={trip} />}
      <NextStep trip={trip} />
      {trip.status === 'AT_DROP' && <FailedDelivery trip={trip} />}
      {showPod && <PodSection trip={trip} />}
      {PAID_LIVE.includes(trip.status) && <PaidForCustomer trip={trip} />}
      {MESSAGE_LIVE.includes(trip.status) && <QuickMessages trip={trip} />}
      {trip.status === 'POD_SUBMITTED' && (
        <div className="banner banner-success" data-testid="pod-waiting">
          <div>{t('podSubmitted')}</div>
        </div>
      )}
      {(trip.status === 'POD_VERIFIED' || trip.status === 'SETTLED' || trip.status === 'CLOSED') && (
        <div className="banner banner-success">
          <div>{t('podVerified')}</div>
        </div>
      )}
      <SupplierMoney trip={trip} />
      {active && <Sos trip={trip} />}
    </div>
  );
}
