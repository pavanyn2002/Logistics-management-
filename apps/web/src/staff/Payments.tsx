/** Online payments in the console (task L16): gateway set-up, the payments list, reconciliations and refunds. */
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { editableConfig } from '../lib/console';
import { fmtDateTime } from '../lib/format';
import { formatPaise } from '../lib/money';
import {
  MISMATCH_TEXT, type GatewayForm, type GatewayRow, type Reconciliation, type RefundForm, type StaffPayment,
  gatewayBody, refundBody, refundLeft, yesterdayInIndia,
} from '../lib/payments';
import { can } from '../lib/perm';
import type { Page } from '../lib/types';
import { Badge, Button, Card, CheckField, ErrorBanner, Modal, PageHeader, Pagination, QueryView, SelectField, Table, TextAreaField, TextField, useAction, useListParams } from '../ui';

// ---------- Admin → Payment gateways ----------

export function PaymentGateways() {
  const user = useUser();
  const admin = can(user.role, 'paymentGateway.manage');
  const [editing, setEditing] = useState<GatewayRow | null>(null);
  const query = useQuery({ queryKey: ['payment-gateways'], queryFn: () => api.get<GatewayRow[]>('/payment-gateways') });
  return (
    <>
      <PageHeader
        title="Payment gateways"
        sub="The aggregator customers pay through when they choose to pay online. One gateway is switched on at a time; switching one on switches the others off. The booking app offers online payment only when Settings → payments.onlineBooking is on as well. Credentials are stored encrypted and shown masked."
      />
      <QueryView query={query} empty="This build carries no payment adapters.">
        {(rows) => (
          <div className="stack">
            {rows.map((g) => (
              <Card
                key={g.code}
                title={g.name ?? g.adapterName}
                testId={`gateway-${g.code}`}
                actions={
                  admin && (
                    <button type="button" className="btn btn-small" onClick={() => setEditing(g)}>
                      {g.configured ? 'Edit' : 'Set up'}
                    </button>
                  )
                }
              >
                <p>
                  <Badge code={g.enabled ? 'ACTIVE' : g.configured ? 'SUSPENDED' : 'PENDING'} text={g.enabled ? 'Switched on' : g.configured ? 'Switched off' : 'Not set up'} />{' '}
                  <span className="mono small muted">{g.code}</span>
                  {g.code === 'mock' && <span className="muted small"> · Test aggregator: no money moves, and it is not offered in production</span>}
                </p>
                {g.configured && (
                  <>
                    <pre className="small pre-wrap">{JSON.stringify(g.config ?? {}, null, 2)}</pre>
                    <p className="muted small">
                      Webhook secret: {g.hasWebhookSecret ? 'set' : 'not set'} · Webhook address: <span className="mono">/api/v1/payments/{g.code}/webhook</span> · Changed {fmtDateTime(g.updatedAt)}
                    </p>
                  </>
                )}
              </Card>
            ))}
          </div>
        )}
      </QueryView>
      {editing && <GatewayDialog gateway={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function GatewayDialog({ gateway, onClose }: { gateway: GatewayRow; onClose: () => void }) {
  const [f, setF] = useState<GatewayForm>({ name: gateway.name ?? '', enabled: gateway.enabled ?? false, config: editableConfig(gateway.config), webhookSecret: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof GatewayForm, string>>>({});
  const save = useAction((body: object) => api.put(`/payment-gateways/${gateway.code}`, body), { success: 'Gateway saved', onSuccess: onClose });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = gatewayBody(f);
    setErrors(r.errors ?? {});
    if (r.body) save.run(r.body);
  };
  return (
    <Modal title={`${gateway.configured ? 'Edit' : 'Set up'} ${gateway.name ?? gateway.adapterName}`} onClose={onClose}>
      <form onSubmit={submit} noValidate className="stack">
        <TextField label="Name shown to staff" value={f.name} maxLength={100} placeholder={gateway.adapterName} onChange={(e) => setF({ ...f, name: e.target.value })} error={errors.name} />
        <TextAreaField
          label="Settings (JSON)"
          rows={8}
          className="input mono"
          value={f.config}
          onChange={(e) => setF({ ...f, config: e.target.value })}
          error={errors.config}
          hint="Type the API secret again each time you save; it is shown masked and never sent back. See docs/PAYMENTS.md for each gateway's settings."
        />
        <TextField label="Webhook secret (needed to switch on; leave empty to keep the current one)" value={f.webhookSecret} maxLength={200} onChange={(e) => setF({ ...f, webhookSecret: e.target.value })} error={errors.webhookSecret} autoComplete="off" />
        <CheckField label="Switched on: customers may pay online through it" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />
        <ErrorBanner error={save.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={save.pending}>
            Back
          </button>
          <Button type="submit" className="btn btn-primary" pending={save.pending}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------- Finance → Payments ----------

const STATUS_FILTER = [
  { value: '', label: 'All payments' },
  { value: 'PAID', label: 'Paid' },
  { value: 'CREATED', label: 'Waiting for the customer' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'refunds:PENDING', label: 'With a refund in progress' },
  { value: 'refunds:FAILED', label: 'With a failed refund' },
] as const;

function filterParams(filter: string): Record<string, string> {
  if (!filter) return {};
  return filter.startsWith('refunds:') ? { refunds: filter.slice('refunds:'.length) } : { status: filter };
}

export function Payments() {
  const user = useUser();
  const p = useListParams();
  const [filter, setFilter] = useState('');
  const query = useQuery({
    queryKey: ['payments', p.page, filter],
    queryFn: () => api.get<Page<StaffPayment>>('/payments', { page: p.page, pageSize: p.pageSize, ...filterParams(filter) }),
    placeholderData: (prev) => prev,
  });
  return (
    <>
      <PageHeader title="Online payments" sub="Payments customers made in the booking app, and their refunds. Refund from the order's page." />
      <div className="filters">
        <SelectField label="Show" value={filter} options={STATUS_FILTER} onChange={(e) => { setFilter(e.target.value); p.setPage(1); }} />
      </div>
      <QueryView query={query} empty="No online payments yet.">
        {(data) => (
          <>
            <Table>
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Order</th>
                  <th>Customer</th>
                  <th className="num">Amount</th>
                  <th>Status</th>
                  <th>Method</th>
                  <th>Refunds</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((pay) => (
                  <tr key={pay.id} data-testid="payment-row">
                    <td>{fmtDateTime(pay.createdAt)}</td>
                    <td>
                      <Link to={`/orders/${pay.orderId}`} className="mono">
                        {pay.order?.orderNo ?? pay.orderId}
                      </Link>
                    </td>
                    <td>{pay.order?.customer.name ?? '—'}</td>
                    <td className="num">{formatPaise(pay.amountPaise)}</td>
                    <td>
                      <Badge code={pay.status} />
                    </td>
                    <td>{pay.method ?? '—'}</td>
                    <td>
                      {pay.refunds.length === 0
                        ? '—'
                        : pay.refunds.map((r) => (
                            <div key={r.id}>
                              {formatPaise(r.amountPaise)} <Badge code={r.status} />
                            </div>
                          ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pagination page={p.page} pageSize={p.pageSize} total={data.total} onPage={p.setPage} />
          </>
        )}
      </QueryView>
      {can(user.role, 'payment.reconcile') && <Reconciliations />}
    </>
  );
}

function Reconciliations() {
  const [day, setDay] = useState(yesterdayInIndia());
  const query = useQuery({ queryKey: ['payment-reconciliations'], queryFn: () => api.get<Reconciliation[]>('/payment-reconciliations') });
  const run = useAction(() => api.post('/payment-reconciliations', { day }), { success: 'Day checked' });
  return (
    <Card title="Reconciliation with the aggregator" testId="reconciliations">
      <p className="muted small">
        Each night the day before is compared with the aggregator: payments and refunds it holds that are missing here are recorded, and anything else is listed for finance to look into.
      </p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          run.run();
        }}
      >
        <TextField label="Day" type="date" value={day} max={yesterdayInIndia(new Date(Date.now() + 86_400_000))} onChange={(e) => setDay(e.target.value)} />
        <Button type="submit" className="btn" pending={run.pending} disabled={!/^\d{4}-\d{2}-\d{2}$/.test(day)}>
          Check this day
        </Button>
      </form>
      <ErrorBanner error={run.error} />
      <QueryView query={query} empty="No day checked yet.">
        {(rows) => (
          <Table>
            <thead>
              <tr>
                <th>Day</th>
                <th>Gateway</th>
                <th className="num">Checked</th>
                <th className="num">Fixed</th>
                <th>To look into</th>
                <th>Run</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const open = r.mismatches.filter((m) => !m.fixed);
                return (
                  <tr key={r.id}>
                    <td className="mono">{r.day}</td>
                    <td className="mono">{r.gateway}</td>
                    <td className="num">{r.checked}</td>
                    <td className="num">{r.fixed}</td>
                    <td>
                      {r.error && <div className="text-error small">{r.error}</div>}
                      {open.length === 0 && !r.error
                        ? 'Nothing'
                        : open.map((m, i) => (
                            <div key={`${m.paymentId ?? ''}-${m.code}-${i}`} className="small">
                              {m.orderNo && <span className="mono">{m.orderNo}</span>} {MISMATCH_TEXT[m.code] ?? m.code}
                              {m.detail && <span className="muted"> · {m.detail}</span>}
                            </div>
                          ))}
                    </td>
                    <td className="small">
                      {fmtDateTime(r.createdAt)}
                      <div className="muted">{r.createdById ? 'By staff' : 'Nightly'}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </QueryView>
    </Card>
  );
}

// ---------- Order page: its payments ----------

/** The payments of an order paid online, with refunds. Shown only for ONLINE orders. */
export function OrderPayments({ order }: { order: { id: string; paymentMode?: string; paymentStatus?: string; payBy?: string | null } }) {
  const user = useUser();
  const [refunding, setRefunding] = useState<StaffPayment | null>(null);
  const visible = order.paymentMode === 'ONLINE' && can(user.role, 'payment.list');
  const query = useQuery({
    queryKey: ['order', order.id, 'payments'],
    queryFn: () => api.get<StaffPayment[]>(`/orders/${order.id}/payments`),
    enabled: visible,
  });
  if (!visible) return null;
  const mayRefund = can(user.role, 'payment.refund');
  return (
    <Card title="Online payment" testId="order-payments">
      <p>
        <Badge code={order.paymentStatus} text={order.paymentStatus === 'AWAITING' ? 'Waiting for the customer to pay' : order.paymentStatus === 'PAID' ? 'Paid' : 'Not due'} />
        {order.paymentStatus === 'AWAITING' && order.payBy && <span className="muted small"> · cancelled if not paid by {fmtDateTime(order.payBy)}; not dispatched until paid</span>}
      </p>
      <QueryView query={query} empty="The customer has not started paying yet.">
        {(rows) => (
          <Table>
            <thead>
              <tr>
                <th>Started</th>
                <th className="num">Amount</th>
                <th>Status</th>
                <th>Aggregator reference</th>
                <th>Refunds</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((pay) => {
                const left = refundLeft(pay);
                return (
                  <tr key={pay.id}>
                    <td>{fmtDateTime(pay.createdAt)}</td>
                    <td className="num">{formatPaise(pay.amountPaise)}</td>
                    <td>
                      <Badge code={pay.status} /> {pay.method && <span className="small">{pay.method}</span>}
                      {pay.paidAt && <div className="muted small">{fmtDateTime(pay.paidAt)}</div>}
                    </td>
                    <td className="mono small">
                      {pay.providerOrderId}
                      {pay.providerPaymentId && <div>{pay.providerPaymentId}</div>}
                    </td>
                    <td>
                      {pay.refunds.length === 0
                        ? '—'
                        : pay.refunds.map((r) => (
                            <div key={r.id} className="small">
                              {formatPaise(r.amountPaise)} <Badge code={r.status} /> {r.reason}
                              {r.error && <div className="text-error">{r.error}</div>}
                            </div>
                          ))}
                    </td>
                    <td>
                      {mayRefund && left > 0 && (
                        <button type="button" className="btn btn-small" onClick={() => setRefunding(pay)} data-testid="refund-open">
                          Refund
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </QueryView>
      {refunding && <RefundDialog payment={refunding} onClose={() => setRefunding(null)} />}
    </Card>
  );
}

function RefundDialog({ payment, onClose }: { payment: StaffPayment; onClose: () => void }) {
  const left = refundLeft(payment);
  const [f, setF] = useState<RefundForm>({ amount: '', reason: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof RefundForm, string>>>({});
  const save = useAction((body: object) => api.post(`/payments/${payment.id}/refunds`, body), { success: 'Refund sent to the aggregator', onSuccess: onClose });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = refundBody(f, left);
    setErrors(r.errors ?? {});
    if (r.body) save.run(r.body);
  };
  return (
    <Modal title="Refund to the customer" onClose={onClose}>
      <form onSubmit={submit} noValidate className="stack">
        <p className="muted">
          Paid {formatPaise(payment.amountPaise)}; up to {formatPaise(left)} can be refunded. The money goes back the way the customer paid, and the ledger follows when the aggregator confirms it.
        </p>
        <TextField label="Amount (₹)" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} error={errors.amount} />
        <TextField label="Reason" value={f.reason} maxLength={300} onChange={(e) => setF({ ...f, reason: e.target.value })} error={errors.reason} />
        <ErrorBanner error={save.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={save.pending}>
            Back
          </button>
          <Button type="submit" className="btn btn-primary" pending={save.pending}>
            Refund
          </Button>
        </div>
      </form>
    </Modal>
  );
}
