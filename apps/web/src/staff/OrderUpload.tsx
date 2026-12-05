import { useState } from 'react';
import { Link } from 'react-router-dom';
import { downloadBlob } from '../files';
import { api } from '../lib/api';
import { ROW_BADGE, ROW_TEXT, type UploadResult, errorReport, sheetFileError, sheetTextError, uploadSummary } from '../lib/upload';
import { Badge, Button, Card, CopyField, ErrorBanner, Notice, PageHeader, PartyPicker, Table, useAction, type PickedParty } from '../ui';

/**
 * Upload a day's orders from a sheet (PRD CHN-7, STF-6; task L33): check it first, then create its orders. Each row is
 * taken on its own; uploading the fixed sheet again creates only the rows not yet created.
 */
export function OrderUpload() {
  const [customer, setCustomer] = useState<PickedParty | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | undefined>();
  const [result, setResult] = useState<UploadResult | null>(null);

  const send = useAction(
    ({ csv, dryRun }: { csv: string; dryRun: boolean }) => api.post<UploadResult>('/orders/upload', { customerId: customer?.id, csv, dryRun }),
    { onSuccess: setResult, success: (r) => uploadSummary(r) },
  );
  const template = useAction(async () => downloadBlob('orders-template.csv', await api.blob('/orders/upload/template.csv')), { invalidate: false });

  const go = async (dryRun: boolean) => {
    const why = !customer ? 'Choose the customer the orders are for' : sheetFileError(file);
    setProblem(why);
    if (why || !file) return;
    const csv = await file.text();
    const tooBig = sheetTextError(csv);
    setProblem(tooBig);
    if (!tooBig) send.run({ csv, dryRun });
  };
  const report = result ? errorReport(result.rows) : '';

  return (
    <>
      <PageHeader title="Upload orders" sub="A day's orders from a sheet: one order per row, with the hub and slot, or a pickup address and time. Check the sheet first; then create its orders." actions={<Link to="/orders" className="btn">Back to orders</Link>} />
      <div className="stack">
        <Card title="Sheet">
          <div className="form-grid">
            <PartyPicker label="Orders for customer" roles={['CUSTOMER']} activeOnly required value={customer} onChange={(c) => { setCustomer(c); setResult(null); }} hint="The merchant whose hubs, slots and rate card the rows use." />
            <div className="field">
              <label htmlFor="sheet-file">Sheet (CSV)</label>
              <input id="sheet-file" type="file" accept=".csv,text/csv" data-testid="sheet-file" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); }} />
              <div className="hint">Columns are named in the first row; <button type="button" className="link-button" onClick={() => template.run()}>download a blank sheet</button>. A row's <span className="mono">reference</span> is the merchant's own order number.</div>
            </div>
          </div>
          {problem && <Notice tone="warn">{problem}</Notice>}
          <ErrorBanner error={send.error ?? template.error} />
          <div className="form-actions">
            <Button type="button" className="btn" pending={send.pending} onClick={() => void go(true)} data-testid="sheet-check">Check the sheet</Button>
            <Button type="button" className="btn btn-primary" pending={send.pending} onClick={() => void go(false)} data-testid="sheet-create">Create the orders</Button>
          </div>
        </Card>
        {result && (
          <Card title={result.dryRun ? 'Checked: nothing created yet' : 'Uploaded'} testId="sheet-result">
            <p data-testid="sheet-summary">{uploadSummary(result)}.</p>
            {report && <CopyField label="Rows to fix (copy to whoever made the sheet)" value={report} />}
            <Table>
              <thead>
                <tr><th>Line</th><th>Reference</th><th>Result</th><th>Order or what to fix</th></tr>
              </thead>
              <tbody>
                {result.rows.map((r) => (
                  <tr key={r.line} data-testid="sheet-row">
                    <td>{r.line}</td>
                    <td className="mono">{r.reference ?? '—'}</td>
                    <td><Badge code={ROW_BADGE[r.status]} text={ROW_TEXT[r.status]} /></td>
                    <td className="small">{r.orderNo ?? (r.errors ?? []).join('; ')}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        )}
      </div>
    </>
  );
}
