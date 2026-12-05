import { Linking, Text, View } from 'react-native';
import { clockInIndia, directionsUrl, DriverRoute, isStopOpen, nextStopIndex, RouteStop, stopParcels, stopsInOrder, stopStatusKey } from '../lib/routeMode';
import { failReasonKey } from '../lib/tripFlow';
import { useApp } from '../state';
import { Button, Card, colors, Note, s } from '../ui';

/**
 * Today's route on the home screen (PRD RTS-2; task L31): the stops in order, the next one to work marked. Tapping a
 * stop opens its order's trip, where the work is done; "Directions" opens driving directions to the stop.
 */
export function RouteCard({ route }: { route: DriverRoute }) {
  const { t } = useApp();
  const stops = stopsInOrder(route.stops);
  const next = nextStopIndex(stops);
  return (
    <View style={{ gap: 8 }}>
      <Card>
        <Text style={s.strong}>{t('route.title', { routeNo: route.routeNo })}</Text>
        <Text style={s.text}>{t('route.shift', { from: route.from, to: route.to })}{route.vehicle ? ` · ${t('route.vehicle', { regNo: route.vehicle.regNo })}` : ''}</Text>
        <Text style={s.muted}>{t('route.hub', { name: route.hub.name })}</Text>
        {next < 0 && stops.length ? <Note text={t('route.allDone')} kind="ok" /> : null}
      </Card>
      {stops.map((stop, i) => <StopRow key={stop.id} stop={stop} position={i + 1} isNext={i === next} />)}
    </View>
  );
}

function StopRow({ stop, position, isNext }: { stop: RouteStop; position: number; isNext: boolean }) {
  const { t, go } = useApp();
  const statusKey = stopStatusKey(stop.status);
  const time = clockInIndia(stop.plannedAt);
  const progress = stopParcels(stop);
  const reasonKey = failReasonKey(stop.trip?.failReason);
  const url = directionsUrl(stop.place.lat, stop.place.lng);
  const open = isStopOpen(stop);
  const tripId = stop.trip?.id;
  return (
    <View style={isNext ? { borderLeftWidth: 4, borderColor: colors.primary, borderRadius: 12 } : undefined}>
      <Card onPress={tripId ? () => go({ name: 'trip', tripId }) : undefined}>
        {isNext ? <Text style={[s.strong, { color: colors.primary }]}>{t('route.next')}</Text> : null}
        <Text style={s.strong}>{position}. {t(stop.kind === 'PICKUP' ? 'trip.pickup' : 'trip.drop')} · {stop.place.name}</Text>
        <Text style={[s.muted, stop.status === 'FAILED' && { color: colors.danger }, stop.status === 'DONE' && { color: colors.ok }]}>
          {statusKey ? t(statusKey) : stop.status}{time ? ` · ${t('route.plannedAt', { time })}` : ''} · {stop.order.orderNo}
        </Text>
        <Text style={s.text}>{stop.place.address}, {stop.place.city} {stop.place.pincode}</Text>
        {progress ? <Text style={s.muted}>{t(stop.kind === 'PICKUP' ? 'route.loaded' : 'route.dropped', { done: progress.done, of: progress.of })}</Text> : null}
        {stop.status === 'FAILED' && stop.trip?.failReason ? (
          <Text style={[s.text, { color: colors.danger }]}>{t('route.failed', { reason: reasonKey ? t(reasonKey) : stop.trip.failReason })}</Text>
        ) : null}
        {open && url ? <Button kind="secondary" label={t('trip.navigate')} onPress={() => { Linking.openURL(url).catch(() => undefined); }} /> : null}
        {open && !url ? <Text style={s.muted}>{t('route.noPoint')}</Text> : null}
      </Card>
    </View>
  );
}
