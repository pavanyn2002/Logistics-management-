import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { type ChangeRequest, type ChangeStatus, KIND_TEXT, canDecide } from '../lib/approvals';
import { fmtDateTime, label } from '../lib/format';
import type { AppSettings } from '../lib/types';
import { Badge, Card, ConfirmButton, ListCut, PageHeader, QueryView, SelectField, Table } from '../ui';

const STATUSES: { value: ChangeStatus | ''; label: string }[] = [
  { value: 'PENDING', label: 'Waiting' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'REJECTED', label: 'Refused' },
  { value: 'WITHDRAWN', label: 'Withdrawn' },
  { value: '', label: 'All' },
];

/**
 * Changes to bank details, rate cards and named settings that wait for a second person (task L45). Whoever asked
 * cannot decide; an approver role (Settings → approvals) approves, applying the change, or refuses with a reason.
 */
export function Approvals() {
  const user = useUser();
  const [status, setStatus] = useState<ChangeStatus | ''>('PENDING');
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<AppSettings>('/settings') });
  const query = useQuery({ queryKey: ['approvals', status], queryFn: () => api.list<ChangeRequest>(`/approvals${status ? `?status=${status}` : ''}`) });
  const roles = (settings.data?.approvals?.approverRoles as string[] | undefined) ?? [];
  return (
    <>
      <PageHeader title="Approvals" sub={`Bank details, rate cards, compliance rules and the settings named in Settings → approvals change only when someone other than the person who asked approves. Approvers: ${roles.map((r) => label(r)).join(', ') || '…'}.`} />
      <Card title="Changes" testId="approvals">
        <SelectField label="Show" options={STATUSES} value={status} onChange={(e) => setStatus(e.target.value as ChangeStatus | '')} data-testid="approvals-status" />
        <QueryView query={query} empty={status === 'PENDING' ? 'Nothing is waiting for approval.' : 'No changes.'}>
          {({ items: rows }) => (
            <Table>
              <thead>
                <tr>
                  <th>Change</th>
                  <th>Asked by</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <strong>{KIND_TEXT[c.kind]}</strong>
                      <div>{c.summary}</div>
                    </td>
                    <td>{c.requestedBy.name}<div className="muted small">{label(c.requestedBy.role)} · {fmtDateTime(c.createdAt)}</div></td>
                    <td>
                      <Badge code={c.status} text={label(c.status)} />
                      {c.decidedBy && <div className="muted small">{c.decidedBy.name}{c.decidedAt ? ` · ${fmtDateTime(c.decidedAt)}` : ''}</div>}
                      {c.note && <div className="small">{c.note}</div>}
                    </td>
                    <td className="row">
                      {canDecide(user, c, roles) && (
                        <>
                          <ConfirmButton label="Approve" title="Approve this change?" message={`${c.summary}. It applies at once.`} confirmLabel="Approve"
                            className="btn btn-small btn-primary" action={() => api.post(`/approvals/${c.id}/approve`, {})} success="Change approved and applied" />
                          <ConfirmButton label="Refuse" title="Refuse this change?" message={c.summary} confirmLabel="Refuse" danger reason={{ label: 'Why it is refused', max: 300 }}
                            action={(note) => api.post(`/approvals/${c.id}/reject`, { note })} success="Change refused" />
                        </>
                      )}
                      {c.status === 'PENDING' && (c.requestedBy.id === user.id || user.role === 'ADMIN') && (
                        <ConfirmButton label="Withdraw" title="Withdraw this change?" message={c.summary} confirmLabel="Withdraw"
                          action={() => api.post(`/approvals/${c.id}/withdraw`, {})} success="Change withdrawn" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </QueryView>
        <ListCut cutAt={query.data?.cutAt} advice="These are the latest; choose a status above to find an older one." />
      </Card>
    </>
  );
}
