import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { API_KEY_HEADER, type ApiClientRow, type IssuedKey, activeKeys, issueKeyBlock } from '../lib/dispatch';
import { fmtAgo, fmtDate, textError } from '../lib/format';
import { EmbedPickerSection } from './EmbedPicker';
import { WebhooksSection } from './Webhooks';
import {
  ActionButton, Badge, Button, Card, ConfirmButton, CopyField, ErrorBanner, ListCut, Modal, Notice, PageHeader, PartyPicker, QueryView, Table, TextField,
  errs, useAction, useForm, type PickedParty,
} from '../ui';

function AddClient() {
  const blank = { name: '', customer: null as PickedParty | null };
  const form = useForm(blank, (v) => errs<typeof v>({ name: textError(v.name, 2, 120), customer: !v.customer && 'Choose the customer this platform books for' }));
  const create = useAction((v: typeof blank) => api.post<ApiClientRow>('/api-clients', { name: v.name.trim(), customerId: v.customer?.id }), {
    success: (c) => `${c.name} added. Issue it a key next.`,
    onSuccess: () => form.reset(blank),
  });
  return (
    <Card title="Add API client">
      <form noValidate onSubmit={form.submit(create.run)}>
        <div className="form-grid">
          <TextField label="Platform name" required value={form.values.name} onChange={(e) => form.set('name', e.target.value)} error={form.errors.name} maxLength={120} />
          <PartyPicker label="Books as customer" roles={['CUSTOMER']} activeOnly required value={form.values.customer} onChange={(c) => form.set('customer', c)} error={form.errors.customer} hint="Its orders are this customer's orders, priced from this customer's rate card." />
        </div>
        <ErrorBanner error={create.error} />
        <Button type="submit" className="btn btn-primary" pending={create.pending}>
          Add client
        </Button>
      </form>
    </Card>
  );
}

const ignore = () => undefined;

/** The key is shown once: only its hash is stored, so closing this dialog loses it for good. */
function ShowKey({ issued, client, onClose }: { issued: IssuedKey; client: string; onClose: () => void }) {
  return (
    // Escape and a click outside are ignored: closing by accident would lose the key.
    <Modal title="Copy the API key now" onClose={ignore}>
      <Notice tone="warn">
        <strong>This is the only time the key is shown.</strong> It is not stored, so it cannot be shown again. Copy it now and give it to {client} through a safe channel. If it is lost, revoke it and issue a new one.
      </Notice>
      <CopyField label={`Key “${issued.label}”`} value={issued.key} testId="issued-api-key" />
      <p className="muted small">
        The platform sends it in the <span className="mono">{API_KEY_HEADER}</span> header. Its prefix <span className="mono">{issued.prefix}</span> identifies it in the list.
      </p>
      <div className="modal-actions">
        <button type="button" className="btn btn-primary" onClick={onClose}>
          I have copied the key
        </button>
      </div>
    </Modal>
  );
}

function IssueKey({ client, onIssued }: { client: ApiClientRow; onIssued: (k: IssuedKey) => void }) {
  const blocked = issueKeyBlock(client);
  return (
    <ConfirmButton
      label="Issue key"
      title={`Issue a key to ${client.name}`}
      message={'Name the key after where it will be used (e.g. "production" or "staging"), so it can be revoked on its own later.'}
      confirmLabel="Issue key"
      reason={{ label: 'Key label', min: 2, max: 80 }}
      disabled={!client.active || !!blocked}
      action={(labelText) => api.post<IssuedKey>(`/api-clients/${client.id}/keys`, { label: labelText }).then(onIssued)}
    />
  );
}

function RenameClient({ client }: { client: ApiClientRow }) {
  return (
    <ConfirmButton
      label="Rename"
      title={`Rename ${client.name}`}
      confirmLabel="Save name"
      reason={{ label: 'New name (2 to 120 characters)', min: 2, max: 120 }}
      action={(name) => api.patch(`/api-clients/${client.id}`, { name })}
      success="Client renamed"
    />
  );
}

function ClientCard({ client, onIssued }: { client: ApiClientRow; onIssued: (k: IssuedKey, c: ApiClientRow) => void }) {
  const live = activeKeys(client).length;
  return (
    <Card
      title={
        <>
          {client.name} <Badge code={client.active ? 'ACTIVE' : 'SUSPENDED'} text={client.active ? 'Active' : 'Switched off'} />
        </>
      }
      actions={
        <div className="row-actions">
          <IssueKey client={client} onIssued={(k) => onIssued(k, client)} />
          <RenameClient client={client} />
          {client.active ? (
            <ConfirmButton label="Switch off" title={`Switch off ${client.name}?`} message="Every key of this client stops working at once. Orders already booked are not affected." confirmLabel="Switch off" danger action={() => api.patch(`/api-clients/${client.id}`, { active: false })} success={`${client.name} switched off`} />
          ) : (
            <ActionButton action={() => api.patch(`/api-clients/${client.id}`, { active: true })} success={`${client.name} switched on`}>
              Switch on
            </ActionButton>
          )}
        </div>
      }
    >
      <p className="muted small">
        Books as {client.customer.name} · added {fmtDate(client.createdAt)} · {live} active key{live === 1 ? '' : 's'}
      </p>
      {issueKeyBlock(client) && <Notice>{issueKeyBlock(client)}</Notice>}
      {!client.active && <Notice tone="warn">Switched off: its keys are refused. Switch it on to issue keys again.</Notice>}
      {client.keys.length === 0 ? (
        <p className="muted">No keys yet.</p>
      ) : (
        <Table>
          <thead>
            <tr>
              <th>Label</th>
              <th>Prefix</th>
              <th>Created</th>
              <th>Last used</th>
              <th>State</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {client.keys.map((k) => (
              <tr key={k.id} className={k.revokedAt ? 'row-muted' : undefined}>
                <td>{k.label}</td>
                <td className="mono">{k.prefix}</td>
                <td>{fmtDate(k.createdAt)}</td>
                <td>{k.lastUsedAt ? fmtAgo(k.lastUsedAt) : 'Never'}</td>
                <td>{k.revokedAt ? <Badge code="WITHDRAWN" text={`Revoked ${fmtDate(k.revokedAt)}`} /> : <Badge code="ACTIVE" text="Active" />}</td>
                <td>
                  {!k.revokedAt && (
                    <ConfirmButton label="Revoke" title={`Revoke key “${k.label}”?`} message={`Requests with the key starting ${k.prefix} are refused from now on. This cannot be undone.`} confirmLabel="Revoke key" danger action={() => api.post(`/api-clients/${client.id}/keys/${k.id}/revoke`, {})} success="Key revoked" />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <WebhooksSection clientId={client.id} />
      <EmbedPickerSection clientId={client.id} />
    </Card>
  );
}

export function ApiClients() {
  const query = useQuery({ queryKey: ['api-clients'], queryFn: () => api.list<ApiClientRow>('/api-clients') });
  const [shown, setShown] = useState<{ key: IssuedKey; client: string } | null>(null);
  return (
    <>
      <PageHeader title="API clients" sub="Booking platforms allowed to quote and book through the platform API. Each books as one customer and holds up to five live keys, so a key can be rotated without downtime." />
      <div className="stack">
        <AddClient />
        <QueryView query={query} empty="No API clients yet.">
          {({ items: clients }) => (
            <div className="stack">
              {clients.map((c) => (
                <ClientCard key={c.id} client={c} onIssued={(k, cl) => setShown({ key: k, client: cl.name })} />
              ))}
            </div>
          )}
        </QueryView>
        <ListCut cutAt={query.data?.cutAt} advice="These are the newest clients; older ones are not listed here." />
      </div>
      {shown && <ShowKey issued={shown.key} client={shown.client} onClose={() => setShown(null)} />}
    </>
  );
}
