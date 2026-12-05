import { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { askLocationPermission, currentFix, isSharing, onPing, startSharing, stopSharing } from '../background';
import type { StringKey } from '../i18n/strings';
import type { ApiClient } from '../lib/api';
import { errorMessage } from '../lib/api';
import { DriverRoute, routesToShow, todayInIndia } from '../lib/routeMode';
import { isLive, TripStatus } from '../lib/tripFlow';
import { actionQueue, PING_KEY, prefs, VEHICLE_KEY } from '../services';
import { rupees, useApp } from '../state';
import { Button, Card, Note, s, Screen } from '../ui';
import { flushQueue } from './queue';
import { RouteCard } from './RouteCard';

interface Offer {
  id: string;
  expiresAt: string;
  distanceM: number;
  earningPaise: number | null;
  vehicleRegNo: string;
  order: { orderNo: string; vehicleType: string; material: string; weightKg: number; pickupAddress: string; dropAddress: string; paymentMode: string };
}
interface TripRow { id: string; tripNo: string; status: TripStatus; order?: { pickupCity?: string; dropCity?: string } }
interface Vehicle { id: string; regNo: string; vehicleType: string }

const POLL_MS = 5_000;
const DEFAULT_PING_SEC = 10;

export function HomeScreen({ api, onSignOut }: { api: ApiClient; onSignOut: () => void }) {
  const { t, go } = useApp();
  const [online, setOnline] = useState(false);
  const [inArea, setInArea] = useState(true);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [vehicleId, setVehicleId] = useState<string | null>(prefs.get(VEHICLE_KEY));
  const [offers, setOffers] = useState<Offer[]>([]);
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [routes, setRoutes] = useState<DriverRoute[]>([]);
  const [queued, setQueued] = useState(actionQueue().size);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; kind: 'info' | 'error' | 'ok' } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [confirmOffline, setConfirmOffline] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  function handleSignOut() {
    // Signing out throws away steps still waiting for signal: say so, and go on the second tap.
    if (actionQueue().size && !confirmSignOut) {
      setConfirmSignOut(true);
      setNote({ text: t('home.signOutQueued', { count: actionQueue().size }), kind: 'error' });
      return;
    }
    onSignOut();
  }

  const load = useCallback(async () => {
    // Waiting steps go first, whatever else fails: they are what the office is missing.
    const refused = await flushQueue(api, t).catch(() => null);
    setQueued(actionQueue().size);
    try {
      // The vehicle list failing must not cost the driver their online state and trips.
      api.get<Vehicle[]>('/presence/vehicles').then(setVehicles).catch(() => undefined);
      // Today's route (task L31), by India's date; failing to load it leaves the trips list as it was.
      api.get<{ items?: DriverRoute[] }>('/routes', { date: todayInIndia() })
        .then((r) => setRoutes(routesToShow(Array.isArray(r?.items) ? r.items : [])))
        .catch(() => undefined);
      const [me, list] = await Promise.all([
        api.get<{ online: boolean; vehicleId?: string }>('/presence/me'),
        api.get<{ items: TripRow[] }>('/trips', { pageSize: 20 }),
      ]);
      setOnline(me.online);
      setTrips(list.items);
      // Online for the office but the phone stopped sending (a battery saver, a restart): start again.
      if (me.online && !(await isSharing())) {
        await startSharing(Number(prefs.get(PING_KEY)) || DEFAULT_PING_SEC, { title: t('home.online'), body: t('home.noOffers') });
      }
      if (me.online) setOffers(await api.get<Offer[]>('/dispatch/offers'));
      else setOffers([]);
      setNote(refused ? { text: refused, kind: 'error' } : null);
    } catch (e) {
      setNote({ text: refused ? `${refused}\n${errorMessage(e)}` : errorMessage(e), kind: 'error' });
    }
  }, [api, t]);

  useEffect(() => {
    load();
  }, [load]);

  // Offers last 30 seconds; while online, look every few seconds (a push also rings for each one).
  useEffect(() => {
    if (!online) return;
    const id = setInterval(() => {
      api.get<Offer[]>('/dispatch/offers').then(setOffers).catch(() => undefined);
      flushQueue(api, t).then(() => setQueued(actionQueue().size)).catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(id);
  }, [online, api, t]);

  useEffect(() => onPing((r) => {
    if (r.kind === 'OFFLINE') { setOnline(false); setNote({ text: t('home.offline'), kind: 'error' }); }
    if (r.kind === 'MOCK') { setOnline(false); setNote({ text: t('error.mock'), kind: 'error' }); }
    if (r.kind === 'SENT') setInArea(r.inServiceArea);
  }), [t]);

  async function handleGoOnline() {
    if (!vehicleId) return;
    setBusy(true);
    setNote(null);
    try {
      if (!(await askLocationPermission())) { setNote({ text: t('error.permission'), kind: 'error' }); return; }
      const fix = await currentFix();
      const res = await api.post<{ pingIntervalSec: number }>('/presence/online', { vehicleId, lat: fix.lat, lng: fix.lng, ...(fix.mocked ? { mock: true } : {}) });
      await startSharing(res.pingIntervalSec, { title: t('home.online'), body: t('home.noOffers') });
      prefs.set(VEHICLE_KEY, vehicleId);
      setOnline(true);
    } catch (e) {
      setNote({ text: errorMessage(e), kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function handleGoOffline() {
    // Going offline mid-trip stops the customer's tracking: say so, and go on the second tap.
    if (live.length && !confirmOffline) {
      setConfirmOffline(true);
      setNote({ text: t('home.offlineLiveTrip'), kind: 'error' });
      return;
    }
    setConfirmOffline(false);
    setBusy(true);
    try {
      await stopSharing();
      await api.post('/presence/offline');
      setOnline(false);
      setOffers([]);
    } catch (e) {
      setNote({ text: errorMessage(e), kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function handleOffer(offer: Offer, accept: boolean) {
    setBusy(true);
    try {
      if (accept) {
        const r = await api.post<{ tripId: string }>(`/dispatch/offers/${offer.id}/accept`);
        go({ name: 'trip', tripId: r.tripId });
      } else {
        await api.post(`/dispatch/offers/${offer.id}/decline`);
      }
      setOffers((all) => all.filter((o) => o.id !== offer.id));
    } catch (e) {
      setNote({ text: errorMessage(e), kind: 'error' });
      setOffers((all) => all.filter((o) => o.id !== offer.id));
    } finally {
      setBusy(false);
    }
  }

  const live = trips.filter((tr) => isLive(tr.status));
  const done = trips.filter((tr) => !isLive(tr.status));

  return (
    <Screen title={online ? t('home.online') : t('home.offline')}>
      <ScrollView contentContainerStyle={{ gap: 12, paddingBottom: 32 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}>
        <Note text={note?.text ?? null} kind={note?.kind} />
        {queued > 0 ? <Note text={t('home.queued', { count: queued })} /> : null}
        {!online ? (
          <Card>
            <Text style={s.muted}>{t('home.chooseVehicle')}</Text>
            {vehicles.map((v) => (
              <Button key={v.id} kind={v.id === vehicleId ? 'primary' : 'secondary'} label={`${v.regNo} · ${v.vehicleType}`} onPress={() => setVehicleId(v.id)} />
            ))}
            <Button label={t('home.goOnline')} onPress={handleGoOnline} busy={busy} disabled={!vehicleId} />
          </Card>
        ) : (
          <>
            {!inArea ? <Note text={t('home.outsideArea')} kind="error" /> : null}
            {offers.length === 0 ? <Note text={t('home.noOffers')} /> : null}
            {offers.map((o) => (
              <Card key={o.id}>
                <Text style={s.strong}>{t('offer.title')} · {o.order.vehicleType}</Text>
                <Text style={s.text}>{o.order.pickupAddress} → {o.order.dropAddress}</Text>
                <Text style={s.muted}>{t('offer.distance', { km: (o.distanceM / 1000).toFixed(1) })} · {o.order.material}, {o.order.weightKg} kg</Text>
                <Text style={s.strong}>{o.earningPaise === null ? t('offer.earningAgency') : t('offer.earning', { amount: rupees(o.earningPaise) })}</Text>
                <View style={s.row}>
                  <View style={{ flex: 1 }}><Button label={t('offer.accept')} onPress={() => handleOffer(o, true)} busy={busy} /></View>
                  <View style={{ flex: 1 }}><Button kind="secondary" label={t('offer.decline')} onPress={() => handleOffer(o, false)} disabled={busy} /></View>
                </View>
              </Card>
            ))}
            <Button kind="secondary" label={t('home.goOffline')} onPress={handleGoOffline} busy={busy} />
          </>
        )}
        {routes.map((r) => <RouteCard key={r.id} route={r} />)}
        <Text style={s.strong}>{t('home.trips')}</Text>
        {trips.length === 0 ? <Note text={t('home.noTrips')} /> : null}
        {[...live, ...done].map((tr) => (
          <Card key={tr.id} onPress={() => go({ name: 'trip', tripId: tr.id })}>
            <Text style={s.strong}>{tr.tripNo}</Text>
            <Text style={s.muted}>{t(`status.${tr.status}` as StringKey)}</Text>
          </Card>
        ))}
        <View style={{ gap: 8, marginTop: 8 }}>
          <Button kind="secondary" label={t('pay.title')} onPress={() => go({ name: 'payouts' })} />
          <Button kind="secondary" label={t('help.title')} onPress={() => go({ name: 'help' })} />
          <Button kind="secondary" label={t('terms.title')} onPress={() => go({ name: 'terms' })} />
          <Button kind="secondary" label={t('common.signOut')} onPress={handleSignOut} />
        </View>
      </ScrollView>
    </Screen>
  );
}
