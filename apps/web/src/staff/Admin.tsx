import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { RE, fmtDate, fmtDateTime, label, textError } from '../lib/format';
import { bpsToPercent, formatPaise, paiseToInput, parseRupees, percentToBps } from '../lib/money';
import { can } from '../lib/perm';
import type { AppSettings, AuditLog, Page, Role, SettingValue, StaffUser } from '../lib/types';
import {
  ActionButton, Badge, Button, Card, CheckField, ConfirmButton, ErrorBanner, Notice, PageHeader, Pagination, QueryView, SelectField, Table, TextField,
  errs, options, useAction, useForm, useListParams,
} from '../ui';

const STAFF: Role[] = ['ADMIN', 'OPS', 'FINANCE', 'COMPLIANCE', 'SUPPLY'];

// ---------- users ----------

function RoleSelect({ user, disabled }: { user: StaffUser; disabled: boolean }) {
  const change = useAction((role: string) => api.patch(`/users/${user.id}`, { role }), { success: `Role of ${user.name} changed. They must sign in again.`, errorToast: true });
  return (
    <select className="input input-compact" aria-label={`Role of ${user.name}`} value={user.role} disabled={disabled || change.pending} onChange={(e) => change.run(e.target.value)}>
      {STAFF.map((r) => (
        <option key={r} value={r}>
          {label(r)}
        </option>
      ))}
    </select>
  );
}

function CreateUser() {
  const blank = { name: '', email: '', role: 'OPS', password: '' };
  const form = useForm(blank, (v) =>
    errs<typeof v>({
      name: textError(v.name, 2, 120),
      email: !v.email.trim() ? 'Enter an email address' : !RE.email.test(v.email.trim()) && 'Enter a valid email address',
      password: v.password.length < 12 ? 'Password must be at least 12 characters' : v.password.length > 200 && 'Password is too long',
    }),
  );
  const create = useAction((v: typeof blank) => api.post<StaffUser>('/users', { name: v.name.trim(), email: v.email.trim().toLowerCase(), role: v.role, password: v.password }), {
    success: (u) => `User ${u.name} created`,
    onSuccess: () => form.reset(blank),
  });
  return (
    <Card title="Add staff user">
      <form noValidate onSubmit={form.submit(create.run)}>
        <div className="form-grid form-grid-4">
          <TextField label="Full name" required value={form.values.name} onChange={(e) => form.set('name', e.target.value)} error={form.errors.name} maxLength={120} />
          <TextField label="Work email" required type="email" autoComplete="off" value={form.values.email} onChange={(e) => form.set('email', e.target.value)} error={form.errors.email} maxLength={200} />
          <SelectField label="Role" options={options(STAFF)} value={form.values.role} onChange={(e) => form.set('role', e.target.value)} />
          <TextField label="Initial password" required type="password" autoComplete="new-password" value={form.values.password} onChange={(e) => form.set('password', e.target.value)} error={form.errors.password} maxLength={200} hint="At least 12 characters. Ask them to change it after first sign-in." />
        </div>
        <ErrorBanner error={create.error} />
        <Button type="submit" className="btn btn-primary" pending={create.pending}>
          Create user
        </Button>
      </form>
    </Card>
  );
}

export function Users() {
  const me = useUser();
  const query = useQuery({ queryKey: ['users'], queryFn: () => api.get<StaffUser[]>('/users') });
  return (
    <>
      <PageHeader title="Users" sub="Staff logins. Drivers and suppliers get their login automatically when their party is created." />
      <div className="stack">
        <CreateUser />
        <Card title="All users">
          <QueryView query={query} empty="No users.">
            {(users) => (
              <Table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Login</th>
                    <th>Role</th>
                    <th>State</th>
                    <th>Added</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const isStaff = STAFF.includes(u.role);
                    const self = u.id === me.id;
                    return (
                      <tr key={u.id} className={u.active ? undefined : 'row-muted'}>
                        <td>
                          {u.name}
                          {self && <span className="muted"> (you)</span>}
                        </td>
                        <td>{u.email ?? u.phone ?? '—'}</td>
                        <td>{isStaff ? <RoleSelect user={u} disabled={self} /> : label(u.role)}</td>
                        <td>
                          <Badge code={u.active ? 'ACTIVE' : 'SUSPENDED'} text={u.active ? 'Active' : 'Deactivated'} />
                        </td>
                        <td>{fmtDate(u.createdAt)}</td>
                        <td>
                          {isStaff && (
                            <div className="row-actions">
                              <ConfirmButton
                                label="Reset password"
                                title={`Set a new password for ${u.name}`}
                                message="They are signed out everywhere and must use the new password."
                                confirmLabel="Set password"
                                reason={{ label: 'New password (at least 12 characters)', min: 12, max: 200 }}
                                action={(password) => api.patch(`/users/${u.id}`, { password })}
                                success={`Password reset for ${u.name}`}
                              />
                              {!self && u.active && (
                                <ConfirmButton label="Deactivate" title={`Deactivate ${u.name}?`} message="They are signed out immediately and cannot sign in until reactivated." confirmLabel="Deactivate" danger action={() => api.patch(`/users/${u.id}`, { active: false })} success={`${u.name} deactivated`} />
                              )}
                              {!self && !u.active && (
                                <ActionButton action={() => api.patch(`/users/${u.id}`, { active: true })} success={`${u.name} reactivated`}>
                                  Reactivate
                                </ActionButton>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </QueryView>
        </Card>
      </div>
    </>
  );
}

// ---------- settings ----------

const GROUP_TITLE: Record<string, string> = {
  company: 'Company', gst: 'GST', tds: 'TDS on supplier payments', eway: 'E-way bill', cash: 'Cash', alerts: 'Alerts',
  tracking: 'Tracking', detention: 'Detention', notifications: 'Notifications',
};
const FIELD_LABEL: Record<string, string> = {
  gstin: 'GSTIN', stateCode: 'State code (2 digits)', carrierRegistrationNo: 'Carrier registration no.', controlRoomPhone: 'Control room phone (receives SOS)',
  forwardRateBps: 'Forward-charge GST rate', individualBps: 'Individual / HUF rate', otherBps: 'Other suppliers rate', noPanBps: 'Rate when no PAN',
  thresholdRupees: 'Goods value above which an e-way bill is needed (₹)', kmPerDay: 'Validity: km per day', odcKmPerDay: 'Validity: km per day for ODC', expiryAlertHours: 'Alert this many hours before expiry',
  dailyCapPaise: 'Daily cash cap per supplier', documentExpiryDays: 'Document expiry reminders (days before)', staleTrackingMinutes: 'Alert when no location for (minutes)',
  geofenceRadiusM: 'Arrival radius around a site (metres)', freeHoursPickup: 'Free waiting hours at pickup', freeHoursDrop: 'Free waiting hours at drop',
  milestones: 'Send milestone messages to customers', expiryReminders: 'Send document expiry reminders',
};

/** "freeHoursPickup" -> "Free hours pickup", for settings added after this screen was written. */
function camelLabel(key: string): string {
  const words = key.replace(/(Bps|Paise)$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

type FieldKind = 'bool' | 'text' | 'percent' | 'rupees' | 'number' | 'list';
const kindOf = (key: string, value: SettingValue): FieldKind =>
  typeof value === 'boolean' ? 'bool' : typeof value === 'string' ? 'text' : Array.isArray(value) ? 'list' : key.endsWith('Bps') ? 'percent' : key.endsWith('Paise') ? 'rupees' : 'number';

function toInput(kind: FieldKind, value: SettingValue): string | boolean {
  if (kind === 'bool') return value === true;
  if (kind === 'percent') return bpsToPercent(Number(value));
  if (kind === 'rupees') return paiseToInput(Number(value));
  if (kind === 'list') return (value as number[]).join(', ');
  return String(value);
}

/** Converts what was typed back to the stored type; returns an error message instead when it is not acceptable. */
function fromInput(kind: FieldKind, raw: string | boolean): { value: SettingValue } | { error: string } {
  if (kind === 'bool') return { value: raw === true };
  const s = String(raw).trim();
  if (kind === 'text') return { value: s };
  if (kind === 'percent') {
    const bps = percentToBps(s);
    return bps == null ? { error: 'Enter a percentage from 0 to 100, with at most two decimals' } : { value: bps };
  }
  if (kind === 'rupees') {
    const paise = parseRupees(s);
    return paise == null ? { error: 'Enter an amount in rupees' } : { value: paise };
  }
  if (kind === 'list') {
    const parts = s.split(/[\s,]+/).filter(Boolean);
    if (parts.length === 0 || parts.some((x) => !/^\d+$/.test(x))) return { error: 'Enter whole numbers separated by commas' };
    return { value: parts.map(Number) };
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return { error: 'Enter a number that is zero or more' };
  return { value: Number(s) };
}

function SettingsGroup({ group, values, editable }: { group: string; values: Record<string, SettingValue>; editable: boolean }) {
  const keys = Object.keys(values);
  const [draft, setDraft] = useState<Record<string, string | boolean>>(() => Object.fromEntries(keys.map((k) => [k, toInput(kindOf(k, values[k] as SettingValue), values[k] as SettingValue)])));
  const [tried, setTried] = useState(false);
  const parsed = Object.fromEntries(keys.map((k) => [k, fromInput(kindOf(k, values[k] as SettingValue), draft[k] ?? '')]));
  const extra = (k: string): string | undefined => {
    const p = parsed[k];
    if (!p || 'error' in p) return undefined;
    if (k === 'stateCode' && !RE.state.test(String(p.value))) return 'Use the 2-digit GST state code';
    if (k === 'gstin' && p.value !== '' && !RE.gstin.test(String(p.value))) return 'Not a valid GSTIN';
    if (k === 'controlRoomPhone' && p.value !== '' && !/^\+?[0-9]{10,13}$/.test(String(p.value))) return 'Enter a phone number with 10 to 13 digits';
    return undefined;
  };
  const errorOf = (k: string): string | undefined => {
    const p = parsed[k];
    return p && 'error' in p ? p.error : extra(k);
  };
  const invalid = keys.some((k) => errorOf(k));
  const save = useAction(
    () => {
      const value: Record<string, SettingValue> = {};
      for (const k of keys) {
        const p = parsed[k];
        if (p && 'value' in p) value[k] = p.value;
      }
      // The API replaces the whole group, so every field is sent.
      return api.put<AppSettings>(`/settings/${encodeURIComponent(group)}`, { value });
    },
    { success: `${GROUP_TITLE[group] ?? camelLabel(group)} settings saved` },
  );
  return (
    <Card title={GROUP_TITLE[group] ?? camelLabel(group)} testId={`settings-${group}`}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (!invalid) save.run();
        }}
      >
        <div className="form-grid">
          {keys.map((k) => {
            const kind = kindOf(k, values[k] as SettingValue);
            const text = FIELD_LABEL[k] ?? camelLabel(k);
            const p = parsed[k];
            if (kind === 'bool') return <CheckField key={k} label={text} checked={draft[k] === true} disabled={!editable} onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.checked }))} />;
            const hint =
              kind === 'percent' && p && 'value' in p
                ? `${String(draft[k])}% is stored as ${String(p.value)} basis points (100 basis points = 1%).`
                : kind === 'rupees' && p && 'value' in p
                  ? formatPaise(Number(p.value))
                  : kind === 'list'
                    ? 'Comma-separated, e.g. 30, 15, 7, 1'
                    : undefined;
            return (
              <TextField
                key={k}
                label={kind === 'percent' ? `${text} (%)` : kind === 'rupees' ? `${text} (₹)` : text}
                value={String(draft[k] ?? '')}
                inputMode={kind === 'text' || kind === 'list' ? undefined : 'decimal'}
                disabled={!editable}
                onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
                error={tried ? errorOf(k) : undefined}
                hint={hint}
                maxLength={300}
              />
            );
          })}
        </div>
        <ErrorBanner error={save.error} />
        {editable && (
          <Button type="submit" className="btn btn-primary" pending={save.pending}>
            Save {GROUP_TITLE[group] ?? camelLabel(group)}
          </Button>
        )}
      </form>
    </Card>
  );
}

export function Settings() {
  const user = useUser();
  const editable = can(user.role, 'settings.edit');
  const query = useQuery({ queryKey: ['settings'], queryFn: () => api.get<AppSettings>('/settings') });
  return (
    <>
      <PageHeader title="Settings" sub="Business parameters that change by notification or contract. Changes apply to new calculations only." />
      {!editable && <Notice>Only an admin can change settings.</Notice>}
      <QueryView query={query}>
        {(settings) => (
          <div className="stack">
            {Object.entries(settings)
              .filter(([, values]) => values && typeof values === 'object')
              .map(([group, values]) => (
                // Remount after a save so the form shows exactly what the server stored.
                <SettingsGroup key={`${group}:${JSON.stringify(values)}`} group={group} values={values} editable={editable} />
              ))}
          </div>
        )}
      </QueryView>
    </>
  );
}

// ---------- audit log ----------

export function AuditLogs() {
  const p = useListParams(50);
  const query = useQuery({ queryKey: ['audit-logs', p.page], queryFn: () => api.get<Page<AuditLog>>('/audit-logs', { page: p.page, pageSize: p.pageSize }), placeholderData: (prev) => prev });
  return (
    <>
      <PageHeader title="Audit log" sub="Every change made through the system: who, what, from where and the outcome. Newest first." />
      <QueryView query={query} empty="Nothing recorded yet.">
        {(data) => (
          <>
            <Table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>Action</th>
                  <th>Outcome</th>
                  <th>From</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((a) => (
                  <tr key={a.id}>
                    <td>{fmtDateTime(a.createdAt)}</td>
                    <td>
                      {a.actorRole ? label(a.actorRole) : 'Not signed in'}
                      {a.actorId && <div className="muted small mono">{a.actorId.slice(0, 8)}</div>}
                    </td>
                    <td className="mono small">
                      {a.method} {a.path.replace(/^\/api\/v1/, '')}
                    </td>
                    <td>
                      <Badge code={a.statusCode < 400 ? 'ACTIVE' : a.statusCode < 500 ? 'WARN' : 'REJECTED'} text={String(a.statusCode)} />
                    </td>
                    <td className="mono small">{a.ip ?? '—'}</td>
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
