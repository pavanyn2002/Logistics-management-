import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import {
  COST_KINDS, COST_KIND_TEXT, WEEKDAY_SHORT, blankShiftForm, costEntry, shiftBody, toggleWeekday, validateShiftForm,
  type CostReport, type Employment, type RouteCostKind, type RouteCosts, type Shift, type ShiftForm,
} from '../lib/fleet';
import { fmtDate, fmtDateTime, fmtTime, toDateInput } from '../lib/format';
import type { Hub } from '../lib/hubs';
import { formatPaise } from '../lib/money';
import { can } from '../lib/perm';
import type { Page, Party } from '../lib/types';
import {
  Badge, Button, Card, CheckField, ConfirmButton, ErrorBanner, Info, Notice, PageHeader, PartyPicker, QueryView, SelectField, Table, TextField,
  useAction, useForm, type PickedParty,
} from '../ui';

const daysFrom = (n: number) => toDateInput(new Date(Date.now() + n * 86_400_000));

function useHubs(ownerId?: string | null) {
  return useQuery({ queryKey: ['hubs', 'open', ownerId ?? 'all'], queryFn: () => api.get<Page<Hub>>('/hubs', { active: true, ownerId: ownerId ?? undefined, pageSize: 100 }), staleTime: 60_000 });
}

/**
 * A driver's employment (PRD FLT-1): a gig driver is offered jobs and has the gig-worker rights; an employed driver
 * (of the client, or of a merchant) works shifts at a hub and is given routes, with no hire.
 */
export function EmploymentCard({ party }: { party: Party }) {
  const user = useUser();
  const canEdit = can(user.role, 'fleet.manage');
  const [editing, setEditing] = useState(false);
  // The current employer, so changing only the hub keeps them (review of L32).
  const employer = useQuery({ queryKey: ['party', party.employerId], queryFn: () => api.get<Party>(`/parties/${party.employerId}`), enabled: !!party.employerId });
  const employed = (party.employment ?? 'GIG') === 'EMPLOYED';
  const ready = !party.employerId || !!employer.data;
  return (
    <Card
      title="Employment"
      testId="employment"
      actions={canEdit && !editing ? <button type="button" className="btn btn-small" onClick={() => setEditing(true)} disabled={!ready} data-testid="employment-edit">Change</button> : null}
    >
      {editing && ready ? (
        <EmploymentForm party={party} employer={employer.data ? { id: employer.data.id, name: employer.data.name, phone: employer.data.phone } : null} onDone={() => setEditing(false)} />
      ) : (
        <dl className="info-grid">
          <Info label="Works as" testId="employment-value">{employed ? 'Employed' : 'Gig driver'}</Info>
          {employed && <Info label="Employer">{party.employerId ? <Link to={`/parties/${party.employerId}`}>{employer.data?.name ?? 'Open the merchant'}</Link> : "The client's own staff"}</Info>}
          {employed && (
            <Info label="Shifts">
              <Link to={`/shifts?driverId=${party.id}`}>See their shifts</Link>
            </Info>
          )}
        </dl>
      )}
    </Card>
  );
}

function EmploymentForm({ party, employer: initialEmployer, onDone }: { party: Party; employer: PickedParty | null; onDone: () => void }) {
  const [employment, setEmployment] = useState<Employment>(party.employment ?? 'GIG');
  const [employer, setEmployer] = useState<PickedParty | null>(initialEmployer);
  const [homeHubId, setHomeHubId] = useState(party.homeHubId ?? '');
  const hubs = useHubs(employer?.id ?? null);
  const save = useAction(
    () => api.put(`/parties/${party.id}/employment`, employment === 'EMPLOYED' ? { employment, ...(employer ? { employerId: employer.id } : {}), ...(homeHubId ? { homeHubId } : {}) } : { employment }),
    { success: 'Employment saved', onSuccess: onDone },
  );
  const employed = (party.employment ?? 'GIG') === 'EMPLOYED';
  return (
    <form noValidate onSubmit={(e) => { e.preventDefault(); save.run(); }} className="stack">
      <SelectField
        label="Works as" value={employment} onChange={(e) => setEmployment(e.target.value as Employment)} data-testid="employment-kind"
        options={[{ value: 'GIG', label: 'Gig driver: offered jobs, paid per trip' }, { value: 'EMPLOYED', label: 'Employed: works shifts at a hub, paid a wage' }]}
      />
      {employment === 'EMPLOYED' && (
        <div className="form-grid form-grid-2">
          <PartyPicker label="Employed by a merchant" roles={['CUSTOMER']} value={employer} onChange={(p) => { setEmployer(p); setHomeHubId(''); }} hint="Leave empty for the client's own staff. A merchant's driver carries only that merchant's orders." />
          <SelectField
            label="Home hub" placeholder="None" value={homeHubId} onChange={(e) => setHomeHubId(e.target.value)}
            options={(hubs.data?.items ?? []).map((h) => ({ value: h.id, label: `${h.code} · ${h.name}` }))}
          />
        </div>
      )}
      {employment === 'GIG' && employed && <Notice tone="warn">Their shifts not yet over are cancelled, and they are offered jobs again when online.</Notice>}
      <ErrorBanner error={save.error} />
      <div className="form-actions">
        <Button type="submit" className="btn btn-primary" pending={save.pending} data-testid="employment-save">Save</Button>
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

/** A customer that is the client's own store (PRD FLT-3): its deliveries raise no transport invoice. */
export function OwnStoreCard({ party }: { party: Party }) {
  const user = useUser();
  const own = !!party.ownStore;
  return (
    <Card title="Own store" testId="own-store">
      <p className="hint">
        {own
          ? "This is the client's own store: delivering its goods is part of the store's sale and raises no transport invoice. What the routes cost is still recorded."
          : 'A merchant billed for each delivery with a transport invoice, as usual.'}
      </p>
      {can(user.role, 'store.manage') && (
        <ConfirmButton
          label={own ? 'Bill its deliveries again' : "Mark as the client's own store"}
          title={own ? 'Bill this customer for deliveries?' : "Mark this customer as the client's own store?"}
          message={own ? 'Deliveries not yet invoiced will need a transport invoice.' : 'Deliveries for it will not be invoiced. Ask your CA whether this fits how the store is set up.'}
          confirmLabel="Save"
          className="btn btn-small"
          action={() => api.put(`/parties/${party.id}/own-store`, { ownStore: !own })}
          success="Saved"
        />
      )}
    </Card>
  );
}

function AddShifts({ initialDriver }: { initialDriver: PickedParty | null }) {
  const [driver, setDriver] = useState<PickedParty | null>(initialDriver);
  const [saved, setSaved] = useState(0);
  const form = useForm<ShiftForm>({ ...blankShiftForm(daysFrom(0)), driverId: initialDriver?.id ?? '' }, validateShiftForm);
  const hubs = useHubs();
  const add = useAction((body: Record<string, unknown>) => api.post<{ added: number }>('/shifts', body), {
    success: (r) => `${r.added} shift${r.added === 1 ? '' : 's'} added`,
    onSuccess: () => setSaved((n) => n + 1),
  });
  const v = form.values;
  return (
    <Card title="Add shifts" testId="shift-add">
      <form key={saved} noValidate onSubmit={form.submit((values) => add.run(shiftBody(values)))} className="stack">
        <p className="hint">For employed drivers. One shift on each chosen day of the range, at most 62 days at a time; a day overlapping a shift they already have is refused.</p>
        <div className="form-grid form-grid-3">
          <PartyPicker label="Driver" roles={['DRIVER']} activeOnly value={driver} onChange={(p) => { setDriver(p); form.set('driverId', p?.id ?? ''); }} error={form.errors.driverId} required />
          <SelectField label="Hub" required placeholder="Choose the hub" options={(hubs.data?.items ?? []).map((h) => ({ value: h.id, label: `${h.code} · ${h.name}` }))} value={v.hubId} onChange={(e) => form.set('hubId', e.target.value)} error={form.errors.hubId} data-testid="shift-hub" />
          <TextField label="Note" value={v.note} onChange={(e) => form.set('note', e.target.value)} maxLength={200} />
          <TextField label="First day" type="date" value={v.from} onChange={(e) => form.set('from', e.target.value)} error={form.errors.from} data-testid="shift-from" />
          <TextField label="Last day" type="date" value={v.to} onChange={(e) => form.set('to', e.target.value)} error={form.errors.to} data-testid="shift-to" />
          <div />
          <TextField label="Starts" value={v.start} onChange={(e) => form.set('start', e.target.value)} error={form.errors.start} maxLength={5} placeholder="08:00" data-testid="shift-start" />
          <TextField label="Ends" value={v.end} onChange={(e) => form.set('end', e.target.value)} error={form.errors.end} maxLength={5} placeholder="18:00" hint="24-hour, the same day." data-testid="shift-end" />
        </div>
        <fieldset className="weekday-picks">
          <legend>On these weekdays (none chosen: every day)</legend>
          {WEEKDAY_SHORT.map((d, i) => (
            <CheckField key={d} label={d} checked={v.weekdays.includes(i)} onChange={() => form.set('weekdays', toggleWeekday(v.weekdays, i))} />
          ))}
        </fieldset>
        <ErrorBanner error={add.error} />
        <div className="form-actions">
          <Button type="submit" className="btn btn-primary" pending={add.pending} data-testid="shift-save">Add shifts</Button>
        </div>
      </form>
    </Card>
  );
}

/** Employed drivers' shifts at hubs (PRD FLT-2): who is on when, added for a range of days, cancelled unless in use. */
export function Shifts() {
  const user = useUser();
  const canEdit = can(user.role, 'fleet.manage');
  const [params] = useSearchParams();
  const driverId = params.get('driverId') ?? undefined;
  const [hubId, setHubId] = useState('');
  const [from, setFrom] = useState(daysFrom(0));
  const [to, setTo] = useState(daysFrom(13));
  const hubs = useHubs();
  const shifts = useQuery({
    queryKey: ['shifts', hubId, driverId, from, to],
    queryFn: () => api.get<{ items: Shift[] }>('/shifts', { hubId: hubId || undefined, driverId, from, to }),
    enabled: !!from && !!to && to >= from,
  });
  return (
    <>
      <PageHeader title="Driver shifts" sub="Employed drivers work shifts at a hub; routes are given to them inside one. Gig drivers go online when they choose." />
      <div className="stack">
        {canEdit && <AddShifts initialDriver={null} />}
        <Card title="Shifts" testId="shifts">
          <div className="form-grid form-grid-3">
            <SelectField label="Hub" placeholder="Every hub" options={(hubs.data?.items ?? []).map((h) => ({ value: h.id, label: `${h.code} · ${h.name}` }))} value={hubId} onChange={(e) => setHubId(e.target.value)} />
            <TextField label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            <TextField label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} hint="At most 92 days." />
          </div>
          {driverId && <p className="hint">One driver's shifts. <Link to="/shifts">Show everyone</Link></p>}
          <QueryView query={shifts} empty="No shifts in these days.">
            {(data) => (
              <Table>
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Hours</th>
                    <th>Driver</th>
                    <th>Hub</th>
                    <th>Note</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((s) => (
                    <tr key={s.id} data-testid="shift-row">
                      <td>{fmtDate(s.startsAt)}</td>
                      <td className="mono">{fmtTime(s.startsAt)}–{fmtTime(s.endsAt)}</td>
                      <td><Link to={`/parties/${s.driver.id}`}>{s.driver.name}</Link></td>
                      <td>{s.hub.code} · {s.hub.name}</td>
                      <td className="small">{s.note ?? ''}</td>
                      <td>
                        {canEdit && new Date(s.endsAt) > new Date() && (
                          <ConfirmButton
                            label="Cancel" title={`Cancel ${s.driver.name}'s shift on ${fmtDate(s.startsAt)}?`} message="Refused while they have a route or trip in it: take that off them first."
                            confirmLabel="Cancel shift" danger className="btn btn-small" action={() => api.post(`/shifts/${s.id}/cancel`)} success="Shift cancelled"
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </QueryView>
        </Card>
      </div>
    </>
  );
}

/** What running a route cost (PRD FLT-3): its trips' hire plus wages, vehicle, fuel and tolls entered after it, per order. */
export function RouteCostsCard({ routeId }: { routeId: string }) {
  const costs = useQuery({ queryKey: ['route-costs', routeId], queryFn: () => api.get<RouteCosts>(`/routes/${routeId}/costs`) });
  const [kind, setKind] = useState<RouteCostKind>('FUEL');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const add = useAction((body: object) => api.post(`/routes/${routeId}/costs`, body), {
    success: 'Cost added',
    onSuccess: () => {
      setAmount('');
      setNote('');
      void costs.refetch();
    },
  });
  const submit = () => {
    const built = costEntry(kind, amount, note);
    if ('error' in built) return setProblem(built.error);
    setProblem(null);
    add.run(built);
  };
  return (
    <Card title="What the route cost" testId="route-costs">
      <QueryView query={costs}>
        {(c) => (
          <div className="stack">
            <dl className="info-grid">
              <Info label="Trips' hire">{formatPaise(c.hirePaise)}</Info>
              <Info label="Wages, vehicle, fuel, tolls">{formatPaise(c.entriesPaise)}</Info>
              <Info label="Total" testId="route-cost-total">{formatPaise(c.totalPaise)}</Info>
              <Info label="Per order">{c.perOrder.length ? formatPaise(Math.round(c.totalPaise / c.perOrder.length)) : '—'}</Info>
            </dl>
            {c.entries.length > 0 && (
              <Table>
                <thead>
                  <tr>
                    <th>Kind</th>
                    <th className="num">Amount</th>
                    <th>Note</th>
                    <th>Added</th>
                  </tr>
                </thead>
                <tbody>
                  {c.entries.map((e) => (
                    <tr key={e.id} data-testid="route-cost-entry">
                      <td>{COST_KIND_TEXT[e.kind]}</td>
                      <td className="num">{formatPaise(e.amountPaise)}</td>
                      <td className="small">{e.note ?? ''}</td>
                      <td className="small">{fmtDateTime(e.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </div>
        )}
      </QueryView>
      <form noValidate onSubmit={(e) => { e.preventDefault(); submit(); }} className="form-grid form-grid-3">
        <SelectField label="Cost" options={COST_KINDS.map((k) => ({ value: k, label: COST_KIND_TEXT[k] }))} value={kind} onChange={(e) => setKind(e.target.value as RouteCostKind)} data-testid="route-cost-kind" />
        <TextField label="Amount (₹)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={problem ?? undefined} hint="A minus sign takes off a wrong entry, with a note." data-testid="route-cost-amount" />
        <TextField label="Note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
        <div className="form-actions">
          <Button type="submit" className="btn btn-primary" pending={add.pending} data-testid="route-cost-add">Add cost</Button>
        </div>
      </form>
      <ErrorBanner error={add.error} />
    </Card>
  );
}

/** What delivering cost per merchant and per route over a range of days (PRD FLT-3). */
export function DeliveryCost() {
  const [hubId, setHubId] = useState('');
  const [from, setFrom] = useState(daysFrom(-6));
  const [to, setTo] = useState(daysFrom(0));
  const hubs = useHubs();
  const report = useQuery({
    queryKey: ['delivery-cost', hubId, from, to],
    queryFn: () => api.get<CostReport>('/reports/delivery-cost', { hubId: hubId || undefined, from, to }),
    enabled: !!from && !!to && to >= from,
  });
  return (
    <>
      <PageHeader title="Delivery cost" sub="Each route's trips' hire plus the wages, vehicle, fuel and tolls entered on it, shared equally over its orders." />
      <Card testId="delivery-cost">
        <div className="form-grid form-grid-3">
          <SelectField label="Hub" placeholder="Every hub" options={(hubs.data?.items ?? []).map((h) => ({ value: h.id, label: `${h.code} · ${h.name}` }))} value={hubId} onChange={(e) => setHubId(e.target.value)} />
          <TextField label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <TextField label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} hint="At most 92 days." />
        </div>
        <QueryView query={report}>
          {(r) => (
            <div className="stack">
              <p>
                Total <strong data-testid="delivery-cost-total">{formatPaise(r.totalPaise)}</strong> over {r.routes.length} route{r.routes.length === 1 ? '' : 's'}.
              </p>
              <h3>By merchant</h3>
              {r.merchants.length === 0 ? <p className="muted">No orders delivered on routes in these days.</p> : (
                <Table>
                  <thead>
                    <tr>
                      <th>Merchant</th>
                      <th className="num">Orders</th>
                      <th className="num">Cost</th>
                      <th className="num">Per order</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.merchants.map((m) => (
                      <tr key={m.customerId} data-testid="delivery-cost-merchant">
                        <td><Link to={`/parties/${m.customerId}`}>{m.name}</Link></td>
                        <td className="num">{m.orders}</td>
                        <td className="num">{formatPaise(m.costPaise)}</td>
                        <td className="num">{formatPaise(m.perOrderPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              <h3>By route</h3>
              {r.routes.length > 0 && (
                <Table>
                  <thead>
                    <tr>
                      <th>Route</th>
                      <th>Day</th>
                      <th>Hub</th>
                      <th className="num">Orders</th>
                      <th className="num">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.routes.map((x) => (
                      <tr key={x.id}>
                        <td><Link to={`/routes/${x.id}`} className="mono">{x.routeNo}</Link></td>
                        <td>{fmtDate(x.date)}</td>
                        <td>{x.hub.name}</td>
                        <td className="num">{x.orders}</td>
                        <td className="num">{x.totalPaise ? formatPaise(x.totalPaise) : <Badge code="NONE" text="Nothing entered" />}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </div>
          )}
        </QueryView>
      </Card>
    </>
  );
}

