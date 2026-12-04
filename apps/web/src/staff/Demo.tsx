/** Admin → Demo (task L26): start and stop simulated drivers that take offers and drive trips through every step. */
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { DEMO_DEFAULT_DRIVERS, DEMO_MAX_DRIVERS, type DemoForm, type DemoStarted, type DemoStatus, demoBody, demoCounts, startedMessage } from '../lib/demo';
import { fmtDateTime, label } from '../lib/format';
import { Badge, Button, Card, ErrorBanner, PageHeader, QueryView, SelectField, Table, TextField, useAction } from '../ui';
import { useCities } from './Cities';
import { useVehicleTypes } from './Orders';

const DEMO_REFRESH_MS = 5_000;

export function DemoMode() {
  const query = useQuery({ queryKey: ['demo'], queryFn: () => api.get<DemoStatus>('/demo'), refetchInterval: DEMO_REFRESH_MS });
  return (
    <>
      <PageHeader
        title="Demo"
        sub="Simulated drivers go online around a city's centre, take dispatch offers and drive each trip through every step to the proof of delivery, through the same checks as a phone. For showing the platform and training staff, on an install with no real customers."
      />
      <QueryView query={query}>
        {(status) =>
          status.allowed ? (
            <DemoPanel status={status} />
          ) : (
            <p className="muted" data-testid="demo-not-allowed">
              Demo mode is switched off on this install. It is switched on with DEMO_MODE=true, only on an install with no real customers (docs/DEMO.md).
            </p>
          )
        }
      </QueryView>
    </>
  );
}

function DemoPanel({ status }: { status: DemoStatus }) {
  const cities = useCities();
  const types = useVehicleTypes();
  const [f, setF] = useState<DemoForm>({ drivers: String(DEMO_DEFAULT_DRIVERS), vehicleType: '', cityId: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof DemoForm, string>>>({});
  const start = useAction((body: object) => api.post<DemoStarted>('/demo/start', body), { success: startedMessage });
  const stop = useAction(() => api.post('/demo/stop', {}), { success: 'Demo drivers are offline' });
  const counts = demoCounts(status.drivers);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = demoBody(f);
    setErrors(r.errors);
    if (r.body) start.run(r.body);
  };
  const cityOptions = (cities.data ?? []).filter((c) => c.active && c.centreLat != null).map((c) => ({ value: c.id, label: c.name }));
  const typeOptions = (types.data ?? []).filter((t) => t.active).map((t) => ({ value: t.code, label: t.name }));
  return (
    <div className="stack">
      <Card title={status.running ? 'Running' : 'Stopped'} testId="demo-state">
        <p data-testid="demo-counts">
          <Badge code={status.running ? 'ACTIVE' : 'SUSPENDED'} text={status.running ? 'Running' : 'Stopped'} /> {counts.online} online · {counts.onTrip} on a trip · {status.drivers.length} demo drivers
        </p>
        {status.running && status.startedAt && (
          <p className="muted small">
            {label(status.vehicleType ?? '')} since {fmtDateTime(status.startedAt)}
          </p>
        )}
        <form onSubmit={submit} noValidate className="stack">
          <TextField label="Drivers" inputMode="numeric" value={f.drivers} onChange={(e) => setF({ ...f, drivers: e.target.value })} error={errors.drivers} hint={`1 to ${DEMO_MAX_DRIVERS}. Starting again with fewer takes the rest offline.`} />
          <SelectField label="Vehicle type" value={f.vehicleType} options={typeOptions} placeholder="Two-wheeler" onChange={(e) => setF({ ...f, vehicleType: e.target.value })} />
          <SelectField label="City" value={f.cityId} options={cityOptions} placeholder="The first city with a centre point" onChange={(e) => setF({ ...f, cityId: e.target.value })} />
          <ErrorBanner error={start.error ?? stop.error} />
          <div className="modal-actions">
            {(status.running || counts.online > 0) && (
              <Button type="button" className="btn" pending={stop.pending} onClick={() => stop.run(undefined)}>
                Stop
              </Button>
            )}
            <Button type="submit" className="btn btn-primary" pending={start.pending}>
              {status.running ? 'Restart' : 'Start'}
            </Button>
          </div>
        </form>
        <p className="muted small">
          Book an order in the city (with auto-dispatch on in Settings → dispatch) and a demo driver takes it within a few seconds. Demo drivers' numbers start 555 and their vehicles KA00DM; to everything else (reports, payouts, lists) they are ordinary drivers, and staff can assign them by hand.
        </p>
      </Card>
      {status.drivers.length > 0 && (
        <Table>
          <thead>
            <tr>
              <th>Driver</th>
              <th>Online</th>
              <th>Trip</th>
              <th>Position</th>
            </tr>
          </thead>
          <tbody data-testid="demo-drivers">
            {status.drivers.map((d) => (
              <tr key={d.partyId}>
                <td>
                  <Link to={`/parties/${d.partyId}`}>{d.name}</Link>
                </td>
                <td>{d.online ? 'Yes' : 'No'}</td>
                <td>{d.trip ? <Link to={`/trips/${d.trip.id}`}>{`${d.trip.tripNo} · ${label(d.trip.status)}`}</Link> : <span className="muted">—</span>}</td>
                <td className="mono small">{d.position ? `${d.position.lat.toFixed(4)}, ${d.position.lng.toFixed(4)}` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
