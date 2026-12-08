import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState,
  type ButtonHTMLAttributes, type FormEvent, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import { pendingNote } from './lib/approvals';
import { api, errorDetails, errorMessage, isStaleRefusal } from './lib/api';
import { label as labelFor, toneFor } from './lib/format';
import type { Page, Party, PartyRole } from './lib/types';

// ---------- toasts ----------

interface Toast {
  id: number;
  kind: 'success' | 'error';
  text: string;
}
interface ToastApi {
  success: (text: string) => void;
  error: (text: string) => void;
}
const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (kind: Toast['kind'], text: string) => {
      const id = nextId.current++;
      setToasts((t) => [...t.slice(-3), { id, kind, text }]);
      window.setTimeout(() => dismiss(id), kind === 'error' ? 8000 : 4000);
    },
    [dismiss],
  );
  const value = useMemo<ToastApi>(() => ({ success: (t) => push('success', t), error: (t) => push('error', t) }), [push]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <button key={t.id} type="button" className={`toast toast-${t.kind}`} onClick={() => dismiss(t.id)} title="Dismiss">
            {t.text}
          </button>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}

// ---------- errors, loading, empty ----------

/** The one way API errors are shown next to a form or a section. */
export function ErrorBanner({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const details = errorDetails(error);
  return (
    <div className="banner banner-error" role="alert">
      <div>
        <strong>{errorMessage(error)}</strong>
        {details.length > 0 && (
          <ul className="banner-list">
            {details.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
        )}
      </div>
      {onRetry && (
        <button type="button" className="btn btn-small" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'error' | 'success'; children: ReactNode }) {
  return (
    <div className={`banner banner-${tone}`}>
      <div>{children}</div>
    </div>
  );
}

export function Loading({ text = 'Loading…' }: { text?: string }) {
  return (
    <div className="state" role="status">
      <span className="spinner" aria-hidden="true" />
      {text}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="state state-empty">{children}</div>;
}

/** Under a list the API cut at its limit: says so, and how to reach the rest, instead of looking complete. */
export function ListCut({ cutAt, advice = 'Narrow the filter to find the rest.' }: { cutAt: number | null | undefined; advice?: string }) {
  if (!cutAt) return null;
  return (
    <p className="hint" role="status" data-testid="list-cut">
      Showing the first {cutAt.toLocaleString('en-IN')}; there are more. {advice}
    </p>
  );
}

function defaultIsEmpty(data: unknown): boolean {
  if (Array.isArray(data)) return data.length === 0;
  if (data && typeof data === 'object' && 'items' in data && Array.isArray((data as Page<unknown>).items)) return (data as Page<unknown>).items.length === 0;
  return false;
}

/** Loading, error (with retry) and empty states for any query, so every list and detail view has all three. */
export function QueryView<T>({ query, children, empty, loadingText }: { query: UseQueryResult<T>; children: (data: T) => ReactNode; empty?: ReactNode; loadingText?: string }) {
  if (query.isPending) return <Loading text={loadingText} />;
  if (query.isError) return <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />;
  if (empty !== undefined && defaultIsEmpty(query.data)) return <Empty>{empty}</Empty>;
  return <>{children(query.data)}</>;
}

// ---------- layout bits ----------

export function PageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function Card({ title, actions, children, className = '', testId }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; testId?: string }) {
  return (
    <section className={`card ${className}`} data-testid={testId}>
      {(title || actions) && (
        <div className="card-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="card-actions">{actions}</div>}
        </div>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}

export function Info({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="info">
      <dt>{label}</dt>
      <dd data-testid={testId}>{children}</dd>
    </div>
  );
}

export function Badge({ code, text, testId }: { code: string | null | undefined; text?: string; testId?: string }) {
  return (
    <span className={`badge badge-${toneFor(code)}`} data-status={code ?? ''} data-testid={testId}>
      {text ?? labelFor(code)}
    </span>
  );
}

export function Table({ children }: { children: ReactNode }) {
  return (
    <div className="table-wrap">
      <table className="table">{children}</table>
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav className="pagination" aria-label="Pagination">
      <span>
        {from}–{to} of {total}
      </span>
      <button type="button" className="btn btn-small" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </button>
      <span>
        Page {page} of {pages}
      </span>
      <button type="button" className="btn btn-small" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </button>
    </nav>
  );
}

// ---------- buttons and actions ----------

export function Button({ pending, children, className = 'btn', disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { pending?: boolean }) {
  return (
    <button type="button" className={className} disabled={disabled || pending} aria-busy={pending || undefined} {...rest}>
      {pending && <span className="spinner spinner-inline" aria-hidden="true" />}
      {children}
    </button>
  );
}

interface ActionOptions<D> {
  /** Toast shown on success. */
  success?: string | ((data: D) => string);
  onSuccess?: (data: D) => void;
  /** Show failures as a toast (for buttons with no form to put the message beside). */
  errorToast?: boolean;
  /** False for a read that only looks like an action (a download): nothing on screen changed. */
  invalidate?: boolean;
}

/**
 * Wraps a write to the API: refuses a second submit while one is running, refreshes every list and
 * detail on screen afterwards, and reports the outcome.
 */
export function useAction<V = void, D = unknown>(fn: (vars: V) => Promise<D>, opts: ActionOptions<D> = {}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const busy = useRef(false);
  const mutation = useMutation({
    mutationFn: fn,
    onSuccess: async (data) => {
      if (opts.invalidate !== false) await queryClient.invalidateQueries();
      // A change kept for a second person says so instead of the usual message (task L45).
      const pending = pendingNote(data);
      if (pending) toast.success(pending);
      else if (opts.success) toast.success(typeof opts.success === 'function' ? opts.success(data) : opts.success);
      opts.onSuccess?.(data);
    },
    onError: (err) => {
      if (opts.errorToast) toast.error(errorMessage(err));
      // The refusal says the page is behind: fetch again, so the buttons shown fit the record as it is now.
      if (isStaleRefusal(err) && opts.invalidate !== false) void queryClient.invalidateQueries();
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  const run = (vars: V) => {
    if (busy.current) return;
    busy.current = true;
    mutation.mutate(vars);
  };
  return { run, pending: mutation.isPending, error: mutation.error, reset: mutation.reset };
}

/** A button that performs one API write and reports failure as a toast. */
export function ActionButton({ action, success, onSuccess, children, className = 'btn btn-small', disabled, testId }: {
  action: () => Promise<unknown>;
  success?: string;
  onSuccess?: () => void;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  testId?: string;
}) {
  const a = useAction<void>(action, { success, onSuccess, errorToast: true });
  return (
    <Button className={className} pending={a.pending} disabled={disabled} onClick={() => a.run()} data-testid={testId}>
      {children}
    </Button>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={ref}>
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** A button that asks first, optionally for a written reason, and shows a failure inside the dialog. */
export function ConfirmButton({ label, title, message, confirmLabel, danger, reason, action, success, onSuccess, className, disabled }: {
  label: ReactNode;
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  reason?: { label: string; min?: number; max?: number };
  action: (reason: string) => Promise<unknown>;
  success?: string;
  onSuccess?: () => void;
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const a = useAction<string>(action, {
    success,
    onSuccess: () => {
      setOpen(false);
      onSuccess?.();
    },
  });
  const min = reason?.min ?? 1;
  const reasonError = reason && text.trim().length < min ? (min > 1 ? `Give a reason of at least ${min} characters` : 'Give a reason') : undefined;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (reasonError) return;
    a.run(text.trim());
  };
  return (
    <>
      <button
        type="button"
        className={className ?? (danger ? 'btn btn-small btn-danger' : 'btn btn-small')}
        disabled={disabled}
        onClick={() => {
          setText('');
          setTried(false);
          a.reset();
          setOpen(true);
        }}
      >
        {label}
      </button>
      {open && (
        <Modal title={title} onClose={close}>
          <form onSubmit={submit} noValidate>
            {message && <div className="modal-text">{message}</div>}
            {reason && (
              <TextAreaField label={reason.label} value={text} onChange={(e) => setText(e.target.value)} maxLength={reason.max ?? 300} error={tried ? reasonError : undefined} rows={3} autoFocus />
            )}
            <ErrorBanner error={a.error} />
            <div className="modal-actions">
              <button type="button" className="btn" onClick={close} disabled={a.pending}>
                Back
              </button>
              <Button type="submit" className={danger ? 'btn btn-danger' : 'btn btn-primary'} pending={a.pending}>
                {confirmLabel ?? 'Confirm'}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

// ---------- form fields ----------

interface FieldExtras {
  label: string;
  error?: string;
  hint?: ReactNode;
}

function FieldShell({ id, label, error, hint, required, children }: FieldExtras & { id: string; required?: boolean; children: ReactNode }) {
  return (
    <div className={`field${error ? ' field-invalid' : ''}`}>
      <label htmlFor={id} className={required ? 'required' : undefined}>
        {label}
      </label>
      {children}
      {hint && <div className="hint">{hint}</div>}
      {error && (
        <div className="field-error" id={`${id}-err`}>
          {error}
        </div>
      )}
    </div>
  );
}

export function TextField({ label, error, hint, ...rest }: FieldExtras & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} error={error} hint={hint} required={rest.required}>
      <input id={id} className="input" aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-err` : undefined} {...rest} required={undefined} aria-required={rest.required || undefined} />
    </FieldShell>
  );
}

export function TextAreaField({ label, error, hint, ...rest }: FieldExtras & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} error={error} hint={hint} required={rest.required}>
      <textarea id={id} className="input" aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-err` : undefined} {...rest} required={undefined} aria-required={rest.required || undefined} />
    </FieldShell>
  );
}

export interface Option {
  value: string;
  label: string;
}

export function SelectField({ label, error, hint, options, placeholder, ...rest }: FieldExtras & { options: readonly Option[]; placeholder?: string } & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} error={error} hint={hint} required={rest.required}>
      <select id={id} className="input" aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-err` : undefined} {...rest} required={undefined} aria-required={rest.required || undefined}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}

export function CheckField({ label, hint, ...rest }: { label: string; hint?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="check">
      <input id={id} type="checkbox" {...rest} />
      <label htmlFor={id}>{label}</label>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

export const options = (codes: readonly string[]): Option[] => codes.map((c) => ({ value: c, label: labelFor(c) }));

type Errors<T> = Partial<Record<keyof T, string>>;

/**
 * Small form state holder. Field errors appear after the first submit attempt, and the submit handler
 * only runs when the client-side rules (which mirror the API's DTOs) pass.
 */
export function useForm<T extends object>(initial: T, validate: (values: T) => Errors<T>) {
  const [values, setValues] = useState<T>(initial);
  const [tried, setTried] = useState(false);
  const all = validate(values);
  const set = useCallback(<K extends keyof T>(key: K, value: T[K]) => setValues((v) => ({ ...v, [key]: value })), []);
  const reset = useCallback((next: T) => {
    setValues(next);
    setTried(false);
  }, []);
  const submit = (fn: (values: T) => void) => (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.values(all).some(Boolean)) return;
    fn(values);
  };
  const errors: Errors<T> = tried ? all : {};
  return { values, set, setValues, errors, submit, reset, valid: !Object.values(all).some(Boolean) };
}

/** Removes undefined entries so `validate` functions can be written as one object literal. */
export function errs<T>(e: { [K in keyof T]?: string | undefined | null | false }): Errors<T> {
  const out: Errors<T> = {};
  for (const k of Object.keys(e) as (keyof T)[]) {
    const v: unknown = e[k];
    if (typeof v === 'string' && v) out[k] = v;
  }
  return out;
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Filters and page number kept in the URL, so a list can be bookmarked and survives the back button. */
export function useListParams(pageSize = 25) {
  const [sp, setSp] = useSearchParams();
  const get = (key: string) => sp.get(key) ?? '';
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(sp);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    setSp(next, { replace: true });
  };
  const page = Math.max(1, Number.parseInt(sp.get('page') ?? '1', 10) || 1);
  return { get, set, page, pageSize, setPage: (p: number) => set('page', p > 1 ? String(p) : '') };
}

export function SearchInput({ value, onChange, placeholder, label }: { value: string; onChange: (v: string) => void; placeholder?: string; label: string }) {
  const [text, setText] = useState(value);
  const debounced = useDebounced(text, 300);
  const last = useRef(value);
  // Follow changes made elsewhere (a link that sets the filter, the back button).
  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      setText(value);
    }
  }, [value]);
  useEffect(() => {
    if (debounced !== last.current) {
      last.current = debounced;
      onChange(debounced);
    }
  }, [debounced, onChange]);
  return <input className="input input-search" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={label} maxLength={60} />;
}

// ---------- party picker ----------

export interface PickedParty {
  id: string;
  name: string;
  phone: string | null;
  city?: string | null;
}

const ROLE_NOUN: Record<PartyRole, string> = { CUSTOMER: 'Customers', AGENCY: 'Agencies', OWNER: 'Owners', DRIVER: 'Drivers' };

/** Search-and-select for a customer, owner, agency or driver. */
export function PartyPicker({ label, roles, value, onChange, error, activeOnly, required, hint }: {
  label: string;
  roles: PartyRole[];
  value: PickedParty | null;
  onChange: (party: PickedParty | null) => void;
  error?: string;
  activeOnly?: boolean;
  required?: boolean;
  hint?: ReactNode;
}) {
  const id = useId();
  const [role, setRole] = useState<PartyRole>(roles[0] ?? 'CUSTOMER');
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 250);
  const search = useQuery({
    queryKey: ['party-picker', role, q, !!activeOnly],
    queryFn: () => api.get<Page<Party>>('/parties', { role, q, status: activeOnly ? 'ACTIVE' : undefined, pageSize: 8 }),
    enabled: value === null,
    staleTime: 10_000,
  });

  if (value) {
    return (
      <div className="field">
        <span className="field-label">{label}</span>
        <div className="picked">
          <span className="picked-name">
            {value.name}
            {value.phone ? ` · ${value.phone}` : ''}
          </span>
          <button type="button" className="btn btn-small" onClick={() => onChange(null)}>
            Change
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className={`field${error ? ' field-invalid' : ''}`}>
      <label htmlFor={id} className={required ? 'required' : undefined}>
        {label}
      </label>
      <div className="picker-row">
        {roles.length > 1 && (
          <select className="input picker-role" value={role} onChange={(e) => setRole(e.target.value as PartyRole)} aria-label={`${label}: type`}>
            {roles.map((r) => (
              <option key={r} value={r}>
                {ROLE_NOUN[r]}
              </option>
            ))}
          </select>
        )}
        <input id={id} className="input" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search by name or phone" maxLength={80} autoComplete="off" />
      </div>
      {hint && <div className="hint">{hint}</div>}
      <div className="picker-results">
        {search.isPending && <div className="picker-note">Searching…</div>}
        {search.isError && <div className="picker-note picker-error">{errorMessage(search.error)}</div>}
        {search.data && search.data.items.length === 0 && (
          <div className="picker-note">
            No {activeOnly ? 'active ' : ''}
            {ROLE_NOUN[role].toLowerCase()} match.
          </div>
        )}
        {search.data?.items.map((p) => (
          <button key={p.id} type="button" className="picker-item" onClick={() => onChange({ id: p.id, name: p.name, phone: p.phone, city: p.city })}>
            <span>{p.name}</span>
            <span className="muted">{[p.phone, p.city, p.status !== 'ACTIVE' ? labelFor(p.status) : ''].filter(Boolean).join(' · ')}</span>
          </button>
        ))}
      </div>
      {error && <div className="field-error">{error}</div>}
    </div>
  );
}

/** Read-only value with a Copy button (e.g. the public tracking link). */
export function CopyField({ label, value, testId }: { label: string; value: string; testId?: string }) {
  const id = useId();
  const toast = useToast();
  const ref = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success('Copied');
    } catch {
      ref.current?.select();
      toast.error('Could not copy automatically. The link is selected; press Ctrl+C.');
    }
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="copy-row">
        <input id={id} ref={ref} className="input" readOnly value={value} data-testid={testId} onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="btn" onClick={() => void copy()}>
          Copy
        </button>
      </div>
    </div>
  );
}
