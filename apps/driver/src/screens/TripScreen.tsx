import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useState } from 'react';
import { Linking, ScrollView, Text, View } from 'react-native';
import { currentFix } from '../background';
import type { StringKey } from '../i18n/strings';
import { ApiClient, ApiError, errorMessage } from '../lib/api';
import { arrivalBody, arrivalProblem, canAddPassThrough, canReportFailedDelivery, needsPickupCode, nextStep, TripStatus } from '../lib/tripFlow';
import { actionQueue } from '../services';
import { useApp } from '../state';
import { Button, Card, Field, Note, s, Screen } from '../ui';
import { flushQueue, queuedStatus } from './queue';

interface Trip {
  id: string;
  tripNo: string;
  status: TripStatus;
  pickupCode?: { required: boolean; attemptsLeft: number };
  order: { orderNo: string; material: string; weightKg: number; packages: number | null; pickupName: string; pickupAddress: string; pickupLat: number | null; pickupLng: number | null; dropName: string; dropAddress: string; dropLat: number | null; dropLng: number | null };
}
interface Presets { presets: { code: string; text: string }[] }

/** How often a trip with steps waiting for signal tries to send them. */
const RESEND_MS = 15_000;
/** An emergency goes at once, with the position only if the phone has one quickly. */
const SOS_FIX_MS = 3_000;

const mapsUrl = (lat: number | null, lng: number | null, address: string) =>
  lat !== null && lng !== null ? `google.navigation:q=${lat},${lng}` : `geo:0,0?q=${encodeURIComponent(address)}`;

/** A photo from the camera, smaller than the server's 8 MB limit; null when the driver backs out. */
async function takePhoto(): Promise<{ uri: string; name: string; type: string } | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) throw new ApiError(0, 'CAMERA_DENIED', 'Camera not allowed');
  const shot = await ImagePicker.launchCameraAsync({ quality: 0.6, exif: false });
  const a = shot.canceled ? null : shot.assets[0];
  return a ? { uri: a.uri, name: a.fileName ?? 'photo.jpg', type: a.mimeType ?? 'image/jpeg' } : null;
}

export function TripScreen({ api, tripId }: { api: ApiClient; tripId: string }) {
  const { t, back, lang } = useApp();
  const [trip, setTrip] = useState<Trip | null>(null);
  const [presets, setPresets] = useState<Presets['presets']>([]);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; kind: 'info' | 'error' | 'ok' } | null>(null);
  const [pod, setPod] = useState({ open: false, receiver: '', otp: '', shortage: '', photos: [] as string[], codeSentTo: null as string | null });

  const load = useCallback(async () => {
    try {
      // Steps kept with no signal go first, so the trip shown is the one the office has.
      if (actionQueue().pending(tripId).length) {
        const refused = await flushQueue(api, t);
        if (refused) setNote({ text: refused, kind: 'error' });
      }
      setTrip(await api.get<Trip>(`/trips/${tripId}`));
      setPresets((await api.get<Presets>(`/trips/${tripId}/messages`, { lang })).presets);
    } catch (e) {
      setNote({ text: errorMessage(e), kind: 'error' });
    }
  }, [api, tripId, lang, t]);
  useEffect(() => { load(); }, [load]);
  // While steps wait for signal, try to send them every few seconds.
  useEffect(() => {
    const id = setInterval(() => { if (actionQueue().pending(tripId).length) load(); }, RESEND_MS);
    return () => clearInterval(id);
  }, [load, tripId]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      const key = e instanceof ApiError ? arrivalProblem(e.code) : null;
      setNote({ text: key ? t(key as StringKey) : errorMessage(e), kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  if (!trip) return <Screen title="…" onBack={back}><Note text={note?.text ?? null} kind="error" /></Screen>;
  const pending = actionQueue().pending(trip.id);
  // The trip as it will be once the waiting steps arrive; a cancellation wins over them.
  const status: TripStatus = trip.status === 'CANCELLED' ? trip.status : queuedStatus(trip.id) ?? trip.status;
  const step = nextStep(status);

  /** Keeps a step on the phone, behind any already waiting, to send when the connection is back. */
  function keep(body: { to: string; code?: string }) {
    if (!actionQueue().add({ id: `${trip!.id}:${body.to}`, kind: 'transition', tripId: trip!.id, body, createdAt: new Date().toISOString() })) {
      throw new ApiError(0, 'QUEUE_FULL', 'Queue full');
    }
    setNote({ text: t('error.network'), kind: 'info' });
  }

  async function handleStep() {
    if (!trip || !step) return;
    if (step.kind === 'POD') { setPod((p) => ({ ...p, open: true })); return; }
    await run(async () => {
      const body = { to: step.to!, ...(step.kind === 'LOAD' && code ? { code } : {}) };
      if (actionQueue().pending(trip.id).length) {
        // Earlier steps first: the office must see them in order.
        const refused = await flushQueue(api, t);
        if (refused) {
          await load();
          setNote({ text: refused, kind: 'error' });
          return;
        }
        if (actionQueue().pending(trip.id).length) {
          if (!step.offline) throw new ApiError(0, 'WAIT_QUEUED', t('trip.waitQueued'));
          keep(body);
          setCode('');
          return;
        }
      }
      if (step.kind === 'ARRIVE') {
        const fix = await currentFix();
        await api.post(`/trips/${trip.id}/transition`, arrivalBody(step.to!, fix));
      } else {
        try {
          await api.post(`/trips/${trip.id}/transition`, body);
        } catch (e) {
          // No signal: keep the step on the phone and send it when the connection is back.
          if (e instanceof ApiError && e.code === 'NETWORK' && step.offline) {
            keep(body);
            setCode('');
            return;
          }
          throw e;
        }
      }
      setCode('');
      await load();
    });
  }

  async function handlePhoto() {
    await run(async () => {
      const photo = await takePhoto();
      if (!photo) return;
      const stored = await api.upload(photo, trip!.id);
      setPod((p) => ({ ...p, photos: [...p.photos, stored.id] }));
    });
  }

  async function handleSubmitPod() {
    await run(async () => {
      await api.post(`/trips/${trip!.id}/pod`, {
        receiverName: pod.receiver.trim(), fileIds: pod.photos, ...(pod.otp ? { otp: pod.otp } : {}), ...(pod.shortage.trim() ? { shortageNote: pod.shortage.trim() } : {}),
      });
      setPod({ open: false, receiver: '', otp: '', shortage: '', photos: [], codeSentTo: null });
      await load();
    });
  }

  async function handlePreset(preset: string) {
    await run(async () => {
      try {
        await api.post(`/trips/${trip!.id}/messages`, { preset });
        setNote({ text: '✓', kind: 'ok' });
      } catch (e) {
        if (e instanceof ApiError && e.code === 'NETWORK') {
          if (!actionQueue().add({ id: `${trip!.id}:msg:${Date.now()}`, kind: 'message', tripId: trip!.id, body: { preset }, createdAt: new Date().toISOString() })) {
            throw new ApiError(0, 'QUEUE_FULL', 'Queue full');
          }
          setNote({ text: t('error.network'), kind: 'info' });
          return;
        }
        throw e;
      }
    });
  }

  const blocked = step ? needsPickupCode(status, trip.pickupCode, code) : true;
  // A receiver's name, and a photo or the receiver's six-digit code (the server applies the install's own rule).
  const podReady = !!pod.receiver.trim() && (pod.photos.length > 0 || /^\d{6}$/.test(pod.otp));
  return (
    <Screen title={trip.tripNo} onBack={back}>
      <ScrollView contentContainerStyle={{ gap: 12, paddingBottom: 32 }}>
        <Note text={note?.text ?? null} kind={note?.kind} />
        {trip.status === 'CANCELLED' ? <Note text={t('trip.cancelled')} kind="error" /> : null}
        {pending.length ? <Note text={t('home.queued', { count: pending.length })} /> : null}
        <Card>
          <Text style={s.muted}>{t('trip.pickup')}</Text>
          <Text style={s.strong}>{trip.order.pickupName}</Text>
          <Text style={s.text}>{trip.order.pickupAddress}</Text>
          <Button kind="secondary" label={t('trip.navigate')} onPress={() => Linking.openURL(mapsUrl(trip.order.pickupLat, trip.order.pickupLng, trip.order.pickupAddress))} />
        </Card>
        <Card>
          <Text style={s.muted}>{t('trip.drop')}</Text>
          <Text style={s.strong}>{trip.order.dropName}</Text>
          <Text style={s.text}>{trip.order.dropAddress}</Text>
          <Button kind="secondary" label={t('trip.navigate')} onPress={() => Linking.openURL(mapsUrl(trip.order.dropLat, trip.order.dropLng, trip.order.dropAddress))} />
        </Card>
        <Text style={s.muted}>{t('trip.material')}: {trip.order.material}, {trip.order.weightKg} kg{trip.order.packages ? `, ${trip.order.packages}` : ''}</Text>

        {step && step.kind === 'LOAD' && trip.pickupCode?.required ? (
          <Field label={t('trip.pickupCode')} keyboardType="number-pad" maxLength={4} value={code} onChangeText={setCode} />
        ) : null}
        {step && !pod.open ? <Button label={t(step.label as StringKey)} onPress={handleStep} busy={busy} disabled={blocked} /> : null}
        {!step && status !== 'CANCELLED' ? <Note text={t('trip.waiting')} /> : null}

        {pod.open ? (
          <Card>
            <Field label={t('pod.receiver')} value={pod.receiver} onChangeText={(v) => setPod((p) => ({ ...p, receiver: v }))} />
            <Button kind="secondary" label={`${t('pod.photo')} (${pod.photos.length})`} onPress={handlePhoto} busy={busy} />
            <Button kind="secondary" label={t('pod.sendCode')} onPress={() => run(async () => {
              const r = await api.post<{ to: string }>(`/trips/${trip.id}/pod/otp`);
              setPod((p) => ({ ...p, codeSentTo: r.to }));
            })} disabled={busy} />
            {pod.codeSentTo ? <Note text={pod.codeSentTo} kind="ok" /> : null}
            <Field label={t('pod.code')} keyboardType="number-pad" maxLength={6} value={pod.otp} onChangeText={(v) => setPod((p) => ({ ...p, otp: v }))} />
            <Field label={t('pod.shortage')} value={pod.shortage} onChangeText={(v) => setPod((p) => ({ ...p, shortage: v }))} />
            <Button label={t('pod.submit')} onPress={handleSubmitPod} busy={busy} disabled={!podReady} />
          </Card>
        ) : null}

        {canReportFailedDelivery(status) ? (
          <Card>
            <Text style={s.strong}>{t('trip.receiverMissing')}</Text>
            <View style={s.row}>
              <View style={{ flex: 1 }}><Button kind="secondary" label={t('trip.return')} onPress={() => run(async () => { await api.post(`/trips/${trip.id}/delivery-failed`, { action: 'RETURN' }); await load(); })} disabled={busy} /></View>
              <View style={{ flex: 1 }}><Button kind="secondary" label={t('trip.hold')} onPress={() => run(async () => { await api.post(`/trips/${trip.id}/delivery-failed`, { action: 'HOLD' }); await load(); })} disabled={busy} /></View>
            </View>
          </Card>
        ) : null}

        {canAddPassThrough(status) ? <PassThrough api={api} tripId={trip.id} run={run} busy={busy} /> : null}

        {presets.length ? (
          <Card>
            <Text style={s.strong}>{t('trip.messages')}</Text>
            {presets.map((p) => <Button key={p.code} kind="secondary" label={p.text} onPress={() => handlePreset(p.code)} disabled={busy} />)}
          </Card>
        ) : null}
        <Button kind="danger" label={t('trip.sos')} onPress={() => run(async () => {
          const fix = await currentFix(SOS_FIX_MS).catch(() => null);
          await api.post(`/trips/${trip.id}/sos`, fix ? { lat: fix.lat, lng: fix.lng } : {});
          setNote({ text: '✓', kind: 'ok' });
        })} disabled={busy} />
      </ScrollView>
    </Screen>
  );
}

/** Parking or a toll paid for the customer, with the receipt photo (task L22). */
function PassThrough({ api, tripId, run, busy }: { api: ApiClient; tripId: string; run: (fn: () => Promise<void>) => Promise<void>; busy: boolean }) {
  const { t } = useApp();
  const [rupeesText, setRupees] = useState('');
  const [kind, setKind] = useState<'PARKING' | 'TOLL'>('PARKING');
  const amount = Math.round(Number(rupeesText) * 100);
  return (
    <Card>
      <Text style={s.strong}>{t('trip.paidForCustomer')}</Text>
      <View style={s.row}>
        <View style={{ flex: 1 }}><Button kind={kind === 'PARKING' ? 'primary' : 'secondary'} label={t('pass.PARKING')} onPress={() => setKind('PARKING')} /></View>
        <View style={{ flex: 1 }}><Button kind={kind === 'TOLL' ? 'primary' : 'secondary'} label={t('pass.TOLL')} onPress={() => setKind('TOLL')} /></View>
      </View>
      <Field label="₹" keyboardType="decimal-pad" value={rupeesText} onChangeText={setRupees} />
      <Button label={t('pod.photo')} disabled={busy || !(amount > 0)} onPress={() => run(async () => {
        const photo = await takePhoto();
        if (!photo) return;
        const stored = await api.upload(photo, tripId);
        await api.post(`/trips/${tripId}/pass-through`, { kind, amountPaise: amount, fileId: stored.id });
        setRupees('');
      })} />
    </Card>
  );
}
