import { CodNettingCard } from './Cod';
import { EmploymentCard, OwnStoreCard } from './Fleet';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useUser } from '../auth';
import { downloadJson } from '../files';
import { api } from '../lib/api';
import { CONSENT_PURPOSES, LANGUAGE_LABELS, RE, STATE_OPTIONS, type ConsentText, fmtDate, fmtDateTime, label, phoneError, stateName, textError } from '../lib/format';
import { can } from '../lib/perm';
import type { Consent, Page, Party, PartyDetail as PartyDetailData, PartyKind, PartyRole } from '../lib/types';
import {
  ActionButton, Badge, Button, Card, CheckField, ConfirmButton, Empty, ErrorBanner, Info, Notice, PageHeader, Pagination, PartyPicker, QueryView, SearchInput, SelectField, Table, TextField,
  errs, options, useAction, useForm, useListParams, useToast, type PickedParty,
} from '../ui';
import { DocumentsPanel } from './Documents';
import { DriverDeactivations, WorkerIds } from './DriverRights';
import { BookingAccountCard } from './OrderExtras';
import type { ChangeRequest } from '../lib/approvals';

/** A bank change waiting for a second person (task L45), shown under the details still in use. */
function PendingBank({ partyId }: { partyId: string }) {
  const q = useQuery({ queryKey: ['approvals', 'bank', partyId], queryFn: () => api.get<ChangeRequest[]>(`/approvals?kind=PARTY_BANK&status=PENDING&targetId=${partyId}`) });
  const c = q.data?.[0];
  if (!c) return null;
  return (
    <div className="muted small" data-testid="pending-bank">
      Waiting for approval: {c.summary.replace(/^Bank details of [^:]*: /, '')} (asked by {c.requestedBy.name}). <Link to="/admin/approvals">Approvals</Link>
    </div>
  );
}

const ROLE_TABS: { role: PartyRole | ''; text: string }[] = [
  { role: '', text: 'All' },
  { role: 'CUSTOMER', text: 'Customers' },
  { role: 'AGENCY', text: 'Agencies' },
  { role: 'OWNER', text: 'Owners' },
  { role: 'DRIVER', text: 'Drivers' },
];
const ROLE_LABEL: Record<PartyRole, string> = { CUSTOMER: 'Customer', AGENCY: 'Agency', OWNER: 'Owner', DRIVER: 'Driver' };

export function PartiesList() {
  const user = useUser();
  const p = useListParams();
  const role = p.get('role');
  const status = p.get('status');
  const q = p.get('q');
  const query = useQuery({
    queryKey: ['parties', role, status, q, p.page],
    queryFn: () => api.get<Page<Party>>('/parties', { role, status, q, page: p.page, pageSize: p.pageSize }),
    placeholderData: (prev) => prev,
  });
  return (
    <>
      <PageHeader
        title="Parties"
        sub="Customers, agencies, vehicle owners and drivers."
        actions={
          can(user.role, 'party.create') && (
            <Link to={`/parties/new${role ? `?role=${role}` : ''}`} className="btn btn-primary">
              New party
            </Link>
          )
        }
      />
      <div className="tabs" role="tablist" aria-label="Party type">
        {ROLE_TABS.map((t) => (
          <button key={t.role} type="button" role="tab" aria-selected={role === t.role} className={role === t.role ? 'tab tab-active' : 'tab'} onClick={() => p.set('role', t.role)}>
            {t.text}
          </button>
        ))}
      </div>
      <div className="filters">
        <SearchInput label="Search parties" placeholder="Name, phone or GSTIN" value={q} onChange={(v) => p.set('q', v)} />
        <select className="input" aria-label="Status" value={status} onChange={(e) => p.set('status', e.target.value)}>
          <option value="">All statuses</option>
          {['PENDING', 'ACTIVE', 'SUSPENDED'].map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </select>
      </div>
      <QueryView query={query} empty={role || status || q ? 'No parties match these filters.' : 'No parties yet. Add a customer or a vehicle owner to begin.'}>
        {(data) => (
          <>
            <Table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Roles</th>
                  <th>Phone</th>
                  <th>City</th>
                  <th>GSTIN / PAN</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((party) => (
                  <tr key={party.id}>
                    <td>
                      <Link to={`/parties/${party.id}`}>{party.name}</Link>
                    </td>
                    <td>{party.roles.map((r) => ROLE_LABEL[r]).join(', ')}</td>
                    <td>{party.phone ?? '—'}</td>
                    <td>{party.city ?? '—'}</td>
                    <td className="mono">{party.gstin ?? party.pan ?? '—'}</td>
                    <td>
                      <Badge code={party.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pagination page={p.page} pageSize={p.pageSize} total={data.total} onPage={p.setPage} />
          </>
        )}
      </QueryView>
    </>
  );
}

interface PartyForm {
  kind: PartyKind;
  roles: PartyRole[];
  name: string;
  phone: string;
  email: string;
  addressLine: string;
  city: string;
  stateCode: string;
  pan: string;
  gstin: string;
  gstMode: string;
  tdsCategory: string;
  tdsExempt: boolean;
  tdsDeclarationValidUntil: string;
  udyamNumber: string;
  bankAccount: string;
  bankIfsc: string;
  upiId: string;
  aadhaarLast4: string;
  preferredLanguage: string;
  parent: PickedParty | null;
}

function blankParty(role: PartyRole | null): PartyForm {
  const person = role === 'DRIVER' || role === 'OWNER';
  return {
    kind: person ? 'PERSON' : 'ORG', roles: role ? [role] : [], name: '', phone: '', email: '', addressLine: '', city: '', stateCode: '', pan: '', gstin: '',
    gstMode: 'RCM', tdsCategory: person ? 'INDIVIDUAL_HUF' : 'OTHER', tdsExempt: false, tdsDeclarationValidUntil: '', udyamNumber: '', bankAccount: '', bankIfsc: '',
    upiId: '', aadhaarLast4: '', preferredLanguage: '', parent: null,
  };
}

function fromParty(p: Party): PartyForm {
  return {
    kind: p.kind, roles: p.roles, name: p.name, phone: p.phone ?? '', email: p.email ?? '', addressLine: p.addressLine ?? '', city: p.city ?? '', stateCode: p.stateCode ?? '',
    pan: p.pan ?? '', gstin: p.gstin ?? '', gstMode: p.gstMode, tdsCategory: p.tdsCategory, tdsExempt: p.tdsExempt, tdsDeclarationValidUntil: p.tdsDeclarationValidUntil?.slice(0, 10) ?? '',
    udyamNumber: p.udyamNumber ?? '', bankAccount: '', bankIfsc: p.bankIfsc ?? '', upiId: p.upiId ?? '', aadhaarLast4: p.aadhaarLast4 ?? '', preferredLanguage: p.preferredLanguage ?? '', parent: null,
  };
}

const needsLogin = (roles: PartyRole[]) => roles.some((r) => r === 'DRIVER' || r === 'AGENCY' || r === 'OWNER');

function validateParty(v: PartyForm, mode: 'create' | 'edit') {
  return errs<PartyForm>({
    roles: v.roles.length === 0 && 'Tick at least one role',
    name: textError(v.name, 2, 160),
    phone: phoneError(v.phone, needsLogin(v.roles)) && (needsLogin(v.roles) && !v.phone.trim() ? 'A mobile number is required for drivers, owners and agencies (it is their login)' : phoneError(v.phone, false)),
    email: v.email.trim() && !RE.email.test(v.email.trim()) && 'Enter a valid email address',
    addressLine: textError(v.addressLine, 0, 300, false),
    city: textError(v.city, 0, 80, false),
    pan: v.pan && !RE.pan.test(v.pan) && 'PAN looks like ABCDE1234F',
    gstin: v.gstin && !RE.gstin.test(v.gstin) ? 'GSTIN has 15 characters, e.g. 27AAACC1206D1ZM' : v.gstin && v.stateCode && v.gstin.slice(0, 2) !== v.stateCode ? 'The first two digits of the GSTIN must match the state' : undefined,
    bankAccount: v.bankAccount && !RE.bankAccount.test(v.bankAccount) && 'Account number is 6 to 18 digits',
    bankIfsc: v.bankIfsc ? !RE.ifsc.test(v.bankIfsc) && 'IFSC looks like HDFC0001234' : v.bankAccount && mode === 'create' ? 'Enter the IFSC for this account' : undefined,
    upiId: textError(v.upiId, 0, 80, false),
    udyamNumber: textError(v.udyamNumber, 0, 40, false),
    aadhaarLast4: v.aadhaarLast4 && !RE.last4.test(v.aadhaarLast4) && 'Enter only the last 4 digits',
  });
}

function toBody(v: PartyForm, mode: 'create' | 'edit'): Record<string, unknown> {
  const supplier = v.roles.some((r) => r !== 'CUSTOMER');
  const body: Record<string, unknown> = {};
  const put = (k: string, val: string) => {
    if (val.trim()) body[k] = val.trim();
  };
  if (mode === 'create') {
    body.kind = v.kind;
    body.roles = v.roles;
  }
  put('name', v.name);
  put('phone', v.phone);
  put('email', v.email);
  put('addressLine', v.addressLine);
  put('city', v.city);
  put('stateCode', v.stateCode);
  put('pan', v.pan);
  put('gstin', v.gstin);
  put('udyamNumber', v.udyamNumber);
  put('bankAccount', v.bankAccount);
  put('bankIfsc', v.bankIfsc);
  put('upiId', v.upiId);
  // Empty: the install's default language (and on an edit, clears a language chosen before).
  if (v.preferredLanguage) body.preferredLanguage = v.preferredLanguage;
  else if (mode === 'edit') body.preferredLanguage = null;
  if (v.kind === 'PERSON') put('aadhaarLast4', v.aadhaarLast4);
  if (v.roles.includes('CUSTOMER')) body.gstMode = v.gstMode;
  if (supplier) {
    body.tdsCategory = v.tdsCategory;
    body.tdsExempt = v.tdsExempt;
    if (v.tdsDeclarationValidUntil) body.tdsDeclarationValidUntil = v.tdsDeclarationValidUntil;
  }
  if (mode === 'create' && v.parent && v.roles.includes('DRIVER')) body.parentId = v.parent.id;
  return body;
}

/** One form for create and edit; sections appear according to the kind and roles chosen. */
function PartyFormFields({ initial, mode, submitLabel, onSubmit, pending, error, onCancel }: {
  initial: PartyForm;
  mode: 'create' | 'edit';
  submitLabel: string;
  onSubmit: (body: Record<string, unknown>) => void;
  pending: boolean;
  error: unknown;
  onCancel: () => void;
}) {
  const form = useForm<PartyForm>(initial, (v) => validateParty(v, mode));
  const v = form.values;
  const isCustomer = v.roles.includes('CUSTOMER');
  const isSupplier = v.roles.some((r) => r === 'AGENCY' || r === 'OWNER' || r === 'DRIVER');
  const isDriver = v.roles.includes('DRIVER');
  const toggleRole = (r: PartyRole, on: boolean) => form.set('roles', on ? [...v.roles, r] : v.roles.filter((x) => x !== r));
  const upper = (k: 'pan' | 'gstin' | 'bankIfsc') => (e: { target: { value: string } }) => form.set(k, e.target.value.toUpperCase().replace(/\s/g, ''));
  return (
    <form noValidate className="stack" onSubmit={form.submit((vals) => onSubmit(toBody(vals, mode)))}>
      <Card title="Who">
        {mode === 'create' && (
          <div className="form-grid">
            <SelectField
              label="Kind"
              options={[
                { value: 'ORG', label: 'Organisation (company, firm, agency)' },
                { value: 'PERSON', label: 'Person (individual owner or driver)' },
              ]}
              value={v.kind}
              onChange={(e) => {
                const kind = e.target.value as PartyKind;
                // The usual TDS category follows from the kind; it can still be changed below.
                form.setValues((prev) => ({ ...prev, kind, tdsCategory: kind === 'PERSON' ? 'INDIVIDUAL_HUF' : 'OTHER' }));
              }}
            />
            <fieldset className="fieldset">
              <legend className="required">Roles</legend>
              <div className="checks checks-row">
                {(Object.keys(ROLE_LABEL) as PartyRole[]).map((r) => (
                  <CheckField key={r} label={ROLE_LABEL[r]} checked={v.roles.includes(r)} onChange={(e) => toggleRole(r, e.target.checked)} />
                ))}
              </div>
              <div className="hint">An owner who drives their own truck is both Owner and Driver.</div>
              {form.errors.roles && <div className="field-error">{form.errors.roles}</div>}
            </fieldset>
          </div>
        )}
        <div className="form-grid">
          <TextField label="Name" required value={v.name} onChange={(e) => form.set('name', e.target.value)} error={form.errors.name} maxLength={160} />
          <TextField label="Mobile number" required={needsLogin(v.roles)} type="tel" inputMode="numeric" value={v.phone} onChange={(e) => form.set('phone', e.target.value)} error={form.errors.phone} maxLength={15} hint={needsLogin(v.roles) ? 'Used to log in to the driver / supplier app with a one-time code.' : undefined} />
          <TextField label="Email" type="email" value={v.email} onChange={(e) => form.set('email', e.target.value)} error={form.errors.email} maxLength={200} />
          <SelectField
            label="Preferred language"
            options={[
              { value: '', label: 'Install default' },
              { value: 'en', label: 'English' },
              { value: 'hi', label: 'हिन्दी (Hindi)' },
              { value: 'kn', label: 'ಕನ್ನಡ (Kannada)' },
            ]}
            hint="Messages go in this language; a driver can change it in the app."
            value={v.preferredLanguage}
            onChange={(e) => form.set('preferredLanguage', e.target.value)}
          />
          <div className="span-2">
            <TextField label="Address" value={v.addressLine} onChange={(e) => form.set('addressLine', e.target.value)} error={form.errors.addressLine} maxLength={300} />
          </div>
          <TextField label="City" value={v.city} onChange={(e) => form.set('city', e.target.value)} error={form.errors.city} maxLength={80} />
          <SelectField label="State" options={STATE_OPTIONS} placeholder="Choose…" value={v.stateCode} onChange={(e) => form.set('stateCode', e.target.value)} hint={isCustomer ? 'Decides CGST+SGST or IGST on forward-charge invoices.' : undefined} />
          {isDriver && mode === 'create' && (
            <div className="span-2">
              <PartyPicker label="Works for (agency or owner)" roles={['AGENCY', 'OWNER']} value={v.parent} onChange={(p) => form.set('parent', p)} hint="Leave empty for an owner-driver or an independent driver." />
            </div>
          )}
        </div>
      </Card>
      <Card title="Tax and identity">
        <div className="form-grid">
          <TextField label="PAN" value={v.pan} onChange={upper('pan')} error={form.errors.pan} maxLength={10} hint={isSupplier ? 'Without a PAN, TDS is deducted at the higher no-PAN rate.' : undefined} />
          <TextField label="GSTIN" value={v.gstin} onChange={upper('gstin')} error={form.errors.gstin} maxLength={15} />
          {isCustomer && <SelectField label="GST mode" options={options(['RCM', 'FORWARD'])} value={v.gstMode} onChange={(e) => form.set('gstMode', e.target.value)} hint="Reverse charge: the customer pays GST. Forward charge: we bill GST." />}
          {isSupplier && (
            <>
              <SelectField label="TDS category" options={options(['INDIVIDUAL_HUF', 'OTHER'])} value={v.tdsCategory} onChange={(e) => form.set('tdsCategory', e.target.value)} />
              <div>
                <CheckField label="TDS exempt (declaration of ten or fewer goods vehicles)" checked={v.tdsExempt} onChange={(e) => form.set('tdsExempt', e.target.checked)} />
                {v.tdsExempt && <TextField label="Declaration valid until" type="date" value={v.tdsDeclarationValidUntil} onChange={(e) => form.set('tdsDeclarationValidUntil', e.target.value)} />}
              </div>
              <TextField label="Udyam (MSME) number" value={v.udyamNumber} onChange={(e) => form.set('udyamNumber', e.target.value)} error={form.errors.udyamNumber} maxLength={40} />
            </>
          )}
          {v.kind === 'PERSON' && <TextField label="Aadhaar (last 4 digits)" inputMode="numeric" value={v.aadhaarLast4} onChange={(e) => form.set('aadhaarLast4', e.target.value.replace(/\D/g, '').slice(0, 4))} error={form.errors.aadhaarLast4} hint="Only the last 4 digits are ever stored." />}
        </div>
      </Card>
      {isSupplier && (
        <Card title="Bank details for payments">
          <div className="form-grid form-grid-3">
            <TextField label="Bank account number" inputMode="numeric" autoComplete="off" value={v.bankAccount} onChange={(e) => form.set('bankAccount', e.target.value.replace(/\D/g, '').slice(0, 18))} error={form.errors.bankAccount} hint={mode === 'edit' ? 'Leave blank to keep the account on file.' : 'Stored encrypted; only the last 4 digits are shown afterwards.'} />
            <TextField label="IFSC" value={v.bankIfsc} onChange={upper('bankIfsc')} error={form.errors.bankIfsc} maxLength={11} />
            <TextField label="UPI ID" value={v.upiId} onChange={(e) => form.set('upiId', e.target.value)} error={form.errors.upiId} maxLength={80} />
          </div>
        </Card>
      )}
      <ErrorBanner error={error} />
      <div className="form-actions">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <Button type="submit" className="btn btn-primary" pending={pending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function PartyNew() {
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const raw = sp.get('role');
  const role = raw === 'CUSTOMER' || raw === 'AGENCY' || raw === 'OWNER' || raw === 'DRIVER' ? raw : null;
  const create = useAction((body: Record<string, unknown>) => api.post<Party>('/parties', body), { success: (p) => `${p.name} created`, onSuccess: (p) => navigate(`/parties/${p.id}`) });
  return (
    <>
      <PageHeader title="New party" sub={<Link to="/parties">← Parties</Link>} />
      <PartyFormFields initial={blankParty(role)} mode="create" submitLabel="Create party" onSubmit={create.run} pending={create.pending} error={create.error} onCancel={() => navigate('/parties')} />
    </>
  );
}

function Consents({ party }: { party: PartyDetailData }) {
  const user = useUser();
  const form = useForm({ purpose: 'TRIP_TRACKING', language: party.preferredLanguage || 'en' }, () => ({}));
  // The words the person is shown and agrees to, in the language chosen; the consent records their version.
  const text = useQuery({
    queryKey: ['consent-text', form.values.purpose, form.values.language],
    queryFn: () => api.get<ConsentText>(`/public/consent-texts/${form.values.purpose}`, { lang: form.values.language }),
  });
  const add = useAction(
    (v: typeof form.values) => api.post<Consent>(`/parties/${party.id}/consents`, { purpose: v.purpose, textVersion: text.data?.version ?? '', language: v.language }),
    { success: 'Consent recorded' },
  );
  return (
    <Card title="Consents" testId="consents">
      {party.consents.length === 0 ? (
        <Empty>No consent recorded.</Empty>
      ) : (
        <Table>
          <thead>
            <tr>
              <th>Purpose</th>
              <th>Text version</th>
              <th>Language</th>
              <th>Given</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {party.consents.map((c) => (
              <tr key={c.id}>
                <td>{label(c.purpose)}</td>
                <td>{c.textVersion}</td>
                <td>{LANGUAGE_LABELS[c.language] ?? c.language}</td>
                <td>{fmtDateTime(c.givenAt)}</td>
                <td>{c.withdrawnAt ? <Badge code="WITHDRAWN" text={`Withdrawn ${fmtDate(c.withdrawnAt)}`} /> : <Badge code="ACTIVE" text="In force" />}</td>
                <td>
                  {!c.withdrawnAt && can(user.role, 'party.consent.withdraw') && (
                    <ConfirmButton label="Withdraw" title="Record withdrawal of this consent?" message={`${party.name} no longer agrees to “${label(c.purpose).toLowerCase()}”.`} confirmLabel="Withdraw consent" danger action={() => api.post(`/parties/${party.id}/consents/${c.id}/withdraw`)} success="Consent withdrawn" />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {can(user.role, 'party.consent.add') && (
        <form className="subform" noValidate onSubmit={form.submit(add.run)}>
          <h3>Record consent</h3>
          <div className="form-grid form-grid-3">
            <SelectField label="Purpose" options={options(CONSENT_PURPOSES)} value={form.values.purpose} onChange={(e) => form.set('purpose', e.target.value)} />
            <SelectField
              label="Language shown"
              options={[
                { value: 'en', label: 'English' },
                { value: 'hi', label: 'हिन्दी (Hindi)' },
                { value: 'kn', label: 'ಕನ್ನಡ (Kannada)' },
              ]}
              value={form.values.language}
              onChange={(e) => form.set('language', e.target.value)}
            />
          </div>
          <QueryView query={text}>
            {(t) => (
              <blockquote className="consent-text" lang={t.language} data-testid="consent-text">
                <strong>{t.title}</strong> <span className="muted small">({t.version})</span>
                <p>{t.text}</p>
              </blockquote>
            )}
          </QueryView>
          <ErrorBanner error={add.error} />
          <Button type="submit" className="btn" pending={add.pending} disabled={!text.data}>
            Record consent
          </Button>
        </form>
      )}
    </Card>
  );
}

function Privacy({ party }: { party: PartyDetailData }) {
  const toast = useToast();
  return (
    <Card title="Privacy requests" testId="privacy">
      <p className="muted">For data-access and erasure requests under the data protection law.</p>
      <div className="row-actions">
        <ActionButton
          className="btn"
          action={async () => {
            const data = await api.get<unknown>(`/parties/${party.id}/export`);
            downloadJson(`party-${party.id}.json`, data);
            toast.success('Export downloaded');
          }}
        >
          Export data
        </ActionButton>
        <ConfirmButton
          label="Erase personal data"
          title={`Erase personal data of ${party.name}?`}
          message="Name, phone, email, address, Aadhaar digits and bank details are blanked, logins are closed and the party is suspended. Trip and financial records that the law requires are kept. This cannot be undone."
          confirmLabel="Erase personal data"
          danger
          className="btn btn-danger"
          action={() => api.post(`/parties/${party.id}/anonymise`)}
          success="Personal data erased"
        />
      </div>
    </Card>
  );
}

export function PartyDetail() {
  const { id = '' } = useParams();
  const user = useUser();
  const [editing, setEditing] = useState(false);
  const query = useQuery({ queryKey: ['party', id], queryFn: () => api.get<PartyDetailData>(`/parties/${id}`) });
  const update = useAction((body: Record<string, unknown>) => api.patch<Party>(`/parties/${id}`, body), { success: 'Party updated', onSuccess: () => setEditing(false) });
  return (
    <QueryView query={query}>
      {(p) => {
        const canStatus = can(user.role, 'party.status');
        return (
          <>
            <PageHeader
              title={
                <>
                  {p.name} <Badge code={p.status} testId="party-status" />
                </>
              }
              sub={
                <>
                  <Link to="/parties">← Parties</Link> · {p.kind === 'ORG' ? 'Organisation' : 'Person'} · {p.roles.map((r) => ROLE_LABEL[r]).join(', ')}
                </>
              }
              actions={
                <>
                  {!editing && can(user.role, 'party.update') && (
                    <button type="button" className="btn" onClick={() => setEditing(true)}>
                      Edit
                    </button>
                  )}
                  {canStatus && p.status !== 'ACTIVE' && (
                    <ActionButton className="btn btn-primary" action={() => api.post(`/parties/${p.id}/status`, { status: 'ACTIVE' })} success={`${p.name} activated`}>
                      Activate
                    </ActionButton>
                  )}
                  {/* A platform driver is stopped only by a deactivation notice (PRD GIG-2): the API refuses a plain suspension. */}
                  {canStatus && p.status !== 'SUSPENDED' && (!p.roles.includes('DRIVER') || p.employment === 'EMPLOYED') && (
                    <ConfirmButton label="Suspend" title={`Suspend ${p.name}?`} message="They are logged out, cannot log in, and cannot be given new work until activated again." confirmLabel="Suspend" danger className="btn btn-danger" action={() => api.post(`/parties/${p.id}/status`, { status: 'SUSPENDED' })} success={`${p.name} suspended`} />
                  )}
                </>
              }
            />
            <div className="stack">
              {p.status === 'PENDING' && <Notice tone="warn">This party is pending. Check the details and documents, then activate it before it can be used on orders or trips.</Notice>}
              {editing ? (
                <PartyFormFields initial={fromParty(p)} mode="edit" submitLabel="Save changes" onSubmit={update.run} pending={update.pending} error={update.error} onCancel={() => setEditing(false)} />
              ) : (
                <Card title="Details">
                  <dl className="info-grid">
                    <Info label="Mobile">{p.phone ? <a href={`tel:${p.phone}`}>{p.phone}</a> : '—'}</Info>
                    <Info label="Email">{p.email ?? '—'}</Info>
                    <Info label="Address">{[p.addressLine, p.city].filter(Boolean).join(', ') || '—'}</Info>
                    <Info label="State">{stateName(p.stateCode)}</Info>
                    <Info label="PAN">
                      <span className="mono">{p.pan ?? '—'}</span>
                    </Info>
                    <Info label="GSTIN">
                      <span className="mono">{p.gstin ?? '—'}</span>
                    </Info>
                    {p.roles.includes('CUSTOMER') && <Info label="GST mode">{label(p.gstMode)}</Info>}
                    {p.roles.some((r) => r !== 'CUSTOMER') && (
                      <>
                        <Info label="TDS">
                          {label(p.tdsCategory)}
                          {p.tdsExempt ? ` · exempt${p.tdsDeclarationValidUntil ? ` until ${fmtDate(p.tdsDeclarationValidUntil)}` : ''}` : ''}
                        </Info>
                        <Info label="Bank account">
                          {p.bankAccountLast4 ? (
                            <>
                              <span className="mono">••••{p.bankAccountLast4}</span> · {p.bankIfsc ?? 'no IFSC'} {p.bankVerified ? <Badge code="VERIFIED" /> : <Badge code="UNVERIFIED" />}
                            </>
                          ) : (
                            '—'
                          )}
                          <PendingBank partyId={p.id} />
                        </Info>
                        <Info label="UPI">{p.upiId ?? '—'}</Info>
                        <Info label="Udyam">{p.udyamNumber ?? '—'}</Info>
                      </>
                    )}
                    {p.kind === 'PERSON' && <Info label="Aadhaar">{p.aadhaarLast4 ? <span className="mono">•••• •••• {p.aadhaarLast4}</span> : '—'}</Info>}
                    <Info label="Language">{p.preferredLanguage ? (LANGUAGE_LABELS[p.preferredLanguage] ?? p.preferredLanguage) : 'Install default'}</Info>
                    {p.parentId && (
                      <Info label="Works for">
                        <Link to={`/parties/${p.parentId}`}>Open agency / owner</Link>
                      </Info>
                    )}
                    <Info label="Added">{fmtDate(p.createdAt)}</Info>
                  </dl>
                </Card>
              )}
              <DocumentsPanel documents={p.documents} subject={{ partyId: p.id }} isDriver={p.roles.includes('DRIVER')} />
              {p.roles.includes('DRIVER') && <EmploymentCard key={`${p.employment ?? 'GIG'}:${p.employerId ?? ''}:${p.homeHubId ?? ''}`} party={p} />}
              {p.roles.includes('CUSTOMER') && <OwnStoreCard party={p} />}
              {p.roles.includes('CUSTOMER') && <CodNettingCard party={p} />}
              {p.roles.includes('DRIVER') && <WorkerIds key={`${p.eshramUan ?? ''}:${p.stateWorkerId ?? ''}`} party={p} />}
              {p.roles.includes('DRIVER') && can(user.role, 'deactivation.list') && <DriverDeactivations party={p} />}
              {p.roles.includes('CUSTOMER') && <BookingAccountCard partyId={p.id} />}
              <Consents party={p} />
              {can(user.role, 'party.privacy') && <Privacy party={p} />}
            </div>
          </>
        );
      }}
    </QueryView>
  );
}
