import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useUser } from '../auth';
import { FileOpenButton, downloadJson, fileError } from '../files';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import {
  CATEGORY_TEXT, CLAIM_TEXT, CUSTOMER_CATEGORIES, DRIVER_CATEGORIES, PAY_MODES, STATUS_TEXT, TICKET_STATUSES,
  type DecideForm, type SettleForm, type StaffClaim, type StaffTicket, type StaffTicketForm, type StaffTicketRow,
  CLAIM_CATEGORIES, ORDER_CATEGORIES, decideBody, overdueText, replyBody, settleBody, staffTicketBody, ticketActions,
} from '../lib/helpdesk';
import { formatPaise, formatRupees } from '../lib/money';
import type { Page } from '../lib/types';
import {
  ActionButton, Badge, Button, Card, CheckField, ConfirmButton, ErrorBanner, Info, Modal, PageHeader, Pagination, type PickedParty,
  PartyPicker, QueryView, SelectField, Table, TextAreaField, TextField, useAction, useListParams,
} from '../ui';

const CHANNEL_TEXT: Record<string, string> = { APP: 'App', PHONE: 'Phone', EMAIL: 'Email' };
const catText = (c: string) => CATEGORY_TEXT[c] ?? c;
const claimBadge = (s: string) => <Badge code={s === 'SUBMITTED' ? 'PENDING' : s === 'PART_APPROVED' ? 'APPROVED' : s} text={CLAIM_TEXT[s] ?? s} />;

/** The help desk (PRD CTL-6, SAF-6, GIG-2): customers' complaints and claims, and drivers' grievances, on their clocks. */
export function HelpDesk() {
  const p = useListParams(50);
  const status = p.get('status');
  const category = p.get('category');
  const overdue = p.get('overdue');
  const forDriver = p.get('forDriver');
  const [opening, setOpening] = useState(false);
  const query = useQuery({
    queryKey: ['tickets', status, category, overdue, forDriver, p.page],
    queryFn: () => api.get<Page<StaffTicketRow>>('/tickets', { status, category, overdue, forDriver, page: p.page, pageSize: p.pageSize }),
    placeholderData: (prev) => prev,
  });
  const categories = forDriver === 'true' ? DRIVER_CATEGORIES : forDriver === 'false' ? CUSTOMER_CATEGORIES : [...new Set([...CUSTOMER_CATEGORIES, ...DRIVER_CATEGORIES])];
  return (
    <>
      <PageHeader
        title="Help desk"
        sub="Complaints are acknowledged and resolved within the help desk settings (by default 48 hours and a month, as the Consumer Protection (E-Commerce) Rules 2020 require); drivers' grievances go to the dispute committee. Soonest due first."
        actions={
          <button type="button" className="btn btn-primary" onClick={() => setOpening(true)}>
            Take a complaint
          </button>
        }
      />
      <div className="filters">
        <select className="input" aria-label="Status" value={status} onChange={(e) => p.set('status', e.target.value)}>
          <option value="">All statuses</option>
          {TICKET_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_TEXT[s]}
            </option>
          ))}
        </select>
        <select className="input" aria-label="From" value={forDriver} onChange={(e) => p.set('forDriver', e.target.value)}>
          <option value="">Customers and drivers</option>
          <option value="false">Customers</option>
          <option value="true">Drivers' grievances</option>
        </select>
        <select className="input" aria-label="Category" value={category} onChange={(e) => p.set('category', e.target.value)}>
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {catText(c)}
            </option>
          ))}
        </select>
        <select className="input" aria-label="Overdue" value={overdue} onChange={(e) => p.set('overdue', e.target.value)}>
          <option value="">Any clock</option>
          <option value="ANY">Overdue</option>
          <option value="ACK">Not acknowledged in time</option>
          <option value="RESOLVE">Not resolved in time</option>
        </select>
      </div>
      <QueryView query={query} empty={status || category || overdue || forDriver ? 'No tickets match these filters.' : 'No tickets yet.'}>
        {(data) => (
          <>
            <Table>
              <thead>
                <tr>
                  <th>Ticket</th>
                  <th>From</th>
                  <th>About</th>
                  <th>Status</th>
                  <th>Acknowledge by</th>
                  <th>Resolve by</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((t) => (
                  <tr key={t.id} data-testid="ticket-row">
                    <td>
                      <Link to={`/helpdesk/${t.id}`} className="mono">
                        {t.ticketNo}
                      </Link>
                      <div className="muted small">
                        {CHANNEL_TEXT[t.channel]} · {fmtDateTime(t.createdAt)}
                      </div>
                    </td>
                    <td>
                      <Link to={`/parties/${t.customer.id}`}>{t.customer.name}</Link>
                      {t.forDriver && <div className="muted small">Driver's grievance</div>}
                    </td>
                    <td>
                      <strong>{catText(t.category)}</strong>
                      <div className="small">{t.subject}</div>
                      {t.order && <div className="muted small mono">{t.order.orderNo}</div>}
                    </td>
                    <td>
                      <Badge code={t.status} text={STATUS_TEXT[t.status]} />
                      {t.claimStatus && <div>{claimBadge(t.claimStatus)}</div>}
                      {t.overdue && <div className="text-error small">{overdueText(t.overdue)}</div>}
                    </td>
                    <td>{t.status === 'OPEN' ? fmtDateTime(t.ackDueAt) : '—'}</td>
                    <td>{t.status === 'RESOLVED' || t.status === 'CLOSED' ? '—' : fmtDateTime(t.resolveDueAt)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pagination page={p.page} pageSize={p.pageSize} total={data.total} onPage={p.setPage} />
          </>
        )}
      </QueryView>
      {opening && <TakeComplaint onClose={() => setOpening(false)} />}
    </>
  );
}

const EMPTY_FORM: Omit<StaffTicketForm, 'customerId'> = { channel: 'PHONE', category: 'OTHER', orderId: '', subject: '', description: '', claimedRupees: '' };

/** A complaint that came by phone or email, recorded for the customer; its clocks start now. */
function TakeComplaint({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [customer, setCustomer] = useState<PickedParty | null>(null);
  const [f, setF] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState<Partial<Record<keyof StaffTicketForm, string>>>({});
  const set = <K extends keyof typeof EMPTY_FORM>(k: K, v: (typeof EMPTY_FORM)[K]) => setF((prev) => ({ ...prev, [k]: v }));
  const orders = useQuery({
    queryKey: ['orders', 'for-ticket', customer?.id],
    queryFn: () => api.get<Page<{ id: string; orderNo: string; status: string }>>('/orders', { customerId: customer!.id, pageSize: 50 }),
    enabled: !!customer,
  });
  const save = useAction((body: object) => api.post<StaffTicket>('/tickets', body), {
    success: (t) => `Ticket ${t.ticketNo} opened`,
    onSuccess: (t) => navigate(`/helpdesk/${t.id}`),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = staffTicketBody({ ...f, customerId: customer?.id ?? '' });
    setErrors(r.errors ?? {});
    if (r.body) save.run(r.body);
  };
  return (
    <Modal title="Take a complaint" onClose={onClose}>
      <form onSubmit={submit} noValidate className="stack">
        <PartyPicker label="Customer" roles={['CUSTOMER']} value={customer} onChange={(c) => { setCustomer(c); set('orderId', ''); }} error={errors.customerId} required />
        <div className="form-grid">
          <SelectField label="Came by" value={f.channel} onChange={(e) => set('channel', e.target.value as 'PHONE' | 'EMAIL')} options={[{ value: 'PHONE', label: 'Phone' }, { value: 'EMAIL', label: 'Email' }]} />
          <SelectField label="About" value={f.category} onChange={(e) => set('category', e.target.value)} options={CUSTOMER_CATEGORIES.map((c) => ({ value: c, label: catText(c) }))} error={errors.category} />
        </div>
        <SelectField
          label={ORDER_CATEGORIES.includes(f.category) ? 'Booking' : 'Booking (if any)'}
          value={f.orderId}
          onChange={(e) => set('orderId', e.target.value)}
          placeholder={customer ? (orders.isPending ? 'Loading…' : '—') : 'Choose the customer first'}
          options={(orders.data?.items ?? []).map((o) => ({ value: o.id, label: `${o.orderNo} · ${o.status}` }))}
          error={errors.orderId}
        />
        <TextField label="Subject (optional)" value={f.subject} maxLength={120} onChange={(e) => set('subject', e.target.value)} error={errors.subject} />
        <TextAreaField label="What the customer said" rows={4} value={f.description} maxLength={3000} onChange={(e) => set('description', e.target.value)} error={errors.description} />
        {CLAIM_CATEGORIES.includes(f.category) && (
          <TextField label="Amount claimed (whole rupees)" inputMode="numeric" value={f.claimedRupees} onChange={(e) => set('claimedRupees', e.target.value)} error={errors.claimedRupees} />
        )}
        <ErrorBanner error={save.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={save.pending}>
            Back
          </button>
          <Button type="submit" className="btn btn-primary" pending={save.pending}>
            Open ticket
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function TicketPage() {
  const { id = '' } = useParams();
  const user = useUser();
  const query = useQuery({ queryKey: ['tickets', id], queryFn: () => api.get<StaffTicket>(`/tickets/${encodeURIComponent(id)}`) });
  return (
    <QueryView query={query}>
      {(t) => {
        const actions = ticketActions(t, user.role, user.id);
        return (
          <>
            <PageHeader
              title={
                <>
                  <span className="mono">{t.ticketNo}</span> <Badge code={t.status} text={STATUS_TEXT[t.status]} testId="ticket-status" />
                </>
              }
              sub={`${catText(t.category)}${t.forDriver ? " · driver's grievance" : ''} · ${CHANNEL_TEXT[t.channel]}`}
              actions={
                <div className="row-actions">
                  {actions.acknowledge && (
                    <ActionButton action={() => api.post(`/tickets/${t.id}/acknowledge`)} success="Acknowledged; the customer is told" testId="ticket-ack">
                      Acknowledge
                    </ActionButton>
                  )}
                  {actions.take && (
                    <ActionButton action={() => api.post(`/tickets/${t.id}/assign`, {})} success="Assigned to you">
                      Take it
                    </ActionButton>
                  )}
                  {actions.resolve && (
                    <ConfirmButton
                      label="Resolve"
                      title={`Resolve ${t.ticketNo}`}
                      message="Say what was done. The customer is told and can reopen it if they are not satisfied."
                      confirmLabel="Resolve"
                      reason={{ label: 'What was done (5 to 2000 characters), sent to the customer', min: 5, max: 2000 }}
                      action={(resolution) => api.post(`/tickets/${t.id}/resolve`, { resolution })}
                      success="Resolved"
                    />
                  )}
                </div>
              }
            />
            {actions.resolveBlocked && <p className="muted">{actions.resolveBlocked}</p>}
            <div className="grid-2">
              <Card title="Details">
                <Info label="From">
                  <Link to={`/parties/${t.partyId}`}>Open party</Link>
                </Info>
                {t.order && (
                  <Info label="Booking">
                    <Link to={`/orders/${t.order.id}`} className="mono">
                      {t.order.orderNo}
                    </Link>{' '}
                    <Badge code={t.order.status} />
                  </Info>
                )}
                <Info label="Subject">{t.subject}</Info>
                <Info label="Received">{fmtDateTime(t.createdAt)}</Info>
                <Info label="Acknowledge by">
                  {fmtDateTime(t.ackDueAt)} {t.acknowledgedAt && <span className="muted small">(done {fmtDateTime(t.acknowledgedAt)})</span>}
                </Info>
                <Info label="Resolve by">
                  {fmtDateTime(t.resolveDueAt)} {t.resolvedAt && <span className="muted small">(done {fmtDateTime(t.resolvedAt)})</span>}
                </Info>
                {t.overdue && <p className="text-error">{overdueText(t.overdue)}</p>}
                <Info label="Assigned">{!t.assignedToId ? 'Nobody' : t.assignedToId === user.id ? 'You' : 'Another staff member'}</Info>
                {t.reopenedCount > 0 && <Info label="Reopened">{`${t.reopenedCount} time${t.reopenedCount === 1 ? '' : 's'}`}</Info>}
                {t.resolution && <Info label="Resolution">{t.resolution}</Info>}
              </Card>
              {t.claim && <ClaimCard ticket={t} claim={t.claim} decide={actions.decide} settle={actions.settle} settleBlocked={actions.settleBlocked} />}
            </div>
            <Card title="Conversation">
              <ul className="thread" data-testid="ticket-thread">
                {t.messages.map((m) => (
                  <li key={m.id} className={m.internal ? 'thread-msg thread-internal' : m.side === 'STAFF' ? 'thread-msg thread-staff' : 'thread-msg'}>
                    <div className="small muted">
                      <strong>{m.side === 'STAFF' ? (m.authorId === user.id ? 'You' : 'Staff') : m.side === 'DRIVER' ? 'Driver' : 'Customer'}</strong>
                      {m.internal && <Badge code="PENDING" text="Staff only" />} · {fmtDateTime(m.at)}
                    </div>
                    <div className="pre-wrap">{m.body}</div>
                    {m.fileIds.length > 0 && (
                      <div className="row-actions">
                        {m.fileIds.map((f, i) => (
                          <FileOpenButton key={f} fileId={f}>{`Attachment ${i + 1}`}</FileOpenButton>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {actions.reply && <ReplyForm ticketId={t.id} status={t.status} />}
            </Card>
          </>
        );
      }}
    </QueryView>
  );
}

async function uploadAll(files: File[]): Promise<string[]> {
  const ids: string[] = [];
  for (const file of files) ids.push((await api.upload(file, file.name)).id);
  return ids;
}

function ReplyForm({ ticketId, status }: { ticketId: string; status: StaffTicket['status'] }) {
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | undefined>();
  const send = useAction(
    async (payload: { body: string; internal?: true }) => {
      const fileIds = files.length ? await uploadAll(files) : undefined;
      return api.post(`/tickets/${ticketId}/messages`, { ...payload, ...(fileIds ? { fileIds } : {}) });
    },
    {
      success: internal ? 'Note added' : 'Reply sent; the customer is told',
      onSuccess: () => {
        setBody('');
        setFiles([]);
        setInternal(false);
      },
    },
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = replyBody({ body, internal });
    const fileProblem = files.map(fileError).find(Boolean) ?? undefined;
    setError(r.errors?.body ?? fileProblem);
    if (r.body && !fileProblem) send.run(r.body);
  };
  return (
    <form onSubmit={submit} noValidate className="stack-tight">
      <TextAreaField label={internal ? 'Note for staff' : 'Reply to the customer'} rows={3} maxLength={3000} value={body} onChange={(e) => setBody(e.target.value)} error={error} />
      <CheckField
        label="Staff-only note (the customer never sees it)"
        checked={internal}
        onChange={(e) => setInternal(e.target.checked)}
        hint={status === 'OPEN' && !internal ? 'A reply also acknowledges the ticket.' : undefined}
      />
      <label className="field">
        <span>Attach photos or PDFs (up to 10)</span>
        <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 10))} />
      </label>
      <ErrorBanner error={send.error} />
      <div>
        <Button type="submit" className="btn btn-primary" pending={send.pending} data-testid="ticket-reply">
          {internal ? 'Add note' : 'Send reply'}
        </Button>
      </div>
    </form>
  );
}

function ClaimCard({ ticket, claim, decide, settle, settleBlocked }: { ticket: StaffTicket; claim: StaffClaim; decide: boolean; settle: boolean; settleBlocked: string | null }) {
  const certificate = useAction(() => api.get<unknown>(`/tickets/${ticket.id}/claim/certificate`), {
    invalidate: false,
    errorToast: true,
    onSuccess: (data) => downloadJson(`certificate-${ticket.ticketNo.replace(/[^\w-]/g, '_')}.json`, data),
  });
  return (
    <Card title="Damage or loss claim" testId="claim-card">
      <Info label="Status">{claimBadge(claim.status)}</Info>
      <Info label="Claimed">{formatPaise(claim.claimedPaise)}</Info>
      <Info label="Liability cap">{formatPaise(claim.capPaise)}</Info>
      <Info label="Declared value">{formatRupees(claim.declaredValueRupees)}</Info>
      <Info label="Carrier's risk">{claim.carrierRisk ? 'Chosen and paid for' : 'Not chosen (owner\'s risk)'}</Info>
      {claim.approvedPaise != null && <Info label="Approved">{formatPaise(claim.approvedPaise)}</Info>}
      {claim.decisionNote && <Info label="Decision">{claim.decisionNote}</Info>}
      {claim.settledAt && (
        <Info label="Paid">
          {fmtDateTime(claim.settledAt)} by {claim.paidMode?.toLowerCase()}
          {claim.paidReference && ` (${claim.paidReference})`}
          {!!claim.recoveredPaise && ` · ${formatPaise(claim.recoveredPaise)} taken back from the supplier`}
        </Info>
      )}
      {settleBlocked && <p className="muted">{settleBlocked}</p>}
      <div className="row-actions">
        {decide && <DecideButton ticketId={ticket.id} claim={claim} />}
        {settle && <SettleButton ticketId={ticket.id} approvedPaise={claim.approvedPaise ?? 0} />}
        <Button className="btn btn-small" pending={certificate.pending} onClick={() => certificate.run()}>
          Certificate for the insurer
        </Button>
      </div>
    </Card>
  );
}

function DecideButton({ ticketId, claim }: { ticketId: string; claim: StaffClaim }) {
  const user = useUser();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<DecideForm>({ approvedRupees: '', note: '', aboveCap: false });
  const [errors, setErrors] = useState<Partial<Record<keyof DecideForm, string>>>({});
  const save = useAction((body: object) => api.post(`/tickets/${ticketId}/claim/decide`, body), { success: 'Claim decided; the customer is told', onSuccess: () => setOpen(false) });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = decideBody(f, claim, user.role);
    setErrors(r.errors ?? {});
    if (r.body) save.run(r.body);
  };
  return (
    <>
      <button type="button" className="btn btn-small btn-primary" onClick={() => { save.reset(); setOpen(true); }} data-testid="claim-decide">
        Decide
      </button>
      {open && (
        <Modal title="Decide the claim" onClose={() => setOpen(false)}>
          <form onSubmit={submit} noValidate className="stack">
            <p className="modal-text">
              Claimed {formatPaise(claim.claimedPaise)}; the liability cap is {formatPaise(claim.capPaise)}. Approving 0 rejects the claim. Someone else must then pay it.
            </p>
            <TextField label="Amount approved (₹)" inputMode="decimal" value={f.approvedRupees} onChange={(e) => setF({ ...f, approvedRupees: e.target.value })} error={errors.approvedRupees} autoFocus />
            {user.role === 'ADMIN' && (
              <CheckField label="Approve above the liability cap (admin only)" checked={f.aboveCap} onChange={(e) => setF({ ...f, aboveCap: e.target.checked })} />
            )}
            {errors.aboveCap && <div className="field-error">{errors.aboveCap}</div>}
            <TextAreaField label="Reason, sent to the customer (5 to 2000 characters)" rows={3} maxLength={2000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} error={errors.note} />
            <ErrorBanner error={save.error} />
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setOpen(false)} disabled={save.pending}>
                Back
              </button>
              <Button type="submit" className="btn btn-primary" pending={save.pending}>
                Record decision
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

function SettleButton({ ticketId, approvedPaise }: { ticketId: string; approvedPaise: number }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<SettleForm>({ mode: 'BANK', reference: '', recoverRupees: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof SettleForm, string>>>({});
  const save = useAction((body: object) => api.post(`/tickets/${ticketId}/claim/settle`, body), { success: 'Claim paid and posted to the ledger', onSuccess: () => setOpen(false) });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = settleBody(f, approvedPaise);
    setErrors(r.errors ?? {});
    if (r.body) save.run(r.body);
  };
  return (
    <>
      <button type="button" className="btn btn-small btn-primary" onClick={() => { save.reset(); setOpen(true); }} data-testid="claim-settle">
        Pay
      </button>
      {open && (
        <Modal title={`Pay ${formatPaise(approvedPaise)}`} onClose={() => setOpen(false)}>
          <form onSubmit={submit} noValidate className="stack">
            <p className="modal-text">The payment is posted to the ledger. It must be paid by someone other than the person who approved it; cash stays within the daily cash cap.</p>
            <SelectField label="Paid by" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as SettleForm['mode'] })} options={PAY_MODES.map((m) => ({ value: m, label: m === 'UPI' ? 'UPI' : m[0] + m.slice(1).toLowerCase() }))} error={errors.mode} />
            <TextField label="Reference (UTR, receipt number)" maxLength={100} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} error={errors.reference} />
            <TextField
              label="Take back from the supplier (₹, optional)"
              inputMode="decimal"
              value={f.recoverRupees}
              onChange={(e) => setF({ ...f, recoverRupees: e.target.value })}
              error={errors.recoverRupees}
              hint="A deduction on their settlement for the trip; once that is approved, a receivable from them."
            />
            <ErrorBanner error={save.error} />
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setOpen(false)} disabled={save.pending}>
                Back
              </button>
              <Button type="submit" className="btn btn-primary" pending={save.pending}>
                Record payment
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
