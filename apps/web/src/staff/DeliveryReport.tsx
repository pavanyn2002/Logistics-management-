import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { failReasonList, onTimeTone, pctText, rangeError, rateText, type DeliveryReport as Report } from '../lib/delivery-report';
import { toDateInput } from '../lib/format';
import type { Hub } from '../lib/hubs';
import { formatPaise } from '../lib/money';
import type { Page } from '../lib/types';
import { Info, Notice, PageHeader, QueryView, SelectField, Table, TextField } from '../ui';

const TONE_BADGE = { ok: 'green', warn: 'amber', bad: 'red', muted: 'grey' } as const;
const WEEK_MS = 6 * 86_400_000;

/**
 * How the hubs delivered (PRD FLT-5): on-time rate by slot, drops per route and per hour, why drops failed and the cost
 * per delivered drop, by hub and day. Merchants get the same report for their own hubs from the platform API.
 */
export function DeliveryReport() {
  const [params, setParams] = useSearchParams();
  const to = params.get('to') || toDateInput(new Date());
  const from = params.get('from') || toDateInput(new Date(Date.now() - WEEK_MS));
  const hubId = params.get('hubId') ?? '';
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const problem = rangeError(from, to);
  const hubs = useQuery({ queryKey: ['hubs', 'all'], queryFn: () => api.get<Page<Hub>>('/hubs', { pageSize: 100 }), staleTime: 60_000 });
  const report = useQuery({
    queryKey: ['delivery-report', from, to, hubId],
    queryFn: () => api.get<Report>('/reports/deliveries', { from, to, hubId: hubId || undefined }),
    enabled: !problem,
  });
  return (
    <>
      <PageHeader title="Delivery report" sub="How each hub delivered, day by day: on time against the slot, drops per route and per hour, why drops failed, and the cost per delivered drop." />
      <div className="stack">
        <div className="filters">
          <SelectField label="Hub" placeholder="All hubs" options={(hubs.data?.items ?? []).map((h) => ({ value: h.id, label: `${h.code} · ${h.name}` }))} value={hubId} onChange={(e) => set('hubId', e.target.value)} />
          <TextField label="From" type="date" value={from} onChange={(e) => set('from', e.target.value)} />
          <TextField label="To" type="date" value={to} onChange={(e) => set('to', e.target.value)} error={problem ?? undefined} />
        </div>
        {!problem && (
          <QueryView query={report}>
            {(r) => (
              <>
                {r.truncated && <Notice tone="warn">More routes than one report reads: choose fewer days or one hub.</Notice>}
                <div className="info-grid" data-testid="report-totals">
                  <Info label="Routes">{r.totals.routes}</Info>
                  <Info label="Delivered">{r.totals.delivered}</Info>
                  <Info label="Failed">{r.totals.failed}</Info>
                  <Info label="On time">
                    <span className={`badge badge-${TONE_BADGE[onTimeTone(r.totals.onTimeBps)]}`}>{pctText(r.totals.onTimeBps)}</span>
                  </Info>
                  <Info label="Drops per route">{rateText(r.totals.dropsPerRoute)}</Info>
                  <Info label="Drops per hour">{rateText(r.totals.dropsPerHour)}</Info>
                  <Info label="Cost per drop">{formatPaise(r.totals.costPerDropPaise)}</Info>
                </div>
                <p className="hint">
                  On time means delivered by the slot's end (or the expected delivery time when there is no slot); a failed drop is not on time. Drops per hour run from the route's start to its last drop. Cost
                  is the trips' hire and the route's own costs (wage, vehicle, fuel, tolls) over the drops delivered.
                </p>
                {r.rows.length === 0 ? (
                  <p className="muted">No routes on these days.</p>
                ) : (
                  <Table>
                    <thead>
                      <tr>
                        <th>Day</th>
                        <th>Hub</th>
                        <th className="num">Routes</th>
                        <th className="num">Delivered</th>
                        <th className="num">Failed</th>
                        <th className="num">On time</th>
                        <th className="num">Drops / route</th>
                        <th className="num">Drops / hour</th>
                        <th className="num">Cost</th>
                        <th className="num">Per drop</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.rows.map((row) => (
                        <tr key={`${row.date}-${row.hubId}`} data-testid="report-row">
                          <td>{row.date}</td>
                          <td>{row.hub?.code ?? '—'}</td>
                          <td className="num">{row.routes}</td>
                          <td className="num">{row.delivered}</td>
                          <td className="num">{row.failed}</td>
                          <td className="num">{pctText(row.onTimeBps)}</td>
                          <td className="num">{rateText(row.dropsPerRoute)}</td>
                          <td className="num">{rateText(row.dropsPerHour)}</td>
                          <td className="num">{formatPaise(row.costPaise)}</td>
                          <td className="num">{formatPaise(row.costPerDropPaise)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                )}
                <div className="grid-2">
                  <div>
                    <h3>On time by slot</h3>
                    {r.slots.length === 0 ? (
                      <p className="muted">No orders in slots.</p>
                    ) : (
                      <Table>
                        <thead>
                          <tr>
                            <th>Slot</th>
                            <th className="num">Delivered</th>
                            <th className="num">Failed</th>
                            <th className="num">On time</th>
                          </tr>
                        </thead>
                        <tbody>
                          {r.slots.map((s) => (
                            <tr key={s.window} data-testid="report-slot">
                              <td className="mono">{s.window.replace('-', '–')}</td>
                              <td className="num">{s.delivered}</td>
                              <td className="num">{s.failed}</td>
                              <td className="num">{pctText(s.onTimeBps)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                    )}
                  </div>
                  <div>
                    <h3>Why drops failed</h3>
                    {r.totals.failed === 0 ? (
                      <p className="muted">No failed drops.</p>
                    ) : (
                      <Table>
                        <tbody>
                          {failReasonList(r.totals.failReasons).map((f) => (
                            <tr key={f.reason}>
                              <td>{f.text}</td>
                              <td className="num">{f.count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                    )}
                  </div>
                </div>
              </>
            )}
          </QueryView>
        )}
      </div>
    </>
  );
}
