import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { fmtDateTime, fmtTime, toDateInput } from '../lib/format';
import type { Hub } from '../lib/hubs';
import { can } from '../lib/perm';
import { ETA_FROM_TEXT, progressOf, punctuality, transferState, type Board, type BoardTransfer } from '../lib/route-plan';
import { ROUTE_STATUS_TEXT, STOP_KIND_TEXT } from '../lib/routes';
import type { Page } from '../lib/types';
import { Badge, Info, PageHeader, QueryView, SelectField, Table, TextField } from '../ui';

/** The board refreshes this often while it shows today. */
const REFRESH_MS = 30_000;
const TONE_BADGE = { ok: 'green', warn: 'amber', bad: 'red', muted: 'grey' } as const;

/** Routes by hub with planned against actual, late and failed stops, and drivers' progress (PRD RTS-7). */
export function RouteBoard() {
  const user = useUser();
  const [params, setParams] = useSearchParams();
  const date = params.get('date') || toDateInput(new Date());
  const hubId = params.get('hubId') ?? '';
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const hubs = useQuery({ queryKey: ['hubs', 'all-open'], queryFn: () => api.get<Page<Hub>>('/hubs', { active: true, pageSize: 100 }), staleTime: 60_000 });
  const board = useQuery({
    queryKey: ['route-board', date, hubId],
    queryFn: () => api.get<Board>('/route-planning/board', { date, hubId: hubId || undefined }),
    refetchInterval: (q) => (q.state.data?.today ? REFRESH_MS : false),
  });
  return (
    <>
      <PageHeader
        title="Route board"
        sub="The day's routes against their plan: drops done, late and failed, and where each driver is in the day."
        actions={can(user.role, 'route.manage') ? <Link className="btn btn-primary" to="/routes/plan">Plan routes</Link> : null}
      />
      <div className="stack">
        <div className="filters">
          <SelectField label="Hub" placeholder="All hubs" options={(hubs.data?.items ?? []).map((h) => ({ value: h.id, label: `${h.code} · ${h.name}` }))} value={hubId} onChange={(e) => set('hubId', e.target.value)} />
          <TextField label="Day" type="date" value={date} onChange={(e) => set('date', e.target.value)} />
        </div>
        {/* No "empty" here: a day with no routes may still have transfers between hubs to show. */}
        <QueryView query={board}>
          {(b) => (
            <>
              <div className="info-grid" data-testid="board-totals">
                <Info label="Routes">{b.totals.routes}</Info>
                <Info label="Drops">{b.totals.drops}</Info>
                <Info label="Delivered">{b.totals.delivered}</Info>
                <Info label="Failed">{b.totals.failed}</Info>
                <Info label="Late stops">{b.totals.late}</Info>
              </div>
              <p className="hint">
                A stop is late once it is more than {b.graceMinutes} minutes past its planned time. For a route on the road, each stop ahead is expected by driving on from the driver now; one expected late counts
                as behind before it is missed.{b.today ? ' Refreshed every 30 seconds.' : ''}
              </p>
              {b.items.length === 0 ? (
                <p className="muted">No routes for this day.</p>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <th>Route</th>
                      <th>Hub</th>
                      <th>Driver and vehicle</th>
                      <th>Status</th>
                      <th>Drops</th>
                      <th>Against plan</th>
                      <th className="num">Late</th>
                      <th className="num">Failed</th>
                      <th>Next stop</th>
                      <th>Last seen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {b.items.map((r) => {
                      const p = progressOf(r);
                      const on = punctuality(r);
                      return (
                        <tr key={r.id} data-testid="board-route">
                          <td className="mono">
                            <Link to={`/routes/${r.id}`}>{r.routeNo}</Link>
                            <div className="muted small">
                              {fmtTime(r.startsAt)}–{fmtTime(r.endsAt)}
                            </div>
                          </td>
                          <td>{r.hub.code}</td>
                          <td>
                            {r.driver?.name ?? '—'}
                            <div className="muted small mono">{r.vehicle?.regNo ?? ''}</div>
                          </td>
                          <td>
                            <Badge code={r.status} text={ROUTE_STATUS_TEXT[r.status]} />
                          </td>
                          <td>
                            <progress value={p.done} max={Math.max(1, p.of)} aria-label={`${p.done} of ${p.of} drops finished`} />
                            <div className="small">
                              {p.done} of {p.of}
                            </div>
                          </td>
                          <td>
                            <span className={`badge badge-${TONE_BADGE[on.tone]}`} data-testid="board-punctuality">
                              {on.text}
                            </span>
                            {r.expectedLate > 0 && <div className="small field-error">{r.expectedLate} stop{r.expectedLate === 1 ? '' : 's'} expected late</div>}
                          </td>
                          <td className="num">{r.late}</td>
                          <td className="num">{r.failed}</td>
                          <td className="small" data-testid="board-next">
                            {r.next ? `${STOP_KIND_TEXT[r.next.kind]} ${r.next.orderNo}${r.next.plannedAt ? ` at ${fmtTime(r.next.plannedAt)}` : ''}` : '—'}
                            {r.next?.etaAt && r.etaFrom && <div className="muted">expected {fmtTime(r.next.etaAt)}, {ETA_FROM_TEXT[r.etaFrom]}</div>}
                          </td>
                          <td className="small">{r.lastSeenAt ? fmtDateTime(r.lastSeenAt) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
              )}
              <Transfers items={b.transfers ?? []} hubChosen={!!hubId} />
            </>
          )}
        </QueryView>
      </div>
    </>
  );
}

/** The day's hub-to-hub transfers (PRD HUB-5): both hubs see them, the sender as going out and the receiver as coming in. */
function Transfers({ items, hubChosen }: { items: BoardTransfer[]; hubChosen: boolean }) {
  if (items.length === 0) return null;
  return (
    <>
      <h3>Transfers between hubs</h3>
      <Table>
        <thead>
          <tr>
            <th>Order</th>
            {hubChosen && <th>Way</th>}
            <th>From</th>
            <th>To</th>
            <th>Goods</th>
            <th>Where it is</th>
          </tr>
        </thead>
        <tbody>
          {items.map((t) => {
            const where = transferState(t);
            return (
              <tr key={t.orderId} data-testid="board-transfer">
                <td className="mono">
                  <Link to={`/orders/${t.orderId}`}>{t.orderNo}</Link>
                  <div className="muted small">{fmtTime(t.reportingAt)}</div>
                </td>
                {hubChosen && <td>{t.direction === 'IN' ? 'Coming in' : 'Going out'}</td>}
                <td>{t.from.code}</td>
                <td>{t.to.code}</td>
                <td className="small">
                  {t.weightKg.toLocaleString('en-IN')} kg{t.packages ? `, ${t.packages} parcel${t.packages === 1 ? '' : 's'}` : ''}
                </td>
                <td>
                  <span className={`badge badge-${TONE_BADGE[where.tone]}`}>{where.text}</span>
                  {t.trip?.deliveredAt && <div className="muted small">{fmtDateTime(t.trip.deliveredAt)}</div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </>
  );
}
