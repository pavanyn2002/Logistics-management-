import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { can } from '../lib/perm';
import type { ComplianceRule, OverrideRow, RuleSeverity } from '../lib/types';
import { ActionButton, Badge, ConfirmButton, ListCut, Notice, PageHeader, QueryView, Table } from '../ui';

function paramsText(params: Record<string, unknown>): string {
  const entries = Object.entries(params ?? {});
  return entries.length ? entries.map(([k, v]) => `${k}: ${String(v)}`).join(', ') : '—';
}

export function ComplianceRules() {
  const user = useUser();
  const editable = can(user.role, 'compliance.edit');
  const query = useQuery({ queryKey: ['compliance-rules'], queryFn: () => api.get<ComplianceRule[]>('/compliance/rules') });
  const patch = (code: string, body: { severity?: RuleSeverity; active?: boolean }) => () => api.patch(`/compliance/rules/${encodeURIComponent(code)}`, body);
  return (
    <>
      <PageHeader title="Compliance rules" sub="Checked every time a vehicle and driver are assigned. A failed “Blocks” rule stops the dispatch; a “Warning” is shown but allowed." />
      {!editable && <Notice>Only a compliance officer or an admin can change these rules.</Notice>}
      <QueryView query={query} empty="No rules are configured.">
        {(rules) => (
          <Table>
            <thead>
              <tr>
                <th>Rule</th>
                <th>What it checks</th>
                <th>Parameters</th>
                <th>If it fails</th>
                <th>State</th>
                {editable && <th />}
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.code} className={r.active ? undefined : 'row-muted'} data-testid={`rule-${r.code}`}>
                  <td className="mono">{r.code}</td>
                  <td>{r.description}</td>
                  <td className="small muted">{paramsText(r.params)}</td>
                  <td>
                    <Badge code={r.severity} text={r.severity === 'BLOCK' ? 'Blocks' : 'Warning'} />
                  </td>
                  <td>
                    <Badge code={r.active ? 'ACTIVE' : 'WITHDRAWN'} text={r.active ? 'On' : 'Off'} />
                  </td>
                  {editable && (
                    <td>
                      <div className="row-actions">
                        {/* Weakening a rule asks first; strengthening it does not. */}
                        {r.severity === 'BLOCK' ? (
                          <ConfirmButton label="Change to warning" title={`Stop ${r.code} from blocking dispatch?`} message={`“${r.description}” will only show a warning. Vehicles and drivers that fail it can be dispatched by anyone.`} confirmLabel="Change to warning" action={patch(r.code, { severity: 'WARN' })} success={`${r.code} now warns`} />
                        ) : (
                          <ActionButton action={patch(r.code, { severity: 'BLOCK' })} success={`${r.code} now blocks`}>
                            Change to block
                          </ActionButton>
                        )}
                        {r.active ? (
                          <ConfirmButton label="Turn off" title={`Turn off ${r.code}?`} message={`“${r.description}” will not be checked at all until it is turned on again.`} confirmLabel="Turn off" danger action={patch(r.code, { active: false })} success={`${r.code} turned off`} />
                        ) : (
                          <ActionButton action={patch(r.code, { active: true })} success={`${r.code} turned on`}>
                            Turn on
                          </ActionButton>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </QueryView>
    </>
  );
}

export function ComplianceOverrides() {
  const query = useQuery({ queryKey: ['compliance-overrides'], queryFn: () => api.list<OverrideRow>('/compliance/overrides') });
  return (
    <>
      <PageHeader title="Compliance overrides" sub="Trips dispatched although a blocking rule failed, with who allowed it and why." />
      <ListCut cutAt={query.data?.cutAt} advice="These are the latest." />
      <QueryView query={query} empty="No trip has been dispatched on an override.">
        {({ items: rows }) => (
          <Table>
            <thead>
              <tr>
                <th>Trip</th>
                <th>Vehicle</th>
                <th>Rules overridden</th>
                <th>Reason</th>
                <th>By</th>
                <th>When</th>
                <th>Trip status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`/trips/${r.id}`} className="mono">
                      {r.tripNo}
                    </Link>
                  </td>
                  <td className="mono">{r.vehicle.regNo}</td>
                  <td>{r.complianceOverride?.failedRules?.join(', ') ?? '—'}</td>
                  <td>{r.complianceOverride?.reason ?? '—'}</td>
                  <td>{r.complianceOverride?.byName ?? '—'}</td>
                  <td>{fmtDateTime(r.complianceOverride?.at ?? r.createdAt)}</td>
                  <td>
                    <Badge code={r.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </QueryView>
    </>
  );
}
