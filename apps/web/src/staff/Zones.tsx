import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { fmtDateTime, label, stateName } from '../lib/format';
import { can } from '../lib/perm';
import { MAX_ZONE_POINTS, ZONE_KINDS, type City, type Zone, type ZoneForm, cityToForm, pointCount, validateZone, zoneBody, zoneToForm } from '../lib/zones';
import {
  Badge, Button, Card, CheckField, Empty, ErrorBanner, Info, Loading, PageHeader, QueryView, SelectField, Table, TextAreaField, TextField, options, useAction, useForm,
} from '../ui';
import { CityFormFields, useCities } from './Cities';
import { EntryRulesCard } from './EntryRules';

const blankZone = (): ZoneForm => ({ name: '', kind: 'SERVICEABLE', pincodes: '', geometry: '', active: true });

function ZoneFormFields({ initial, submitLabel, onSubmit, pending, error, onCancel }: {
  initial: ZoneForm;
  submitLabel: string;
  onSubmit: (body: Record<string, unknown>) => void;
  pending: boolean;
  error: unknown;
  onCancel?: () => void;
}) {
  const form = useForm<ZoneForm>(initial, validateZone);
  const v = form.values;
  return (
    <form noValidate onSubmit={form.submit((values) => onSubmit(zoneBody(values)))}>
      <div className="form-grid form-grid-3">
        <TextField label="Zone name" required value={v.name} onChange={(e) => form.set('name', e.target.value)} error={form.errors.name} maxLength={80} />
        <SelectField
          label="Kind"
          options={options(ZONE_KINDS)}
          value={v.kind}
          onChange={(e) => form.set('kind', e.target.value as ZoneForm['kind'])}
          hint={v.kind === 'EXCLUDED' ? 'Keeps places out even inside a serviceable zone' : 'Places inside are served'}
        />
        <CheckField label="Active" checked={v.active} onChange={(e) => form.set('active', e.target.checked)} />
      </div>
      <TextAreaField
        label="PIN codes"
        rows={3}
        value={v.pincodes}
        onChange={(e) => form.set('pincodes', e.target.value)}
        error={form.errors.pincodes}
        hint="Six-digit PIN codes or 3 to 5 digit prefixes (560 is every PIN code starting 560), separated by commas, spaces or lines. At most 2,000. Requests that send only a PIN code are matched here."
      />
      <TextAreaField
        label="Shape (GeoJSON)"
        rows={6}
        className="input mono"
        value={v.geometry}
        onChange={(e) => form.set('geometry', e.target.value)}
        error={form.errors.geometry}
        hint={`Paste a GeoJSON Polygon or MultiPolygon (a Feature, or a FeatureCollection with one feature, is fine), points as [longitude, latitude], at most ${MAX_ZONE_POINTS.toLocaleString('en-IN')} points. Leave blank for no shape; clearing it on an edit removes the stored shape.`}
      />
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

function AddZone({ city }: { city: City }) {
  const [saved, setSaved] = useState(0);
  const create = useAction((body: Record<string, unknown>) => api.post<Zone>(`/cities/${city.id}/zones`, body), {
    success: (z) => `Zone ${z.name} added`,
    onSuccess: () => setSaved((n) => n + 1),
  });
  return (
    <Card title={`Add a zone to ${city.name}`}>
      <ZoneFormFields key={saved} initial={blankZone()} submitLabel="Add zone" onSubmit={create.run} pending={create.pending} error={create.error} />
    </Card>
  );
}

function EditZone({ zone, onDone }: { zone: Zone; onDone: () => void }) {
  const save = useAction((body: Record<string, unknown>) => api.patch<Zone>(`/zones/${zone.id}`, body), { success: 'Zone saved', onSuccess: onDone });
  return (
    <Card title={`Edit zone ${zone.name}`}>
      <ZoneFormFields initial={zoneToForm(zone)} submitLabel="Save zone" onSubmit={save.run} pending={save.pending} error={save.error} onCancel={onDone} />
    </Card>
  );
}

function ZonesTable({ zones, canEdit, onEdit }: { zones: Zone[]; canEdit: boolean; onEdit: (z: Zone) => void }) {
  return (
    <Table>
      <thead>
        <tr>
          <th>Zone</th>
          <th>Kind</th>
          <th>PIN codes</th>
          <th>Shape</th>
          <th>Status</th>
          <th>Changed</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {zones.map((z) => (
          <tr key={z.id} className={z.active ? undefined : 'row-muted'}>
            <td>{z.name}</td>
            <td>
              <Badge code={z.kind === 'EXCLUDED' ? 'BLOCK' : 'ACTIVE'} text={label(z.kind)} />
            </td>
            <td className="small">
              {z.pincodes.length === 0 ? '—' : z.pincodes.length <= 6 ? z.pincodes.join(', ') : `${z.pincodes.slice(0, 6).join(', ')} and ${z.pincodes.length - 6} more`}
            </td>
            <td>{z.geometry ? `${z.geometry.type}, ${pointCount(z.geometry)} points` : '—'}</td>
            <td>
              <Badge code={z.active ? 'ACTIVE' : 'WITHDRAWN'} text={z.active ? 'Active' : 'Off'} />
            </td>
            <td>{fmtDateTime(z.updatedAt)}</td>
            <td>
              {canEdit && (
                <button type="button" className="btn btn-small" onClick={() => onEdit(z)}>
                  Edit
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function CityInfo({ city, canEdit }: { city: City; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const save = useAction((body: Record<string, unknown>) => api.patch<City>(`/cities/${city.id}`, body), { success: 'City saved', onSuccess: () => setEditing(false) });
  if (editing) {
    return (
      <Card title={`Edit ${city.name}`}>
        <CityFormFields initial={cityToForm(city)} mode="edit" onSubmit={save.run} pending={save.pending} error={save.error} onCancel={() => setEditing(false)} submitLabel="Save city" />
      </Card>
    );
  }
  return (
    <Card
      title="City"
      actions={
        canEdit && (
          <button type="button" className="btn btn-small" onClick={() => setEditing(true)}>
            Edit
          </button>
        )
      }
    >
      <dl className="info-grid">
        <Info label="Code">
          <span className="mono">{city.code}</span>
        </Info>
        <Info label="State">{stateName(city.stateCode)}</Info>
        <Info label="Time zone">{city.timezone}</Info>
        <Info label="Centre">{city.centreLat != null && city.centreLng != null ? `${city.centreLat}, ${city.centreLng}` : '—'}</Info>
        <Info label="Scheduled transit">{city.scheduledTransitDays} day(s)</Info>
        <Info label="Status">
          <Badge code={city.active ? 'ACTIVE' : 'SUSPENDED'} text={city.active ? 'Served' : 'Not served'} />
        </Info>
      </dl>
    </Card>
  );
}

export function CityDetail() {
  const { id = '' } = useParams();
  const user = useUser();
  const canEdit = can(user.role, 'city.manage');
  const cities = useCities();
  const zones = useQuery({ queryKey: ['zones', id], queryFn: () => api.get<Zone[]>(`/cities/${id}/zones`) });
  const [editing, setEditing] = useState<Zone | null>(null);
  if (cities.isPending) return <Loading />;
  if (cities.isError) return <ErrorBanner error={cities.error} onRetry={() => void cities.refetch()} />;
  const city = cities.data.find((c) => c.id === id);
  if (!city) return <Empty>That city does not exist. <Link to="/cities">Back to cities</Link></Empty>;
  return (
    <>
      <PageHeader title={city.name} sub={<Link to="/cities">← Cities and zones</Link>} />
      <div className="stack">
        <CityInfo key={city.updatedAt} city={city} canEdit={canEdit} />
        {canEdit && (editing ? <EditZone key={editing.id} zone={editing} onDone={() => setEditing(null)} /> : <AddZone city={city} />)}
        <Card title="Zones">
          <QueryView query={zones} empty="No zones yet: nothing in this city is served until a serviceable zone is added.">
            {(list) => <ZonesTable zones={list} canEdit={canEdit} onEdit={setEditing} />}
          </QueryView>
        </Card>
        <EntryRulesCard cityId={city.id} zones={zones.data ?? []} />
      </div>
    </>
  );
}
