import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import { api } from '../lib/api';
import { useLang, type Key } from '../lib/i18n';
import { FAIL_REASONS, failNeedsWait, failReport, normaliseCode, scanStageOf, type FailReason, type ScanResult, type TripParcels } from '../lib/parcels';
import type { TripDetail } from '../lib/types';
import { Button, SelectField, TextAreaField, TextField, useAction } from '../ui';
import { DriverError } from './errors';

/** The browser's barcode reader where there is one (Chrome on Android); typed codes work everywhere. */
interface BarcodeReader {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
type BarcodeReaderClass = new (opts: { formats: string[] }) => BarcodeReader;
const readerClass = (): BarcodeReaderClass | null => (window as unknown as { BarcodeDetector?: BarcodeReaderClass }).BarcodeDetector ?? null;

/** How often the camera picture is read, and how long one code is ignored after it was read. */
const READ_EVERY_MS = 350;
const SAME_CODE_MS = 3000;

/** The camera reading label barcodes, handing each new code over once. */
function CameraScanner({ onCode }: { onCode: (code: string) => void }) {
  const { t } = useLang();
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const Reader = readerClass();
    if (!Reader || !navigator.mediaDevices?.getUserMedia) {
      setFailed(true);
      return;
    }
    let stream: MediaStream | null = null;
    let timer: number | undefined;
    let stopped = false;
    const last = { code: '', at: 0 };
    const reader = new Reader({ formats: ['code_128', 'qr_code'] });
    void navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then(async (s) => {
        if (stopped) return s.getTracks().forEach((tr) => tr.stop());
        stream = s;
        if (!video.current) return;
        video.current.srcObject = s;
        await video.current.play();
        // Closed while the camera was starting: the clean-up has run already.
        if (stopped) return;
        timer = window.setInterval(() => {
          if (!video.current) return;
          void reader.detect(video.current).then((found) => {
            const code = found[0]?.rawValue ? normaliseCode(found[0].rawValue) : '';
            if (!code || (code === last.code && Date.now() - last.at < SAME_CODE_MS)) return;
            last.code = code;
            last.at = Date.now();
            onCode(code);
          }, () => undefined);
        }, READ_EVERY_MS);
      })
      .catch(() => setFailed(true));
    return () => {
      stopped = true;
      window.clearInterval(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [onCode]);
  if (failed) return <p className="muted small" data-testid="scan-no-camera">{t('scanNoCamera')}</p>;
  return <video ref={video} className="scan-video" muted playsInline />;
}

/**
 * The trip's labelled parcels (PRD RTS-3): scanned on at the pickup and off at the drop, by camera or by typing the
 * code under the barcode. A parcel of another stop is refused with its order named; scanning one twice is harmless.
 */
export function ParcelScan({ trip }: { trip: TripDetail }) {
  const { t } = useLang();
  const stage = scanStageOf(trip.status);
  const [typed, setTyped] = useState('');
  const [camera, setCamera] = useState(false);
  const [last, setLast] = useState<string | null>(null);
  const parcels = useQuery({ queryKey: ['trip-parcels', trip.id, trip.status], queryFn: () => api.get<TripParcels>(`/trips/${trip.id}/parcels`), enabled: !!stage });
  const scan = useAction((code: string) => api.post<ScanResult>(`/trips/${trip.id}/scans`, { code, stage }), {
    onSuccess: (r) => {
      setLast(t(r.already ? 'scanAlready' : 'scanDone').replace('{code}', r.code));
      setTyped('');
      void parcels.refetch();
    },
  });
  // The camera keeps one handler while it runs; the handler always sends with the latest scan action.
  const send = useRef(scan.run);
  useEffect(() => {
    send.current = scan.run;
  });
  const handOver = useCallback((code: string) => send.current(code), []);
  if (!stage || !parcels.data?.items.length) return null;
  const done = parcels.data.items.filter((p) => (stage === 'LOAD' ? p.loadedAt : p.droppedAt)).length;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const code = normaliseCode(typed);
    if (code.length >= 3) scan.run(code);
  };
  return (
    <section className="dcard" data-testid="parcel-scan">
      <div className="dcard-top">
        <h2 className="dh2">{t('parcelsTitle')}</h2>
        <strong data-testid="scan-progress">{t('scanProgress').replace('{done}', String(done)).replace('{of}', String(parcels.data.items.length))}</strong>
      </div>
      <p className="muted small">{t(stage === 'LOAD' ? 'scanHintLoad' : 'scanHintDrop')}</p>
      <ul className="scan-list">
        {parcels.data.items.map((p) => {
          const ok = stage === 'LOAD' ? !!p.loadedAt : !!p.droppedAt;
          return (
            <li key={p.id} className="scan-item" data-testid="scan-item" data-scanned={ok}>
              <span className="mono">{p.code}</span>
              <span aria-label={ok ? t('stopDone') : t('stopToDo')}>{ok ? '✓' : '○'}</span>
            </li>
          );
        })}
      </ul>
      {camera && <CameraScanner onCode={handOver} />}
      <button type="button" className="btn btn-big btn-block" onClick={() => setCamera((c) => !c)} data-testid="scan-camera">
        {camera ? t('scanStop') : t('scanCamera')}
      </button>
      <form onSubmit={submit} noValidate className="dstack">
        <TextField label={t('scanType')} autoComplete="off" autoCapitalize="characters" value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="scan-code" />
        <Button type="submit" className="btn btn-primary btn-big btn-block" pending={scan.pending} data-testid="scan-add">
          {t('scanAdd')}
        </Button>
      </form>
      {last && !scan.error && (
        <p className="small" role="status" data-testid="scan-last">
          {last}
        </p>
      )}
      <DriverError error={scan.error} />
    </section>
  );
}

/**
 * At the drop and the goods cannot be handed over (PRD RTS-2): the driver says why. When nobody answered or the place
 * was shut they wait first (the server counts the time); a refusal, a wrong address or no way in is reported at once.
 */
export function FailedDelivery({ trip }: { trip: TripDetail }) {
  const { t } = useLang();
  const [reason, setReason] = useState<FailReason>('RECEIVER_ABSENT');
  const [note, setNote] = useState('');
  const [choice, setChoice] = useState<'RETURN' | 'HOLD' | null>(null);
  const [tried, setTried] = useState(false);
  const report = useAction((body: object) => api.post(`/trips/${trip.id}/delivery-failed`, body), { success: t('failedDone'), onSuccess: () => setChoice(null) });
  const built = failReport(reason, note);
  const confirm = () => {
    setTried(true);
    if (choice && !('error' in built)) report.run({ action: choice, ...built });
  };
  return (
    <section className="dcard" data-testid="failed-delivery">
      <h2 className="dh2">{t('failedTitle')}</h2>
      <p className="muted small">{t('failedHint')}</p>
      <SelectField
        label={t('failReasonLabel')} value={reason} onChange={(e) => setReason(e.target.value as FailReason)} data-testid="fail-reason"
        options={FAIL_REASONS.map((r) => ({ value: r, label: t(`fail_${r}` as Key) }))}
      />
      {failNeedsWait(reason) && <p className="muted small">{t('failWaitFirst')}</p>}
      <TextAreaField label={t('failNote')} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} error={tried && 'error' in built ? t('failNoteNeeded') : undefined} data-testid="fail-note" />
      <DriverError error={report.error} />
      {choice ? (
        <div className="dstack">
          <Button className="btn btn-danger btn-big btn-block" pending={report.pending} onClick={confirm} data-testid="failed-confirm">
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

/**
 * The receiver signs on the screen with a finger (PRD RTS-2); the drawing is uploaded as an image of the trip and its
 * file given as proof with the receiver's name.
 */
export function SignaturePad({ tripId, onSaved, saved }: { tripId: string; onSaved: (fileId: string | null) => void; saved: boolean }) {
  const { t } = useLang();
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [inked, setInked] = useState(false);
  const save = useAction(
    async () => {
      const c = canvas.current;
      if (!c) throw new Error('No signature');
      const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/png'));
      if (!blob) throw new Error('The signature could not be saved');
      return api.upload(blob, 'signature.png', tripId);
    },
    { success: t('signSaved'), onSuccess: (file) => onSaved(file.id), invalidate: false },
  );
  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const c = canvas.current!;
    const box = c.getBoundingClientRect();
    return { x: ((e.clientX - box.left) * c.width) / box.width, y: ((e.clientY - box.top) * c.height) / box.height };
  };
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    drawing.current = true;
    // Drawing again after saving: the saved signature is no longer the one on the screen.
    if (saved) onSaved(null);
    canvas.current!.setPointerCapture(e.pointerId);
    const p = point(e);
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#111';
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const ctx = canvas.current?.getContext('2d');
    if (!drawing.current || !ctx) return;
    const p = point(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    setInked(true);
  };
  const up = () => {
    drawing.current = false;
  };
  const clear = () => {
    const c = canvas.current;
    c?.getContext('2d')?.clearRect(0, 0, c.width, c.height);
    setInked(false);
    onSaved(null);
  };
  return (
    <div className="dstack" data-testid="signature">
      <strong>{t('signTitle')}</strong>
      <span className="muted small">{t('signHint')}</span>
      <canvas ref={canvas} className="signature-pad" width={600} height={240} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label={t('signTitle')} data-testid="signature-pad" />
      <DriverError error={save.error} />
      <div className="row-actions">
        <button type="button" className="btn btn-big" onClick={clear} disabled={save.pending}>
          {t('signClear')}
        </button>
        <Button className="btn btn-big" pending={save.pending} disabled={!inked || saved} onClick={() => save.run()} data-testid="signature-save">
          {saved ? t('signSaved') : t('signSave')}
        </Button>
      </div>
    </div>
  );
}
