import { RouteCashUp } from './Cod';
import { RouteCostsCard } from './Fleet';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { fmtDateTime, fmtTime, label, toDateInput } from '../lib/format';
import type { Hub } from '../lib/hubs';
import { formatPaise, parseRupees, rupeesError } from '../lib/money';
import { can } from '../lib/perm';
import {
  ROUTE_STATUS_TEXT, STOP_KIND_TEXT, STOP_STATUS_TEXT, blankRoute, editable, moveStop, moveTargets, movableOrders, pickedKg, routeBody, takesOrders, validateRoute,
  type RouteCandidate, type RouteForm, type RouteStop, type RouteVehicle, type RouteView,
} from '../lib/routes';
import { FAIL_REASON_TEXT, parcelText } from '../lib/parcels';
import { slotLabel } from '../lib/slots';
import type { Page } from '../lib/types';
import {
  ActionButton, Badge, Button, Card, CheckField, ConfirmButton, Empty, ErrorBanner, Info, PageHeader, QueryView, SelectField, Table, TextField,
  useAction, useForm,
} from '../ui';

const today = () => toDateInput(new Date());

function useOpenHubs() {
  return useQuery({ queryKey: ['hubs', 'all-open'], queryFn: () => api.get<Page<Hub>>('/hubs', { active: true, pageSize: 100 }), staleTime: 60_000 });
}

function NewRoute() {
  const navigate = useNavigate();
  const hubs = useOpenHubs();
  const form = useForm<RouteForm>(blankRoute(today()), (v) => validateRoute(v, today()));
  const create = useAction((v: RouteForm) => api.post<RouteView>('/routes', routeBody(v)), {
    success: (r) => `Route ${r.routeNo} planned`,
    onSuccess: (r) => navigate(`/routes/${r.id}`),
  });
  const v = form.values;
  return (
    <Card title="Plan a route" testId="new-route">
      <form noValidate onSubmit={form.submit(create.run)} className="stack">
        <div className="form-grid form-grid-3">
          <SelectField
            label="Hub" required placeholder="Choose the hub" options={(hubs.data?.items ?? []).map((h) => ({ value: h.id, label: `${h.code} · ${h.name}` }))}
            value={v.hubId} onChange={(e) => form.set('hubId', e.target.value)} error={form.errors.hubId} hint="Where the van starts and ends."
          />
          <TextField label="Day" type="date" required value={v.date} min={today()} onChange={(e) => form.set('date', e.target.value)} error={form.errors.date} />
          <div className="form-grid">
            <TextField label="Shift from" required value={v.from} onChange={(e) => form.set('from', e.target.value)} error={form.errors.from} maxLength={5} placeholder="08:00" />
            <TextField label="to" required value={v.to} onChange={(e) => form.set('to', e.target.value)} error={form.errors.to} maxLength={5} placeholder="20:00" />
          </div>
          <TextField label="Note" value={v.note} onChange={(e) => form.set('note', e.target.value)} error={form.errors.note} maxLength={300} />
        </div>
        <ErrorBanner error={create.error ?? hubs.error} />
        <div className="form-actions">
          <Button type="submit" className="btn btn-primary" pending={create.pending}>
            Plan route
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Routes by hub and day (PRD RTS-1). */
export function RoutesList() {
  const user = useUser();
  const hubs = useOpenHubs();
  const [hubId, setHubId] = useState('');
  const [date, setDate] = useState(today());
  const routes = useQuery({ queryKey: ['routes', hubId, date], queryFn: () => api.get<{ items: RouteView[] }>('/routes', { hubId: hubId || undefined, date: date || undefined }) });
  return (
    <>
      <PageHeader title="Routes" sub="One vehicle and driver working a hub's orders through a shift: a pickup and a drop for each order, each with its own proof of delivery." />
      <div className="stack">
        {can(user.role, 'route.manage') && <NewRoute />}
        <div className="filters">
          <SelectField label="Hub" placeholder="All hubs" options={(hubs.data?.items ?? []).map((h) => ({ value: h.id, label: `${h.code} · ${h.name}` }))} value={hubId} onChange={(e) => setHubId(e.target.value)} />
          <TextField label="Day" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <QueryView query={routes} empty="No routes for this day.">
          {(data) => (
            <Table>
              <thead>
                <tr>
                  <th>Route</th>
                  <th>Hub</th>
                  <th>Shift</th>
                  <th className="num">Orders</th>
                  <th>Vehicle</th>
                  <th>Driver</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">
                      <Link to={`/routes/${r.id}`}>{r.routeNo}</Link>
                    </td>
                    <td>{r.hub.code}</td>
                    <td className="mono">
                      {r.date} {r.from}–{r.to}
                    </td>
                    <td className="num">{r.orders}</td>
                    <td className="mono">{r.vehicle?.regNo ?? '—'}</td>
                    <td>{r.driver?.name ?? '—'}</td>
                    <td>
                      <Badge code={r.status} text={ROUTE_STATUS_TEXT[r.status]} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </QueryView>
      </div>
    </>
  );
}

function windowText(s: RouteStop): string {
  if (s.slot) return slotLabel(s.slot);
  if (s.window.from && s.window.to) return `${fmtDateTime(s.window.from)}–${fmtTime(s.window.to)}`;
  if (s.window.from) return `from ${fmtDateTime(s.window.from)}`;
  if (s.window.to) return `by ${fmtDateTime(s.window.to)}`;
  return '—';
}

function Stops({ route, canEdit }: { route: RouteView; canEdit: boolean }) {
  const move = useAction((stopIds: string[]) => api.put(`/routes/${route.id}/stops`, { stopIds }), { errorToast: true });
  const assigned = route.status !== 'PLANNED';
  const changeable = canEdit && editable(route.status);
  if (route.stops.length === 0) return <Empty>No stops yet. Add orders below.</Empty>;
  return (
    <Table>
      <thead>
        <tr>
          <th className="num">#</th>
          <th>Stop</th>
          <th>Order</th>
          <th>Place</th>
          <th>Window</th>
          <th>Planned</th>
          <th className="num">Parcels</th>
          <th>Status</th>
          <th>Trip</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {route.stops.map((s, i) => {
          const up = moveStop(route.stops, i, -1);
          const down = moveStop(route.stops, i, 1);
          return (
            <tr key={s.id} data-testid="route-stop">
              <td className="num">{s.seq}</td>
              <td>{STOP_KIND_TEXT[s.kind]}</td>
              <td className="mono">
                <Link to={`/orders/${s.order.id}`}>{s.order.orderNo}</Link>
              </td>
              <td className="small">
                {s.place.name}
                <div className="muted">
                  {s.place.address}
                  {s.place.pincode ? `, ${s.place.pincode}` : ''}
                </div>
              </td>
              <td className="small">{windowText(s)}</td>
              <td className="mono" data-testid="stop-planned">
                {s.plannedAt ? fmtTime(s.plannedAt) : '—'}
                {s.locked && <span className="muted small"> · locked</span>}
                {s.entryBan && (
                  <div className="small field-error" data-testid="stop-entry-ban">
                    In a city entry ban: {s.entryBan.name}
                    {s.entryBan.verify ? ' (rule to verify)' : ''}
                  </div>
                )}
              </td>
              <td className="num">
                {s.order.parcels ?? '—'}
                {s.parcels ? (
                  <div className="muted small" data-testid="stop-parcels">
                    {parcelText(s.parcels)}
                  </div>
                ) : (
                  s.kind === 'DROP' && (
                    <div className="small">
                      <Link to={`/orders/${s.order.id}/labels`}>Labels</Link>
                    </div>
                  )
                )}
              </td>
              <td>
                <Badge code={s.status} text={STOP_STATUS_TEXT[s.status]} testId="stop-status" />
                {s.status === 'FAILED' && s.trip?.failReason && (
                  <div className="small muted" data-testid="stop-fail-reason">
                    {FAIL_REASON_TEXT[s.trip.failReason]}
                  </div>
                )}
              </td>
              <td className="mono">{s.trip ? <Link to={`/trips/${s.trip.id}`}>{s.trip.tripNo}</Link> : '—'}</td>
              <td>
                {changeable && (
                  <div className="row-actions">
                    <button type="button" className="btn btn-small" aria-label={`Move stop ${s.seq} up`} disabled={!up || move.pending} onClick={() => up && move.run(up)}>
                      ↑
                    </button>
                    <button type="button" className="btn btn-small" aria-label={`Move stop ${s.seq} down`} disabled={!down || move.pending} onClick={() => down && move.run(down)}>
                      ↓
                    </button>
                    <ActionButton action={() => api.put(`/routes/${route.id}/stops/${s.id}/lock`, { locked: !s.locked })} testId="stop-lock">
                      {s.locked ? 'Unlock' : 'Lock'}
                    </ActionButton>
                    {s.kind === 'DROP' && (!assigned || s.trip?.status === 'ASSIGNED') && (
                      <ConfirmButton
                        label="Take off"
                        title={`Take ${s.order.orderNo} off ${route.routeNo}?`}
                        message={assigned ? 'Its trip is cancelled and the order is open again, for a carrier or another route.' : 'The order stays open for another route or a single trip.'}
                        reason={assigned ? { label: 'Why', min: 3, max: 300 } : undefined}
                        confirmLabel="Take off"
                        danger
                        action={(note) => api.post(`/routes/${route.id}/remove-order`, { orderId: s.order.id, ...(assigned ? { note } : {}) })}
                        success={`${s.order.orderNo} taken off`}
                      />
                    )}
                  </div>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

function AddOrders({ route }: { route: RouteView }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [hire, setHire] = useState('');
  const candidates = useQuery({ queryKey: ['route-candidates', route.id], queryFn: () => api.get<{ items: RouteCandidate[] }>(`/routes/${route.id}/candidates`) });
  // Only orders still listed: one taken elsewhere since it was ticked drops out of the list and of the request.
  const live = picked.filter((id) => candidates.data?.items.some((o) => o.id === id));
  // On an assigned route each added order goes to the driver at once, so its hire is set here (or by the earning rule).
  const assigned = route.status !== 'PLANNED';
  const hireError = assigned ? rupeesError(hire, { required: false }) : null;
  const kg = pickedKg(candidates.data?.items ?? [], live);
  const add = useAction(
    () => api.post(`/routes/${route.id}/orders`, { orderIds: live, ...(assigned && hire.trim() ? { hirePricePaise: parseRupees(hire) } : {}) }),
    {
      success: assigned ? `${live.length} added and sent to ${route.driver?.name ?? 'the driver'}` : `${live.length} added`,
      onSuccess: () => {
        setPicked([]);
        setHire('');
      },
    },
  );
  return (
    <Card title={assigned ? 'Add orders to the running route' : 'Add orders'} testId="route-add-orders">
      <QueryView query={candidates} empty="No open orders from this hub, or from no hub, are waiting for a vehicle.">
        {(data) => (
          <div className="stack">
            <Table>
              <thead>
                <tr>
                  <th />
                  <th>Order</th>
                  <th>Customer</th>
                  <th>Drop</th>
                  <th>Slot or reporting</th>
                  <th>Weight</th>
                  <th>Vehicle</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((o) => (
                  <tr key={o.id}>
                    <td>
                      <CheckField label={`Add ${o.orderNo}`} checked={picked.includes(o.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, o.id] : p.filter((x) => x !== o.id)))} />
                    </td>
                    <td className="mono">
                      <Link to={`/orders/${o.id}`}>{o.orderNo}</Link>
                      {!o.fromHub && <div className="muted small">own pickup</div>}
                    </td>
                    <td>{o.customer.name}</td>
                    <td className="small">
                      {o.dropName}, {o.dropCity} {o.dropPincode ?? ''}
                    </td>
                    <td className="small">{o.slot ? slotLabel(o.slot) : fmtDateTime(o.reportingAt)}</td>
                    <td>{o.weightKg} kg</td>
                    <td>{label(o.vehicleType)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {assigned && (
              <>
                <p className="hint">
                  Each order is given to the driver at once, picked up after the stops already planned. The route is refused if the vehicle would carry more than {route.vehicle?.payloadKg ?? '?'} kg at once.
                  {live.length > 0 && ` Ticked: ${kg} kg.`}
                </p>
                <TextField
                  label="Hire for the added orders (₹)" inputMode="decimal" value={hire} onChange={(e) => setHire(e.target.value)} error={hireError ?? undefined}
                  hint={route.hirePricePaise != null ? 'Added to the route hire and split over these orders.' : 'Split over these orders. Leave empty to pay each by the driver earning rule.'}
                />
              </>
            )}
            <ErrorBanner error={add.error} />
            <div className="form-actions">
              <Button className="btn btn-primary" pending={add.pending} disabled={live.length === 0 || !!hireError} onClick={() => add.run()}>
                Add {live.length || ''} to the route
              </Button>
            </div>
          </div>
        )}
      </QueryView>
    </Card>
  );
}

function AssignRoute({ route }: { route: RouteView }) {
  const user = useUser();
  const canOverride = can(user.role, 'order.override');
  // Vehicles free in the shift that carry the route's heaviest moment, smallest first (any body type).
  const vehicles = useQuery({ queryKey: ['route-vehicles', route.id, route.load.peakKg], queryFn: () => api.get<{ peakKg: number; items: RouteVehicle[] }>(`/routes/${route.id}/vehicles`) });
  const form = useForm({ vehicleId: '', driverId: '', hire: '', overrideReason: '' }, (v) => ({
    ...(v.vehicleId ? {} : { vehicleId: 'Choose a vehicle' }),
    ...(v.driverId ? {} : { driverId: 'Choose a driver' }),
    ...(rupeesError(v.hire, { required: false }) ? { hire: rupeesError(v.hire, { required: false })! } : {}),
    ...(v.overrideReason.trim() && v.overrideReason.trim().length < 10 ? { overrideReason: 'At least 10 characters' } : {}),
  }));
  const v = form.values;
  const chosen = vehicles.data?.items.find((x) => x.vehicle.id === v.vehicleId);
  const assign = useAction(
    () => api.post<RouteView>(`/routes/${route.id}/assign`, {
      vehicleId: v.vehicleId, driverId: v.driverId,
      ...(v.hire.trim() ? { hirePricePaise: parseRupees(v.hire) } : {}),
      ...(canOverride && v.overrideReason.trim() ? { overrideReason: v.overrideReason.trim() } : {}),
    }),
    { success: (r) => `${r.routeNo} assigned: ${r.orders} trips created` },
  );
  return (
    <Card title="Assign the route" testId="route-assign">
      <form noValidate onSubmit={form.submit(() => assign.run())} className="stack">
        <p className="hint">
          Every order gets its own trip with this vehicle and driver, or none does if one fails a check. The vehicle must carry {route.load.peakKg} kg at once, the most on board in this stop order; the vehicle and driver are held only during the shift.
        </p>
        <div className="form-grid form-grid-3">
          <SelectField
            label="Vehicle" required placeholder={vehicles.data && vehicles.data.items.length === 0 ? 'No free vehicle carries this load' : 'Choose a free vehicle'}
            options={(vehicles.data?.items ?? []).map((x) => ({ value: x.vehicle.id, label: `${x.vehicle.regNo} · ${label(x.vehicle.vehicleType)}, ${x.vehicle.payloadKg} kg · ${x.vehicle.owner.name}` }))}
            value={v.vehicleId}
            onChange={(e) => {
              form.set('vehicleId', e.target.value);
              form.set('driverId', '');
            }}
            error={form.errors.vehicleId}
          />
          <SelectField label="Driver" required placeholder="Choose the driver" options={(chosen?.drivers ?? []).map((d) => ({ value: d.id, label: d.employment === 'EMPLOYED' ? `${d.name} · employed, ${d.onShift ? 'on shift' : 'no shift then'}` : d.name }))} value={v.driverId} onChange={(e) => form.set('driverId', e.target.value)} error={form.errors.driverId} />
          <TextField label="Hire for the route (₹)" inputMode="decimal" value={v.hire} onChange={(e) => form.set('hire', e.target.value)} error={form.errors.hire} hint="Split over the orders. Leave empty to pay each by the driver earning rule; none for an employed driver." />
          {canOverride && <TextField label="Override reason" value={v.overrideReason} onChange={(e) => form.set('overrideReason', e.target.value)} error={form.errors.overrideReason} hint="Only to dispatch despite a failed compliance check." maxLength={500} />}
        </div>
        <ErrorBanner error={assign.error ?? vehicles.error} />
        <div className="form-actions">
          <Button type="submit" className="btn btn-primary" pending={assign.pending}>
            Assign route
          </Button>
        </div>
      </form>
    </Card>
  );
}

/**
 * Moves one order to another route of the same hub and day (PRD RTS-5), planned or assigned: off an assigned route its
 * trip is cancelled (with the reason); onto one it is given to the driver at once, with an optional hire.
 */
function MoveOrder({ route }: { route: RouteView }) {
  const [orderId, setOrderId] = useState('');
  const [toRouteId, setToRouteId] = useState('');
  const [note, setNote] = useState('');
  const [hire, setHire] = useState('');
  const others = useQuery({
    queryKey: ['routes', route.hub.id, route.date],
    queryFn: () => api.get<{ items: RouteView[] }>('/routes', { hubId: route.hub.id, date: route.date }),
  });
  const targets = moveTargets(route, others.data?.items ?? [], new Date());
  const target = targets.find((x) => x.id === toRouteId);
  const orders = movableOrders(route);
  const leavingAssigned = route.status === 'ASSIGNED';
  const toAssigned = target?.status === 'ASSIGNED';
  const noteError = leavingAssigned && note.trim().length < 3 ? 'Say why (its trip on this route is cancelled)' : null;
  const hireError = toAssigned ? rupeesError(hire, { required: false }) : null;
  const moving = useAction(
    () => api.post(`/routes/${route.id}/move-order`, {
      orderId, toRouteId, ...(leavingAssigned ? { note: note.trim() } : {}), ...(toAssigned && hire.trim() ? { hirePricePaise: parseRupees(hire) } : {}),
    }),
    { success: 'Order moved', onSuccess: () => { setOrderId(''); setNote(''); setHire(''); } },
  );
  if (targets.length === 0 || orders.length === 0) return null;
  return (
    <Card title="Move an order to another route" testId="route-move-order">
      <div className="form-grid form-grid-3">
        <SelectField label="Order" placeholder="Choose the order" options={orders.map((o) => ({ value: o.id, label: o.orderNo }))} value={orderId} onChange={(e) => setOrderId(e.target.value)} />
        <SelectField
          label="To route" placeholder="Choose the route" value={toRouteId} onChange={(e) => setToRouteId(e.target.value)}
          options={targets.map((x) => ({ value: x.id, label: `${x.routeNo} · ${x.from}–${x.to} · ${x.orders} orders${x.status === 'ASSIGNED' ? ` · ${x.driver?.name ?? 'assigned'}` : ''}` }))}
        />
        {leavingAssigned && <TextField label="Why" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} error={orderId ? noteError ?? undefined : undefined} hint="Its trip on this route is cancelled." />}
        {toAssigned && (
          <TextField
            label="Hire for the order (₹)" inputMode="decimal" value={hire} onChange={(e) => setHire(e.target.value)} error={hireError ?? undefined}
            hint={target?.hirePricePaise != null ? 'Added to the route hire.' : 'Empty: paid by the driver earning rule.'}
          />
        )}
      </div>
      {toAssigned && <p className="hint">On an assigned route the order goes to its driver at once, within the vehicle's load.</p>}
      <ErrorBanner error={moving.error ?? others.error} />
      <div className="form-actions">
        <Button className="btn" pending={moving.pending} disabled={!orderId || !toRouteId || !!noteError || !!hireError} onClick={() => moving.run()}>
          Move
        </Button>
      </div>
    </Card>
  );
}

/** One route: its stops in order, adding and moving them, assigning and cancelling (PRD RTS-1, RTS-2, RTS-6). */
export function RouteDetail() {
  const { id = '' } = useParams();
  const user = useUser();
  const canEdit = can(user.role, 'route.manage');
  const route = useQuery({ queryKey: ['route', id], queryFn: () => api.get<RouteView>(`/routes/${id}`) });
  return (
    <QueryView query={route}>
      {(r) => (
        <>
          <PageHeader
            title={`Route ${r.routeNo}`}
            sub={`${r.hub.code} · ${r.hub.name}, ${r.date} ${r.from}–${r.to}`}
            actions={
              canEdit && (r.status === 'PLANNED' || r.status === 'ASSIGNED') ? (
                <ConfirmButton
                  label="Cancel route" title={`Cancel ${r.routeNo}?`} danger confirmLabel="Cancel route" reason={{ label: 'Why', min: 3, max: 300 }}
                  message="Its trips are cancelled and its orders are open again. A route whose driver has started cannot be cancelled."
                  action={(note) => api.post(`/routes/${r.id}/cancel`, { note })} success="Route cancelled"
                />
              ) : null
            }
          />
          <div className="stack">
            <Card title="Route" testId="route-summary">
              <div className="info-grid">
                <Info label="Status" testId="route-status">
                  <Badge code={r.status} text={ROUTE_STATUS_TEXT[r.status]} />
                </Info>
                <Info label="Orders">{r.orders}</Info>
                <Info label="Load" testId="route-load">
                  {r.load.totalKg} kg, at most {r.load.peakKg} kg on board{r.vehicle ? ` of ${r.vehicle.payloadKg} kg` : ''}
                  {r.load.peakVolumeL ? `; at most ${r.load.peakVolumeL.toLocaleString('en-IN')} litres` : ''}
                </Info>
                <Info label="Vehicle">{r.vehicle ? `${r.vehicle.regNo} · ${label(r.vehicle.vehicleType)}` : '—'}</Info>
                <Info label="Driver">{r.driver?.name ?? '—'}</Info>
                {r.hirePricePaise != null && <Info label="Route hire">{formatPaise(r.hirePricePaise)}</Info>}
                <Info label="Starts and ends at">{r.hub.addressLine}</Info>
                {r.note && <Info label="Note">{r.note}</Info>}
                {r.cancelNote && <Info label="Cancelled because">{r.cancelNote}</Info>}
              </div>
            </Card>
            <Card
              title="Stops" testId="route-stops"
              actions={
                canEdit && editable(r.status) && r.stops.length > 2 ? (
                  <ActionButton action={() => api.post(`/routes/${r.id}/replan`)} success="Stops planned again" testId="route-replan">
                    Re-plan the stops
                  </ActionButton>
                ) : null
              }
            >
              <p className="hint">
                Re-planning puts the stops in the cheapest order within their windows, the vehicle's load and the city's entry rules; stops the driver has reached stay first, and locked stops keep their place
                among them. A route on the road is timed again from the driver's live position.
              </p>
              <Stops route={r} canEdit={canEdit} />
            </Card>
            {canEdit && (r.status === 'PLANNED' || r.status === 'ASSIGNED') && r.stops.length > 0 && <MoveOrder route={r} />}
            {canEdit && takesOrders(r, new Date()) && <AddOrders route={r} />}
            {r.status === 'PLANNED' && r.stops.length > 0 && can(user.role, 'order.assign') && <AssignRoute route={r} />}
            {r.status === 'COMPLETED' && can(user.role, 'cod.cashUp') && <RouteCashUp routeId={r.id} />}
            {r.status !== 'PLANNED' && can(user.role, 'cost.manage') && <RouteCostsCard routeId={r.id} />}
            {r.status === 'ASSIGNED' && canEdit && (
              <p className="hint">
                To hand one order to a carrier, take it off the route, then book it from its order page. <ActionButton action={() => route.refetch()}>Refresh</ActionButton>
              </p>
            )}
          </div>
        </>
      )}
    </QueryView>
  );
}
