import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { fmtDateTime, label } from '../lib/format';
import { HUB_KINDS, WEEKDAYS, WEEKDAY_NAMES, type Hub, type HubForm, areaText, blankHub, hubBody, hubToForm, validateHub } from '../lib/hubs';
import { can } from '../lib/perm';
import type { Page } from '../lib/types';
import type { Zone } from '../lib/zones';
import {
  Badge, Button, Card, CheckField, ErrorBanner, Notice, PageHeader, Pagination, PartyPicker, QueryView, SelectField, Table, TextAreaField, TextField,
  options, useAction, useForm, useListParams, type PickedParty,
} from '../ui';
import { useCities } from './Cities';
import { HubSlots } from './HubSlots';
import { useVehicleTypes } from './Orders';

const toggle = (list: readonly string[], value: string, on: boolean): string[] => (on ? [...new Set([...list, value])] : list.filter((x) => x !== value));

/** Zones of one city to tick; the API refuses zones of another city than the one the hub's point is in. */
function ZonePicker({ selected, onChange, initialCityId }: { selected: string[]; onChange: (ids: string[]) => void; initialCityId?: string }) {
  const cities = useCities();
  const [cityId, setCityId] = useState(initialCityId ?? '');
  const shown = cityId || cities.data?.[0]?.id || '';
  const zones = useQuery({ queryKey: ['zones', shown], queryFn: () => api.get<Zone[]>(`/cities/${shown}/zones`), enabled: !!shown });
  const serviceable = (zones.data ?? []).filter((z) => z.kind === 'SERVICEABLE');
  return (
    <div className="stack">
      <SelectField
        label="Zones of"
        options={(cities.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
        value={shown}
        onChange={(e) => {
          // Zones are one city's: ticks left in a city no longer shown would be hidden, and the save refused.
          setCityId(e.target.value);
          if (selected.length > 0) onChange([]);
        }}
        hint="Tick the zones this hub delivers to, in the city its point is in. Changing the city clears the ticks. Tick none and list no PIN codes to serve the whole city."
      />
      <ErrorBanner error={cities.error ?? zones.error} />
      <div className="checks">
        {serviceable.map((z) => (
          <CheckField key={z.id} label={z.active ? z.name : `${z.name} (off)`} checked={selected.includes(z.id)} onChange={(e) => onChange(toggle(selected, z.id, e.target.checked))} />
        ))}
        {zones.data && serviceable.length === 0 && <span className="muted">This city has no serviceable zones yet.</span>}
      </div>
    </div>
  );
}

function HubFormFields({ initial, mode, cityId, submitLabel, onSubmit, pending, error, onCancel }: {
  initial: HubForm;
  mode: 'create' | 'edit';
  cityId?: string;
  submitLabel: string;
  onSubmit: (body: Record<string, unknown>) => void;
  pending: boolean;
  error: unknown;
  onCancel?: () => void;
}) {
  const form = useForm<HubForm>(initial, (v) => validateHub(v, mode));
  const types = useVehicleTypes();
  const v = form.values;
  return (
    <form noValidate onSubmit={form.submit((values) => onSubmit(hubBody(values, mode)))} className="stack">
      <div className="form-grid form-grid-3">
        {mode === 'create' ? (
          <>
            <PartyPicker label="Owner" roles={['CUSTOMER']} required value={v.owner} onChange={(p: PickedParty | null) => form.set('owner', p)} error={form.errors.owner} hint="The customer whose orders leave from here. Your own store is set up as a customer too." />
            <TextField label="Hub code" required value={v.code} onChange={(e) => form.set('code', e.target.value)} error={form.errors.code} maxLength={40} hint="The store's own code for it (for example its Shopify location id). Orders name the hub by this code; it cannot change later." />
          </>
        ) : null}
        <TextField label="Name" required value={v.name} onChange={(e) => form.set('name', e.target.value)} error={form.errors.name} maxLength={120} />
        <SelectField label="Kind" options={options(HUB_KINDS)} value={v.kind} onChange={(e) => form.set('kind', e.target.value as HubForm['kind'])} />
        <TextField label="Priority" inputMode="numeric" value={v.priority} onChange={(e) => form.set('priority', e.target.value)} error={form.errors.priority} hint="Where hubs' areas overlap, the lowest number serves first." />
        <CheckField label="Open (takes orders)" checked={v.active} onChange={(e) => form.set('active', e.target.checked)} />
      </div>
      <div className="form-grid form-grid-3">
        <div className="span-2">
          <TextField label="Address" required value={v.addressLine} onChange={(e) => form.set('addressLine', e.target.value)} error={form.errors.addressLine} maxLength={300} />
        </div>
        <TextField label="PIN code" required inputMode="numeric" value={v.pincode} onChange={(e) => form.set('pincode', e.target.value)} error={form.errors.pincode} maxLength={6} />
        <TextField label="Latitude" required inputMode="decimal" value={v.lat} onChange={(e) => form.set('lat', e.target.value)} error={form.errors.lat} />
        <TextField label="Longitude" required inputMode="decimal" value={v.lng} onChange={(e) => form.set('lng', e.target.value)} error={form.errors.lng} hint="The point decides the hub's city: it must be inside one of the city's zones." />
        <span />
        <TextField label="Contact name" value={v.contactName} onChange={(e) => form.set('contactName', e.target.value)} maxLength={120} />
        <TextField label="Contact mobile" type="tel" inputMode="numeric" value={v.contactPhone} onChange={(e) => form.set('contactPhone', e.target.value)} error={form.errors.contactPhone} maxLength={15} />
      </div>
      <fieldset className="fieldset">
        <legend>Opening hours</legend>
        <div className="form-grid form-grid-3">
          {WEEKDAYS.map((d) => (
            <TextField key={d} label={WEEKDAY_NAMES[d]} value={v.hours[d]} onChange={(e) => form.set('hours', { ...v.hours, [d]: e.target.value })} placeholder="Closed" />
          ))}
        </div>
        {form.errors.hours ? <Notice tone="error">{form.errors.hours}</Notice> : <p className="hint">Up to three windows a day, such as 09:00-13:00, 14:00-21:00 (24-hour; 24:00 for midnight). Leave a day blank when closed.</p>}
        <TextAreaField label="Holidays" rows={2} value={v.holidays} onChange={(e) => form.set('holidays', e.target.value)} error={form.errors.holidays} hint="Closed dates as YYYY-MM-DD, separated by commas or lines." />
      </fieldset>
      <fieldset className="fieldset">
        <legend>Area served</legend>
        <ZonePicker selected={v.zoneIds} onChange={(ids) => form.set('zoneIds', ids)} initialCityId={cityId} />
        <TextAreaField label="PIN codes" rows={2} value={v.pincodes} onChange={(e) => form.set('pincodes', e.target.value)} error={form.errors.pincodes} hint="Also served: six-digit PIN codes or 3 to 5 digit prefixes. Never more than the city serves." />
      </fieldset>
      <fieldset className="fieldset">
        <legend>Vehicles that can load here</legend>
        <div className="checks">
          {(types.data ?? []).filter((t) => t.active).map((t) => (
            <CheckField key={t.code} label={t.name} checked={v.vehicleTypes.includes(t.code)} onChange={(e) => form.set('vehicleTypes', toggle(v.vehicleTypes, t.code, e.target.checked))} />
          ))}
        </div>
        <p className="hint">Tick none if any vehicle can load.</p>
      </fieldset>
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

function AddHub() {
  const [saved, setSaved] = useState(0);
  const create = useAction((body: Record<string, unknown>) => api.post<Hub>('/hubs', body), {
    success: (h) => `Hub ${h.code} added in ${h.city.name}`,
    onSuccess: () => setSaved((n) => n + 1),
  });
  return (
    <Card title="Add a store, warehouse or hub">
      <HubFormFields key={saved} initial={blankHub()} mode="create" submitLabel="Add hub" onSubmit={create.run} pending={create.pending} error={create.error} />
    </Card>
  );
}

function EditHub({ hub, onDone }: { hub: Hub; onDone: () => void }) {
  const save = useAction((body: Record<string, unknown>) => api.patch<Hub>(`/hubs/${hub.id}`, body), { success: 'Hub saved', onSuccess: onDone });
  return (
    <Card title={`Edit ${hub.code} · ${hub.owner.name}`}>
      <HubFormFields initial={hubToForm(hub)} mode="edit" cityId={hub.cityId} submitLabel="Save hub" onSubmit={save.run} pending={save.pending} error={save.error} onCancel={onDone} />
    </Card>
  );
}

export function Hubs() {
  const user = useUser();
  const canEdit = can(user.role, 'hub.manage');
  const p = useListParams();
  const [owner, setOwner] = useState<PickedParty | null>(null);
  const [editing, setEditing] = useState<Hub | null>(null);
  const [adding, setAdding] = useState(false);
  const [slotsOf, setSlotsOf] = useState<Hub | null>(null);
  const query = useQuery({
    queryKey: ['hubs', owner?.id ?? '', p.page],
    queryFn: () => api.get<Page<Hub>>('/hubs', { ownerId: owner?.id, page: p.page, pageSize: p.pageSize }),
    placeholderData: (prev) => prev,
  });
  return (
    <>
      <PageHeader
        title="Stores and hubs"
        sub="Where orders leave from. A storefront asks which hub serves an address; an order from a hub takes its pickup from it."
        actions={canEdit && !adding && !editing && (
          <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
            Add hub
          </button>
        )}
      />
      <div className="stack">
        {canEdit && editing && <EditHub key={editing.id} hub={editing} onDone={() => setEditing(null)} />}
        {slotsOf && <HubSlots key={slotsOf.id} hub={slotsOf} canEdit={canEdit} onClose={() => setSlotsOf(null)} />}
        {canEdit && adding && !editing && (
          <>
            <AddHub />
            <div>
              <button type="button" className="btn" onClick={() => setAdding(false)}>
                Close the form
              </button>
            </div>
          </>
        )}
        <div className="filters">
          <PartyPicker label="Filter by owner" roles={['CUSTOMER']} value={owner} onChange={setOwner} />
        </div>
        <QueryView query={query} empty={owner ? `${owner.name} has no hubs yet.` : 'No hubs yet. Add the stores and warehouses orders leave from.'}>
          {(data) => (
            <>
              <Table>
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Name</th>
                    <th>Owner</th>
                    <th>City</th>
                    <th>Area served</th>
                    <th className="num">Priority</th>
                    <th>Status</th>
                    <th>Changed</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((h) => (
                    <tr key={h.id} className={h.active ? undefined : 'row-muted'}>
                      <td className="mono">{h.code}</td>
                      <td>
                        {h.name}
                        <div className="small muted">{label(h.kind)}</div>
                      </td>
                      <td>{h.owner.name}</td>
                      <td>{h.city.name}</td>
                      <td className="small">{areaText(h)}</td>
                      <td className="num">{h.priority}</td>
                      <td>
                        <Badge code={h.active ? 'ACTIVE' : 'WITHDRAWN'} text={h.active ? 'Open' : 'Closed'} />
                      </td>
                      <td>{fmtDateTime(h.updatedAt)}</td>
                      <td>
                        <div className="row">
                          <button type="button" className="btn btn-small" onClick={() => setSlotsOf(h)}>
                            Slots
                          </button>
                          {canEdit && (
                            <button type="button" className="btn btn-small" onClick={() => { setAdding(false); setSlotsOf(null); setEditing(h); }}>
                              Edit
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              <Pagination page={p.page} pageSize={p.pageSize} total={data.total} onPage={p.setPage} />
            </>
          )}
        </QueryView>
      </div>
    </>
  );
}
