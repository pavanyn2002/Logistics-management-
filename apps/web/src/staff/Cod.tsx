import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { downloadBlob } from '../files';
import { api } from '../lib/api';
import { useUser } from '../auth';
import { type CodDue, type CodNetting, NETTING_OPTIONS, type Remittance, type RouteCash, type UpiToConfirm, utrError } from '../lib/cod';
import { fmtDateTime, label } from '../lib/format';
import { formatPaise, parseRupees, rupeesError } from '../lib/money';
import { can } from '../lib/perm';
import type { Party } from '../lib/types';
import { ActionButton, Badge, Button, Card, ConfirmButton, ErrorBanner, PageHeader, ListCut, QueryView, SelectField, Table, TextField, useAction } from '../ui';

/** Downloads a statement: the CSV needs the bearer header, so it is fetched through the API client. */
function CsvButton({ r }: { r: Remittance }) {
  const csv = useAction(async () => downloadBlob(`${r.remittanceNo.replace(/\//g, '-')}.csv`, await api.blob(`/cod/remittances/${r.id}/csv`)), { invalidate: false, errorToast: true });
  return (
    <Button className="btn btn-small" pending={csv.pending} onClick={() => csv.run()}>
      CSV
    </Button>
  );
}

function DueTable() {
  const query = useQuery({ queryKey: ['cod-due'], queryFn: () => api.get<CodDue[]>('/cod/due') });
  return (
    <Card title="Collected for merchants" testId="cod-due">
      <QueryView query={query} empty="No cash on delivery is waiting to be paid on.">
        {(rows) => (
          <Table>
            <thead>
              <tr>
                <th>Merchant</th>
                <th className="num">Ready to pay</th>
                <th className="num">Still with drivers</th>
                <th className="num">UPI to check</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.customer.id}>
                  <td>{r.customer.name ?? r.customer.id}</td>
                  <td className="num">{formatPaise(r.readyPaise)} {r.readyCount > 0 && <span className="muted small">({r.readyCount})</span>}</td>
                  <td className="num">{formatPaise(r.withDriversPaise)}</td>
                  <td className="num">{formatPaise(r.upiToConfirmPaise)}</td>
                  <td>
                    <ActionButton action={() => api.post('/cod/remittances', { customerId: r.customer.id })} success="Statement drafted" disabled={r.readyPaise === 0} testId="cod-draft">
                      Draft statement
                    </ActionButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </QueryView>
    </Card>
  );
}

/** UPI payments taken at drops, checked against the bank statement before they are paid on (review of L35). */
function UpiToCheck() {
  const query = useQuery({ queryKey: ['cod-upi'], queryFn: () => api.list<UpiToConfirm>('/cod/upi') });
  return (
    <Card title="UPI to check against the bank statement" testId="cod-upi">
      <p className="hint">A UPI payment is paid on to the merchant once you find its reference on the bank statement. One that never arrived becomes cash the driver owes.</p>
      <QueryView query={query} empty="No UPI payments are waiting to be checked.">
        {({ items: rows }) => (
          <Table>
            <thead>
              <tr>
                <th>UPI reference</th>
                <th>Order</th>
                <th>Taken</th>
                <th className="num">Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.id}>
                  <td className="mono">{u.reference}</td>
                  <td>{u.order.orderNo} <span className="muted small">{u.trip.tripNo}</span></td>
                  <td>{fmtDateTime(u.collectedAt)}</td>
                  <td className="num">{formatPaise(u.amountPaise)}</td>
                  <td className="row">
                    <ActionButton action={() => api.post(`/cod/upi/${u.id}/confirm`)} success="UPI payment confirmed" className="btn btn-small btn-primary">
                      Found it
                    </ActionButton>
                    <ConfirmButton label="Not received" title={`UPI ${u.reference} not received?`} danger confirmLabel="Driver owes it"
                      message={`${formatPaise(u.amountPaise)} becomes cash the driver owes, cleared by a deposit.`} reason={{ label: 'What you checked', min: 3, max: 300 }}
                      action={(reason) => api.post(`/cod/upi/${u.id}/reject`, { reason })} success="Now owed by the driver" className="btn btn-small" />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </QueryView>
      <ListCut cutAt={query.data?.cutAt} advice="These are the oldest; the rest appear as these are checked." />
    </Card>
  );
}

function Remittances() {
  const query = useQuery({ queryKey: ['cod-remittances'], queryFn: () => api.list<Remittance>('/cod/remittances') });
  return (
    <Card title="Statements" testId="cod-remittances">
      <QueryView query={query} empty="No statements yet. Draft one from what is ready to pay.">
        {({ items: rows }) => (
          <Table>
            <thead>
              <tr>
                <th>Statement</th>
                <th>Merchant</th>
                <th className="num">Total</th>
                <th>Status</th>
                <th>Bank reference</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="mono">{r.remittanceNo}<div className="muted small">{fmtDateTime(r.createdAt)}</div></td>
                  <td>{r.customer.name}</td>
                  <td className="num">
                    {formatPaise(r.totalPaise)}
                    {r.nettedPaise > 0 && <div className="muted small">COD {formatPaise(r.codPaise)}, less invoices {formatPaise(r.nettedPaise)}</div>}
                  </td>
                  <td><Badge code={r.status} text={label(r.status)} /></td>
                  <td className="mono">{r.reference ?? '—'}{r.paidAt && <div className="muted small">{fmtDateTime(r.paidAt)}</div>}</td>
                  <td className="row">
                    <CsvButton r={r} />
                    {r.status === 'DRAFT' && (
                      <>
                        {r.totalPaise === 0 ? (
                          <ConfirmButton label="Settle" title={`Settle ${r.remittanceNo}?`} message={`Its invoices take the whole ${formatPaise(r.codPaise)} collected: nothing is transferred, and the invoices are marked paid.`}
                            confirmLabel="Settle" action={() => api.post(`/cod/remittances/${r.id}/pay`, {})} success="Statement settled" className="btn btn-small btn-primary" />
                        ) : (
                        <ConfirmButton label="Mark paid" title={`Mark ${r.remittanceNo} paid?`} message={`Pay ${formatPaise(r.totalPaise)} to ${r.customer.name} by bank transfer first, then enter its reference.`}
                          confirmLabel="Mark paid" reason={{ label: 'Bank transfer reference (UTR)', min: 6, max: 40 }}
                          action={(ref) => {
                            const problem = utrError(ref);
                            return problem ? Promise.reject(new Error(problem)) : api.post(`/cod/remittances/${r.id}/pay`, { reference: ref.trim() });
                          }}
                          success="Statement marked paid" className="btn btn-small btn-primary" />
                        )}
                        <ConfirmButton label="Withdraw" title={`Withdraw ${r.remittanceNo}?`} message="Its collections, and any invoices taken off it, go back to wait for the next statement." confirmLabel="Withdraw" danger
                          action={() => api.post(`/cod/remittances/${r.id}/cancel`, {})} success="Statement withdrawn" className="btn btn-small" />
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </QueryView>
      <ListCut cutAt={query.data?.cutAt} advice="These are the latest statements." />
    </Card>
  );
}

/** A merchant's choice of whether its unpaid delivery invoices come off its COD statements (task L44). */
export function CodNettingCard({ party }: { party: Party }) {
  const user = useUser();
  const current = party.codNetting ?? 'DEFAULT';
  const [choice, setChoice] = useState<CodNetting>(current);
  const save = useAction(() => api.put(`/parties/${party.id}/cod-netting`, { netting: choice }), { success: 'Saved' });
  const editable = can(user.role, 'cod.remit');
  return (
    <Card title="Delivery charges from COD" testId="cod-netting">
      <p className="hint">
        Whether its unpaid delivery invoices are taken off the cash on delivery paid on to it: whole invoices, oldest first, while they fit.
        Each invoice taken off is marked paid from the COD held. Ask your CA how to show this in the books.
      </p>
      <div className="row">
        <SelectField label="Take its invoices off" options={NETTING_OPTIONS} value={choice} disabled={!editable} onChange={(e) => setChoice(e.target.value as CodNetting)} data-testid="cod-netting-choice" />
        {editable && <Button className="btn btn-small" pending={save.pending} disabled={choice === current} onClick={() => save.run()}>Save</Button>}
      </div>
      <ErrorBanner error={save.error} />
    </Card>
  );
}

/** Cash on delivery paid on to merchants (PRD FLT-4): what is ready, the statements, and their payment. */
export function CodRemittances() {
  return (
    <>
      <PageHeader title="Cash on delivery" sub="The goods' value drivers took at the drops, owed to each merchant. Cash is ready once the route's cash is counted in at the hub; UPI at once." />
      <DueTable />
      <UpiToCheck />
      <Remittances />
    </>
  );
}

/** A route's cash counted in at the hub (PRD FLT-4): what its drops took, against what the driver hands over. */
export function RouteCashUp({ routeId }: { routeId: string }) {
  const query = useQuery({ queryKey: ['route-cash', routeId], queryFn: () => api.get<RouteCash>(`/routes/${routeId}/cash`) });
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const paise = parseRupees(counted);
  const save = useAction(() => api.post(`/routes/${routeId}/cash-up`, { countedPaise: paise, ...(note.trim() ? { note: note.trim() } : {}) }), {
    success: 'Cash counted in',
    onSuccess: () => setTried(false),
  });
  return (
    <Card title="Cash at the hub" testId="route-cash">
      <QueryView query={query}>
        {(c) => {
          if (c.cashUp) {
            return (
              <p>
                Counted in {fmtDateTime(c.cashUp.createdAt)}: {formatPaise(c.cashUp.amountPaise)} of {formatPaise(c.cashUp.expectedPaise ?? c.cashUp.amountPaise)}
                {c.cashUp.shortPaise ? <strong> — short {formatPaise(c.cashUp.shortPaise)}, still held by the driver</strong> : null}.
                {c.cashUp.note && <span className="muted"> {c.cashUp.note}</span>}
              </p>
            );
          }
          if (c.expectedPaise === 0) return <p className="muted">The driver holds no cash from this route.</p>;
          const error = tried ? (rupeesError(counted, { required: true }) ?? (paise != null && paise > c.expectedPaise ? 'More than the route took: take other cash as a deposit' : null)) : null;
          return (
            <form
              noValidate
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                setTried(true);
                if (paise == null || paise > c.expectedPaise || rupeesError(counted, { required: true })) return;
                save.run();
              }}
            >
              <p>
                {c.route.driver?.name ?? 'The driver'} took <strong>{formatPaise(c.expectedPaise)}</strong> in cash on this route ({c.lines.length} {c.lines.length === 1 ? 'payment' : 'payments'}: goods and fares).
              </p>
              <div className="row">
                <TextField label="Counted (₹)" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} error={error ?? undefined} data-testid="cash-up-counted" />
                <TextField label="Note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} hint="Say why, if short" />
              </div>
              <ErrorBanner error={save.error} />
              <div>
                <Button type="submit" className="btn btn-primary" pending={save.pending} data-testid="cash-up-save">
                  Count in
                </Button>
              </div>
            </form>
          );
        }}
      </QueryView>
    </Card>
  );
}
