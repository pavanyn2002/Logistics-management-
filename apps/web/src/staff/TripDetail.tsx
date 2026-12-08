import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useUser } from '../auth';
import { AuthedFile } from '../files';
import { ApiError, api } from '../lib/api';
import { CHARGE_KINDS, RE, TRIP_STATUS_LABEL, fmtDateTime, label, localInputToIso, mapsUrl, stateName, textError } from '../lib/format';
import { bpsToPercent, formatPaise, formatRupees, parseRupees, rupeesError } from '../lib/money';
import { can } from '../lib/perm';
import { slotLabel } from '../pages/trackView';
import { ARRIVAL_STATUSES, type OpenSlot, type Pnl, type TripDetail as TripDetailData, type TripMessages, type TripStatus } from '../lib/types';
import {
  ActionButton, Badge, Button, Card, ConfirmButton, CopyField, Empty, ErrorBanner, Info, Notice, PageHeader, QueryView, SelectField, Table, TextField,
  errs, options, useAction, useForm,
} from '../ui';

const NEXT_LABEL: Partial<Record<TripStatus, string>> = {
  AT_PICKUP: 'Mark reached pickup',
  LOADED: 'Mark loaded',
  IN_TRANSIT: 'Mark in transit',
  AT_DROP: 'Mark reached drop',
  UNLOADED: 'Mark unloaded',
  RETURNED: 'Mark returned to sender',
};

/**
 * A step the driver's app normally proves (arrival near the site, the sender's pickup code) is an override when staff
 * mark it (L21): it asks for a reason, which is kept on the trip.
 */
const isOverride = (trip: TripDetailData, s: TripStatus) => ARRIVAL_STATUSES.includes(s) || (s === 'LOADED' && !!trip.pickupCode?.required);

/**
 * Books a held delivery in another slot of its hub (PRD RTS-9; L36): this attempt ends and the order waits for a route
 * in the new slot. The server refuses once the order has had its attempts.
 */
function RebookHeld({ trip }: { trip: TripDetailData }) {
  const [open, setOpen] = useState(false);
  const [slotId, setSlotId] = useState('');
  const slots = useQuery({ queryKey: ['rebook-slots', trip.id], queryFn: () => api.get<{ items: OpenSlot[] }>(`/trips/${trip.id}/rebook-slots`), enabled: open });
  const book = useAction(() => api.post(`/trips/${trip.id}/rebook`, { slotId }), { success: 'The delivery is booked in the new slot; the order waits for a route', onSuccess: () => setOpen(false) });
  if (!open) {
    return (
      <button type="button" className="btn" onClick={() => setOpen(true)} data-testid="rebook-open">
        Book another slot
      </button>
    );
  }
  const items = slots.data?.items ?? [];
  return (
    <form
      noValidate
      className="inline-form"
      data-testid="rebook-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (slotId) book.run();
      }}
    >
      <ErrorBanner error={slots.error} />
      {slots.data && items.length === 0 && <Notice tone="warn">No slot of the hub is free: return the goods or try later.</Notice>}
      {items.length > 0 && (
        <SelectField label="Delivery slot" value={slotId} onChange={(e) => setSlotId(e.target.value)} placeholder="Choose a slot" options={items.map((s) => ({ value: s.slotId, label: slotLabel(s, 'en') }))} data-testid="rebook-slot" />
      )}
      <ErrorBanner error={book.error} />
      <Button type="submit" className="btn btn-primary" pending={book.pending} disabled={!slotId} data-testid="rebook-save">
        Book this slot
      </Button>
    </form>
  );
}

function StatusActions({ trip }: { trip: TripDetailData }) {
  const user = useUser();
  if (!can(user.role, 'trip.transition') || trip.allowedTransitions.length === 0) return null;
  const success = (s: TripStatus) => `Trip is now ${TRIP_STATUS_LABEL[s].toLowerCase()}`;
  return (
    <div className="page-actions" data-testid="status-actions">
      {trip.allowedTransitions
        .filter((s) => s !== 'CANCELLED')
        .map((s) =>
          isOverride(trip, s) ? (
            <ConfirmButton
              key={s}
              label={NEXT_LABEL[s] ?? TRIP_STATUS_LABEL[s]}
              title={`${NEXT_LABEL[s] ?? TRIP_STATUS_LABEL[s]} for the driver?`}
              message={s === 'LOADED' ? "The driver's app needs the sender's pickup code to mark loading. Marking it here is an override and is kept on the trip." : "The driver's app checks the phone is at the site. Marking it here is an override and is kept on the trip."}
              confirmLabel="Override and mark"
              className="btn btn-primary"
              reason={{ label: 'Why staff are marking it (e.g. sender confirmed by phone)', min: 2, max: 500 }}
              action={(note) => api.post(`/trips/${trip.id}/transition`, { to: s, override: true, note })}
              success={success(s)}
            />
          ) : (
            <ActionButton key={s} className="btn btn-primary" action={() => api.post(`/trips/${trip.id}/transition`, { to: s })} success={success(s)}>
              {NEXT_LABEL[s] ?? TRIP_STATUS_LABEL[s]}
            </ActionButton>
          ),
        )}
      {(trip.status === 'AT_DROP' || trip.status === 'HELD') && (
        <ConfirmButton
          label="Receiver not available: return"
          title="Send the goods back to the sender?"
          message="The trip goes back to the pickup. The fare rule's return charge is added (to the customer, and the driver's share to the settlement), and the customer is told."
          confirmLabel="Return to sender"
          className="btn"
          reason={{ label: 'What happened at the drop', min: 2, max: 500 }}
          action={(note) => api.post(`/trips/${trip.id}/delivery-failed`, { action: 'RETURN', note })}
          success="The goods are going back to the sender"
        />
      )}
      {trip.status === 'HELD' && trip.order.hubId && !trip.order.toHub && <RebookHeld trip={trip} />}
      {trip.status === 'AT_DROP' && (
        <ConfirmButton
          label="Receiver not available: hold"
          title="Hold the goods for another attempt?"
          message="The customer is told. Send the trip out again (mark in transit) or return it once the customer decides."
          confirmLabel="Hold the goods"
          className="btn"
          reason={{ label: 'What happened at the drop', min: 2, max: 500 }}
          action={(note) => api.post(`/trips/${trip.id}/delivery-failed`, { action: 'HOLD', note })}
          success="The goods are held"
        />
      )}
      {trip.pickupCode?.required && (trip.status === 'ASSIGNED' || trip.status === 'AT_PICKUP') && (
        <ActionButton className="btn" action={() => api.post(`/trips/${trip.id}/pickup-code/resend`)} success="Pickup code sent to the customer again" testId="resend-pickup-code">
          Resend pickup code
        </ActionButton>
      )}
      {trip.allowedTransitions.includes('CANCELLED') && (
        <ConfirmButton
          label="Cancel trip"
          title={`Cancel trip ${trip.tripNo}?`}
          message="The order goes back to open so another vehicle can be assigned, and the tracking link stops working."
          confirmLabel="Cancel trip"
          danger
          className="btn btn-danger"
          reason={{ label: 'Reason for cancelling', min: 2, max: 500 }}
          action={(note) => api.post(`/trips/${trip.id}/transition`, { to: 'CANCELLED', note })}
          success="Trip cancelled"
        />
      )}
    </div>
  );
}

/** The preset messages between the driver and the customer or consignee (L21), for staff to read. */
function MessagesCard({ trip }: { trip: TripDetailData }) {
  const thread = useQuery({ queryKey: ['trip-messages', trip.id], queryFn: () => api.get<TripMessages>(`/trips/${trip.id}/messages?lang=en`), refetchInterval: 60_000 });
  if (!thread.data || thread.data.items.length === 0) return null;
  return (
    <Card title="Messages" testId="trip-messages">
      <ul className="plain-list">
        {thread.data.items.map((m) => (
          <li key={m.id}>
            <span className="muted small">{fmtDateTime(m.at)}</span> · <strong>{label(m.side)}</strong>: {m.text}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function EwayCard({ trip }: { trip: TripDetailData }) {
  const user = useUser();
  const editable = can(user.role, 'trip.eway') && ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT'].includes(trip.status);
  const form = useForm({ number: '', validUntil: '' }, (v) =>
    errs<typeof v>({
      number: !RE.eway.test(v.number) && 'Enter the 12-digit e-way bill number',
      validUntil: v.validUntil && (!localInputToIso(v.validUntil) ? 'Enter a valid date and time' : new Date(v.validUntil).getTime() <= Date.now() ? 'Validity must be in the future' : undefined),
    }),
  );
  const save = useAction(
    (v: typeof form.values) => api.post(`/trips/${trip.id}/eway-bill`, { number: v.number, ...(v.validUntil ? { validUntil: localInputToIso(v.validUntil) } : {}) }),
    { success: 'E-way bill saved', onSuccess: () => form.reset({ number: '', validUntil: '' }) },
  );
  const until = trip.ewayValidUntil ? new Date(trip.ewayValidUntil).getTime() : null;
  const hoursLeft = until != null ? (until - Date.now()) / 3_600_000 : null;
  const onRoad = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP'].includes(trip.status);
  return (
    <Card title="E-way bill" testId="eway">
      {!trip.ewayRequired && !trip.ewayBillNo && <p className="muted">Not required: the declared value is at or below the e-way bill threshold.</p>}
      {trip.ewayRequired && !trip.ewayBillNo && <Notice tone="warn">An e-way bill is required before this load can be marked loaded.</Notice>}
      {trip.ewayBillNo && (
        <dl className="info-grid">
          <Info label="Number">
            <span className="mono">{trip.ewayBillNo}</span>
          </Info>
          <Info label="Valid until">{fmtDateTime(trip.ewayValidUntil)}</Info>
        </dl>
      )}
      {trip.ewayBillNo && onRoad && hoursLeft != null && hoursLeft <= 0 && <Notice tone="error">The e-way bill has expired. Extend it on the e-way bill portal and enter the new validity.</Notice>}
      {trip.ewayBillNo && onRoad && hoursLeft != null && hoursLeft > 0 && hoursLeft <= 8 && <Notice tone="warn">The e-way bill expires in about {Math.max(1, Math.round(hoursLeft))} hour(s).</Notice>}
      {editable && (
        <form className="subform" noValidate onSubmit={form.submit(save.run)}>
          <div className="form-grid">
            <TextField label={trip.ewayBillNo ? 'New e-way bill number' : 'E-way bill number'} required inputMode="numeric" placeholder="12 digits" value={form.values.number} onChange={(e) => form.set('number', e.target.value.replace(/\D/g, '').slice(0, 12))} error={form.errors.number} />
            <TextField label="Valid until" type="datetime-local" value={form.values.validUntil} onChange={(e) => form.set('validUntil', e.target.value)} error={form.errors.validUntil} hint="Leave blank to work it out from the order’s distance. Needed when the order has no distance." />
          </div>
          <ErrorBanner error={save.error} />
          <Button type="submit" className="btn" pending={save.pending}>
            Save e-way bill
          </Button>
        </form>
      )}
    </Card>
  );
}

function PodCard({ trip }: { trip: TripDetailData }) {
  const user = useUser();
  const pod = trip.pod;
  const canVerify = can(user.role, 'trip.pod.verify') && trip.status === 'POD_SUBMITTED';
  // A return to the sender (L21) is confirmed by the sender, with a code sent to the customer's number.
  const returned = !!trip.returnToSender;
  return (
    <Card title={returned ? 'Proof of return' : 'Proof of delivery'} testId="pod">
      {!pod && <Empty>No proof of delivery submitted yet.</Empty>}
      {pod && (
        <>
          {pod.rejectedNote && (trip.status === 'UNLOADED' || trip.status === 'RETURNED') && <Notice tone="error">Rejected: {pod.rejectedNote}. Waiting for the driver to resubmit.</Notice>}
          <dl className="info-grid">
            <Info label="Received by">{pod.receiverName}</Info>
            <Info label={returned ? 'Return code' : 'Delivery code'}>{pod.otpVerified ? <Badge code="VERIFIED" text={returned ? 'Confirmed by sender code' : 'Confirmed by consignee code'} /> : <Badge code="UNVERIFIED" text="No code; photo only" />}</Info>
            <Info label="Submitted">{fmtDateTime(pod.submittedAt)}</Info>
            <Info label="Checked">{pod.verifiedAt ? fmtDateTime(pod.verifiedAt) : '—'}</Info>
            <Info label="Shortage / damage">{pod.shortageNote ?? '—'}</Info>
            <Info label="Remarks">{pod.remarks ?? '—'}</Info>
          </dl>
          {pod.fileIds.length > 0 && (
            <div className="file-grid">
              {pod.fileIds.map((f, i) => (
                <AuthedFile key={f} fileId={f} alt={`POD photo ${i + 1}`} />
              ))}
            </div>
          )}
          {canVerify && (
            <div className="row-actions">
              <ActionButton className="btn btn-primary" action={() => api.post(`/trips/${trip.id}/pod/verify`, { approve: true })} success="POD approved">
                Approve POD
              </ActionButton>
              <ConfirmButton label="Reject POD" title="Reject this proof of delivery?" message="The trip goes back to the driver, who will see your reason and can submit again." confirmLabel="Reject POD" danger className="btn btn-danger" reason={{ label: 'Reason for rejecting', min: 2, max: 300 }} action={(note) => api.post(`/trips/${trip.id}/pod/verify`, { approve: false, note })} success="POD rejected" />
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function PaidForm({ label: text, action, success }: { label: string; action: (reference: string) => Promise<unknown>; success: string }) {
  const form = useForm({ reference: '' }, (v) => errs<typeof v>({ reference: textError(v.reference, 3, 120) }));
  const pay = useAction((v: typeof form.values) => action(v.reference.trim()), { success });
  return (
    <form className="inline-form" noValidate onSubmit={form.submit(pay.run)}>
      <TextField label="Payment reference" required placeholder="UTR / cheque no." value={form.values.reference} onChange={(e) => form.set('reference', e.target.value)} error={form.errors.reference} maxLength={120} />
      <Button type="submit" className="btn btn-primary" pending={pay.pending}>
        {text}
      </Button>
      <ErrorBanner error={pay.error} />
    </form>
  );
}

function Advances({ trip }: { trip: TripDetailData }) {
  const user = useUser();
  const total = trip.advances.reduce((s, a) => s + a.amountPaise, 0);
  // As the API takes them: not on a trip that is settled, closed, cancelled, or a failed attempt booked again.
  const open = !['SETTLED', 'CLOSED', 'CANCELLED', 'REBOOKED'].includes(trip.status) && (!trip.settlement || trip.settlement.status === 'DRAFT');
  const form = useForm({ amount: '', mode: 'BANK', reference: '' }, (v) => {
    const paise = parseRupees(v.amount);
    const headroom = (trip.hirePricePaise ?? 0) - total;
    return errs<typeof v>({
      amount: rupeesError(v.amount) ?? (paise != null && paise > headroom ? `Advances cannot exceed the hire price. Up to ${formatPaise(headroom)} more can be paid.` : undefined),
      reference: textError(v.reference, 0, 120, false),
    });
  });
  const add = useAction(
    (v: typeof form.values) => api.post(`/trips/${trip.id}/advances`, { amountPaise: parseRupees(v.amount), mode: v.mode, ...(v.reference.trim() ? { reference: v.reference.trim() } : {}) }),
    { success: 'Advance recorded', onSuccess: () => form.reset({ amount: '', mode: 'BANK', reference: '' }) },
  );
  return (
    <div className="money-block" data-testid="advances">
      <h3>Advances</h3>
      {trip.advances.length === 0 ? (
        <p className="muted">No advances paid.</p>
      ) : (
        <Table>
          <thead>
            <tr>
              <th>Paid</th>
              <th>Mode</th>
              <th>Reference</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {trip.advances.map((a) => (
              <tr key={a.id}>
                <td>{fmtDateTime(a.paidAt)}</td>
                <td>{label(a.mode)}</td>
                <td>{a.reference ?? '—'}</td>
                <td className="num">{formatPaise(a.amountPaise)}</td>
              </tr>
            ))}
            <tr className="total-row">
              <td colSpan={3}>Total advances</td>
              <td className="num">{formatPaise(total)}</td>
            </tr>
          </tbody>
        </Table>
      )}
      {open && can(user.role, 'trip.money.edit') && (
        <form className="subform" noValidate onSubmit={form.submit(add.run)}>
          <div className="form-grid form-grid-3">
            <TextField label="Advance amount (₹)" required inputMode="decimal" value={form.values.amount} onChange={(e) => form.set('amount', e.target.value)} error={form.errors.amount} />
            <SelectField label="Advance mode" options={options(['BANK', 'UPI', 'CASH', 'FUEL', 'FASTAG'])} value={form.values.mode} onChange={(e) => form.set('mode', e.target.value)} hint={form.values.mode === 'CASH' ? 'Cash to one supplier is capped per day.' : undefined} />
            <TextField label="Advance reference" value={form.values.reference} onChange={(e) => form.set('reference', e.target.value)} error={form.errors.reference} maxLength={120} placeholder="UTR / slip no." />
          </div>
          <ErrorBanner error={add.error} />
          <Button type="submit" className="btn" pending={add.pending}>
            Add advance
          </Button>
        </form>
      )}
    </div>
  );
}

function Charges({ trip }: { trip: TripDetailData }) {
  const user = useUser();
  const closed = trip.status === 'CANCELLED' || trip.status === 'CLOSED';
  const d = trip.detention;
  const billable = (d?.billablePickupHours ?? 0) + (d?.billableDropHours ?? 0);
  const hasDetention = trip.charges.some((c) => c.kind === 'DETENTION');
  const form = useForm({ side: 'SUPPLIER', effect: 'ADD', kind: 'DETENTION', amount: '', note: '' }, (v) =>
    errs<typeof v>({
      amount: rupeesError(v.amount),
      effect: v.side === 'CUSTOMER' && v.effect !== 'ADD' && 'Customer charges can only be added',
      note: textError(v.note, 0, 300, false),
    }),
  );
  const add = useAction(
    (v: typeof form.values) => api.post(`/trips/${trip.id}/charges`, { side: v.side, effect: v.effect, kind: v.kind, amountPaise: parseRupees(v.amount), ...(v.note.trim() ? { note: v.note.trim() } : {}) }),
    { success: 'Charge added', onSuccess: () => form.reset({ side: 'SUPPLIER', effect: 'ADD', kind: 'DETENTION', amount: '', note: '' }) },
  );
  return (
    <div className="money-block" data-testid="charges">
      <h3>Charges</h3>
      {trip.charges.length === 0 ? (
        <p className="muted">No extra charges.</p>
      ) : (
        <Table>
          <thead>
            <tr>
              <th>Side</th>
              <th>Kind</th>
              <th>Note</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {trip.charges.map((c) => (
              <tr key={c.id}>
                <td>{c.side === 'SUPPLIER' ? 'Supplier' : 'Customer'}</td>
                <td>{label(c.kind)}</td>
                <td>{c.note ?? '—'}</td>
                <td className={c.effect === 'DEDUCT' ? 'num neg' : 'num'}>
                  {c.effect === 'DEDUCT' ? '−' : '+'}
                  {formatPaise(c.amountPaise)}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {!closed && can(user.role, 'trip.money.edit') && (
        <form className="subform" noValidate onSubmit={form.submit(add.run)}>
          {billable > 0 && (
            <Notice tone="warn">
              <span data-testid="detention-hint">
                Billable detention: {[d && d.billablePickupHours > 0 ? `${d.billablePickupHours} h at pickup` : '', d && d.billableDropHours > 0 ? `${d.billableDropHours} h at drop` : ''].filter(Boolean).join(' and ')} beyond the free
                waiting time. {hasDetention ? 'A detention charge is already recorded above.' : 'Nothing is charged automatically; add a Detention charge here if your contract allows it.'}
              </span>
            </Notice>
          )}
          <div className="form-grid form-grid-3">
            <SelectField
              label="Charge side"
              options={[
                { value: 'SUPPLIER', label: 'Supplier (changes what we pay)' },
                { value: 'CUSTOMER', label: 'Customer (added to the invoice)' },
              ]}
              value={form.values.side}
              onChange={(e) => form.setValues((v) => ({ ...v, side: e.target.value, effect: e.target.value === 'CUSTOMER' ? 'ADD' : v.effect }))}
            />
            <SelectField
              label="Charge effect"
              options={[
                { value: 'ADD', label: 'Add' },
                { value: 'DEDUCT', label: 'Deduct' },
              ]}
              value={form.values.effect}
              disabled={form.values.side === 'CUSTOMER'}
              onChange={(e) => form.set('effect', e.target.value)}
              error={form.errors.effect}
            />
            <SelectField label="Charge kind" options={options(CHARGE_KINDS)} value={form.values.kind} onChange={(e) => form.set('kind', e.target.value)} />
            <TextField label="Charge amount (₹)" required inputMode="decimal" value={form.values.amount} onChange={(e) => form.set('amount', e.target.value)} error={form.errors.amount} />
            <div className="span-2">
              <TextField label="Charge note" value={form.values.note} onChange={(e) => form.set('note', e.target.value)} error={form.errors.note} maxLength={300} />
            </div>
          </div>
          <ErrorBanner error={add.error} />
          <Button type="submit" className="btn" pending={add.pending}>
            Add charge
          </Button>
        </form>
      )}
    </div>
  );
}

function SettlementBlock({ trip }: { trip: TripDetailData }) {
  const user = useUser();
  const s = trip.settlement;
  const prepare = useAction(() => api.post(`/trips/${trip.id}/settlement`), { success: s ? 'Settlement recalculated' : 'Settlement prepared' });
  const approve = useAction(() => api.post(`/settlements/${s?.id ?? ''}/approve`), { success: 'Settlement approved' });
  const makerChecker = approve.error instanceof ApiError && approve.error.code === 'MAKER_CHECKER';
  // A failed attempt booked again in another slot is paid like a delivery (task L42): its failure record is the proof.
  const settleable = trip.status === 'POD_VERIFIED' || trip.status === 'REBOOKED';
  const canPrepare = can(user.role, 'settlement.prepare') && settleable && (!s || s.status === 'DRAFT');
  return (
    <div className="money-block" data-testid="settlement">
      <h3>
        Supplier settlement {s && <Badge code={s.status} testId="settlement-status" />}
      </h3>
      {trip.status === 'REBOOKED' && <p className="muted">This attempt failed and the order was booked again: the supplier is paid the attempt's hire here.</p>}
      {!s && <p className="muted">{settleable ? 'Not prepared yet.' : 'Can be prepared once the POD is verified.'}</p>}
      {s && (
        <dl className="money-list">
          <div>
            <dt>Hire price</dt>
            <dd>{formatPaise(s.hirePaise)}</dd>
          </div>
          <div>
            <dt>Additions</dt>
            <dd>+{formatPaise(s.additionsPaise)}</dd>
          </div>
          <div>
            <dt>Deductions</dt>
            <dd>−{formatPaise(s.deductionsPaise)}</dd>
          </div>
          <div>
            <dt>TDS ({bpsToPercent(s.tdsRateBps)}%)</dt>
            <dd>−{formatPaise(s.tdsPaise)}</dd>
          </div>
          <div>
            <dt>Advances already paid</dt>
            <dd>−{formatPaise(s.advancesPaise)}</dd>
          </div>
          <div className="money-total">
            <dt>{s.netPayablePaise < 0 ? 'Recoverable from supplier' : 'Net payable'}</dt>
            <dd data-testid="settlement-net">{formatPaise(Math.abs(s.netPayablePaise))}</dd>
          </div>
          {s.status === 'PAID' && (
            <div>
              <dt>Paid</dt>
              <dd>
                {fmtDateTime(s.paidAt)} · {s.paymentReference}
              </dd>
            </div>
          )}
        </dl>
      )}
      <div className="row-actions">
        {canPrepare && (
          <Button className={s ? 'btn' : 'btn btn-primary'} pending={prepare.pending} onClick={() => prepare.run()}>
            {s ? 'Recalculate settlement' : 'Prepare settlement'}
          </Button>
        )}
        {s?.status === 'DRAFT' && can(user.role, 'settlement.approve') && (
          <Button className="btn btn-primary" pending={approve.pending} onClick={() => approve.run()}>
            Approve settlement
          </Button>
        )}
      </div>
      <ErrorBanner error={prepare.error} />
      {makerChecker ? (
        <Notice tone="error">
          <strong>A second person must approve this.</strong> You prepared this settlement, so you cannot approve it yourself. Ask another finance user or admin to open this trip and approve.
        </Notice>
      ) : (
        <ErrorBanner error={approve.error} />
      )}
      {s?.status === 'APPROVED' && can(user.role, 'settlement.approve') && <PaidForm label="Mark settlement paid" action={(reference) => api.post(`/settlements/${s.id}/pay`, { reference })} success="Settlement marked paid" />}
    </div>
  );
}

function InvoiceBlock({ trip }: { trip: TripDetailData }) {
  const user = useUser();
  const inv = trip.invoice;
  const raise = useAction(() => api.post(`/trips/${trip.id}/invoice`), { success: 'Invoice raised' });
  const canRaise = !inv && can(user.role, 'invoice.manage') && (trip.status === 'POD_VERIFIED' || trip.status === 'SETTLED');
  return (
    <div className="money-block" data-testid="invoice">
      <h3>
        Customer invoice {inv && <Badge code={inv.status} testId="invoice-status" />}
      </h3>
      {!inv && <p className="muted">{canRaise ? 'Not raised yet.' : 'Can be raised once the POD is verified.'}</p>}
      {inv && (
        <dl className="money-list">
          <div>
            <dt>Invoice no.</dt>
            <dd className="mono" data-testid="invoice-no">
              {inv.invoiceNo}
            </dd>
          </div>
          <div>
            <dt>Freight</dt>
            <dd>{formatPaise(inv.freightPaise)}</dd>
          </div>
          <div>
            <dt>Other charges</dt>
            <dd>{formatPaise(inv.chargesPaise)}</dd>
          </div>
          <div>
            <dt>
              GST ({inv.taxMode === 'EXEMPT' ? 'Exempt' : label(inv.gstMode)}
              {inv.gstRateBps ? `, ${bpsToPercent(inv.gstRateBps)}%` : ''})
            </dt>
            <dd>{formatPaise(inv.cgstPaise + inv.sgstPaise + inv.igstPaise)}</dd>
          </div>
          <div className="money-total">
            <dt>Invoice total</dt>
            <dd>{formatPaise(inv.totalPaise)}</dd>
          </div>
          <div>
            <dt>Issued</dt>
            <dd>{fmtDateTime(inv.issuedAt)}</dd>
          </div>
          {inv.paidAt && (
            <div>
              <dt>Paid</dt>
              <dd>{fmtDateTime(inv.paidAt)}</dd>
            </div>
          )}
        </dl>
      )}
      {canRaise && (
        <Button className="btn btn-primary" pending={raise.pending} onClick={() => raise.run()}>
          Raise invoice
        </Button>
      )}
      <ErrorBanner error={raise.error} />
      {inv?.status === 'ISSUED' && can(user.role, 'invoice.manage') && <PaidForm label="Mark invoice paid" action={(reference) => api.post(`/invoices/${inv.id}/pay`, { reference })} success="Invoice marked paid" />}
    </div>
  );
}

function MoneyCard({ trip }: { trip: TripDetailData }) {
  const user = useUser();
  const pnl = useQuery({ queryKey: ['trip-pnl', trip.id], queryFn: () => api.get<Pnl>(`/trips/${trip.id}/pnl`), enabled: can(user.role, 'trip.pnl') });
  return (
    <Card title="Money" testId="money">
      <div className="pnl">
        <div className="pnl-item">
          <span className="pnl-label">Customer price</span>
          <span className="pnl-value" data-testid="customer-price">
            {formatPaise(trip.customerPricePaise)}
          </span>
        </div>
        <div className="pnl-item">
          <span className="pnl-label">Hire price</span>
          <span className="pnl-value" data-testid="hire-price">
            {formatPaise(trip.hirePricePaise)}
          </span>
        </div>
        {can(user.role, 'trip.pnl') && (
          <>
            <div className="pnl-item">
              <span className="pnl-label">Revenue incl. charges</span>
              <span className="pnl-value">{pnl.data ? formatPaise(pnl.data.revenuePaise) : '…'}</span>
            </div>
            <div className="pnl-item">
              <span className="pnl-label">Cost incl. charges</span>
              <span className="pnl-value">{pnl.data ? formatPaise(pnl.data.costPaise) : '…'}</span>
            </div>
            <div className={pnl.data && pnl.data.marginPaise < 0 ? 'pnl-item pnl-margin pnl-neg' : 'pnl-item pnl-margin'}>
              <span className="pnl-label">Margin</span>
              <span className="pnl-value" data-testid="pnl-margin">
                {pnl.data ? formatPaise(pnl.data.marginPaise) : '…'}
              </span>
              {pnl.data && <span className="muted small">{pnl.data.marginPct}%</span>}
            </div>
          </>
        )}
      </div>
      <ErrorBanner error={pnl.error} onRetry={() => void pnl.refetch()} />
      <Advances trip={trip} />
      <Charges trip={trip} />
      <div className="grid-2">
        <SettlementBlock trip={trip} />
        <InvoiceBlock trip={trip} />
      </div>
    </Card>
  );
}

function Wait({ hours, billable }: { hours: number | null | undefined; billable: number | undefined }) {
  if (hours == null) return <span className="muted">Not reached yet</span>;
  return (
    <>
      {hours} h{' '}
      {billable ? <Badge code="WARN" text={`${billable} h billable`} /> : <span className="muted small">within free time</span>}
    </>
  );
}

function Timeline({ trip }: { trip: TripDetailData }) {
  const form = useForm({ note: '' }, (v) => errs<typeof v>({ note: textError(v.note, 2, 500) }));
  const add = useAction((v: typeof form.values) => api.post(`/trips/${trip.id}/notes`, { note: v.note.trim() }), { success: 'Note added', onSuccess: () => form.reset({ note: '' }) });
  return (
    <Card title="Timeline" testId="timeline">
      <ol className="timeline">
        {trip.events.map((e) => (
          <li key={e.id} className={`timeline-item timeline-${e.type === 'STATE_CHANGE' ? 'state' : e.type === 'SOS' ? 'sos' : 'other'}`}>
            <div className="timeline-time">{fmtDateTime(e.createdAt)}</div>
            <div className="timeline-body">
              {e.type === 'STATE_CHANGE' && e.toStatus ? <Badge code={e.toStatus} /> : e.type === 'SOS' ? <Badge code="CRITICAL" text="SOS" /> : <span className="timeline-type">{label(e.type)}</span>}
              {e.note && <span className="timeline-note">{e.note}</span>}
              {e.lat != null && e.lng != null && (
                <a href={mapsUrl(e.lat, e.lng)} target="_blank" rel="noopener noreferrer" className="small">
                  Location
                </a>
              )}
            </div>
          </li>
        ))}
      </ol>
      <form className="inline-form" noValidate onSubmit={form.submit(add.run)}>
        <TextField label="Add a note" value={form.values.note} onChange={(e) => form.set('note', e.target.value)} error={form.errors.note} maxLength={500} placeholder="e.g. Driver reports a 2 hour delay at the toll" />
        <Button type="submit" className="btn" pending={add.pending}>
          Add note
        </Button>
        <ErrorBanner error={add.error} />
      </form>
    </Card>
  );
}

export function TripDetail() {
  const { id = '' } = useParams();
  const query = useQuery({ queryKey: ['trip', id], queryFn: () => api.get<TripDetailData>(`/trips/${id}`), refetchInterval: 30_000 });
  return (
    <QueryView query={query}>
      {(t) => {
        const o = t.order;
        const ov = t.complianceOverride;
        const trackingUrl = t.trackingToken ? `${window.location.origin}/track/${t.trackingToken}` : null;
        const trackingLive = !t.trackingExpiresAt || new Date(t.trackingExpiresAt).getTime() > Date.now();
        return (
          <>
            <PageHeader
              title={
                <>
                  Trip <span className="mono">{t.tripNo}</span> <Badge code={t.status} testId="trip-status" />
                </>
              }
              sub={
                <>
                  <Link to="/trips">← Trips</Link> · Order{' '}
                  <Link to={`/orders/${t.orderId}`} className="mono">
                    {o.orderNo}
                  </Link>{' '}
                  · {o.customer.name}
                </>
              }
              actions={<StatusActions trip={t} />}
            />
            <div className="stack">
              {ov && (
                <Notice tone="warn">
                  <strong>Dispatched on a compliance override.</strong> {ov.byName ?? 'A user'} overrode {ov.failedRules?.length ? `the rule(s) ${ov.failedRules.join(', ')}` : 'a blocking rule'}
                  {ov.at ? ` on ${fmtDateTime(ov.at)}` : ''}. Reason: “{ov.reason ?? 'not recorded'}”
                </Notice>
              )}
              <Card title="Trip">
                <dl className="info-grid">
                  {t.vehicle && t.driver ? (
                    <>
                      <Info label="Vehicle">
                        <Link to={`/vehicles/${t.vehicle.id}`} className="mono">
                          {t.vehicle.regNo}
                        </Link>
                        <div className="muted small">{t.vehicle.vehicleType}</div>
                      </Info>
                      <Info label="Driver">
                        <Link to={`/parties/${t.driver.id}`}>{t.driver.name}</Link>
                        {t.driver.phone && (
                          <div>
                            <a href={`tel:${t.driver.phone}`} className="tel">
                              Call {t.driver.phone}
                            </a>
                          </div>
                        )}
                      </Info>
                    </>
                  ) : (
                    <Info label="Carrier">
                      {t.carrierBooking?.carrierAccount.name ?? 'Carrier'}
                      {t.carrierBooking?.externalRef && <div className="mono small">Ref {t.carrierBooking.externalRef}</div>}
                      <div className="muted small">
                        {[t.carrierBooking?.courierName, t.carrierBooking?.courierVehicle].filter(Boolean).join(', ') || 'Rider not assigned yet'}
                      </div>
                      {t.carrierBooking?.trackingUrl && (
                        <div>
                          <a href={t.carrierBooking.trackingUrl} target="_blank" rel="noopener noreferrer">
                            Carrier tracking
                          </a>
                        </div>
                      )}
                    </Info>
                  )}
                  <Info label="Supplier">
                    <Link to={`/parties/${t.supplier.id}`}>{t.supplier.name}</Link>
                    {t.supplier.phone && t.supplier.id !== t.driver?.id && (
                      <div>
                        <a href={`tel:${t.supplier.phone}`} className="tel">
                          Call {t.supplier.phone}
                        </a>
                      </div>
                    )}
                  </Info>
                  <Info label="From">
                    {o.pickupName}
                    <div className="muted small">
                      {o.pickupAddress}, {o.pickupCity}, {stateName(o.pickupState)}
                    </div>
                  </Info>
                  <Info label="To">
                    {o.dropName}
                    <div className="muted small">
                      {o.dropAddress}, {o.dropCity}, {stateName(o.dropState)}
                    </div>
                    {o.receiverNote && <div className="small" data-testid="trip-receiver-note">Receiver asks: {o.receiverNote}</div>}
                  </Info>
                  <Info label="Load">
                    {o.material}, {o.weightKg.toLocaleString('en-IN')} kg
                    <div className="muted small">Declared value {formatRupees(o.declaredValueRupees)}</div>
                  </Info>
                  <Info label="Planned start">{fmtDateTime(t.plannedStartAt)}</Info>
                  <Info label="Planned delivery">{fmtDateTime(t.plannedEndAt)}</Info>
                  <Info label="Consignment note (LR)">
                    {t.lrNumber ? (
                      <>
                        <span className="mono" data-testid="lr-number">
                          {t.lrNumber}
                        </span>
                        <div>
                          <a href={`/trips/${t.id}/lr`} target="_blank" rel="noopener">
                            Print consignment note
                          </a>
                        </div>
                      </>
                    ) : (
                      <span className="muted">Issued when loaded</span>
                    )}
                  </Info>
                  <Info label="Waiting at pickup" testId="wait-pickup">
                    <Wait hours={t.detention?.pickupWaitHours} billable={t.detention?.billablePickupHours} />
                  </Info>
                  <Info label="Waiting at drop" testId="wait-drop">
                    <Wait hours={t.detention?.dropWaitHours} billable={t.detention?.billableDropHours} />
                  </Info>
                  <Info label="Last location">
                    {t.lastLocationAt && t.lastLat != null && t.lastLng != null ? (
                      <>
                        {fmtDateTime(t.lastLocationAt)}{' '}
                        <a href={mapsUrl(t.lastLat, t.lastLng)} target="_blank" rel="noopener noreferrer">
                          Open in maps
                        </a>
                      </>
                    ) : (
                      <span className="muted">None received</span>
                    )}
                  </Info>
                </dl>
                {trackingUrl && (
                  <div className="tracking">
                    <CopyField label="Public tracking link (safe to share with the customer and consignee)" value={trackingUrl} testId="tracking-link" />
                    {!trackingLive && <p className="muted small">This link has expired and now shows “link expired”.</p>}
                  </div>
                )}
              </Card>
              <div className="grid-2">
                <EwayCard trip={t} />
                <PodCard trip={t} />
                <MessagesCard trip={t} />
              </div>
              <MoneyCard trip={t} />
              <Timeline trip={t} />
            </div>
          </>
        );
      }}
    </QueryView>
  );
}
