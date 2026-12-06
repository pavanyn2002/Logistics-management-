import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { fmtDate, fmtDateTime, label } from '../lib/format';
import { DEACTIVATION_STATUSES, type Deactivation, deactivationActions, groundText, issuedBy } from '../lib/gig';
import { can } from '../lib/perm';
import type { Page } from '../lib/types';
import { Badge, CheckField, ConfirmButton, PageHeader, Pagination, QueryView, Table, useListParams } from '../ui';

const STATUS_TONE: Record<string, string> = { NOTICE: 'PENDING', IN_EFFECT: 'SUSPENDED', WITHDRAWN: 'WITHDRAWN', REVERSED: 'ACTIVE' };
const STATUS_TEXT: Record<string, string> = { NOTICE: 'Notice given', IN_EFFECT: 'In effect', WITHDRAWN: 'Withdrawn', REVERSED: 'Reversed on appeal' };

export const DeactivationBadge = ({ status }: { status: string }) => <Badge code={STATUS_TONE[status] ?? status} text={STATUS_TEXT[status] ?? label(status)} />;

/** The actions a deactivation offers, by its status; the API stays the judge (e.g. 409 SAME_PERSON shows in the dialog). */
export function DeactivationActions({ d }: { d: Deactivation }) {
  const user = useUser();
  const actions = deactivationActions(d);
  const mine = issuedBy(d, user.id);
  const who = d.party?.name ?? 'the driver';
  const decideNote = mine ? 'You issued this notice, so the API will refuse your decision: someone else must decide the appeal.' : undefined;
  return (
    <div className="row-actions">
      {actions.recordAppeal && (
        <ConfirmButton
          label="Record appeal"
          title={`Record ${who}'s appeal`}
          message="Write down the appeal the driver made by phone, in writing or in person (a suspended driver cannot sign in). It holds a notice until it is decided."
          confirmLabel="Record appeal"
          reason={{ label: "The driver's appeal, in their words (10 to 3000 characters)", min: 10, max: 3000 }}
          action={(text) => api.post(`/deactivations/${d.id}/appeal`, { text })}
          success="Appeal recorded"
        />
      )}
      {actions.decideAppeal && (
        <>
          <ConfirmButton
            label="Reverse"
            title={`Reverse the deactivation of ${who}?`}
            message={decideNote ?? 'The appeal succeeds: the notice is closed and the driver can work again. They are told.'}
            confirmLabel="Reverse"
            reason={{ label: 'Decision note sent to the driver (10 to 2000 characters)', min: 10, max: 2000 }}
            action={(note) => api.post(`/deactivations/${d.id}/appeal-decision`, { reverse: true, note })}
            success="Appeal decided: reversed"
          />
          <ConfirmButton
            label="Uphold"
            title={`Uphold the deactivation of ${who}?`}
            message={decideNote ?? 'The appeal fails: a notice takes effect on its date (at once if the date has passed). The driver is told.'}
            confirmLabel="Uphold"
            danger
            reason={{ label: 'Decision note sent to the driver (10 to 2000 characters)', min: 10, max: 2000 }}
            action={(note) => api.post(`/deactivations/${d.id}/appeal-decision`, { reverse: false, note })}
            success="Appeal decided: upheld"
          />
        </>
      )}
      {actions.withdraw && (
        <ConfirmButton
          label="Withdraw"
          title={`Withdraw the notice to ${who}?`}
          message="The notice is closed. A driver suspended by it is made active again."
          confirmLabel="Withdraw notice"
          danger
          reason={{ label: 'Why it is withdrawn (5 to 1000 characters)', min: 5, max: 1000 }}
          action={(note) => api.post(`/deactivations/${d.id}/withdraw`, { note })}
          success="Notice withdrawn"
        />
      )}
    </div>
  );
}

export function DeactivationsTable({ items, showDriver, canAct }: { items: Deactivation[]; showDriver: boolean; canAct: boolean }) {
  return (
    <Table>
      <thead>
        <tr>
          {showDriver && <th>Driver</th>}
          <th>Ground and reasons</th>
          <th>Notice</th>
          <th>Takes effect</th>
          <th>Status</th>
          <th>Appeal</th>
          {canAct && <th />}
        </tr>
      </thead>
      <tbody>
        {items.map((d) => (
          <tr key={d.id}>
            {showDriver && <td>{d.party ? <Link to={`/parties/${d.partyId}`}>{d.party.name}</Link> : '—'}</td>}
            <td>
              <strong>{groundText(d.ground)}</strong>
              <div className="small">{d.reasons}</div>
            </td>
            <td>{fmtDateTime(d.noticeAt)}</td>
            <td>
              {d.immediate ? 'At once' : fmtDate(d.effectiveAt)}
              {d.status === 'NOTICE' && d.appealAt && !d.appealDecidedAt && <div className="muted small">Held until the appeal is decided</div>}
            </td>
            <td>
              <DeactivationBadge status={d.status} />
              {d.closedNote && <div className="muted small">{d.closedNote}</div>}
            </td>
            <td className="small">
              {!d.appealAt ? (
                '—'
              ) : (
                <>
                  <div>
                    {fmtDate(d.appealAt)}
                    {d.appealCapturedById ? ' (recorded by staff)' : ' (by the driver)'}: {d.appealText}
                  </div>
                  {d.appealDecidedAt ? (
                    <div>
                      <Badge code={d.appealDecision === 'REVERSED' ? 'ACTIVE' : 'REJECTED'} text={d.appealDecision === 'REVERSED' ? 'Reversed' : 'Upheld'} /> {d.appealNote}
                    </div>
                  ) : (
                    <Badge code="PENDING" text="Waiting for a decision" />
                  )}
                </>
              )}
            </td>
            {canAct && (
              <td>
                <DeactivationActions d={d} />
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export function Deactivations() {
  const user = useUser();
  const p = useListParams(50);
  const status = p.get('status');
  const appealPending = p.get('appealPending');
  const query = useQuery({
    queryKey: ['deactivations', status, appealPending, p.page],
    queryFn: () => api.get<Page<Deactivation>>('/deactivations', { status, appealPending, page: p.page, pageSize: p.pageSize }),
    placeholderData: (prev) => prev,
  });
  return (
    <>
      <PageHeader
        title="Driver deactivations"
        sub="Notices to platform drivers on a listed ground, with written reasons, the notice period in the gig settings (14 days by default, as the Act requires; at once only for harm to people) and an appeal decided by someone other than the issuer. Issue a notice from the driver's page."
      />
      <div className="filters">
        <select className="input" aria-label="Status" value={status} onChange={(e) => p.set('status', e.target.value)}>
          <option value="">All statuses</option>
          {DEACTIVATION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_TEXT[s]}
            </option>
          ))}
        </select>
        <CheckField label="Appeal waiting for a decision" checked={appealPending === 'true'} onChange={(e) => p.set('appealPending', e.target.checked ? 'true' : '')} />
      </div>
      <QueryView query={query} empty={status || appealPending ? 'No notices match these filters.' : 'No deactivation notices.'}>
        {(data) => (
          <>
            <DeactivationsTable items={data.items} showDriver canAct={can(user.role, 'deactivation.manage')} />
            <Pagination page={p.page} pageSize={p.pageSize} total={data.total} onPage={p.setPage} />
          </>
        )}
      </QueryView>
    </>
  );
}
