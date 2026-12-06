import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { fmtAgo, fmtDateTime } from '../lib/format';
import {
  DELIVERY_BADGE, DELIVERY_TEXT, type DeliveryStatus, type IssuedEndpoint, ROTATION_OVERLAP_HOURS, WEBHOOK_EVENTS, WEBHOOK_EVENT_TEXT, type WebhookDelivery,
  type WebhookEndpoint, canRedeliver, endpointBody, endpointUrlError, eventsText, lastAnswer, oldSecretSigns,
} from '../lib/webhooks';
import {
  ActionButton, Badge, Button, CheckField, ConfirmButton, CopyField, ErrorBanner, Modal, Notice, Pagination, QueryView, SelectField, Table, TextField, errs, useAction, useForm,
} from '../ui';

const ignore = () => undefined;

/** The signing secret is shown once: only an encrypted copy is kept, which the console never reads back. */
function ShowSecret({ issued, onClose }: { issued: IssuedEndpoint; onClose: () => void }) {
  return (
    <Modal title="Copy the signing secret now" onClose={ignore}>
      <Notice tone="warn">
        <strong>This is the only time the secret is shown.</strong> The platform checks each event's <span className="mono">webhook-signature</span> header with it (the Standard Webhooks format). If it is lost, rotate it.
      </Notice>
      <CopyField label={`Secret for ${issued.url}`} value={issued.secret} testId="webhook-secret" />
      <div className="modal-actions">
        <button type="button" className="btn btn-primary" onClick={onClose}>I have copied the secret</button>
      </div>
    </Modal>
  );
}

function EventPicks({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="stack-tight">
      <legend className="small">Events to send (none ticked sends every event)</legend>
      {WEBHOOK_EVENTS.map((e) => (
        <CheckField key={e} label={WEBHOOK_EVENT_TEXT[e]} checked={value.includes(e)} onChange={(ev) => onChange(ev.target.checked ? [...value, e] : value.filter((x) => x !== e))} />
      ))}
    </fieldset>
  );
}

function AddEndpoint({ clientId, onIssued }: { clientId: string; onIssued: (e: IssuedEndpoint) => void }) {
  const blank = { url: '', events: [] as string[] };
  const form = useForm(blank, (v) => errs<typeof v>({ url: endpointUrlError(v.url) }));
  const add = useAction((v: typeof blank) => api.post<IssuedEndpoint>(`/api-clients/${clientId}/webhooks`, endpointBody(v.url, v.events)), {
    onSuccess: (e) => { form.reset(blank); onIssued(e); },
  });
  return (
    <form noValidate onSubmit={form.submit(add.run)} className="stack" data-testid="webhook-add">
      <TextField label="Webhook address" required placeholder="https://shop.example.in/hooks/logistics" value={form.values.url} onChange={(e) => form.set('url', e.target.value)} error={form.errors.url} maxLength={500} data-testid="webhook-url" />
      <EventPicks value={form.values.events} onChange={(v) => form.set('events', v)} />
      <ErrorBanner error={add.error} />
      <div><Button type="submit" className="btn btn-primary" pending={add.pending} data-testid="webhook-add-submit">Add webhook</Button></div>
    </form>
  );
}

function Deliveries({ clientId, endpoint }: { clientId: string; endpoint: WebhookEndpoint }) {
  const [status, setStatus] = useState<DeliveryStatus | ''>('');
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const query = useQuery({
    queryKey: ['webhook-deliveries', endpoint.id, status, page],
    queryFn: () => api.get<{ items: WebhookDelivery[]; total: number }>(`/api-clients/${clientId}/webhooks/${endpoint.id}/deliveries`, { status: status || undefined, page, pageSize }),
  });
  return (
    <div className="stack">
      <SelectField label="Show" value={status} onChange={(e) => { setStatus(e.target.value as DeliveryStatus | ''); setPage(1); }} placeholder="Every delivery"
        options={(Object.keys(DELIVERY_TEXT) as DeliveryStatus[]).map((s) => ({ value: s, label: DELIVERY_TEXT[s] }))} />
      <QueryView query={query} empty="Nothing sent to this address yet.">
        {(data) => (
          <>
            <Table>
              <thead>
                <tr><th>Event</th><th>Order</th><th>State</th><th>Tries</th><th>Last answer</th><th>When</th><th /></tr>
              </thead>
              <tbody>
                {data.items.map((d) => {
                  const order = d.event.payload.data?.order;
                  return (
                    <tr key={d.id} data-testid="webhook-delivery">
                      <td className="mono small">{d.event.type}</td>
                      <td>{order?.orderNo ?? '—'}{order?.externalRef ? <div className="muted small">{order.externalRef}</div> : null}</td>
                      <td><Badge code={DELIVERY_BADGE[d.status]} text={DELIVERY_TEXT[d.status]} /></td>
                      <td>{d.attempts}</td>
                      <td className="small">{lastAnswer(d)}</td>
                      <td className="small">{d.deliveredAt ? fmtDateTime(d.deliveredAt) : d.status === 'PENDING' && d.attempts > 0 ? `Next try ${fmtAgo(d.nextAttemptAt)}` : fmtDateTime(d.createdAt)}</td>
                      <td>
                        {canRedeliver(d) && (
                          <ActionButton action={() => api.post(`/webhook-deliveries/${d.id}/redeliver`, {})} success="Queued to send again">Send again</ActionButton>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            <Pagination page={page} pageSize={pageSize} total={data.total} onPage={setPage} />
          </>
        )}
      </QueryView>
    </div>
  );
}

function EndpointRow({ clientId, endpoint, onIssued }: { clientId: string; endpoint: WebhookEndpoint; onIssued: (e: IssuedEndpoint) => void }) {
  const [log, setLog] = useState(false);
  const [editing, setEditing] = useState(false);
  const [events, setEvents] = useState<string[]>(endpoint.events);
  const save = useAction(() => api.patch(`/api-clients/${clientId}/webhooks/${endpoint.id}`, { events: endpointBody(endpoint.url, events).events }), { success: 'Events saved', onSuccess: () => setEditing(false) });
  return (
    <div className="stack webhook-endpoint" data-testid="webhook-endpoint">
      <div className="row-between">
        <div>
          <div className="mono">{endpoint.url}</div>
          <div className="muted small">{eventsText(endpoint.events)} · <Badge code={endpoint.active ? 'ACTIVE' : 'SUSPENDED'} text={endpoint.active ? 'On' : 'Off'} /></div>
          {oldSecretSigns(endpoint, new Date()) && endpoint.previousSecretUntil && (
            <div className="muted small" data-testid="webhook-old-secret">The old secret also signs until {fmtDateTime(endpoint.previousSecretUntil)}.</div>
          )}
        </div>
        <div className="row-actions">
          <button type="button" className="btn btn-small" onClick={() => setLog(!log)} data-testid="webhook-log-toggle">{log ? 'Hide log' : 'Delivery log'}</button>
          <button type="button" className="btn btn-small" onClick={() => setEditing(!editing)}>Events</button>
          {endpoint.active && <ActionButton action={() => api.post(`/api-clients/${clientId}/webhooks/${endpoint.id}/test`, {})} success="Test event queued: see the log">Send test</ActionButton>}
          <ConfirmButton label="Rotate secret" title="Rotate the signing secret?" message={`Events are signed with the new secret and, for ${ROTATION_OVERLAP_HOURS} hours, the old one too: the platform switches to the new one within that time.`} confirmLabel="Rotate"
            action={() => api.post<IssuedEndpoint>(`/api-clients/${clientId}/webhooks/${endpoint.id}/rotate-secret`, {}).then(onIssued)} />
          <ConfirmButton label="Rotate now" title="Stop the old secret at once?" message="For a secret that leaked: events are signed with the new secret only, from now. The platform refuses them until it has switched." confirmLabel="Rotate now" danger
            action={() => api.post<IssuedEndpoint>(`/api-clients/${clientId}/webhooks/${endpoint.id}/rotate-secret`, { keepOldSecretHours: 0 }).then(onIssued)} />
          {endpoint.active ? (
            <ConfirmButton label="Switch off" title="Switch this webhook off?" message="It gets no new events, and events waiting for it are marked failed. Polling still works." confirmLabel="Switch off" danger action={() => api.patch(`/api-clients/${clientId}/webhooks/${endpoint.id}`, { active: false })} success="Webhook switched off" />
          ) : (
            <ActionButton action={() => api.patch(`/api-clients/${clientId}/webhooks/${endpoint.id}`, { active: true })} success="Webhook switched on">Switch on</ActionButton>
          )}
        </div>
      </div>
      {editing && (
        <form noValidate onSubmit={(e) => { e.preventDefault(); save.run(); }} className="stack">
          <EventPicks value={events} onChange={setEvents} />
          <ErrorBanner error={save.error} />
          <div><Button type="submit" className="btn btn-primary" pending={save.pending}>Save events</Button></div>
        </form>
      )}
      {log && <Deliveries clientId={clientId} endpoint={endpoint} />}
    </div>
  );
}

/** Where a platform's status events go (PRD CHN-4, STF-2), with the delivery log and "send again". */
export function WebhooksSection({ clientId }: { clientId: string }) {
  const query = useQuery({ queryKey: ['webhooks', clientId], queryFn: () => api.get<{ items: WebhookEndpoint[] }>(`/api-clients/${clientId}/webhooks`) });
  const [issued, setIssued] = useState<IssuedEndpoint | null>(null);
  const [adding, setAdding] = useState(false);
  return (
    <div className="stack" data-testid="webhooks">
      <div className="row-between">
        <h3>Status webhooks</h3>
        <button type="button" className="btn btn-small" onClick={() => setAdding(!adding)} data-testid="webhook-add-toggle">{adding ? 'Close' : 'Add webhook'}</button>
      </div>
      {adding && <AddEndpoint clientId={clientId} onIssued={(e) => { setIssued(e); setAdding(false); }} />}
      <QueryView query={query} empty="No webhooks: the platform can poll each order's events instead.">
        {(data) => <div className="stack">{data.items.map((e) => <EndpointRow key={e.id} clientId={clientId} endpoint={e} onIssued={setIssued} />)}</div>}
      </QueryView>
      {issued && <ShowSecret issued={issued} onClose={() => setIssued(null)} />}
    </div>
  );
}
