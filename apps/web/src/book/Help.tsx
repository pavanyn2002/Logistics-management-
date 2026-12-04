import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { fmtDateTimeIn, toneFor } from '../lib/format';
import { formatPaise } from '../lib/money';
import type { Page } from '../lib/types';
import { fileError } from '../files';
import { useToast } from '../ui';
import { contactLine, errorKey } from './booking';
import { type TicketForm, CATEGORIES, isClaim, ticketBody } from './tickets';
import { useBookT, type BookKey } from './strings';
import type { BookingOrder, Ticket } from './types';

const catKey = (c: string): BookKey => `cat_${c}` as BookKey;
const tkKey = (s: string): BookKey => `tk_${s}` as BookKey;
const clKey = (s: string): BookKey => `cl_${s}` as BookKey;

/** Uploads each chosen file once: a retry after a refused ticket reuses the files already sent (the daily upload limit). */
async function uploadAll(files: File[], sent: Map<File, string>): Promise<string[]> {
  const ids: string[] = [];
  for (const file of files) {
    const known = sent.get(file);
    const id = known ?? (await api.uploadBookingFile(file, file.name)).id;
    sent.set(file, id);
    ids.push(id);
  }
  return ids;
}

/** Opens a file attached to one of the customer's own tickets, through that ticket. */
function TicketFile({ ticketId, fileId, n }: { ticketId: string; fileId: string; n: number }) {
  const { t } = useBookT();
  const [problem, setProblem] = useState<string | null>(null);
  const open = async () => {
    setProblem(null);
    try {
      const blob = await api.blob(`/booking/tickets/${ticketId}/files/${fileId}`);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setProblem(errorMessage(e));
    }
  };
  return (
    <>
      <button type="button" className="linklike" onClick={() => void open()}>
        {t('attachment', { n })}
      </button>
      {problem && <span className="text-error small"> {problem}</span>}
    </>
  );
}

function NewTicket({ onDone }: { onDone: (t: Ticket) => void }) {
  const { t } = useBookT();
  const [params] = useSearchParams();
  const orders = useQuery({ queryKey: ['booking-orders', 'list', 'help'], queryFn: () => api.get<Page<BookingOrder>>('/booking/orders', { pageSize: 50 }) });
  const [f, setF] = useState<TicketForm>({ category: params.get('orderId') ? 'FARE_DISPUTE' : 'OTHER', orderId: params.get('orderId') ?? '', subject: '', description: '', claimedRupees: '' });
  const [files, setFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<Partial<Record<keyof TicketForm | 'files', string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const uploaded = useRef(new Map<File, string>());
  const set = <K extends keyof TicketForm>(k: K, v: TicketForm[K]) => setF((prev) => ({ ...prev, [k]: v }));

  async function submit() {
    const r = ticketBody(f);
    const fileProblem = files.map(fileError).find(Boolean);
    setErrors({ ...Object.fromEntries(Object.entries(r.errors ?? {}).map(([k, v]) => [k, t(v)])), ...(fileProblem ? { files: fileProblem } : {}) });
    if (!r.body || fileProblem) return;
    setBusy(true);
    setProblem(null);
    try {
      const fileIds = files.length ? await uploadAll(files, uploaded.current) : undefined;
      onDone(await api.post<Ticket>('/booking/tickets', { ...r.body, ...(fileIds ? { fileIds } : {}) }));
    } catch (e) {
      const key = errorKey(e);
      setProblem(key ? t(key) : errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      className="dcard stack-tight"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void submit();
      }}
    >
      <h2>{t('newTicket')}</h2>
      <label className="field">
        <span className="field-label">{t('category')}</span>
        <select className="input" value={f.category} onChange={(e) => set('category', e.target.value as TicketForm['category'])} data-testid="ticket-category">
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {t(catKey(c))}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t('whichBooking')}</span>
        <select className="input" value={f.orderId} onChange={(e) => set('orderId', e.target.value)} data-testid="ticket-order">
          <option value="">—</option>
          {orders.data?.items.map((o) => (
            <option key={o.id} value={o.id}>
              {o.orderNo} · {o.pickupName} → {o.dropName}
            </option>
          ))}
        </select>
        {errors.orderId && <span className="field-error">{errors.orderId}</span>}
      </label>
      <label className="field">
        <span className="field-label">{t('subject')}</span>
        <input className="input" value={f.subject} maxLength={120} onChange={(e) => set('subject', e.target.value)} />
      </label>
      <label className="field">
        <span className="field-label">{t('describe')}</span>
        <textarea className="input" rows={4} value={f.description} maxLength={3000} onChange={(e) => set('description', e.target.value)} data-testid="ticket-description" />
        {errors.description && <span className="field-error">{errors.description}</span>}
      </label>
      {isClaim(f.category) && (
        <label className="field">
          <span className="field-label">{t('claimRupees')}</span>
          <input className="input" inputMode="numeric" value={f.claimedRupees} onChange={(e) => set('claimedRupees', e.target.value)} data-testid="ticket-claim" />
          {errors.claimedRupees && <span className="field-error">{errors.claimedRupees}</span>}
        </label>
      )}
      <label className="field">
        <span className="field-label">{t('attach')}</span>
        <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 10))} />
        {errors.files && <span className="field-error">{errors.files}</span>}
      </label>
      {problem && <p className="text-error">{problem}</p>}
      <button type="submit" className="btn btn-primary btn-big btn-block" disabled={busy} data-testid="ticket-submit">
        {t('submit')}
      </button>
    </form>
  );
}

/** Help desk (PRD CTL-6, SAF-6): the customer's requests and claims, and a new one. */
export function HelpDesk() {
  const { t, lang } = useBookT();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['booking-tickets'], queryFn: () => api.get<Page<Ticket>>('/booking/tickets') });
  const items = list.data?.items ?? [];
  return (
    <div className="stack">
      <h1>{t('helpTitle')}</h1>
      <p className="muted">{t('helpSub')}</p>
      <NewTicket
        onDone={(ticket) => {
          toast.success(`${t('ticketSent')}: ${ticket.ticketNo}`);
          void queryClient.invalidateQueries({ queryKey: ['booking-tickets'] });
          navigate(`/book/help/${ticket.id}`);
        }}
      />
      {list.isError && <p className="text-error">{errorMessage(list.error)}</p>}
      {list.data && items.length === 0 && <p className="muted">{t('noTickets')}</p>}
      {items.map((tk) => (
        <Link key={tk.id} to={`/book/help/${tk.id}`} className="dcard dcard-link" data-testid="ticket-row">
          <div className="dcard-top">
            <span className="mono">{tk.ticketNo}</span>
            <span className={`badge badge-${toneFor(tk.status)}`}>{t(tkKey(tk.status))}</span>
          </div>
          <div>{t(catKey(tk.category))}</div>
          <div className="muted small">{t('resolveBy', { time: fmtDateTimeIn(tk.resolveDueAt, lang) })}</div>
        </Link>
      ))}
    </div>
  );
}

export function TicketDetail() {
  const { t, lang } = useBookT();
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['booking-tickets', id], queryFn: () => api.get<Ticket>(`/booking/tickets/${encodeURIComponent(id)}`) });
  const [body, setBody] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async (path: string, payload?: unknown) => {
    setBusy(true);
    setProblem(null);
    try {
      await api.post(`/booking/tickets/${id}/${path}`, payload);
      setBody('');
      await queryClient.invalidateQueries({ queryKey: ['booking-tickets'] });
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const certificate = async () => {
    const data = await api.get<unknown>(`/booking/tickets/${id}/certificate`);
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `certificate-${query.data?.ticketNo.replace(/[^\w-]/g, '_') ?? id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (query.isPending) return <p>{t('loading')}</p>;
  if (query.isError) return <p className="text-error">{errorMessage(query.error)}</p>;
  const tk = query.data;
  const open = tk.status === 'OPEN' || tk.status === 'ACKNOWLEDGED';
  const g = tk.grievanceOfficer;
  return (
    <div className="stack" data-testid="ticket-detail">
      <Link to="/book/help" className="linklike">
        ← {t('helpTitle')}
      </Link>
      <div className="dcard-top">
        <h1 className="mono">{tk.ticketNo}</h1>
        <span className={`badge badge-big badge-${toneFor(tk.status)}`}>{t(tkKey(tk.status))}</span>
      </div>
      <p>
        {t(catKey(tk.category))}
        {tk.order && <> · {tk.order.orderNo}</>}
        {tk.overdue && <span className="badge badge-red"> {t('overdue')}</span>}
      </p>
      <p className="muted small">
        {!tk.acknowledgedAt && t('ackBy', { time: fmtDateTimeIn(tk.ackDueAt, lang) })} {!tk.resolvedAt && t('resolveBy', { time: fmtDateTimeIn(tk.resolveDueAt, lang) })}
      </p>
      {tk.claim && (
        <section className="dcard">
          <h2>
            {t('claimStatus')}: {t(clKey(tk.claim.status))}
          </h2>
          <p>
            {t('claimed')}: {formatPaise(tk.claim.claimedPaise)}
            {tk.claim.approvedPaise != null && (
              <>
                {' '}
                · {t('approved')}: {formatPaise(tk.claim.approvedPaise)}
              </>
            )}
          </p>
          {tk.claim.decisionNote && <p>{tk.claim.decisionNote}</p>}
          <button type="button" className="linklike" onClick={() => void certificate().catch((e: unknown) => setProblem(errorMessage(e)))}>
            {t('certificate')}
          </button>
        </section>
      )}
      {tk.resolution && (
        <section className="dcard">
          <h2>{t('resolution')}</h2>
          <p className="pre-wrap">{tk.resolution}</p>
        </section>
      )}
      <ul className="book-thread">
        {tk.messages.map((m, i) => (
          <li key={`${m.at}-${i}`} className={m.side === 'CUSTOMER' ? 'book-msg book-msg-mine' : 'book-msg'}>
            <strong>{m.side === 'CUSTOMER' ? t('side_CUSTOMER') : t('side_STAFF')}</strong> <span className="pre-wrap">{m.body}</span>{' '}
            <span className="muted small">{fmtDateTimeIn(m.at, lang)}</span>
            {m.fileIds.length > 0 && (
              <div className="book-row">
                {m.fileIds.map((f, n) => (
                  <TicketFile key={f} ticketId={tk.id} fileId={f} n={n + 1} />
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
      {(open || tk.status === 'RESOLVED') && (
        <label className="field">
          <span className="field-label">{open ? t('reply') : t('reopen')}</span>
          <textarea className="input" rows={3} maxLength={3000} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
      )}
      {problem && <p className="text-error">{problem}</p>}
      <div className="book-row">
        {open && (
          <button type="button" className="btn btn-primary" disabled={busy || !body.trim()} onClick={() => void act('messages', { body: body.trim() })}>
            {t('submit')}
          </button>
        )}
        {tk.status === 'RESOLVED' && (
          <>
            <button type="button" className="btn" disabled={busy || !body.trim()} onClick={() => void act('reopen', { body: body.trim() })}>
              {t('reopen')}
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act('close')}>
              {t('closeTicket')}
            </button>
          </>
        )}
      </div>
      {g && <p className="muted small">{t('grievanceOfficer', { contact: contactLine(g) })}</p>}
    </div>
  );
}
