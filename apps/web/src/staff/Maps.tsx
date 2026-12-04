/** Maps in the console (task L17): the provider's settings and the live view of trips on the road. */
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, Suspense, lazy, useState } from 'react';
import { Link } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { editableConfig } from '../lib/console';
import { fmtDateTime, label } from '../lib/format';
import { type LiveView, type MapsForm, type MapsProviderRow, RISK_BADGE, RISK_TEXT, mapsBody, minutesAgo, riskCounts, usableTiles } from '../lib/maps';
import { can } from '../lib/perm';
import { Badge, Button, Card, CheckField, ErrorBanner, Modal, PageHeader, QueryView, Table, TextAreaField, TextField, useAction } from '../ui';

const LiveMapCanvas = lazy(() => import('./LiveMapCanvas'));
const LIVE_REFRESH_MS = 15_000;

// ---------- Admin → Maps ----------

export function MapsProviders() {
  const user = useUser();
  const admin = can(user.role, 'maps.manage');
  const [editing, setEditing] = useState<MapsProviderRow | null>(null);
  const query = useQuery({ queryKey: ['maps-providers'], queryFn: () => api.get<MapsProviderRow[]>('/maps/providers') });
  return (
    <>
      <PageHeader
        title="Maps"
        sub="The maps provider gives road distance and time for quotes, address search in the booking app, and road time left on the live view. One provider is switched on at a time. Without one, quotes use the straight-line estimate and customers share a point instead of searching. Credentials are stored encrypted and shown masked."
      />
      <QueryView query={query} empty="This build carries no maps adapters.">
        {(rows) => (
          <div className="stack">
            {rows.map((p) => (
              <Card
                key={p.code}
                title={p.name ?? p.adapterName}
                testId={`maps-${p.code}`}
                actions={
                  admin && (
                    <button type="button" className="btn btn-small" onClick={() => setEditing(p)}>
                      {p.configured ? 'Edit' : 'Set up'}
                    </button>
                  )
                }
              >
                <p>
                  <Badge code={p.enabled ? 'ACTIVE' : p.configured ? 'SUSPENDED' : 'PENDING'} text={p.enabled ? 'Switched on' : p.configured ? 'Switched off' : 'Not set up'} />{' '}
                  <span className="mono small muted">{p.code}</span>
                  {p.code === 'test' && <span className="muted small"> · Test provider: roads from straight lines and a few Bengaluru places; not offered in production</span>}
                </p>
                {p.configured && (
                  <>
                    <pre className="small pre-wrap">{JSON.stringify(p.config ?? {}, null, 2)}</pre>
                    <p className="muted small">Changed {fmtDateTime(p.updatedAt)}</p>
                  </>
                )}
              </Card>
            ))}
          </div>
        )}
      </QueryView>
      {editing && <MapsDialog provider={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function MapsDialog({ provider, onClose }: { provider: MapsProviderRow; onClose: () => void }) {
  const [f, setF] = useState<MapsForm>({ name: provider.name ?? '', enabled: provider.enabled ?? false, config: editableConfig(provider.config) });
  const [errors, setErrors] = useState<Partial<Record<keyof MapsForm, string>>>({});
  const save = useAction((body: object) => api.put(`/maps/providers/${provider.code}`, body), { success: 'Maps provider saved', onSuccess: onClose });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = mapsBody(f);
    setErrors(r.errors ?? {});
    if (r.body) save.run(r.body);
  };
  return (
    <Modal title={`${provider.configured ? 'Edit' : 'Set up'} ${provider.name ?? provider.adapterName}`} onClose={onClose}>
      <form onSubmit={submit} noValidate className="stack">
        <TextField label="Name shown to staff" value={f.name} maxLength={100} placeholder={provider.adapterName} onChange={(e) => setF({ ...f, name: e.target.value })} error={errors.name} />
        <TextAreaField
          label="Settings (JSON)"
          rows={6}
          className="input mono"
          value={f.config}
          onChange={(e) => setF({ ...f, config: e.target.value })}
          error={errors.config}
          hint='Mappls: {"accessToken": "<static key>", "truckProfile": true}. Type the key again each time you save; it is shown masked. See docs/MAPS.md.'
        />
        <CheckField label="Switched on: quotes, address search and the live view use it" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />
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

// ---------- Operations → Live map ----------

export function LiveTrips() {
  const query = useQuery({ queryKey: ['trips-live'], queryFn: () => api.get<LiveView>('/trips/live'), refetchInterval: LIVE_REFRESH_MS });
  return (
    <>
      <PageHeader title="Live map" sub="Trips on the road, the most at risk of being late first. Refreshed every 15 seconds." />
      <QueryView query={query}>
        {(view) => {
          const counts = riskCounts(view.trips);
          const now = new Date(view.at);
          return (
            <div className="stack">
              <p data-testid="live-counts">
                <Badge code={RISK_BADGE.HIGH.code} text={`${counts.HIGH} late`} /> <Badge code={RISK_BADGE.MEDIUM.code} text={`${counts.MEDIUM} at risk`} />{' '}
                <Badge code={RISK_BADGE.OK.code} text={`${counts.OK} on time`} />
              </p>
              {usableTiles(view.tiles.url) ? (
                <Suspense fallback={<p className="muted">Loading the map…</p>}>
                  <LiveMapCanvas trips={view.trips} tiles={view.tiles} />
                </Suspense>
              ) : (
                <p className="muted small" data-testid="live-no-tiles">
                  No map tiles are set (Settings → maps.tileUrl, an https address with {'{z}/{x}/{y}'}), so the trips are listed without a map.
                </p>
              )}
              {view.trips.length === 0 ? (
                <p className="muted">No trips on the road.</p>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <th>Risk</th>
                      <th>Trip</th>
                      <th>Status</th>
                      <th>Vehicle and driver</th>
                      <th>Last seen</th>
                      <th>Due</th>
                      <th>Alerts</th>
                    </tr>
                  </thead>
                  <tbody data-testid="live-trips">
                    {view.trips.map((t) => {
                      const seen = minutesAgo(t.position?.at ?? null, now);
                      return (
                        <tr key={t.tripId} data-testid={`live-${t.tripNo}`} data-risk={t.risk.level}>
                          <td>
                            <Badge code={RISK_BADGE[t.risk.level].code} text={RISK_BADGE[t.risk.level].text} />
                            {t.risk.reasons.map((r) => (
                              <div key={r} className="small muted">
                                {RISK_TEXT[r]}
                              </div>
                            ))}
                          </td>
                          <td>
                            <Link to={`/trips/${t.tripId}`}>{t.tripNo}</Link>
                            <div className="small muted">
                              {t.orderNo} · {t.customer}
                            </div>
                          </td>
                          <td>{label(t.status)}</td>
                          <td>
                            {t.vehicleRegNo ?? label(t.vehicleType)}
                            {t.driver && (
                              <div className="small muted">
                                {t.driver.name}
                                {t.driver.phone && ` · ${t.driver.phone}`}
                              </div>
                            )}
                          </td>
                          <td>{seen == null ? <span className="muted">Never</span> : `${seen} min ago`}</td>
                          <td>
                            {t.status === 'ASSIGNED' ? `Pickup ${fmtDateTime(t.reportingAt)}` : t.deliverBy ? `Deliver ${fmtDateTime(t.deliverBy)}` : '—'}
                            {t.etaAt && <div className="small muted">Arrives about {fmtDateTime(t.etaAt)}</div>}
                          </td>
                          <td className="num">{t.openAlerts > 0 ? <Link to="/alerts">{t.openAlerts}</Link> : '0'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
              )}
            </div>
          );
        }}
      </QueryView>
    </>
  );
}
