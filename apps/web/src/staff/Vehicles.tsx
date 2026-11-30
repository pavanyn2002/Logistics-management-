import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { RE, fmtDate, intError, label, textError } from '../lib/format';
import { can } from '../lib/perm';
import type { Page, Vehicle, VehicleDetail as VehicleDetailData, VehicleListItem } from '../lib/types';
import {
  ActionButton, Badge, Button, Card, CheckField, ConfirmButton, ErrorBanner, Info, Notice, PageHeader, Pagination, PartyPicker, QueryView, SearchInput, SelectField, Table, TextField,
  errs, useAction, useForm, useListParams, type PickedParty,
} from '../ui';
import { DocumentsPanel } from './Documents';
import { useVehicleTypes } from './Orders';

const yesNo = (v: boolean) => (v ? 'Yes' : 'No');

export function VehiclesList() {
  const user = useUser();
  const p = useListParams();
  const status = p.get('status');
  const q = p.get('q');
  const query = useQuery({
    queryKey: ['vehicles', status, q, p.page],
    queryFn: () => api.get<Page<VehicleListItem>>('/vehicles', { status, q, page: p.page, pageSize: p.pageSize }),
    placeholderData: (prev) => prev,
  });
  return (
    <>
      <PageHeader
        title="Vehicles"
        actions={
          can(user.role, 'vehicle.create') && (
            <Link to="/vehicles/new" className="btn btn-primary">
              New vehicle
            </Link>
          )
        }
      />
      <div className="filters">
        <SearchInput label="Search vehicles" placeholder="Registration number" value={q} onChange={(v) => p.set('q', v)} />
        <select className="input" aria-label="Status" value={status} onChange={(e) => p.set('status', e.target.value)}>
          <option value="">All statuses</option>
          {['PENDING', 'ACTIVE', 'SUSPENDED'].map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </select>
      </div>
      <QueryView query={query} empty={status || q ? 'No vehicles match these filters.' : 'No vehicles yet. Add an owner first, then the vehicle.'}>
        {(data) => (
          <>
            <Table>
              <thead>
                <tr>
                  <th>Registration</th>
                  <th>Owner</th>
                  <th>Type</th>
                  <th className="num">Payload (kg)</th>
                  <th>GPS</th>
                  <th>FASTag</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <Link to={`/vehicles/${v.id}`} className="mono">
                        {v.regNo}
                      </Link>
                    </td>
                    <td>
                      <Link to={`/parties/${v.owner.id}`}>{v.owner.name}</Link>
                    </td>
                    <td>{v.vehicleType}</td>
                    <td className="num">{v.payloadKg.toLocaleString('en-IN')}</td>
                    <td>{yesNo(v.hasGps)}</td>
                    <td>{yesNo(v.fastagActive)}</td>
                    <td>
                      <Badge code={v.status} />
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

interface VehicleForm {
  regNo: string;
  owner: PickedParty | null;
  vehicleType: string;
  gvwKg: string;
  payloadKg: string;
  fuel: string;
  hasGps: boolean;
  gpsAis140: boolean;
  fastagActive: boolean;
  currentCity: string;
}

export function VehicleNew() {
  const navigate = useNavigate();
  const types = useVehicleTypes();
  const typeByCode = new Map((types.data ?? []).map((t) => [t.code, t]));
  const form = useForm<VehicleForm>({ regNo: '', owner: null, vehicleType: '', gvwKg: '', payloadKg: '', fuel: '', hasGps: false, gpsAis140: false, fastagActive: false, currentCity: '' }, (v) => {
    const payload = v.payloadKg ? Number(v.payloadKg) : typeByCode.get(v.vehicleType)?.payloadKg;
    return errs<VehicleForm>({
      regNo: !v.regNo.trim() ? 'Enter the registration number' : !RE.regNo.test(v.regNo.trim()) && 'Not a valid registration number, e.g. MH12AB1234',
      owner: !v.owner && 'Choose the owner',
      vehicleType: !v.vehicleType && 'Choose a vehicle type',
      gvwKg: intError(v.gvwKg, 500, 100000) ?? (payload !== undefined && /^\d+$/.test(v.gvwKg) && payload >= Number(v.gvwKg) ? `Gross weight must be more than the payload (${payload.toLocaleString('en-IN')} kg)` : undefined),
      payloadKg: intError(v.payloadKg, 100, 80000, false),
      fuel: textError(v.fuel, 0, 20, false),
      currentCity: textError(v.currentCity, 0, 80, false),
    });
  });
  const v = form.values;
  const create = useAction(
    (f: VehicleForm) =>
      api.post<Vehicle>('/vehicles', {
        regNo: f.regNo.trim().toUpperCase(),
        ownerId: f.owner?.id,
        vehicleType: f.vehicleType,
        gvwKg: Number(f.gvwKg),
        ...(f.payloadKg ? { payloadKg: Number(f.payloadKg) } : {}),
        ...(f.fuel.trim() ? { fuel: f.fuel.trim() } : {}),
        ...(f.currentCity.trim() ? { currentCity: f.currentCity.trim() } : {}),
        hasGps: f.hasGps,
        gpsAis140: f.hasGps && f.gpsAis140,
        fastagActive: f.fastagActive,
      }),
    { success: (veh) => `Vehicle ${veh.regNo} added`, onSuccess: (veh) => navigate(`/vehicles/${veh.id}`) },
  );
  const typeOptions = (types.data ?? []).map((t) => ({ value: t.code, label: `${t.name} · ${t.payloadKg.toLocaleString('en-IN')} kg` }));
  return (
    <>
      <PageHeader title="New vehicle" sub={<Link to="/vehicles">← Vehicles</Link>} />
      <form noValidate className="stack" onSubmit={form.submit(create.run)}>
        <Card title="Vehicle">
          <div className="form-grid">
            <TextField label="Registration number" required value={v.regNo} onChange={(e) => form.set('regNo', e.target.value.toUpperCase())} error={form.errors.regNo} maxLength={15} placeholder="MH12AB1234" />
            <SelectField label="Vehicle type" required options={typeOptions} placeholder={types.isPending ? 'Loading…' : 'Choose…'} value={v.vehicleType} onChange={(e) => form.set('vehicleType', e.target.value)} error={form.errors.vehicleType} />
            <div className="span-2">
              <PartyPicker label="Owner" roles={['OWNER', 'AGENCY']} required value={v.owner} onChange={(o) => form.set('owner', o)} error={form.errors.owner} />
            </div>
            <TextField label="Gross vehicle weight (kg)" required inputMode="numeric" value={v.gvwKg} onChange={(e) => form.set('gvwKg', e.target.value)} error={form.errors.gvwKg} hint="GVW as on the registration certificate." />
            <TextField label="Payload (kg)" inputMode="numeric" value={v.payloadKg} onChange={(e) => form.set('payloadKg', e.target.value)} error={form.errors.payloadKg} hint={typeByCode.get(v.vehicleType) ? `Blank uses the type's ${typeByCode.get(v.vehicleType)?.payloadKg.toLocaleString('en-IN')} kg.` : 'Blank uses the payload of the vehicle type.'} />
            <TextField label="Fuel" value={v.fuel} onChange={(e) => form.set('fuel', e.target.value)} error={form.errors.fuel} maxLength={20} placeholder="Diesel / CNG / EV" />
            <TextField label="Current city" value={v.currentCity} onChange={(e) => form.set('currentCity', e.target.value)} error={form.errors.currentCity} maxLength={80} />
            <div className="checks span-2 checks-row">
              <CheckField label="GPS fitted" checked={v.hasGps} onChange={(e) => form.set('hasGps', e.target.checked)} />
              {v.hasGps && <CheckField label="GPS is AIS-140 certified" checked={v.gpsAis140} onChange={(e) => form.set('gpsAis140', e.target.checked)} />}
              <CheckField label="FASTag active" checked={v.fastagActive} onChange={(e) => form.set('fastagActive', e.target.checked)} />
            </div>
          </div>
          <ErrorBanner error={types.error} onRetry={() => void types.refetch()} />
        </Card>
        <ErrorBanner error={create.error} />
        <div className="form-actions">
          <Link to="/vehicles" className="btn">
            Cancel
          </Link>
          <Button type="submit" className="btn btn-primary" pending={create.pending}>
            Create vehicle
          </Button>
        </div>
      </form>
    </>
  );
}

function Flags({ vehicle }: { vehicle: VehicleDetailData }) {
  const patch = (body: Partial<Vehicle>) => () => api.patch(`/vehicles/${vehicle.id}`, body);
  return (
    <div className="row-actions">
      <ActionButton action={patch({ fastagActive: !vehicle.fastagActive })} success="FASTag updated">
        {vehicle.fastagActive ? 'Mark FASTag inactive' : 'Mark FASTag active'}
      </ActionButton>
      <ActionButton action={patch({ hasGps: !vehicle.hasGps })} success="GPS updated">
        {vehicle.hasGps ? 'Mark GPS removed' : 'Mark GPS fitted'}
      </ActionButton>
    </div>
  );
}

export function VehicleDetail() {
  const { id = '' } = useParams();
  const user = useUser();
  const query = useQuery({ queryKey: ['vehicle', id], queryFn: () => api.get<VehicleDetailData>(`/vehicles/${id}`) });
  return (
    <QueryView query={query}>
      {(v) => {
        const canStatus = can(user.role, 'vehicle.status');
        return (
          <>
            <PageHeader
              title={
                <>
                  <span className="mono">{v.regNo}</span> <Badge code={v.status} testId="vehicle-status" />
                </>
              }
              sub={
                <>
                  <Link to="/vehicles">← Vehicles</Link> · {v.vehicleType}
                </>
              }
              actions={
                <>
                  {canStatus && v.status !== 'ACTIVE' && (
                    <ActionButton className="btn btn-primary" action={() => api.post(`/vehicles/${v.id}/status`, { status: 'ACTIVE' })} success={`${v.regNo} activated`}>
                      Activate
                    </ActionButton>
                  )}
                  {canStatus && v.status !== 'SUSPENDED' && (
                    <ConfirmButton label="Suspend" title={`Suspend ${v.regNo}?`} message="The vehicle will not be offered for new orders until it is activated again." confirmLabel="Suspend" danger className="btn btn-danger" action={() => api.post(`/vehicles/${v.id}/status`, { status: 'SUSPENDED' })} success={`${v.regNo} suspended`} />
                  )}
                </>
              }
            />
            <div className="stack">
              {v.status === 'PENDING' && <Notice tone="warn">This vehicle is pending. Add and verify its documents, then activate it so it can be found for orders.</Notice>}
              <Card title="Details">
                <dl className="info-grid">
                  <Info label="Owner">
                    <Link to={`/parties/${v.owner.id}`}>{v.owner.name}</Link>
                    {v.owner.phone && (
                      <div>
                        <a href={`tel:${v.owner.phone}`}>{v.owner.phone}</a>
                      </div>
                    )}
                  </Info>
                  <Info label="Gross vehicle weight">{v.gvwKg.toLocaleString('en-IN')} kg</Info>
                  <Info label="Payload">{v.payloadKg.toLocaleString('en-IN')} kg</Info>
                  <Info label="Fuel">{v.fuel ?? '—'}</Info>
                  <Info label="GPS">
                    {yesNo(v.hasGps)}
                    {v.hasGps && v.gpsAis140 ? ' · AIS-140' : ''}
                  </Info>
                  <Info label="FASTag active">{yesNo(v.fastagActive)}</Info>
                  <Info label="Current city">{v.currentCity ?? '—'}</Info>
                  <Info label="Added">{fmtDate(v.createdAt)}</Info>
                </dl>
                {can(user.role, 'vehicle.create') && <Flags vehicle={v} />}
              </Card>
              <DocumentsPanel documents={v.documents} subject={{ vehicleId: v.id }} />
            </div>
          </>
        );
      }}
    </QueryView>
  );
}
