import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { downloadBlob } from '../files';
import { api } from '../lib/api';
import { fmtDate, fmtDateTime, toDateInput } from '../lib/format';
import { type GigReport as Report, reportFilename, reportQuery, reportRangeError } from '../lib/gig';
import { formatPaise } from '../lib/money';
import { Button, Card, ErrorBanner, Notice, PageHeader, QueryView, Table, TextField, useAction } from '../ui';

function firstOfMonth(d: Date): string {
  return toDateInput(new Date(d.getFullYear(), d.getMonth(), 1));
}

function ReportTables({ report }: { report: Report }) {
  return (
    <div className="stack">
      {report.missingIds > 0 && (
        <Notice tone="warn">
          {report.missingIds} worker{report.missingIds === 1 ? ' has' : 's have'} no e-Shram UAN or State worker ID. Add them on the driver's page before filing.
        </Notice>
      )}
      <Card title={`Workers (${report.workers.length})`}>
        {report.workers.length === 0 ? (
          <p className="muted">No payouts to platform drivers in this range.</p>
        ) : (
          <Table>
            <thead>
              <tr>
                <th>Worker</th>
                <th>e-Shram UAN</th>
                <th>State worker ID</th>
                <th className="num">Payouts</th>
                <th className="num">Gross</th>
                <th className="num">Net paid</th>
              </tr>
            </thead>
            <tbody>
              {report.workers.map((w) => (
                <tr key={w.workerId}>
                  <td>
                    <Link to={`/parties/${w.workerId}`}>{w.workerName}</Link>
                  </td>
                  <td className="mono">{w.eshramUan ?? <span className="text-error">missing</span>}</td>
                  <td className="mono">{w.stateWorkerId ?? <span className="text-error">missing</span>}</td>
                  <td className="num">{w.payouts}</td>
                  <td className="num">{formatPaise(w.grossPaise)}</td>
                  <td className="num">{formatPaise(w.netPayablePaise)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {report.items.length > 0 && (
        <Card title={`Payouts (${report.items.length})`}>
          <Table>
            <thead>
              <tr>
                <th>Paid</th>
                <th>Worker</th>
                <th>Trip</th>
                <th>Vehicle</th>
                <th>State</th>
                <th>Delivered</th>
                <th className="num">Gross</th>
                <th className="num">Deductions</th>
                <th className="num">TDS</th>
                <th className="num">Net</th>
                <th>Reference</th>
              </tr>
            </thead>
            <tbody>
              {report.items.map((i) => (
                <tr key={`${i.tripNo}-${i.paidAt}`}>
                  <td>{fmtDateTime(i.paidAt)}</td>
                  <td>{i.workerName}</td>
                  <td className="mono">{i.tripNo}</td>
                  <td>{i.vehicleType}</td>
                  <td>{i.state ?? '—'}</td>
                  <td>{fmtDate(i.deliveredAt)}</td>
                  <td className="num">{formatPaise(i.grossPaise)}</td>
                  <td className="num">{formatPaise(i.deductionsPaise)}</td>
                  <td className="num">{formatPaise(i.tdsPaise)}</td>
                  <td className="num">{formatPaise(i.netPayablePaise)}</td>
                  <td className="mono small">{i.paymentReference ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
    </div>
  );
}

export function GigReport() {
  const today = new Date();
  const [from, setFrom] = useState(firstOfMonth(today));
  const [to, setTo] = useState(toDateInput(today));
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const problem = reportRangeError(from, to);
  const query = useQuery({
    queryKey: ['gig-transactions', range],
    queryFn: () => api.get<Report>('/gig/transactions', range ? reportQuery(range.from, range.to) : undefined),
    enabled: range !== null,
  });
  // The CSV needs the bearer header, so it is fetched through the API client and saved from a blob, not linked.
  const csv = useAction(
    async () => {
      if (!range) return;
      const q = new URLSearchParams({ ...reportQuery(range.from, range.to), format: 'csv' });
      downloadBlob(reportFilename(range.from, range.to), await api.blob(`/gig/transactions?${q.toString()}`));
    },
    { invalidate: false },
  );
  return (
    <>
      <PageHeader title="Platform worker transactions" sub="Payouts to platform drivers by date paid, with each worker's e-Shram UAN and State worker ID, for the report to the State (s.21)." />
      <Card>
        <form
          noValidate
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            if (!problem) setRange({ from, to });
          }}
        >
          <TextField label="Paid from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <TextField label="Paid to (included)" type="date" value={to} onChange={(e) => setTo(e.target.value)} error={problem ?? undefined} hint="Up to 366 days" />
          <Button type="submit" className="btn btn-primary" disabled={!!problem}>
            Show report
          </Button>
          <Button className="btn" disabled={!!problem} pending={csv.pending} onClick={() => csv.run()}>
            Download CSV
          </Button>
        </form>
        <ErrorBanner error={csv.error} />
      </Card>
      {range && <QueryView query={query}>{(report) => <ReportTables report={report} />}</QueryView>}
    </>
  );
}
