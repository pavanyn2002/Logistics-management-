import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { fmtDateTime, label } from '../lib/format';
import { bpsToPercent, formatPaise } from '../lib/money';
import type { InvoiceListItem, LedgerEntry, Page, SettlementListItem, TrialBalance as TrialBalanceData } from '../lib/types';
import { Badge, Notice, PageHeader, Pagination, QueryView, SearchInput, Table, useListParams } from '../ui';

export function Settlements() {
  const p = useListParams();
  const query = useQuery({ queryKey: ['settlements', p.page], queryFn: () => api.get<Page<SettlementListItem>>('/settlements', { page: p.page, pageSize: p.pageSize }), placeholderData: (prev) => prev });
  return (
    <>
      <PageHeader title="Settlements" sub="What we owe each supplier per trip. Prepare, approve and pay from the trip page; a second person must approve." />
      <QueryView query={query} empty="No settlements yet. Prepare one from a trip once its POD is verified.">
        {(data) => (
          <>
            <Table>
              <thead>
                <tr>
                  <th>Trip</th>
                  <th>Supplier</th>
                  <th className="num">Hire</th>
                  <th className="num">Adjustments</th>
                  <th className="num">TDS</th>
                  <th className="num">Advances</th>
                  <th className="num">Net payable</th>
                  <th>Status</th>
                  <th>Paid</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <Link to={`/trips/${s.tripId}`} className="mono">
                        {s.trip.tripNo}
                      </Link>
                    </td>
                    <td>{s.supplier.name}</td>
                    <td className="num">{formatPaise(s.hirePaise)}</td>
                    <td className="num">{formatPaise(s.additionsPaise - s.deductionsPaise)}</td>
                    <td className="num">
                      {formatPaise(s.tdsPaise)}
                      <div className="muted small">{bpsToPercent(s.tdsRateBps)}%</div>
                    </td>
                    <td className="num">{formatPaise(s.advancesPaise)}</td>
                    <td className="num">
                      <strong>{formatPaise(s.netPayablePaise)}</strong>
                    </td>
                    <td>
                      <Badge code={s.status} />
                    </td>
                    <td>{s.paidAt ? `${fmtDateTime(s.paidAt)} · ${s.paymentReference ?? ''}` : '—'}</td>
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

export function Invoices() {
  const p = useListParams();
  const query = useQuery({ queryKey: ['invoices', p.page], queryFn: () => api.get<Page<InvoiceListItem>>('/invoices', { page: p.page, pageSize: p.pageSize }), placeholderData: (prev) => prev });
  return (
    <>
      <PageHeader title="Invoices" sub="Customer freight invoices. Raise and mark paid from the trip page." />
      <QueryView query={query} empty="No invoices yet. Raise one from a trip once its POD is verified.">
        {(data) => (
          <>
            <Table>
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Trip</th>
                  <th>Customer</th>
                  <th className="num">Taxable</th>
                  <th className="num">GST</th>
                  <th className="num">Total</th>
                  <th>Issued</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((i) => (
                  <tr key={i.id}>
                    <td className="mono">{i.invoiceNo}</td>
                    <td>
                      <Link to={`/trips/${i.tripId}`} className="mono">
                        {i.trip.tripNo}
                      </Link>
                    </td>
                    <td>
                      {i.customer.name}
                      {i.customer.gstin && <div className="muted small mono">{i.customer.gstin}</div>}
                    </td>
                    <td className="num">{formatPaise(i.taxablePaise)}</td>
                    <td className="num">
                      {formatPaise(i.cgstPaise + i.sgstPaise + i.igstPaise)}
                      <div className="muted small">{i.taxMode === 'EXEMPT' ? 'Exempt' : i.gstMode === 'RCM' ? 'RCM' : `${bpsToPercent(i.gstRateBps)}%`}</div>
                    </td>
                    <td className="num">
                      <strong>{formatPaise(i.totalPaise)}</strong>
                    </td>
                    <td>{fmtDateTime(i.issuedAt)}</td>
                    <td>
                      <Badge code={i.status} />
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

export function TrialBalance() {
  const query = useQuery({ queryKey: ['trial-balance'], queryFn: () => api.get<TrialBalanceData>('/ledger/trial-balance') });
  return (
    <>
      <PageHeader title="Trial balance" sub="Totals of every ledger account. Debits must equal credits." />
      <QueryView query={query}>
        {(tb) => (
          <div className="stack">
            <div data-testid="trial-balance-state" data-balanced={tb.balanced}>
              {tb.balanced ? (
                <Notice tone="success">
                  <strong>Balanced.</strong> Total debits equal total credits ({formatPaise(tb.totalDebitPaise)}).
                </Notice>
              ) : (
                <Notice tone="error">
                  <strong>Not balanced.</strong> Debits {formatPaise(tb.totalDebitPaise)} and credits {formatPaise(tb.totalCreditPaise)} differ by {formatPaise(Math.abs(tb.totalDebitPaise - tb.totalCreditPaise))}. Stop and tell the system administrator; do not post
                  corrections by hand.
                </Notice>
              )}
            </div>
            {tb.accounts.length === 0 ? (
              <p className="muted">No ledger entries yet.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th className="num">Debit</th>
                    <th className="num">Credit</th>
                    <th className="num">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {tb.accounts.map((a) => (
                    <tr key={a.account}>
                      <td>
                        <Link to={`/finance/ledger?account=${encodeURIComponent(a.account)}`}>{label(a.account)}</Link>
                      </td>
                      <td className="num">{formatPaise(a.debitPaise)}</td>
                      <td className="num">{formatPaise(a.creditPaise)}</td>
                      <td className="num">
                        {formatPaise(Math.abs(a.balancePaise))} {a.balancePaise === 0 ? '' : a.balancePaise > 0 ? 'Dr' : 'Cr'}
                      </td>
                    </tr>
                  ))}
                  <tr className="total-row">
                    <td>Total</td>
                    <td className="num">{formatPaise(tb.totalDebitPaise)}</td>
                    <td className="num">{formatPaise(tb.totalCreditPaise)}</td>
                    <td />
                  </tr>
                </tbody>
              </Table>
            )}
          </div>
        )}
      </QueryView>
    </>
  );
}

export function Ledger() {
  const p = useListParams(50);
  const account = p.get('account');
  const query = useQuery({
    queryKey: ['ledger', account, p.page],
    queryFn: () => api.get<Page<LedgerEntry>>('/ledger', { account: account.trim().toUpperCase().replace(/\s+/g, '_'), page: p.page, pageSize: p.pageSize }),
    placeholderData: (prev) => prev,
  });
  return (
    <>
      <PageHeader title="Ledger" sub="Every double-entry posting, newest first." />
      <div className="filters">
        <SearchInput label="Account" placeholder="Account, e.g. BANK" value={account} onChange={(v) => p.set('account', v)} />
        {account && <Link to="/finance/ledger">Clear filter</Link>}
      </div>
      <QueryView query={query} empty={account ? `No entries for account ${account}.` : 'No ledger entries yet.'}>
        {(data) => (
          <>
            <Table>
              <thead>
                <tr>
                  <th>Posted</th>
                  <th>Account</th>
                  <th>Memo</th>
                  <th className="num">Debit</th>
                  <th className="num">Credit</th>
                  <th>Trip</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((e) => (
                  <tr key={e.id}>
                    <td>{fmtDateTime(e.createdAt)}</td>
                    <td>{label(e.account)}</td>
                    <td>{e.memo}</td>
                    <td className="num">{e.debitPaise ? formatPaise(e.debitPaise) : ''}</td>
                    <td className="num">{e.creditPaise ? formatPaise(e.creditPaise) : ''}</td>
                    <td>{e.tripId ? <Link to={`/trips/${e.tripId}`}>Open trip</Link> : '—'}</td>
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
