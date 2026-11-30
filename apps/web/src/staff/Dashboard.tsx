import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { TRIP_STATUS_LABEL } from '../lib/format';
import { formatPaise } from '../lib/money';
import { TRIP_STATUSES, type Dashboard as DashboardData } from '../lib/types';
import { Card, PageHeader, QueryView } from '../ui';

function Tile({ label, value, to, tone, testId }: { label: string; value: string | number; to?: string; tone?: 'warn' | 'bad' | 'good'; testId?: string }) {
  const body = (
    <>
      <div className="tile-label">{label}</div>
      <div className="tile-value" data-testid={testId}>
        {value}
      </div>
    </>
  );
  const cls = `tile${tone ? ` tile-${tone}` : ''}`;
  return to ? (
    <Link to={to} className={cls}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function Dashboard() {
  const query = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<DashboardData>('/reports/dashboard'), refetchInterval: 60_000 });
  return (
    <>
      <PageHeader title="Dashboard" sub="Live position of orders, trips, compliance and money." />
      <QueryView query={query}>
        {(d) => {
          const marginPct = d.month.revenuePaise ? Math.round((d.month.marginPaise * 1000) / d.month.revenuePaise) / 10 : 0;
          const totalTrips = Object.values(d.tripsByStatus).reduce((s, n) => s + (n ?? 0), 0);
          return (
            <>
              <div className="tiles">
                <Tile label="Open orders" value={d.openOrders} to="/orders?status=OPEN" testId="dash-open-orders" />
                <Tile label="Open alerts" value={d.openAlerts} to="/alerts?status=OPEN" tone={d.openAlerts > 0 ? 'bad' : undefined} />
                <Tile label="Documents expiring in 30 days" value={d.expiringDocs} to="/documents/expiring" tone={d.expiringDocs > 0 ? 'warn' : undefined} />
                <Tile label="Documents awaiting verification" value={d.pendingVerification} tone={d.pendingVerification > 0 ? 'warn' : undefined} />
              </div>
              <div className="grid-2">
                <Card title="Trips by status" actions={<Link to="/trips">All trips</Link>}>
                  {totalTrips === 0 ? (
                    <p className="muted">No trips yet. Create an order and assign a vehicle to start one.</p>
                  ) : (
                    <ul className="status-list">
                      {TRIP_STATUSES.map((s) => (
                        <li key={s}>
                          <Link to={`/trips?status=${s}`}>{TRIP_STATUS_LABEL[s]}</Link>
                          <span className="status-count">{d.tripsByStatus[s] ?? 0}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
                <div className="stack">
                  <Card title="This month">
                    <dl className="money-list">
                      <div>
                        <dt>Trips</dt>
                        <dd>{d.month.trips}</dd>
                      </div>
                      <div>
                        <dt>Revenue</dt>
                        <dd>{formatPaise(d.month.revenuePaise)}</dd>
                      </div>
                      <div>
                        <dt>Hire cost</dt>
                        <dd>{formatPaise(d.month.hirePaise)}</dd>
                      </div>
                      <div className="money-total">
                        <dt>Margin</dt>
                        <dd>
                          {formatPaise(d.month.marginPaise)} <span className="muted">({marginPct}%)</span>
                        </dd>
                      </div>
                      <div>
                        <dt>Compliance overrides</dt>
                        <dd>{d.month.complianceOverrides}</dd>
                      </div>
                    </dl>
                  </Card>
                  <Card title="Outstanding">
                    <dl className="money-list">
                      <div>
                        <dt>Receivable from customers</dt>
                        <dd>{formatPaise(d.receivablePaise)}</dd>
                      </div>
                      <div>
                        <dt>Payable to suppliers</dt>
                        <dd>{formatPaise(d.payablePaise)}</dd>
                      </div>
                    </dl>
                  </Card>
                </div>
              </div>
            </>
          );
        }}
      </QueryView>
    </>
  );
}
