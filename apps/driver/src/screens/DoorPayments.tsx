import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { ApiClient } from '../lib/api';
import { alreadyTaken, type DoorMode, doorDue, DOOR_LIVE, giveBackPaths, rupees, type TripCod, type TripFare, upiReference } from '../lib/door';
import type { TripStatus } from '../lib/tripFlow';
import { useApp } from '../state';
import { Button, Card, Field, Note, s } from '../ui';

interface Props {
  api: ApiClient;
  tripId: string;
  status: TripStatus;
  run: (fn: () => Promise<void>) => Promise<void>;
  busy: boolean;
}

/**
 * The goods' value and a cash fare taken at the door (PRD BKG-13, BKG-14; task L35). The amount is the order's; the
 * driver says whether it came in cash or by UPI to the company, with the reference the payer's app shows.
 */
export function DoorPayments({ api, tripId, status, run, busy }: Props) {
  const { t } = useApp();
  const [data, setData] = useState<{ cod: TripCod | null; fare: TripFare | null } | null>(null);
  const [mode, setMode] = useState<DoorMode>('CASH');
  const [reference, setReference] = useState('');
  const live = DOOR_LIVE.includes(status);

  const load = async () => {
    // A trip this login cannot take money on (an agency's own login) answers an error: the card stays hidden.
    const [cod, fare] = await Promise.all([api.get<TripCod>(`/trips/${tripId}/cod`).catch(() => null), api.get<TripFare>(`/trips/${tripId}/cash`).catch(() => null)]);
    setData({ cod, fare });
  };
  useEffect(() => {
    if (live) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads when the trip moves on
  }, [tripId, status, live]);

  if (!live || !data) return null;
  const due = doorDue(status, data.cod, data.fare);
  const giveBack = giveBackPaths(status, tripId, data.cod, data.fare);
  if (due.codPaise + due.farePaise + due.laterPaise === 0 && giveBack.length === 0) return null;
  const ref = mode === 'UPI' ? upiReference(reference) : null;
  const ready = mode === 'CASH' || !!ref;
  const take = (path: string, amountPaise: number) => run(async () => {
    try {
      await api.post(path, { amountPaise, mode, ...(ref ? { reference: ref } : {}) });
    } catch (err) {
      if (!alreadyTaken(err)) throw err;
    }
    setReference('');
    await load();
  });
  return (
    <Card>
      <Text style={s.strong}>{t('door.title')}</Text>
      {due.laterPaise > 0 ? <Note text={t('door.atDrop', { amount: rupees(due.laterPaise) })} /> : null}
      {due.codPaise + due.farePaise > 0 ? (
        <>
          <View style={s.row}>
            <View style={{ flex: 1 }}><Button kind={mode === 'CASH' ? 'primary' : 'secondary'} label={t('door.cash')} onPress={() => setMode('CASH')} /></View>
            <View style={{ flex: 1 }}><Button kind={mode === 'UPI' ? 'primary' : 'secondary'} label={t('door.upi')} onPress={() => setMode('UPI')} /></View>
          </View>
          {mode === 'UPI' ? <Field label={t('door.upiRef')} value={reference} onChangeText={setReference} autoCapitalize="characters" /> : null}
          {due.codPaise > 0 ? <Button label={t('door.takeGoods', { amount: rupees(due.codPaise) })} disabled={busy || !ready} onPress={() => take(`/trips/${tripId}/cod`, due.codPaise)} /> : null}
          {due.farePaise > 0 ? <Button label={t('door.takeFare', { amount: rupees(due.farePaise) })} disabled={busy || !ready} onPress={() => take(`/trips/${tripId}/cash`, due.farePaise)} /> : null}
          <Text style={s.muted}>{t('door.beforePod')}</Text>
        </>
      ) : null}
      {giveBack.length ? (
        <Button kind="secondary" label={t('door.giveBack')} disabled={busy} onPress={() => run(async () => {
          for (const path of giveBack) await api.post(path, {});
          await load();
        })} />
      ) : null}
    </Card>
  );
}
