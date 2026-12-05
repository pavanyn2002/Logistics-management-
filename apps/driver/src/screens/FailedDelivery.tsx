import { useState } from 'react';
import { Text, View } from 'react-native';
import { ApiClient, ApiError } from '../lib/api';
import { FAIL_REASONS, FailReason, failNeedsNote, failNeedsWait, waitMinutesLeft } from '../lib/tripFlow';
import { useApp } from '../state';
import { Button, Card, Field, Note, s } from '../ui';

/**
 * A drop that cannot be made (PRD RTS-3; task L31): why, an optional note (required for "something else"), and
 * whether the goods go back to the sender or wait at the depot. Nobody there and a shut place need the waiting time
 * first; the server says how many minutes are left.
 */
export function FailedDelivery({ api, tripId, run, busy, onDone }: {
  api: ApiClient;
  tripId: string;
  run: (fn: () => Promise<void>) => Promise<void>;
  busy: boolean;
  onDone: () => Promise<void>;
}) {
  const { t } = useApp();
  const [reason, setReason] = useState<FailReason>('RECEIVER_ABSENT');
  const [note, setNote] = useState('');
  const noteMissing = failNeedsNote(reason, note);

  function report(action: 'RETURN' | 'HOLD') {
    return run(async () => {
      try {
        await api.post(`/trips/${tripId}/delivery-failed`, { action, reason, ...(note.trim() ? { note: note.trim() } : {}) });
      } catch (e) {
        if (e instanceof ApiError && e.code === 'WAIT_NOT_OVER') {
          const minutes = waitMinutesLeft(e.details);
          throw new ApiError(e.status, e.code, minutes === null ? e.message : t('fail.waitLeft', { minutes }));
        }
        if (e instanceof ApiError && e.code === 'REASON_REQUIRED') throw new ApiError(e.status, e.code, t('fail.noteRequired'));
        throw e;
      }
      setNote('');
      await onDone();
    });
  }

  return (
    <Card>
      <Text style={s.strong}>{t('fail.title')}</Text>
      <Text style={s.muted}>{t('fail.why')}</Text>
      {FAIL_REASONS.map((r) => (
        <Button key={r} kind={r === reason ? 'primary' : 'secondary'} label={t(`fail.${r}`)} onPress={() => setReason(r)} />
      ))}
      {failNeedsWait(reason) ? <Note text={t('fail.waitHint')} /> : null}
      <Field label={t('fail.note')} value={note} onChangeText={setNote} />
      {noteMissing ? <Note text={t('fail.noteRequired')} kind="error" /> : null}
      <View style={s.row}>
        <View style={{ flex: 1 }}><Button kind="secondary" label={t('trip.return')} onPress={() => report('RETURN')} disabled={busy || noteMissing} /></View>
        <View style={{ flex: 1 }}><Button kind="secondary" label={t('trip.hold')} onPress={() => report('HOLD')} disabled={busy || noteMissing} /></View>
      </View>
    </Card>
  );
}
