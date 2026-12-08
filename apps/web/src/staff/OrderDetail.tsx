import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useUser } from '../auth';
import { ApiError, api } from '../lib/api';
import { fmtDateTime, label, localInputToIso, mapsUrl, stateName, textError } from '../lib/format';
import { formatPaise, formatRupees, parseRupees, rupeesError } from '../lib/money';
import { codText } from '../lib/cod';
import { can } from '../lib/perm';
import { CarrierBookings, CarrierHandOff, DropChanges } from './OrderExtras';
import { OrderPayments } from './Payments';
import { type HubSlot, slotLabel } from '../lib/slots';
import type { CheckResult, EligibleVehicle, Offer, OrderDetail as OrderDetailData, TripBase } from '../lib/types';
import {
  Badge, Button, Card, ConfirmButton, Empty, ErrorBanner, Info, ListCut, Notice, PageHeader, PartyPicker, QueryView, SelectField, Table, TextAreaField, TextField,
  errs, useAction, useForm, type PickedParty,
} from '../ui';

/** Staff move an order to another slot of its hub, also after the cut-off; the slot must still have room (PRD SLT-4). */
function ChangeSlot({ orderId, hubId, current }: { orderId: string; hubId: string; current: string | null }) {
  const [slotId, setSlotId] = useState('');
  const slots = useQuery({
    queryKey: ['hub-slots', hubId, 'with-room'],
    queryFn: () => api.get<{ hubActive: boolean; items: HubSlot[] }>(`/hubs/${hubId}/slots`),
    // A closed hub's slots take no one; nor do slots that have ended.
    select: (d) => (d.hubActive ? d.items.filter((s) => s.taken < s.capacity && s.slotId !== current && new Date(s.endsAt).getTime() > Date.now()) : []),
  });
  const move = useAction((id: string) => api.post(`/orders/${orderId}/slot`, { slotId: id }), { success: 'Delivery slot changed', onSuccess: () => setSlotId('') });
  if (!slots.data?.length && !slots.error) return null;
  return (
    <Card title={current ? 'Change the delivery slot' : 'Book a delivery slot'}>
      <div className="row">
        <SelectField
          label="Slot"
          options={(slots.data ?? []).map((s) => ({ value: s.slotId, label: `${slotLabel(s)}${s.state === 'CLOSED' ? ' (past its cut-off)' : ''}, ${s.capacity - s.taken} free` }))}
          placeholder="Choose…"
          value={slotId}
          onChange={(e) => setSlotId(e.target.value)}
          hint="The old place is freed. Staff may choose a slot past its cut-off; storefronts may not."
        />
        <Button className="btn" pending={move.pending} disabled={!slotId} onClick={() => move.run(slotId)}>
          {current ? 'Move' : 'Book'}
        </Button>
      </div>
      <ErrorBanner error={slots.error ?? move.error} />
    </Card>
  );
}

interface AssignResult {
  trip: TripBase;
  compliance: { passes: boolean; overridden: boolean; results: CheckResult[] };
}

const isCheckResult = (v: unknown): v is CheckResult =>
  typeof v === 'object' && v !== null && typeof (v as CheckResult).ruleCode === 'string' && typeof (v as CheckResult).message === 'string';

/** The rules that stopped a dispatch, taken from a COMPLIANCE_BLOCKED (422) response. */
function blockedRules(err: unknown): CheckResult[] | null {
  if (!(err instanceof ApiError) || err.code !== 'COMPLIANCE_BLOCKED') return null;
  return Array.isArray(err.details) ? err.details.filter(isCheckResult) : [];
}

/** Mirrors the API: an override needs a written reason of 10 to 500 characters. */
const overrideError = (reason: string): string | undefined =>
  reason.trim().length < 10 ? 'Give a reason of at least 10 characters' : reason.length > 500 ? 'Keep the reason under 500 characters' : undefined;

export function IssueList({ issues }: { issues: CheckResult[] }) {
  return (
    <ul className="issues">
      {issues.map((i) => (
        <li key={i.ruleCode} className={i.severity === 'BLOCK' ? 'issue issue-block' : 'issue issue-warn'}>
          <Badge code={i.severity} text={i.severity === 'BLOCK' ? 'Blocks' : 'Warning'} />
          <span>
            <strong>{i.ruleCode}</strong> · {i.message}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Shown when the compliance gate refuses; offers the override to the two roles allowed to use it. */
function BlockedPanel({ rules, canOverride, reason, onReason, error }: { rules: CheckResult[]; canOverride: boolean; reason: string; onReason: (v: string) => void; error?: string }) {
  return (
    <div className="blocked" data-testid="compliance-blocked">
      <Notice tone="error">
        <strong>Blocked by compliance.</strong> This vehicle and driver cannot be dispatched until these are fixed:
      </Notice>
      <IssueList issues={rules} />
      {canOverride ? (
        <TextAreaField label="Override with reason" rows={2} value={reason} onChange={(e) => onReason(e.target.value)} error={error} maxLength={500} hint="At least 10 characters. Your name and this reason are recorded against the trip." />
      ) : (
        <p className="muted small">Only a compliance officer or an admin can override a compliance block.</p>
      )}
    </div>
  );
}

function VehicleCard({ item, orderId, pricePaise }: { item: EligibleVehicle; orderId: string; pricePaise: number }) {
  const user = useUser();
  const navigate = useNavigate();
  const canAssign = can(user.role, 'order.assign');
  const canOverride = can(user.role, 'order.override');
  const [blocked, setBlocked] = useState<CheckResult[] | null>(null);
  const { vehicle, drivers, issues } = item;

  const form = useForm({ driverId: drivers.length === 1 ? (drivers[0]?.id ?? '') : '', hire: '', plannedEndAt: '', overrideReason: '' }, (v) =>
    errs<typeof v>({
      driverId: !v.driverId && 'Choose a driver',
      hire: rupeesError(v.hire),
      plannedEndAt: v.plannedEndAt && !localInputToIso(v.plannedEndAt) && 'Enter a valid date and time',
      overrideReason: blocked && canOverride ? overrideError(v.overrideReason) : undefined,
    }),
  );
  const v = form.values;

  // Driver-side checks (licence, endorsement) are only known once a driver is picked.
  const check = useQuery({
    queryKey: ['compliance-check', orderId, vehicle.id, v.driverId],
    queryFn: () => api.post<{ passes: boolean; results: CheckResult[] }>(`/orders/${orderId}/compliance-check`, { vehicleId: vehicle.id, driverId: v.driverId }),
    enabled: !!v.driverId,
    staleTime: 15_000,
  });
  const driverIssues = (check.data?.results ?? []).filter((r) => !r.passed && !issues.some((i) => i.ruleCode === r.ruleCode));

  const assign = useAction(
    async (f: typeof v) => {
      try {
        return await api.post<AssignResult>(`/orders/${orderId}/assign`, {
          vehicleId: vehicle.id,
          driverId: f.driverId,
          hirePricePaise: parseRupees(f.hire),
          ...(f.plannedEndAt ? { plannedEndAt: localInputToIso(f.plannedEndAt) } : {}),
          ...(blocked && canOverride && f.overrideReason.trim() ? { overrideReason: f.overrideReason.trim() } : {}),
        });
      } catch (err) {
        const rules = blockedRules(err);
        if (rules) setBlocked(rules);
        throw err;
      }
    },
    { success: (r) => `Assigned. Trip ${r.trip.tripNo} created`, onSuccess: (r) => navigate(`/trips/${r.trip.id}`) },
  );

  const hirePaise = parseRupees(v.hire);
  const margin = hirePaise != null ? pricePaise - hirePaise : null;

  return (
    <article className={item.dispatchable ? 'vehicle-card' : 'vehicle-card vehicle-card-blocked'} data-testid={`vehicle-${vehicle.regNo}`}>
      <div className="vehicle-head">
        <div>
          <Link to={`/vehicles/${vehicle.id}`} className="vehicle-reg mono">
            {vehicle.regNo}
          </Link>
          <div className="muted small">
            {vehicle.vehicleType} · payload {vehicle.payloadKg.toLocaleString('en-IN')} kg{vehicle.currentCity ? ` · at ${vehicle.currentCity}` : ''}
          </div>
        </div>
        <Badge code={item.dispatchable ? 'ACTIVE' : 'BLOCK'} text={item.dispatchable ? 'Dispatchable' : 'Blocked'} />
      </div>
      <div className="vehicle-owner">
        Owner: <Link to={`/parties/${vehicle.owner.id}`}>{vehicle.owner.name}</Link>
        {vehicle.owner.phone && (
          <>
            {' · '}
            <a href={`tel:${vehicle.owner.phone}`}>{vehicle.owner.phone}</a>
          </>
        )}
      </div>
      <div className="vehicle-drivers muted small">
        {drivers.length === 0 ? 'No free, active driver for this owner.' : `Drivers: ${drivers.map((d) => `${d.name}${d.phone ? ` (${d.phone})` : ''}`).join(', ')}`}
      </div>
      {issues.length > 0 && <IssueList issues={issues} />}
      {v.driverId && driverIssues.length > 0 && (
        <>
          <div className="muted small">With this driver:</div>
          <IssueList issues={driverIssues} />
        </>
      )}
      {canAssign && drivers.length > 0 && (
        <form className="assign-form" noValidate onSubmit={form.submit(assign.run)}>
          <div className="form-grid form-grid-3">
            <SelectField label="Driver" required placeholder="Choose…" options={drivers.map((d) => ({ value: d.id, label: `${d.name}${d.phone ? ` · ${d.phone}` : ''}` }))} value={v.driverId} onChange={(e) => form.set('driverId', e.target.value)} error={form.errors.driverId} />
            <TextField label="Hire price (₹)" required inputMode="decimal" value={v.hire} onChange={(e) => form.set('hire', e.target.value)} error={form.errors.hire} />
            <TextField label="Planned delivery" type="datetime-local" value={v.plannedEndAt} onChange={(e) => form.set('plannedEndAt', e.target.value)} error={form.errors.plannedEndAt} hint="Optional. Defaults from the order." />
          </div>
          <div className="margin-line" data-testid="assign-margin">
            Order price {formatPaise(pricePaise)} − hire {hirePaise != null ? formatPaise(hirePaise) : '—'} ={' '}
            <strong className={margin != null && margin < 0 ? 'neg' : 'pos'}>margin {margin != null ? formatPaise(margin) : '—'}</strong>
            {margin != null && pricePaise > 0 && <span className="muted"> ({Math.round((margin * 1000) / pricePaise) / 10}%)</span>}
          </div>
          {blocked && <BlockedPanel rules={blocked} canOverride={canOverride} reason={v.overrideReason} onReason={(t) => form.set('overrideReason', t)} error={form.errors.overrideReason} />}
          {!blocked && <ErrorBanner error={assign.error} />}
          {blocked && assign.error && blockedRules(assign.error) === null && <ErrorBanner error={assign.error} />}
          <Button type="submit" className="btn btn-primary" pending={assign.pending} disabled={!!blocked && !canOverride}>
            {blocked && canOverride ? 'Assign with override' : 'Assign'}
          </Button>
        </form>
      )}
    </article>
  );
}

function FindVehicles({ order }: { order: OrderDetailData }) {
  const [show, setShow] = useState(false);
  const query = useQuery({
    queryKey: ['eligible-vehicles', order.id],
    queryFn: () => api.list<EligibleVehicle>(`/orders/${order.id}/eligible-vehicles`),
    enabled: show,
  });
  return (
    <Card
      title="Find vehicles"
      testId="find-vehicles"
      actions={
        <Button className="btn btn-primary btn-small" pending={show && query.isFetching} onClick={() => (show ? void query.refetch() : setShow(true))}>
          {show ? 'Refresh' : 'Find vehicles'}
        </Button>
      }
    >
      {!show && <p className="muted">Lists free, active {order.vehicleType} vehicles with the compliance problems that would stop each one.</p>}
      {show && <ListCut cutAt={query.data?.cutAt} advice="These are the ones used least recently." />}
      {show && (
        <QueryView query={query} empty={`No free, active ${order.vehicleType} vehicles. Onboard one, or send an offer to an agency below.`} loadingText="Checking vehicles…">
          {({ items }) => (
            <div className="vehicle-list">
              {[...items].sort((a, b) => Number(b.dispatchable) - Number(a.dispatchable)).map((item) => (
                <VehicleCard key={item.vehicle.id} item={item} orderId={order.id} pricePaise={order.pricePaise ?? 0} />
              ))}
            </div>
          )}
        </QueryView>
      )}
    </Card>
  );
}

function ConfirmOffer({ offer }: { offer: Offer }) {
  const user = useUser();
  const navigate = useNavigate();
  const canOverride = can(user.role, 'order.override');
  const [blocked, setBlocked] = useState<CheckResult[] | null>(null);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const reasonError = blocked && canOverride ? overrideError(reason) : undefined;
  const confirm = useAction(
    async () => {
      try {
        return await api.post<AssignResult>(`/offers/${offer.id}/confirm`, blocked && canOverride ? { overrideReason: reason.trim() } : {});
      } catch (err) {
        const rules = blockedRules(err);
        if (rules) setBlocked(rules);
        throw err;
      }
    },
    { success: (r) => `Offer confirmed. Trip ${r.trip.tripNo} created`, onSuccess: (r) => navigate(`/trips/${r.trip.id}`) },
  );
  return (
    <div className="stack-tight">
      <Button
        className="btn btn-small btn-primary"
        pending={confirm.pending}
        disabled={!!blocked && !canOverride}
        onClick={() => {
          setTried(true);
          if (!reasonError) confirm.run();
        }}
      >
        {blocked && canOverride ? 'Confirm with override' : 'Confirm'}
      </Button>
      {blocked && <BlockedPanel rules={blocked} canOverride={canOverride} reason={reason} onReason={setReason} error={tried ? reasonError : undefined} />}
      {confirm.error && blockedRules(confirm.error) === null && <ErrorBanner error={confirm.error} />}
    </div>
  );
}

function Offers({ order }: { order: OrderDetailData }) {
  const user = useUser();
  const open = order.status === 'OPEN';
  const form = useForm({ supplier: null as PickedParty | null, price: '', note: '' }, (v) =>
    errs<typeof v>({ supplier: !v.supplier && 'Choose an agency or owner', price: rupeesError(v.price), note: textError(v.note, 0, 300, false) }),
  );
  const send = useAction(
    (v: typeof form.values) => api.post(`/orders/${order.id}/offers`, { supplierId: v.supplier?.id, pricePaise: parseRupees(v.price), ...(v.note.trim() ? { note: v.note.trim() } : {}) }),
    { success: 'Offer sent', onSuccess: () => form.reset({ supplier: null, price: '', note: '' }) },
  );
  return (
    <Card title="Agency offers" testId="offers">
      {order.offers.length === 0 ? (
        <Empty>No offers sent for this order.</Empty>
      ) : (
        <Table>
          <thead>
            <tr>
              <th>Supplier</th>
              <th className="num">Price</th>
              <th>Status</th>
              <th>Vehicle</th>
              <th>Note</th>
              <th>Sent</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {order.offers.map((o) => (
              <tr key={o.id}>
                <td>{o.supplier ? <Link to={`/parties/${o.supplier.id}`}>{o.supplier.name}</Link> : '—'}</td>
                <td className="num">{formatPaise(o.pricePaise)}</td>
                <td>
                  <Badge code={o.status} />
                </td>
                <td className="mono">{o.vehicle?.regNo ?? '—'}</td>
                <td>{o.note ?? '—'}</td>
                <td>{fmtDateTime(o.createdAt)}</td>
                <td>
                  <div className="row-actions">
                    {o.status === 'ACCEPTED' && can(user.role, 'offer.confirm') && <ConfirmOffer offer={o} />}
                    {(o.status === 'SENT' || o.status === 'ACCEPTED') && can(user.role, 'offer.withdraw') && (
                      <ConfirmButton label="Withdraw" title="Withdraw this offer?" message={`${o.supplier?.name ?? 'The supplier'} will no longer be able to accept it.`} confirmLabel="Withdraw offer" danger action={() => api.post(`/offers/${o.id}/withdraw`)} success="Offer withdrawn" />
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {open && can(user.role, 'offer.create') && (
        <form className="subform" noValidate onSubmit={form.submit(send.run)}>
          <h3>Send an offer</h3>
          <div className="form-grid">
            <PartyPicker label="Supplier" roles={['AGENCY', 'OWNER']} activeOnly required value={form.values.supplier} onChange={(s) => form.set('supplier', s)} error={form.errors.supplier} />
            <div>
              <TextField label="Offer price (₹)" required inputMode="decimal" value={form.values.price} onChange={(e) => form.set('price', e.target.value)} error={form.errors.price} />
              <TextField label="Note" value={form.values.note} onChange={(e) => form.set('note', e.target.value)} error={form.errors.note} maxLength={300} />
            </div>
          </div>
          <ErrorBanner error={send.error} />
          <Button type="submit" className="btn btn-primary" pending={send.pending}>
            Send offer
          </Button>
        </form>
      )}
    </Card>
  );
}

export function OrderDetail() {
  const { id = '' } = useParams();
  const user = useUser();
  // An open order is polled so a supplier's answer to an offer shows up without a reload.
  const query = useQuery({
    queryKey: ['order', id],
    queryFn: () => api.get<OrderDetailData>(`/orders/${id}`),
    refetchInterval: (q) => (q.state.data?.status === 'OPEN' ? 20_000 : false),
  });
  return (
    <QueryView query={query}>
      {(o) => (
        <>
          <PageHeader
            title={
              <>
                Order <span className="mono">{o.orderNo}</span> <Badge code={o.status} testId="order-status" />
              </>
            }
            sub={<Link to="/orders">← Orders</Link>}
            actions={
              o.status === 'OPEN' &&
              can(user.role, 'order.cancel') && (
                o.channel === 'BOOKING' ? (
                  // An app booking whose vehicle had set out: the operator's cancellation credits the customer the stage's fee,
                  // one they asked for costs them the fee (PRD FARE-5).
                  <div className="row">
                    <ConfirmButton label="Cancel order" title={`Cancel booking ${o.orderNo}?`} message="We are cancelling it. If a vehicle had already set out, the customer is credited the cancellation fee on their next booking." confirmLabel="Cancel order" danger className="btn btn-danger" reason={{ label: 'Reason (the customer sees it)', min: 2, max: 300 }} action={(reason) => api.post(`/orders/${o.id}/cancel`, { reason })} success="Order cancelled" />
                    <ConfirmButton label="Customer asked to cancel" title={`Cancel booking ${o.orderNo} for the customer?`} message="The customer asked for this. If a vehicle had already set out, the cancellation fee is added to their next booking." confirmLabel="Cancel order" danger reason={{ label: 'What the customer said', min: 2, max: 300 }} action={(reason) => api.post(`/orders/${o.id}/cancel`, { customerAsked: true, reason })} success="Order cancelled" />
                  </div>
                ) : (
                  <ConfirmButton label="Cancel order" title={`Cancel order ${o.orderNo}?`} message="Open offers for this order will be withdrawn. This cannot be undone." confirmLabel="Cancel order" danger className="btn btn-danger" action={() => api.post(`/orders/${o.id}/cancel`)} success="Order cancelled" />
                )
              )
            }
          />
          <div className="stack">
            <Card title="Details">
              <dl className="info-grid">
                <Info label="Customer">
                  <Link to={`/parties/${o.customer.id}`}>{o.customer.name}</Link>
                  <div className="muted small">
                    {o.customer.gstin ?? 'No GSTIN'} · {label(o.customer.gstMode)}
                  </div>
                </Info>
                <Info label="Pickup">
                  {o.pickupName}
                  {o.hub && (
                    <div className="small" data-testid="order-hub">
                      From hub <span className="mono">{o.hub.code}</span>
                    </div>
                  )}
                  <div className="muted small">
                    {o.pickupAddress}, {o.pickupCity}, {stateName(o.pickupState)}
                  </div>
                  {o.pickupLat != null && o.pickupLng != null && (
                    <a className="small" href={mapsUrl(o.pickupLat, o.pickupLng)} target="_blank" rel="noopener noreferrer">
                      Open in maps
                    </a>
                  )}
                </Info>
                <Info label="Drop">
                  {o.dropName}
                  <div className="muted small">
                    {o.dropAddress}, {o.dropCity}, {stateName(o.dropState)}
                  </div>
                  {o.dropLat != null && o.dropLng != null && (
                    <a className="small" href={mapsUrl(o.dropLat, o.dropLng)} target="_blank" rel="noopener noreferrer">
                      Open in maps
                    </a>
                  )}
                </Info>
                <Info label="Consignee mobile">{o.consigneePhone ? <a href={`tel:${o.consigneePhone}`}>{o.consigneePhone}</a> : '—'}</Info>
                <Info label="Load">
                  {o.material}, {o.weightKg.toLocaleString('en-IN')} kg{o.packages ? `, ${o.packages} packages` : ''}
                  {o.status !== 'CANCELLED' && (
                    <div className="small">
                      <Link to={`/orders/${o.id}/labels`} data-testid="order-labels">
                        Parcel labels
                      </Link>
                    </div>
                  )}
                  <div className="row-badges">
                    {o.isHazmat && <Badge code="HIGH" text="Hazardous" />}
                    {o.isOdc && <Badge code="WARN" text="ODC" />}
                  </div>
                </Info>
                <Info label="Declared value">{formatRupees(o.declaredValueRupees)}</Info>
                <Info label="Vehicle type">{o.vehicleType}</Info>
                <Info label="Reporting time">{fmtDateTime(o.reportingAt)}</Info>
                <Info label="Expected delivery">{fmtDateTime(o.expectedDeliveryAt)}</Info>
                {o.slot && (
                  <Info label="Delivery slot" testId="order-slot">
                    {slotLabel(o.slot)}
                  </Info>
                )}
                {o.route && (
                  <Info label="Route" testId="order-route">
                    <Link to={`/routes/${o.route.id}`}>{o.route.routeNo}</Link> · {o.route.date}
                  </Info>
                )}
                <Info label="Distance">{o.distanceKm ? `${o.distanceKm} km` : '—'}</Info>
                <Info label="Price" testId="order-price">
                  <strong>{formatPaise(o.pricePaise)}</strong>
                  {o.fareAtDrop && <span className="muted"> · the receiver pays it at the drop</span>}
                </Info>
                {(o.codPaise ?? 0) > 0 && (
                  <Info label="Cash on delivery" testId="order-cod">
                    <strong>{formatPaise(o.codPaise ?? 0)}</strong> <span className="muted">{codText(o.codCollection)}</span>
                  </Info>
                )}
                <Info label="Notes">{o.notes ?? '—'}</Info>
              </dl>
            </Card>
            {o.trips.length > 0 && (
              <Card title="Trips">
                <ul className="plain-list">
                  {o.trips.map((t) => (
                    <li key={t.id}>
                      <Link to={`/trips/${t.id}`} className="mono">
                        {t.tripNo}
                      </Link>{' '}
                      <Badge code={t.status} />
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            {o.hub && (o.status === 'OPEN' || o.status === 'ASSIGNED') && can(user.role, 'slot.move') && <ChangeSlot orderId={o.id} hubId={o.hub.id} current={o.slot?.slotId ?? null} />}
            <OrderPayments order={o} />
            <DropChanges order={o} />
            {o.status === 'OPEN' && <FindVehicles order={o} />}
            <CarrierHandOff order={o} />
            <CarrierBookings order={o} />
            <Offers order={o} />
          </div>
        </>
      )}
    </QueryView>
  );
}

