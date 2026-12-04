import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { type DropForm, dropChangeBody, mayCancelCarrier, mayChangeDrop } from '../lib/console';
import { fmtDateTime, label } from '../lib/format';
import { formatPaise } from '../lib/money';
import { can } from '../lib/perm';
import type { OrderDetail } from '../lib/types';
import { Badge, Button, Card, ConfirmButton, ErrorBanner, Modal, QueryView, Table, TextField, useAction } from '../ui';

// ---------- carriers (PRD CAR-3) ----------

type CarrierQuote = { carrier: string; name: string } & ({ available: true; costPaise: number; marginPaise: number } | { available: false; reason: string });

interface CarrierBooking {
  id: string;
  status: string;
  externalRef: string | null;
  costPaise: number | null;
  carrierState: string | null;
  trackingUrl: string | null;
  courierName: string | null;
  courierVehicle: string | null;
  source: string;
  createdAt: string;
  carrierAccount: { code: string; name: string };
  trip: { id: string; tripNo: string; status: string } | null;
}

const safeHttps = (url: string | null): string | null => {
  try {
    return url && new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
};

/** Hands an open order to a carrier at its price, with the margin left shown (staff decide; dispatch can do it by policy). */
export function CarrierHandOff({ order }: { order: OrderDetail }) {
  const user = useUser();
  const [asked, setAsked] = useState(false);
  const quotes = useQuery({ queryKey: ['carrier-quotes', order.id], queryFn: () => api.get<CarrierQuote[]>(`/orders/${order.id}/carrier-quotes`), enabled: asked, retry: false, staleTime: Infinity });
  if (!can(user.role, 'carrier.book') || order.status !== 'OPEN') return null;
  return (
    <Card
      title="Hand to a carrier"
      testId="carrier-handoff"
      actions={
        <button type="button" className="btn btn-small" onClick={() => (asked ? void quotes.refetch() : setAsked(true))} disabled={quotes.isFetching}>
          {asked ? 'Ask again' : 'Get carrier prices'}
        </button>
      }
    >
      {!asked && <p className="muted">Ask each switched-on carrier for its price. Cash orders and goods that need an e-way bill stay with our own vehicles.</p>}
      {asked && (
        <QueryView query={quotes} empty="No carrier is switched on (Admin → Carriers).">
          {(rows) => (
            <Table>
              <thead>
                <tr>
                  <th>Carrier</th>
                  <th>Price</th>
                  <th>Margin left</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((q) => (
                  <tr key={q.carrier}>
                    <td>{q.name}</td>
                    {q.available ? (
                      <>
                        <td>{formatPaise(q.costPaise)}</td>
                        <td className={q.marginPaise < 0 ? 'text-error' : undefined}>{formatPaise(q.marginPaise)}</td>
                        <td>
                          <ConfirmButton
                            label="Book"
                            title={`Book ${q.name} for ${formatPaise(q.costPaise)}?`}
                            message={q.marginPaise < 0 ? `This loses ${formatPaise(-q.marginPaise)} on the order.` : 'The order is held while the carrier confirms; its updates then move the trip.'}
                            confirmLabel="Book carrier"
                            danger={q.marginPaise < 0}
                            action={() => api.post(`/orders/${order.id}/carrier-bookings`, { carrier: q.carrier })}
                            success={`Booked with ${q.name}`}
                          />
                        </td>
                      </>
                    ) : (
                      <td colSpan={3} className="muted small">
                        {q.reason}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </QueryView>
      )}
    </Card>
  );
}

/** The order's carrier bookings, newest first; a live one can be cancelled (an admin can force it when the carrier refuses). */
export function CarrierBookings({ order }: { order: OrderDetail }) {
  const user = useUser();
  const allowed = can(user.role, 'carrier.book');
  const query = useQuery({ queryKey: ['carrier-bookings', order.id], queryFn: () => api.get<CarrierBooking[]>(`/orders/${order.id}/carrier-bookings`), enabled: allowed });
  if (!allowed || !query.data?.length) return null;
  return (
    <Card title="Carrier bookings" testId="carrier-bookings">
      <Table>
        <thead>
          <tr>
            <th>Carrier</th>
            <th>Status</th>
            <th>Price</th>
            <th>Courier</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {query.data.map((b) => {
            const tracking = safeHttps(b.trackingUrl);
            return (
              <tr key={b.id}>
                <td>
                  {b.carrierAccount.name}
                  <div className="muted small">
                    {b.externalRef ? `Ref ${b.externalRef}` : 'No reference yet'} · {b.source === 'AUTO' ? 'by dispatch' : 'by staff'} · {fmtDateTime(b.createdAt)}
                  </div>
                </td>
                <td>
                  <Badge code={b.status === 'BOOKED' ? 'ASSIGNED' : b.status} text={label(b.status)} />
                  {b.carrierState && <div className="muted small">{label(b.carrierState)}</div>}
                  {b.trip && (
                    <div className="small">
                      <Link to={`/trips/${b.trip.id}`} className="mono">
                        {b.trip.tripNo}
                      </Link>
                    </div>
                  )}
                </td>
                <td>{formatPaise(b.costPaise)}</td>
                <td className="small">
                  {[b.courierName, b.courierVehicle].filter(Boolean).join(', ') || '—'}
                  {tracking && (
                    <div>
                      <a href={tracking} target="_blank" rel="noopener noreferrer">
                        Track
                      </a>
                    </div>
                  )}
                </td>
                <td>
                  {mayCancelCarrier(b) && (
                    <div className="row-actions">
                      <ConfirmButton
                        label="Cancel"
                        title={`Cancel the ${b.carrierAccount.name} booking?`}
                        message="The carrier is asked to cancel; the order opens again for our own drivers."
                        confirmLabel="Cancel booking"
                        danger
                        reason={{ label: 'Reason (3 to 500 characters)', min: 3, max: 500 }}
                        action={(reason) => api.post(`/carrier-bookings/${b.id}/cancel`, { reason })}
                        success="Carrier booking cancelled"
                      />
                      {user.role === 'ADMIN' && (
                        <ConfirmButton
                          label="Force cancel"
                          title="Cancel here without the carrier?"
                          message="Use only when the carrier refused or cannot be reached: the carrier is not told, so call them."
                          confirmLabel="Force cancel"
                          danger
                          reason={{ label: 'Reason (3 to 500 characters)', min: 3, max: 500 }}
                          action={(reason) => api.post(`/carrier-bookings/${b.id}/cancel`, { reason, force: true })}
                          success="Cancelled here; tell the carrier"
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
    </Card>
  );
}

// ---------- drop change (PRD TRP-15) ----------

interface DropChange {
  id: string;
  status: 'PROPOSED' | 'ACCEPTED' | 'SUPERSEDED';
  drop: { dropName: string; dropAddress: string; dropPincode?: string | null; consigneePhone?: string | null };
  oldPricePaise: number;
  newPricePaise: number;
  differencePaise?: number;
  distanceKm: number | null;
  expiresAt: string;
  acceptedAt: string | null;
  acceptedNote?: string | null;
  oldHirePaise: number | null;
  newHirePaise: number | null;
  createdAt?: string;
}

const BLANK_DROP: DropForm = { dropName: '', dropAddress: '', dropPincode: '', dropLat: '', dropLng: '', consigneePhone: '' };

/** A new drop the customer asked for on the phone: priced first, then accepted on the customer's word, with a note. */
export function DropChanges({ order }: { order: OrderDetail }) {
  const user = useUser();
  const allowed = can(user.role, 'dropChange.manage');
  const [open, setOpen] = useState(false);
  const list = useQuery({ queryKey: ['drop-changes', order.id], queryFn: () => api.get<DropChange[]>(`/orders/${order.id}/drop-changes`), enabled: allowed });
  if (!allowed) return null;
  const changeable = mayChangeDrop(order);
  if (!changeable && !list.data?.length) return null;
  const pending = list.data?.find((c) => c.status === 'PROPOSED' && new Date(c.expiresAt).getTime() > Date.now());
  return (
    <Card
      title="Drop changes"
      testId="drop-changes"
      actions={
        changeable && (
          <button type="button" className="btn btn-small" onClick={() => setOpen(true)}>
            Change the drop
          </button>
        )
      }
    >
      {pending && <PendingDrop orderId={order.id} change={pending} />}
      {list.data && list.data.length > 0 ? (
        <ul className="plain-list">
          {list.data.map((c) => (
            <li key={c.id} className="small">
              <Badge code={c.status === 'ACCEPTED' ? 'ACTIVE' : c.status === 'PROPOSED' ? 'PENDING' : 'WITHDRAWN'} text={label(c.status)} /> {c.drop.dropName}, {c.drop.dropAddress} ·{' '}
              {formatPaise(c.oldPricePaise)} → {formatPaise(c.newPricePaise)}
              {c.acceptedAt && <span className="muted"> · accepted {fmtDateTime(c.acceptedAt)}</span>}
              {c.acceptedNote && <span className="muted"> ({c.acceptedNote})</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No drop change asked for. A change is priced from the fare rules and takes effect only when the customer agrees to the new price.</p>
      )}
      {open && <ProposeDrop order={order} onClose={() => setOpen(false)} />}
    </Card>
  );
}

function PendingDrop({ orderId, change }: { orderId: string; change: DropChange }) {
  const diff = change.newPricePaise - change.oldPricePaise;
  return (
    <div className="notice notice-warn stack-tight" data-testid="drop-pending">
      <div>
        New drop: <strong>{change.drop.dropName}</strong>, {change.drop.dropAddress}
        {change.distanceKm != null && ` (${change.distanceKm} km)`}
      </div>
      <div>
        Price {formatPaise(change.oldPricePaise)} → <strong>{formatPaise(change.newPricePaise)}</strong> ({diff >= 0 ? '+' : ''}
        {formatPaise(diff)}). Driver's pay {formatPaise(change.oldHirePaise)} → {formatPaise(change.newHirePaise)}. Valid until {fmtDateTime(change.expiresAt)}.
      </div>
      <div>
        <ConfirmButton
          label="Customer agreed: accept"
          title="Accept the new drop and price?"
          message="The order, the trip and the driver's pay change now, and the driver is told."
          confirmLabel="Accept"
          reason={{ label: 'How the customer agreed (a call, an email), 2 to 300 characters', min: 2, max: 300 }}
          action={(note) => api.post(`/orders/${orderId}/drop-change/${change.id}/accept`, { note })}
          success="Drop changed"
          className="btn btn-small btn-primary"
        />
      </div>
    </div>
  );
}

function ProposeDrop({ order, onClose }: { order: OrderDetail; onClose: () => void }) {
  const [f, setF] = useState<DropForm>(BLANK_DROP);
  const [errors, setErrors] = useState<Partial<Record<keyof DropForm, string>>>({});
  const set = (k: keyof DropForm, v: string) => setF((prev) => ({ ...prev, [k]: v }));
  const save = useAction((body: object) => api.post(`/orders/${order.id}/drop-change`, body), { success: 'New price worked out: confirm it with the customer', onSuccess: onClose });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = dropChangeBody(f, order.dropLat != null);
    setErrors(r.errors ?? {});
    if (r.body) save.run(r.body);
  };
  return (
    <Modal title="Change the drop" onClose={onClose}>
      <form onSubmit={submit} noValidate className="stack">
        <p className="modal-text">The new price is worked out from the fare rules. Nothing changes until the customer agrees and you accept it.</p>
        <TextField label="Receiver or place" value={f.dropName} maxLength={160} onChange={(e) => set('dropName', e.target.value)} error={errors.dropName} />
        <TextField label="Address" value={f.dropAddress} maxLength={300} onChange={(e) => set('dropAddress', e.target.value)} error={errors.dropAddress} />
        <div className="form-grid">
          <TextField label="PIN code" inputMode="numeric" maxLength={6} value={f.dropPincode} onChange={(e) => set('dropPincode', e.target.value)} error={errors.dropPincode} />
          <TextField label="Receiver's mobile (if it changes)" inputMode="tel" value={f.consigneePhone} onChange={(e) => set('consigneePhone', e.target.value)} error={errors.consigneePhone} />
        </div>
        <div className="form-grid">
          <TextField label="Latitude" inputMode="decimal" value={f.dropLat} onChange={(e) => set('dropLat', e.target.value)} error={errors.dropLat} />
          <TextField label="Longitude" inputMode="decimal" value={f.dropLng} onChange={(e) => set('dropLng', e.target.value)} error={errors.dropLng} />
        </div>
        <ErrorBanner error={save.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={save.pending}>
            Back
          </button>
          <Button type="submit" className="btn btn-primary" pending={save.pending}>
            Work out the price
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------- a customer's cancellation balance (PRD FARE-5) ----------

interface BookingAccount {
  balancePaise: number;
  items: {
    id: string;
    kind: 'CANCELLATION_FEE' | 'CANCELLATION_CREDIT';
    amountPaise: number;
    stage: string;
    note: string | null;
    order: { id: string; orderNo: string };
    appliedOrder: { id: string; orderNo: string } | null;
    appliedAt: string | null;
    createdAt: string;
  }[];
}

/** Fees the customer owes and credits they are due from cancelled app bookings, settled on their next booking. */
export function BookingAccountCard({ partyId }: { partyId: string }) {
  const user = useUser();
  const allowed = can(user.role, 'bookingAccount.view');
  const query = useQuery({ queryKey: ['booking-account', partyId], queryFn: () => api.get<BookingAccount>(`/parties/${partyId}/booking-account`), enabled: allowed });
  if (!allowed || !query.data || !query.data.items.length) return null;
  const a = query.data;
  return (
    <Card title="Cancellation fees and credits" testId="booking-account">
      <p>
        {a.balancePaise > 0 ? `Owes ${formatPaise(a.balancePaise)}` : a.balancePaise < 0 ? `Due a credit of ${formatPaise(-a.balancePaise)}` : 'Nothing owed or due'}
        <span className="muted small"> · settled on the customer's next app booking</span>
      </p>
      <Table>
        <thead>
          <tr>
            <th>From</th>
            <th>Kind</th>
            <th>Amount</th>
            <th>Settled on</th>
          </tr>
        </thead>
        <tbody>
          {a.items.map((i) => (
            <tr key={i.id}>
              <td>
                <Link to={`/orders/${i.order.id}`} className="mono">
                  {i.order.orderNo}
                </Link>
                <div className="muted small">
                  {label(i.stage)} · {fmtDateTime(i.createdAt)}
                </div>
              </td>
              <td>{i.kind === 'CANCELLATION_FEE' ? 'Fee' : 'Credit'}</td>
              <td>{formatPaise(i.amountPaise)}</td>
              <td>
                {i.appliedOrder ? (
                  <Link to={`/orders/${i.appliedOrder.id}`} className="mono">
                    {i.appliedOrder.orderNo}
                  </Link>
                ) : (
                  <Badge code="PENDING" text="Not yet" />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}
