import { useQuery } from '@tanstack/react-query';
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { daysUntil, fmtAgo, fmtDate, fmtDateTime, label } from '../lib/format';
import { can } from '../lib/perm';
import type { Alert, ExpiringDoc, Page } from '../lib/types';
import { ActionButton, Badge, Button, ListCut, PageHeader, Pagination, QueryView, Table, useAction, useListParams } from '../ui';

// ---------- documents expiring ----------

export function DocsExpiring() {
  const p = useListParams();
  const days = ['7', '15', '30', '60', '90'].includes(p.get('days')) ? p.get('days') : '30';
  const query = useQuery({ queryKey: ['documents-expiring', days], queryFn: () => api.list<ExpiringDoc>('/documents/expiring', { days }) });
  return (
    <>
      <PageHeader title="Documents expiring" sub="Vehicle and driver documents that have expired or will expire soon. Expired documents block dispatch." />
      <div className="filters">
        <label className="filter-label">
          Expiring within
          <select className="input" value={days} onChange={(e) => p.set('days', e.target.value)}>
            {['7', '15', '30', '60', '90'].map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </select>
        </label>
      </div>
      <QueryView query={query} empty={`Nothing expires in the next ${days} days.`}>
        {({ items: docs }) => (
          <Table>
            <thead>
              <tr>
                <th>Belongs to</th>
                <th>Document</th>
                <th>Number</th>
                <th>Expires</th>
                <th>Days left</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => {
                const left = daysUntil(d.expiresOn);
                return (
                  <tr key={d.id}>
                    <td>
                      {d.vehicle ? (
                        <Link to={`/vehicles/${d.vehicle.id}`} className="mono">
                          {d.vehicle.regNo}
                        </Link>
                      ) : d.party ? (
                        <>
                          <Link to={`/parties/${d.party.id}`}>{d.party.name}</Link>
                          {d.party.phone && <div className="muted small">{d.party.phone}</div>}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>{label(d.type)}</td>
                    <td className="mono">{d.number ?? '—'}</td>
                    <td>{fmtDate(d.expiresOn)}</td>
                    <td>{left == null ? '—' : left <= 0 ? <Badge code="REJECTED" text="Expired" /> : <Badge code={left <= 7 ? 'HIGH' : 'WARN'} text={`${left} day${left === 1 ? '' : 's'}`} />}</td>
                    <td>
                      <Badge code={d.status} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </QueryView>
      <ListCut cutAt={query.data?.cutAt} advice="These expire soonest; choose fewer days to shorten the list." />
    </>
  );
}

// ---------- alerts ----------

const MAPS_LINK = /(https:\/\/www\.google\.com\/maps\?q=-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?)/;

/** Alert text is plain text from the API; only an exact Google Maps coordinate link is made clickable. */
function AlertMessage({ text }: { text: string }) {
  const parts = text.split(MAPS_LINK);
  return (
    <>
      {parts.map((part, i) =>
        MAPS_LINK.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer">
            Open in maps
          </a>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

function subjectLink(a: Alert): ReactNode {
  const path = a.subjectType === 'TRIP' ? `/trips/${a.subjectId}` : a.subjectType === 'VEHICLE' ? `/vehicles/${a.subjectId}` : a.subjectType === 'PARTY' ? `/parties/${a.subjectId}` : null;
  return path ? <Link to={path}>Open {a.subjectType.toLowerCase()}</Link> : null;
}

function AlertActions({ alert }: { alert: Alert }) {
  return (
    <div className="row-actions">
      {alert.status === 'OPEN' && (
        <ActionButton action={() => api.post(`/alerts/${alert.id}/ack`)} success="Alert acknowledged">
          Acknowledge
        </ActionButton>
      )}
      {alert.status !== 'RESOLVED' && (
        <ActionButton action={() => api.post(`/alerts/${alert.id}/resolve`)} success="Alert resolved">
          Resolve
        </ActionButton>
      )}
    </div>
  );
}

/**
 * Open CRITICAL alerts (a driver's SOS) shown above every staff page, so the control desk cannot miss one.
 * Uses the ordinary alerts list; it looks at the newest 100 open alerts.
 */
export function CriticalAlerts() {
  const query = useQuery({
    queryKey: ['alerts', 'critical'],
    queryFn: () => api.get<Page<Alert>>('/alerts', { status: 'OPEN', pageSize: 100 }),
    refetchInterval: 20_000,
  });
  const critical = (query.data?.items ?? []).filter((a) => a.severity === 'CRITICAL');
  if (critical.length === 0) return null;
  return (
    <section className="critical" role="alert" data-testid="critical-alerts">
      <h2>
        {critical.length === 1 ? 'Emergency: 1 open SOS alert' : `Emergency: ${critical.length} open critical alerts`}
      </h2>
      <ul>
        {critical.map((a) => (
          <li key={a.id}>
            <div className="critical-text">
              <strong>{label(a.type)}</strong> · {fmtAgo(a.createdAt)} · <AlertMessage text={a.message} /> {subjectLink(a)}
            </div>
            <AlertActions alert={a} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ScanNow() {
  const scan = useAction(() => api.post<{ raised: number }>('/alerts/scan'), {
    success: (r) => (r.raised === 0 ? 'Scan finished. Nothing new.' : `Scan finished. ${r.raised} new alert${r.raised === 1 ? '' : 's'}.`),
    errorToast: true,
  });
  return (
    <Button className="btn" pending={scan.pending} onClick={() => scan.run()}>
      Scan now
    </Button>
  );
}

export function Alerts() {
  const user = useUser();
  const p = useListParams();
  const status = p.get('status');
  const query = useQuery({
    queryKey: ['alerts', status, p.page],
    queryFn: () => api.get<Page<Alert>>('/alerts', { status, page: p.page, pageSize: p.pageSize }),
    placeholderData: (prev) => prev,
    refetchInterval: 30_000,
  });
  return (
    <>
      <PageHeader
        title="Alerts"
        sub="Things a person needs to act on: emergencies, expiring documents and e-way bills, late or silent trips."
        actions={
          can(user.role, 'alert.scan') && <ScanNow />
        }
      />
      <div className="filters">
        <select className="input" aria-label="Status" value={status} onChange={(e) => p.set('status', e.target.value)}>
          <option value="">All statuses</option>
          {['OPEN', 'ACKNOWLEDGED', 'RESOLVED'].map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </select>
      </div>
      <QueryView query={query} empty={status ? `No ${label(status).toLowerCase()} alerts.` : 'No alerts. Use “Scan now” to check for new ones.'}>
        {(data) => (
          <>
            <Table>
              <thead>
                <tr>
                  <th>Raised</th>
                  <th>Severity</th>
                  <th>Type</th>
                  <th>Message</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {[...data.items]
                  .sort((a, b) => Number(b.severity === 'CRITICAL' && b.status === 'OPEN') - Number(a.severity === 'CRITICAL' && a.status === 'OPEN'))
                  .map((a) => (
                    <tr key={a.id} className={a.severity === 'CRITICAL' && a.status !== 'RESOLVED' ? 'row-critical' : undefined}>
                      <td>{fmtDateTime(a.createdAt)}</td>
                      <td>
                        <Badge code={a.severity} />
                      </td>
                      <td>{label(a.type)}</td>
                      <td>
                        <AlertMessage text={a.message} />
                        <div className="small">{subjectLink(a)}</div>
                      </td>
                      <td>
                        <Badge code={a.status} />
                      </td>
                      <td>
                        <AlertActions alert={a} />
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
