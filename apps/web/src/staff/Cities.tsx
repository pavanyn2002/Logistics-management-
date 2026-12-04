import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { STATE_OPTIONS, fmtDate, stateName } from '../lib/format';
import { can } from '../lib/perm';
import { type City, type CityForm, cityBody, validateCity } from '../lib/zones';
import { Badge, Button, Card, CheckField, ErrorBanner, PageHeader, QueryView, SelectField, Table, TextField, useAction, useForm } from '../ui';

export function useCities() {
  return useQuery({ queryKey: ['cities'], queryFn: () => api.get<City[]>('/cities'), staleTime: 60_000 });
}

export const blankCity = (): CityForm => ({ code: '', name: '', stateCode: '29', timezone: 'Asia/Kolkata', centreLat: '', centreLng: '', scheduledTransitDays: '1', active: true });

/** One form for adding a city and editing one; the code is fixed once created (it is used in APIs and reports). */
export function CityFormFields({ initial, mode, onSubmit, pending, error, onCancel, submitLabel }: {
  initial: CityForm;
  mode: 'create' | 'edit';
  onSubmit: (body: Record<string, unknown>) => void;
  pending: boolean;
  error: unknown;
  onCancel?: () => void;
  submitLabel: string;
}) {
  const form = useForm<CityForm>(initial, (v) => validateCity(v, mode, !!initial.centreLat.trim()));
  const v = form.values;
  return (
    <form noValidate onSubmit={form.submit((values) => onSubmit(cityBody(values, mode)))}>
      <div className="form-grid form-grid-4">
        {mode === 'create' && (
          <TextField label="Code" required value={v.code} onChange={(e) => form.set('code', e.target.value.toLowerCase())} error={form.errors.code} maxLength={40} hint="Lowercase, e.g. bengaluru. Cannot be changed later." />
        )}
        <TextField label="Name" required value={v.name} onChange={(e) => form.set('name', e.target.value)} error={form.errors.name} maxLength={80} hint="The name lane rates and orders use" />
        <SelectField label="State" required options={STATE_OPTIONS} value={v.stateCode} onChange={(e) => form.set('stateCode', e.target.value)} error={form.errors.stateCode} />
        <TextField label="Time zone" value={v.timezone} onChange={(e) => form.set('timezone', e.target.value)} error={form.errors.timezone} maxLength={60} hint="IANA name, e.g. Asia/Kolkata" />
        <TextField label="Centre latitude" inputMode="decimal" value={v.centreLat} onChange={(e) => form.set('centreLat', e.target.value)} error={form.errors.centreLat} hint="Zones far from the centre are refused" />
        <TextField label="Centre longitude" inputMode="decimal" value={v.centreLng} onChange={(e) => form.set('centreLng', e.target.value)} error={form.errors.centreLng} />
        <TextField label="Scheduled transit (days)" inputMode="numeric" value={v.scheduledTransitDays} onChange={(e) => form.set('scheduledTransitDays', e.target.value)} error={form.errors.scheduledTransitDays} hint="1 to 30, as quoted to platforms" />
        <CheckField label="Active (served)" checked={v.active} onChange={(e) => form.set('active', e.target.checked)} />
      </div>
      <ErrorBanner error={error} />
      <div className="form-actions">
        <Button type="submit" className="btn btn-primary" pending={pending}>
          {submitLabel}
        </Button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function AddCity() {
  const [saved, setSaved] = useState(0);
  const create = useAction((body: Record<string, unknown>) => api.post<City>('/cities', body), {
    success: (c) => `${c.name} added. Open it to add its zones.`,
    onSuccess: () => setSaved((n) => n + 1),
  });
  // Remount after a save so the form is blank again.
  return (
    <Card title="Add city">
      <CityFormFields key={saved} initial={blankCity()} mode="create" onSubmit={create.run} pending={create.pending} error={create.error} submitLabel="Add city" />
    </Card>
  );
}

export function Cities() {
  const user = useUser();
  const query = useCities();
  return (
    <>
      <PageHeader title="Cities and zones" sub="Where same-city service runs. A city is served inside its serviceable zones and outside its excluded ones; changes reach quotes within seconds." />
      <div className="stack">
        {can(user.role, 'city.manage') && <AddCity />}
        <Card title="Cities">
          <QueryView query={query} empty="No cities yet. Same-city orders and quotes need at least one city with a zone.">
            {(cities) => (
              <Table>
                <thead>
                  <tr>
                    <th>City</th>
                    <th>Code</th>
                    <th>State</th>
                    <th>Zones</th>
                    <th>Transit</th>
                    <th>Status</th>
                    <th>Added</th>
                  </tr>
                </thead>
                <tbody>
                  {cities.map((c) => (
                    <tr key={c.id} className={c.active ? undefined : 'row-muted'}>
                      <td>
                        <Link to={`/cities/${c.id}`}>{c.name}</Link>
                      </td>
                      <td className="mono">{c.code}</td>
                      <td>{stateName(c.stateCode)}</td>
                      <td>{c._count?.zones ?? '—'}</td>
                      <td>{c.scheduledTransitDays} day{c.scheduledTransitDays === 1 ? '' : 's'}</td>
                      <td>
                        <Badge code={c.active ? 'ACTIVE' : 'SUSPENDED'} text={c.active ? 'Served' : 'Not served'} />
                      </td>
                      <td>{fmtDate(c.createdAt)}</td>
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
