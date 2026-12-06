import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { fmtDateTimeIn } from '../lib/format';
import { useLang } from '../lib/i18n';
import type { OpenSlot, TrackDelivery } from '../lib/types';
import { Button, ErrorBanner, SelectField, TextField, useAction } from '../ui';
import { nearness, noteReady, slotLabel } from './trackView';

/**
 * The receiver's day on the tracking page (PRD RTS-8, RTS-9, SLT-4; task L36): the delivery window, "you are next",
 * instructions for the driver, and another slot before the route leaves or after a missed delivery.
 */
export function TrackDeliveryCard({ token }: { token: string }) {
  const { t, lang } = useLang();
  const base = `/public/track/${encodeURIComponent(token)}`;
  const q = useQuery({ queryKey: ['public-track-delivery', token], queryFn: () => api.get<TrackDelivery>(`${base}/delivery`), refetchInterval: 60_000, retry: false });
  const d = q.data;
  if (!d) return null;
  const near = nearness(d);
  const ended = d.status === 'REBOOKED' || d.status === 'CANCELLED';
  return (
    <>
      <section className="track-card" data-testid="track-delivery">
        {d.reversePickup && <p className="muted">{t('trReverse')}</p>}
        {ended && d.slot ? (
          <p data-testid="track-booked-for">
            <strong>{t('trBookedFor').replace('{slot}', slotLabel(d.slot, lang))}</strong>
          </p>
        ) : (
          d.window && (
            <p data-testid="track-window">
              {t(d.reversePickup ? 'trPickupWindow' : 'trWindow')}: <strong>{d.window.text}</strong>
            </p>
          )
        )}
        {near && (
          <p data-testid="track-near">
            <strong>{near.key === 'trNextUp' ? t('trNextUp') : t('trAhead').replace('{n}', String(near.n))}</strong>
            {d.etaAt ? ` · ${t('trEta').replace('{time}', fmtDateTimeIn(d.etaAt, lang))}` : ''}
          </p>
        )}
        {d.attempt > 1 && <p className="muted small">{t('trAttempt').replace('{n}', String(d.attempt)).replace('{max}', String(d.maxAttempts))}</p>}
      </section>
      {d.canNote && <NoteForm path={`${base}/instructions`} current={d.note?.text ?? ''} />}
      {(d.canChangeSlot || d.canRebook) && <SlotChooser base={base} token={token} rebook={d.canRebook} />}
    </>
  );
}

function NoteForm({ path, current }: { path: string; current: string }) {
  const { t } = useLang();
  const [text, setText] = useState(current);
  const [tried, setTried] = useState(false);
  const save = useAction(() => api.post(path, { text }), { success: t('trNoteSaved') });
  const short = tried && !noteReady(text) ? t('trNoteShort') : undefined;
  return (
    <form
      noValidate
      className="track-card"
      data-testid="track-note"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (noteReady(text)) save.run();
      }}
    >
      <h2>{t('trNoteTitle')}</h2>
      <TextField label={t('trNoteTitle')} hint={t('trNoteHint')} value={text} maxLength={300} onChange={(e) => setText(e.target.value)} error={short} data-testid="track-note-text" />
      <ErrorBanner error={save.error} />
      <Button type="submit" className="btn btn-primary" pending={save.pending} data-testid="track-note-save">
        {t('trNoteSave')}
      </Button>
    </form>
  );
}

function SlotChooser({ base, token, rebook }: { base: string; token: string; rebook: boolean }) {
  const { t, lang } = useLang();
  const [open, setOpen] = useState(rebook);
  const [slotId, setSlotId] = useState('');
  const slots = useQuery({ queryKey: ['public-track-slots', token], queryFn: () => api.get<{ items: OpenSlot[] }>(`${base}/slots`), enabled: open, retry: false });
  const book = useAction(() => api.post(`${base}/slot`, { slotId }), { success: t('trSlotSaved'), onSuccess: () => setOpen(false) });
  const items = slots.data?.items ?? [];
  return (
    <section className="track-card" data-testid="track-slots">
      <h2>{rebook ? t('trSlotRebook') : t('trSlotTitle')}</h2>
      {!open && (
        <button type="button" className="btn" onClick={() => setOpen(true)} data-testid="track-slot-open">
          {t('trSlotChange')}
        </button>
      )}
      {open && <ErrorBanner error={slots.error} />}
      {open && slots.data && items.length === 0 && <p className="muted">{t('trSlotNone')}</p>}
      {open && items.length > 0 && (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (slotId) book.run();
          }}
        >
          <SelectField
            label={t('trSlotPick')} value={slotId} onChange={(e) => setSlotId(e.target.value)} placeholder="—"
            options={items.map((s) => ({ value: s.slotId, label: slotLabel(s, lang) }))} data-testid="track-slot-pick"
          />
          <ErrorBanner error={book.error} />
          <Button type="submit" className="btn btn-primary" pending={book.pending} disabled={!slotId} data-testid="track-slot-save">
            {t('trSlotSave')}
          </Button>
        </form>
      )}
    </section>
  );
}
