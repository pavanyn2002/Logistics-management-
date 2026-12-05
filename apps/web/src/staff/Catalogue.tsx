import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useUser } from '../auth';
import { AuthedFile, fileError } from '../files';
import { api, errorMessage } from '../lib/api';
import { type CarrierForm, type VehicleTypeForm, SERVICE_TYPES, carrierBody, editableConfig, vehicleTypeBody } from '../lib/console';
import { fmtDateTime, label } from '../lib/format';
import { can } from '../lib/perm';
import type { VehicleType } from '../lib/types';
import { ActionButton, Badge, Button, Card, CheckField, ErrorBanner, Modal, PageHeader, QueryView, Table, TextAreaField, TextField, useAction } from '../ui';

const BLANK_TYPE: VehicleTypeForm = { code: '', name: '', payloadKg: '', bodyLengthMm: '', bodyWidthMm: '', bodyHeightMm: '', gvwKg: '', serviceTypes: [], sortOrder: '' };
const toForm = (v: VehicleType): VehicleTypeForm => ({
  code: v.code,
  name: v.name,
  payloadKg: String(v.payloadKg),
  bodyLengthMm: v.bodyLengthMm ? String(v.bodyLengthMm) : '',
  bodyWidthMm: v.bodyWidthMm ? String(v.bodyWidthMm) : '',
  bodyHeightMm: v.bodyHeightMm ? String(v.bodyHeightMm) : '',
  gvwKg: v.gvwKg ? String(v.gvwKg) : '',
  serviceTypes: [...v.serviceTypes],
  sortOrder: String(v.sortOrder),
});
const size = (v: VehicleType) => (v.bodyLengthMm ? [v.bodyLengthMm, v.bodyWidthMm, v.bodyHeightMm].map((n) => (n ? `${(n / 304.8).toFixed(1)} ft` : '—')).join(' × ') : '—');

/** The vehicle catalogue (PRD SVC-3): what each type carries and which services sell it; withdrawn types take no new orders. */
export function VehicleCatalogue() {
  const user = useUser();
  const admin = can(user.role, 'vehicleType.manage');
  const [editing, setEditing] = useState<VehicleType | 'new' | null>(null);
  const query = useQuery({ queryKey: ['vehicle-types'], queryFn: () => api.get<VehicleType[]>('/vehicle-types') });
  return (
    <>
      <PageHeader
        title="Vehicle catalogue"
        sub="The vehicle types customers and platforms book, with the payload, body size and photo shown in the booking app. A type's code never changes; withdraw a type instead of deleting it."
        actions={
          admin && (
            <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
              Add a type
            </button>
          )
        }
      />
      <QueryView query={query} empty="No vehicle types.">
        {(types) => (
          <Table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Payload</th>
                <th>Body (L × W × H)</th>
                <th>Services</th>
                <th>Photo</th>
                <th>Status</th>
                {admin && <th />}
              </tr>
            </thead>
            <tbody>
              {types.map((v) => (
                <tr key={v.code} data-testid={`vtype-${v.code}`}>
                  <td>
                    <strong>{v.name}</strong>
                    <div className="mono small muted">{v.code}</div>
                  </td>
                  <td>{v.payloadKg.toLocaleString('en-IN')} kg</td>
                  <td>
                    {size(v)}
                    {v.gvwKg ? <div className="muted small">GVW {v.gvwKg.toLocaleString('en-IN')} kg</div> : null}
                  </td>
                  <td className="small">{v.serviceTypes.map(label).join(', ')}</td>
                  <td>{v.photoFileId ? <AuthedFile fileId={v.photoFileId} alt={v.name} /> : '—'}</td>
                  <td>
                    <Badge code={v.active ? 'ACTIVE' : 'WITHDRAWN'} text={v.active ? 'Offered' : 'Withdrawn'} />
                  </td>
                  {admin && (
                    <td>
                      <div className="row-actions">
                        <button type="button" className="btn btn-small" onClick={() => setEditing(v)}>
                          Edit
                        </button>
                        <ActionButton action={() => api.patch(`/vehicle-types/${v.code}`, { active: !v.active })} success={v.active ? 'Withdrawn: no new orders on this type' : 'Offered again'}>
                          {v.active ? 'Withdraw' : 'Offer again'}
                        </ActionButton>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </QueryView>
      {editing && <VehicleTypeDialog type={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function VehicleTypeDialog({ type, onClose }: { type: VehicleType | null; onClose: () => void }) {
  // Once added, the dialog edits the saved type: a photo that then fails to upload is retried with Save, not a second add.
  const [current, setCurrent] = useState<VehicleType | null>(type);
  const creating = current === null;
  const queryClient = useQueryClient();
  const [f, setF] = useState<VehicleTypeForm>(type ? toForm(type) : BLANK_TYPE);
  const [photo, setPhoto] = useState<File | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof VehicleTypeForm | 'photo', string>>>({});
  const set = <K extends keyof VehicleTypeForm>(k: K, v: VehicleTypeForm[K]) => setF((prev) => ({ ...prev, [k]: v }));
  const save = useAction(
    async (body: object) => {
      const saved = creating ? await api.post<VehicleType>('/vehicle-types', body) : await api.patch<VehicleType>(`/vehicle-types/${current.code}`, body);
      setCurrent(saved);
      // The photo is uploaded on its own and then named on the type (it is served publicly).
      if (photo) {
        try {
          const up = await api.upload(photo, photo.name);
          return await api.patch<VehicleType>(`/vehicle-types/${saved.code}`, { photoFileId: up.id });
        } catch (err) {
          await queryClient.invalidateQueries({ queryKey: ['vehicle-types'] });
          throw new Error(`The vehicle type was saved, but not its photo: ${errorMessage(err)}. Choose the photo again and save.`);
        }
      }
      return saved;
    },
    { success: creating ? 'Vehicle type added' : 'Vehicle type saved', onSuccess: onClose },
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = vehicleTypeBody(f, creating);
    const photoProblem = photo ? (fileError(photo) ?? (photo.type.startsWith('image/') ? null : 'Choose a PNG, JPEG or WebP image')) : null;
    setErrors({ ...(r.errors ?? {}), ...(photoProblem ? { photo: photoProblem } : {}) });
    if (r.body && !photoProblem) save.run(r.body);
  };
  return (
    <Modal title={creating ? 'Add a vehicle type' : `Edit ${current.name}`} onClose={onClose}>
      <form onSubmit={submit} noValidate className="stack">
        {creating && <TextField label="Code" value={f.code} maxLength={40} onChange={(e) => set('code', e.target.value.toUpperCase())} error={errors.code} hint="Fixed once made, e.g. EV_THREE_WHEELER" />}
        <TextField label="Name" value={f.name} maxLength={80} onChange={(e) => set('name', e.target.value)} error={errors.name} />
        <div className="form-grid">
          <TextField label="Payload (kg)" inputMode="numeric" value={f.payloadKg} onChange={(e) => set('payloadKg', e.target.value)} error={errors.payloadKg} />
          <TextField label="Sort order" inputMode="numeric" value={f.sortOrder} onChange={(e) => set('sortOrder', e.target.value)} error={errors.sortOrder} hint="Lower shows first" />
        </div>
        <div className="form-grid">
          <TextField label="Body length (mm)" inputMode="numeric" value={f.bodyLengthMm} onChange={(e) => set('bodyLengthMm', e.target.value)} error={errors.bodyLengthMm} />
          <TextField label="Body width (mm)" inputMode="numeric" value={f.bodyWidthMm} onChange={(e) => set('bodyWidthMm', e.target.value)} error={errors.bodyWidthMm} />
          <TextField label="Body height (mm)" inputMode="numeric" value={f.bodyHeightMm} onChange={(e) => set('bodyHeightMm', e.target.value)} error={errors.bodyHeightMm} />
          <TextField
            label="Gross vehicle weight (kg)" inputMode="numeric" value={f.gvwKg} onChange={(e) => set('gvwKg', e.target.value)} error={errors.gvwKg}
            hint="Laden, as on the RC. Route planning keeps a type out of a city's entry bans by it; empty means every ban binds it."
          />
        </div>
        <fieldset className="fieldset">
          <legend>Sold for</legend>
          {SERVICE_TYPES.map((s) => (
            <CheckField
              key={s}
              label={label(s)}
              checked={f.serviceTypes.includes(s)}
              onChange={(e) => set('serviceTypes', e.target.checked ? [...f.serviceTypes, s] : f.serviceTypes.filter((x) => x !== s))}
            />
          ))}
          {errors.serviceTypes && <div className="field-error">{errors.serviceTypes}</div>}
        </fieldset>
        <label className="field">
          <span>Photo for the booking app (PNG, JPEG or WebP; shown publicly)</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
          {errors.photo && <span className="field-error">{errors.photo}</span>}
        </label>
        {!creating && current.photoFileId && (
          <ActionButton action={() => api.patch<VehicleType>(`/vehicle-types/${current.code}`, { photoFileId: null }).then(setCurrent)} success="Photo removed">
            Remove the photo
          </ActionButton>
        )}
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

// ---------- carriers ----------

interface CarrierRow {
  code: string;
  adapterName: string;
  configured: boolean;
  name?: string;
  enabled?: boolean;
  partyId?: string;
  config?: Record<string, unknown>;
  hasWebhookSecret?: boolean;
  updatedAt?: string;
}

/** Third-party carriers (PRD CAR-1, CAR-2): which are switched on and their settings; staff hand orders to them from the order page. */
export function Carriers() {
  const user = useUser();
  const admin = can(user.role, 'carrier.manage');
  const [editing, setEditing] = useState<CarrierRow | null>(null);
  const query = useQuery({ queryKey: ['carriers'], queryFn: () => api.get<CarrierRow[]>('/carriers') });
  return (
    <>
      <PageHeader
        title="Carriers"
        sub="Courier partners an open order can be handed to when no own driver takes it. A carrier is paid like any supplier, with TDS, so its PAN is needed before it is switched on. Credentials are stored encrypted and shown masked."
      />
      <QueryView query={query} empty="This build carries no carrier adapters.">
        {(rows) => (
          <div className="stack">
            {rows.map((c) => (
              <Card
                key={c.code}
                title={c.name ?? c.adapterName}
                testId={`carrier-${c.code}`}
                actions={
                  admin && (
                    <button type="button" className="btn btn-small" onClick={() => setEditing(c)}>
                      {c.configured ? 'Edit' : 'Set up'}
                    </button>
                  )
                }
              >
                <p>
                  <Badge code={c.enabled ? 'ACTIVE' : c.configured ? 'SUSPENDED' : 'PENDING'} text={c.enabled ? 'Switched on' : c.configured ? 'Switched off' : 'Not set up'} />{' '}
                  <span className="mono small muted">{c.code}</span>
                </p>
                {c.configured && (
                  <>
                    <pre className="small pre-wrap">{JSON.stringify(c.config ?? {}, null, 2)}</pre>
                    <p className="muted small">
                      Webhook secret: {c.hasWebhookSecret ? 'set' : 'not set'} · Webhook address: <span className="mono">/api/v1/carriers/{c.code}/webhook</span> · Changed {fmtDateTime(c.updatedAt)}
                    </p>
                  </>
                )}
              </Card>
            ))}
          </div>
        )}
      </QueryView>
      {editing && <CarrierDialog carrier={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function CarrierDialog({ carrier, onClose }: { carrier: CarrierRow; onClose: () => void }) {
  const [f, setF] = useState<CarrierForm>({ name: carrier.name ?? '', enabled: carrier.enabled ?? false, config: editableConfig(carrier.config), webhookSecret: '', pan: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof CarrierForm, string>>>({});
  const save = useAction((body: object) => api.put(`/carriers/${carrier.code}`, body), { success: 'Carrier saved', onSuccess: onClose });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = carrierBody(f);
    setErrors(r.errors ?? {});
    if (r.body) save.run(r.body);
  };
  return (
    <Modal title={`${carrier.configured ? 'Edit' : 'Set up'} ${carrier.name ?? carrier.adapterName}`} onClose={onClose}>
      <form onSubmit={submit} noValidate className="stack">
        <TextField label="Name shown to staff" value={f.name} maxLength={100} placeholder={carrier.adapterName} onChange={(e) => setF({ ...f, name: e.target.value })} error={errors.name} />
        <TextAreaField
          label="Settings (JSON)"
          rows={8}
          className="input mono"
          value={f.config}
          onChange={(e) => setF({ ...f, config: e.target.value })}
          error={errors.config}
          hint="Type the API token again each time you save; it is shown masked and never sent back. See docs/CARRIERS.md for each carrier's settings."
        />
        <TextField label="Webhook secret (leave empty to keep the current one)" value={f.webhookSecret} maxLength={200} onChange={(e) => setF({ ...f, webhookSecret: e.target.value })} error={errors.webhookSecret} autoComplete="off" />
        <TextField label="Carrier's PAN (needed before switching on)" value={f.pan} maxLength={10} onChange={(e) => setF({ ...f, pan: e.target.value.toUpperCase() })} error={errors.pan} />
        <CheckField label="Switched on: staff and dispatch may hand orders to it" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />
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
