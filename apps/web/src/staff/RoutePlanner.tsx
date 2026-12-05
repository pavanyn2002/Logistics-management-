import { useQuery } from '@tanstack/react-query';
import { Suspense, lazy, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { fmtDateTime, fmtTime, toDateInput } from '../lib/format';
import type { Hub } from '../lib/hubs';
import {
  MAX_PLAN_ORDERS, ROUTE_COLOURS, SOLVER_TEXT, TRAVEL_TEXT, applyBody, blankFleetRow, fleetBody, fleetValid, planRequestKey, planTotals, validateFleet, vehicleLabel,
  type FleetRow, type Plan, type PlanCandidate,
} from '../lib/route-plan';
import { STOP_KIND_TEXT, validateRoute, type RouteView } from '../lib/routes';
import { slotLabel } from '../lib/slots';
import type { Page, VehicleType } from '../lib/types';
import { Button, Card, CheckField, Empty, ErrorBanner, Info, Notice, PageHeader, QueryView, SelectField, Table, TextField, useAction } from '../ui';
import { useVehicleTypes } from './Orders';

const RoutePlanMapCanvas = lazy(() => import('./RoutePlanMapCanvas'));
const today = () => toDateInput(new Date());
const hours = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`);

/** The fleet to plan with: kinds of vehicle (a type from the catalogue, or values typed in), how many. */
function FleetEditor({ rows, types, onChange }: { rows: FleetRow[]; types: VehicleType[]; onChange: (rows: FleetRow[]) => void }) {
  const v = validateFleet(rows);
  const set = (i: number, key: keyof FleetRow, value: string) => onChange(rows.map((r, j) => (j === i ? { ...r, [key]: value } : r)));
  // Choosing a type empties the payload, so the type's own is used unless one is typed over it.
  const pick = (i: number, code: string) => onChange(rows.map((r, j) => (j === i ? { ...r, vehicleType: code, payloadKg: code ? '' : r.payloadKg || '750' } : r)));
  return (
    <div className="stack" data-testid="plan-fleet">
      {rows.map((r, i) => (
        <div className="form-grid form-grid-4" key={i}>
          <SelectField
            label="Vehicle type" placeholder="Any (type the payload)" value={r.vehicleType} onChange={(e) => pick(i, e.target.value)}
            options={types.filter((t) => t.active || t.code === r.vehicleType).map((t) => ({ value: t.code, label: `${t.name} · ${t.payloadKg} kg` }))}
          />
          <TextField label="Payload (kg)" inputMode="numeric" value={r.payloadKg} onChange={(e) => set(i, 'payloadKg', e.target.value)} error={v.rows[i]?.payloadKg} hint={r.vehicleType ? 'Empty: the type\'s.' : undefined} />
          <TextField label="Parcels at most" inputMode="numeric" value={r.maxParcels} onChange={(e) => set(i, 'maxParcels', e.target.value)} error={v.rows[i]?.maxParcels} hint="Empty: not counted." />
          <TextField label="Vehicles" inputMode="numeric" value={r.count} onChange={(e) => set(i, 'count', e.target.value)} error={v.rows[i]?.count} />
          <TextField label="Load space (litres)" inputMode="numeric" value={r.volumeL} onChange={(e) => set(i, 'volumeL', e.target.value)} error={v.rows[i]?.volumeL} hint={r.vehicleType ? 'Empty: from the type\'s body size.' : 'Empty: not counted.'} />
          <TextField
            label="Gross weight (kg)" inputMode="numeric" value={r.gvwKg} onChange={(e) => set(i, 'gvwKg', e.target.value)} error={v.rows[i]?.gvwKg}
            hint={r.vehicleType ? 'Empty: the type\'s. Unknown: every entry rule binds it.' : 'For city entry rules; empty: every rule binds it.'}
          />
          <div className="form-actions">
            {rows.length > 1 && (
              <button type="button" className="btn btn-small" onClick={() => onChange(rows.filter((_r, j) => j !== i))}>
                Remove
              </button>
            )}
          </div>
        </div>
      ))}
      {v.total && <p className="field-error">{v.total}</p>}
      <div>
        <button type="button" className="btn btn-small" onClick={() => onChange([...rows, blankFleetRow()])} disabled={rows.length >= 10}>
          Add a kind of vehicle
        </button>
      </div>
    </div>
  );
}

function OrdersToPlan({ items, picked, onPick }: { items: PlanCandidate[]; picked: Set<string>; onPick: (ids: Set<string>) => void }) {
  const mapped = items.filter((o) => o.mapped);
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    onPick(next);
  };
  return (
    <div className="stack">
      <div className="row-actions">
        <button type="button" className="btn btn-small" onClick={() => onPick(new Set(mapped.slice(0, MAX_PLAN_ORDERS).map((o) => o.id)))}>
          Pick all {Math.min(mapped.length, MAX_PLAN_ORDERS)}
        </button>
        <button type="button" className="btn btn-small" onClick={() => onPick(new Set())}>
          Pick none
        </button>
        <span className="muted small">{picked.size} picked</span>
      </div>
      <Table>
        <thead>
          <tr>
            <th />
            <th>Order</th>
            <th>Customer</th>
            <th>Drop</th>
            <th>Slot or reporting</th>
            <th className="num">Weight</th>
            <th className="num">Volume</th>
            <th className="num">Parcels</th>
          </tr>
        </thead>
        <tbody>
          {items.map((o) => (
            <tr key={o.id}>
              <td>
                <CheckField label={`Plan ${o.orderNo}`} checked={picked.has(o.id)} disabled={!o.mapped} onChange={(e) => toggle(o.id, e.target.checked)} />
              </td>
              <td className="mono">
                <Link to={`/orders/${o.id}`}>{o.orderNo}</Link>
                {!o.fromHub && <div className="muted small">own pickup</div>}
              </td>
              <td>{o.customer.name}</td>
              <td className="small">
                {o.dropName}, {o.dropCity} {o.dropPincode ?? ''}
                {!o.mapped && <div className="field-error">No map point: set the drop's location to plan it</div>}
              </td>
              <td className="small">{o.slot ? slotLabel(o.slot) : fmtDateTime(o.reportingAt)}</td>
              <td className="num">{o.weightKg} kg</td>
              <td className="num">{o.volumeL != null ? `${o.volumeL} L` : '—'}</td>
              <td className="num">{o.packages ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

function PlanView({ plan, typeName, onCreate, creating, error }: { plan: Plan; typeName: (code: string) => string | undefined; onCreate: () => void; creating: boolean; error: unknown }) {
  const t = planTotals(plan);
  return (
    <Card title="The plan" testId="plan-result">
      <div className="stack">
        <div className="info-grid">
          <Info label="Routes" testId="plan-routes">{t.routes}</Info>
          <Info label="Orders planned">{t.orders}</Info>
          <Info label="Left out">{t.left}</Info>
          <Info label="Distance">{t.km} km</Info>
          <Info label="Planned by">{SOLVER_TEXT[plan.solver]}</Info>
        </div>
        {plan.note && <Notice tone="warn">{plan.note}</Notice>}
        {plan.travelNote && <Notice tone="warn">{plan.travelNote}</Notice>}
        {plan.entryNote && <Notice tone="warn">{plan.entryNote}</Notice>}
        {plan.shiftNote && <Notice tone="warn">{plan.shiftNote}</Notice>}
        <p className="hint" data-testid="plan-travel">
          {TRAVEL_TEXT[plan.travel]}{' '}
          {plan.entryRules > 0 ? `${plan.entryRules} goods-vehicle entry rule${plan.entryRules === 1 ? '' : 's'} of the city kept each vehicle out of its bans by its gross weight. ` : ''}
          Nothing is saved until you create the routes.
        </p>
        {plan.tiles ? (
          <Suspense fallback={<p className="muted">Loading the map…</p>}>
            <RoutePlanMapCanvas plan={plan} tiles={plan.tiles} />
          </Suspense>
        ) : (
          <p className="muted small">No map tiles are set (Settings → maps.tileUrl), so the plan is listed without a map.</p>
        )}
        {plan.routes.map((r, i) => (
          <div key={i} className="stack" data-testid="plan-route">
            <h3>
              <span className={`route-swatch route-colour-${i % ROUTE_COLOURS.length}`} aria-hidden="true" /> Route {i + 1}: {vehicleLabel(r, r.vehicleType ? typeName(r.vehicleType) : undefined)} · {r.stops.length / 2} orders · {r.distanceKm} km ·{' '}
              {hours(r.minutes)} · at most {r.peakKg} kg{r.peakVolumeL > 0 ? ` and ${r.peakVolumeL.toLocaleString('en-IN')} litres` : ''} on board · back by {fmtTime(r.endsAt)}
            </h3>
            <Table>
              <thead>
                <tr>
                  <th className="num">#</th>
                  <th>Planned</th>
                  <th>Stop</th>
                  <th>Order</th>
                  <th>Place</th>
                </tr>
              </thead>
              <tbody>
                {r.stops.map((s, n) => (
                  <tr key={`${s.orderId}:${s.kind}`}>
                    <td className="num">{n + 1}</td>
                    <td className="mono">{fmtTime(s.plannedAt)}</td>
                    <td>{STOP_KIND_TEXT[s.kind]}</td>
                    <td className="mono">{s.orderNo}</td>
                    <td className="small">{s.place}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        ))}
        {plan.unassigned.length > 0 && (
          <>
            <h3>Left out</h3>
            <Table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Why</th>
                </tr>
              </thead>
              <tbody>
                {plan.unassigned.map((u) => (
                  <tr key={u.orderId} data-testid="plan-unassigned">
                    <td className="mono">
                      <Link to={`/orders/${u.orderId}`}>{u.orderNo}</Link>
                    </td>
                    <td>{u.message}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </>
        )}
        <ErrorBanner error={error} />
        <div className="form-actions">
          <Button className="btn btn-primary" pending={creating} disabled={plan.routes.length === 0} onClick={onCreate}>
            Create {plan.routes.length} route{plan.routes.length === 1 ? '' : 's'}
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** Plans a hub's orders for a day into routes for a fleet (PRD RTS-4), then creates them. */
export function RoutePlanner() {
  const navigate = useNavigate();
  const types = useVehicleTypes();
  const typeName = (code: string) => types.data?.find((t) => t.code === code)?.name;
  const hubs = useQuery({ queryKey: ['hubs', 'all-open'], queryFn: () => api.get<Page<Hub>>('/hubs', { active: true, pageSize: 100 }), staleTime: 60_000 });
  const [shift, setShift] = useState({ hubId: '', date: today(), from: '08:00', to: '20:00', note: '' });
  const [fleet, setFleet] = useState<FleetRow[]>([blankFleetRow()]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // The plan with the request it answers: shown and created only while the form still asks the same (bug 250), so a
  // plan arriving after the hub, day, shift, fleet or orders changed is never created with the new values.
  const [answer, setAnswer] = useState<{ key: string; plan: Plan } | null>(null);
  const shiftErrors = validateRoute(shift, today());
  const ready = !!shift.hubId && !shiftErrors.date;
  const candidates = useQuery({
    queryKey: ['plan-candidates', shift.hubId, shift.date],
    queryFn: () => api.get<{ items: PlanCandidate[] }>('/route-planning/candidates', { hubId: shift.hubId, date: shift.date }),
    enabled: ready,
  });
  // Only orders still listed: one taken meanwhile drops out of the request.
  const live = useMemo(() => (candidates.data?.items ?? []).filter((o) => picked.has(o.id) && o.mapped).map((o) => o.id), [candidates.data, picked]);
  const fleetCheck = validateFleet(fleet);
  const canPlan = ready && Object.keys(shiftErrors).length === 0 && fleetValid(fleetCheck) && live.length > 0;
  const body = { hubId: shift.hubId, date: shift.date, from: shift.from.trim(), to: shift.to.trim() };
  const request = { ...body, orderIds: live, fleet: fleetBody(fleet) };
  const key = planRequestKey(request);
  const plan = answer?.key === key ? answer.plan : null;
  const planning = useAction(async () => ({ key, plan: await api.post<Plan>('/route-planning/plan', request) }), { onSuccess: (a) => setAnswer(a) });
  const creating = useAction(() => api.post<{ items: RouteView[] }>('/route-planning/apply', { ...body, ...applyBody(plan!), ...(shift.note.trim() ? { note: shift.note.trim() } : {}) }), {
    success: (r) => `${r.items.length} route${r.items.length === 1 ? '' : 's'} created`,
    onSuccess: () => navigate(`/routes/board?date=${shift.date}&hubId=${shift.hubId}`),
  });
  const change = (next: Partial<typeof shift>) => {
    setShift((s) => ({ ...s, ...next }));
    setAnswer(null);
  };
  return (
    <>
      <PageHeader title="Plan routes" sub="Group a hub's orders for a day into routes for your vehicles, in order, within their delivery windows and each vehicle's load." />
      <div className="stack">
        <Card title="Hub, day and shift" testId="plan-shift">
          <div className="form-grid form-grid-4">
            <SelectField
              label="Hub" required placeholder="Choose the hub" options={(hubs.data?.items ?? []).map((h) => ({ value: h.id, label: `${h.code} · ${h.name}` }))}
              value={shift.hubId} onChange={(e) => { change({ hubId: e.target.value }); setPicked(new Set()); }}
            />
            <TextField label="Day" type="date" required value={shift.date} min={today()} onChange={(e) => { change({ date: e.target.value }); setPicked(new Set()); }} error={shift.date ? shiftErrors.date : undefined} />
            <TextField label="Shift from" required value={shift.from} onChange={(e) => change({ from: e.target.value })} error={shiftErrors.from} maxLength={5} />
            <TextField label="to" required value={shift.to} onChange={(e) => change({ to: e.target.value })} error={shiftErrors.to} maxLength={5} />
          </div>
          <TextField label="Note on the routes" value={shift.note} onChange={(e) => setShift((s) => ({ ...s, note: e.target.value }))} error={shiftErrors.note} maxLength={300} />
          <ErrorBanner error={hubs.error} />
        </Card>
        <Card title="Fleet">
          <FleetEditor rows={fleet} types={types.data ?? []} onChange={(rows) => { setFleet(rows); setAnswer(null); }} />
          <ErrorBanner error={types.error} />
        </Card>
        <Card title="Orders to plan" testId="plan-orders">
          {ready ? (
            <QueryView query={candidates} empty="No open orders from this hub, or from no hub, are due that day.">
              {(data) => <OrdersToPlan items={data.items} picked={picked} onPick={(ids) => { setPicked(ids); setAnswer(null); }} />}
            </QueryView>
          ) : (
            <Empty>Choose the hub and the day.</Empty>
          )}
          <ErrorBanner error={planning.error} />
          <div className="form-actions">
            <Button className="btn btn-primary" pending={planning.pending} disabled={!canPlan} onClick={() => planning.run()}>
              Plan {live.length || ''} orders
            </Button>
          </div>
        </Card>
        {plan && <PlanView plan={plan} typeName={typeName} onCreate={() => creating.run()} creating={creating.pending} error={creating.error} />}
      </div>
    </>
  );
}
