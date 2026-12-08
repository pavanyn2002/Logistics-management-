import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { DISPATCH_REFRESH_MS, DISPATCH_STATUSES, type DispatchDetail, type DispatchRow, dispatchActions, distanceText, isRunning, outcomeText, secondsLeft } from '../lib/dispatch';
import { fmtAgo, fmtDateTime, fmtTime, label } from '../lib/format';
import { formatPaise } from '../lib/money';
import { ActionButton, Badge, ConfirmButton, ListCut, PageHeader, QueryView, Table, useListParams } from '../ui';

const STATUS_TONE: Record<string, string> = { SEARCHING: 'IN_PROGRESS', OFFERED: 'PENDING', ASSIGNED: 'ACTIVE', FAILED: 'REJECTED', STOPPED: 'WITHDRAWN' };
const OFFER_TONE: Record<string, string> = { OFFERED: 'PENDING', ACCEPTED: 'ACTIVE', DECLINED: 'DECLINED', EXPIRED: 'WITHDRAWN', WITHDRAWN: 'WITHDRAWN', FAILED: 'REJECTED' };

/** The offer rounds of one search, refreshed with the board while open. */
function OfferRounds({ orderId }: { orderId: string }) {
  const query = useQuery({
    queryKey: ['dispatch', orderId],
    queryFn: () => api.get<DispatchDetail>(`/orders/${orderId}/dispatch`),
    refetchInterval: DISPATCH_REFRESH_MS,
  });
  return (
    <QueryView query={query}>
      {(d) =>
        d.offers.length === 0 ? (
          <p className="muted small">No driver has been offered this order yet{isRunning(d.status) ? '; the search is looking for one.' : '.'}</p>
        ) : (
          <Table>
            <thead>
              <tr>
                <th>#</th>
                <th>Driver</th>
                <th>Distance</th>
                <th className="num">Earning</th>
                <th>Offered</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {d.offers.map((o, i) => (
                <tr key={o.id} className={new Date(o.offeredAt) < new Date(d.startedAt) ? 'row-muted' : undefined}>
                  <td>{i + 1}</td>
                  <td>
                    <Link to={`/parties/${o.driverId}`}>{o.driverName ?? 'Driver'}</Link>
                  </td>
                  <td>{distanceText(o.distanceM)}</td>
                  <td className="num">{formatPaise(o.earningPaise)}</td>
                  <td>{fmtTime(o.offeredAt)}</td>
                  <td>
                    <Badge code={OFFER_TONE[o.status] ?? o.status} text={o.status === 'OFFERED' ? `Waiting, ${secondsLeft(o.expiresAt)} s left` : label(o.status)} />
                    {o.note && <div className="muted small">{outcomeText(o.note)}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )
      }
    </QueryView>
  );
}

function DispatchActions({ d }: { d: DispatchRow }) {
  const actions = dispatchActions(d);
  return (
    <div className="row-actions">
      {actions.stop && (
        <ConfirmButton
          label="Stop"
          title={`Stop the search for ${d.order.orderNo}?`}
          message="The open offer is withdrawn and the order waits for staff to assign it by hand."
          confirmLabel="Stop search"
          danger
          action={() => api.post(`/orders/${d.orderId}/dispatch/stop`, {})}
          success={`Search for ${d.order.orderNo} stopped`}
        />
      )}
      {actions.restart && (
        <ActionButton action={() => api.post(`/orders/${d.orderId}/dispatch/start`, {})} success={`Search for ${d.order.orderNo} started again`}>
          Search again
        </ActionButton>
      )}
    </div>
  );
}

function DispatchTable({ rows }: { rows: DispatchRow[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Table>
      <thead>
        <tr>
          <th>Order</th>
          <th>Pickup</th>
          <th>Vehicle</th>
          <th>Search</th>
          <th>Offers</th>
          <th>Started</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {rows.flatMap((d) => {
          const row = (
            <tr key={d.id}>
              <td>
                <Link to={`/orders/${d.orderId}`}>{d.order.orderNo}</Link>
                <div className="muted small">
                  {label(d.order.serviceType)} · order {label(d.order.status).toLowerCase()}
                </div>
              </td>
              <td>
                {d.order.pickupAddress}
                <div className="muted small">Reporting {fmtDateTime(d.order.reportingAt)}</div>
              </td>
              <td>{d.order.vehicleType}</td>
              <td>
                <Badge code={STATUS_TONE[d.status] ?? d.status} text={label(d.status)} />
                <div className="muted small">{isRunning(d.status) ? `Radius step ${d.radiusStep + 1}` : outcomeText(d.outcome)}</div>
              </td>
              <td>
                <button type="button" className="btn btn-small" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>
                  {d.offersMade} offer{d.offersMade === 1 ? '' : 's'} {open === d.id ? '▴' : '▾'}
                </button>
              </td>
              <td>{fmtAgo(d.startedAt)}</td>
              <td>
                <DispatchActions d={d} />
              </td>
            </tr>
          );
          if (open !== d.id) return [row];
          return [
            row,
            <tr key={`${d.id}-offers`}>
              <td colSpan={7}>
                <OfferRounds orderId={d.orderId} />
              </td>
            </tr>,
          ];
        })}
      </tbody>
    </Table>
  );
}

export function Dispatch() {
  const p = useListParams();
  const status = p.get('status');
  const query = useQuery({
    queryKey: ['dispatch-board', status],
    queryFn: () => api.list<DispatchRow>('/dispatch', { status }),
    refetchInterval: DISPATCH_REFRESH_MS,
    placeholderData: (prev) => prev,
  });
  return (
    <>
      <PageHeader title="Dispatch board" sub={`Same-city orders being offered to nearby drivers, one at a time. Refreshes every ${DISPATCH_REFRESH_MS / 1000} seconds.`} />
      <div className="filters">
        <select className="input" aria-label="Search status" value={status} onChange={(e) => p.set('status', e.target.value)}>
          <option value="">All searches</option>
          {DISPATCH_STATUSES.map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </select>
      </div>
      <QueryView query={query} empty={status ? `No ${label(status).toLowerCase()} searches.` : 'No searches yet. Searches start on their own for open same-city orders when auto-dispatch is switched on in Settings.'}>
        {({ items }) => <DispatchTable rows={items} />}
      </QueryView>
      <ListCut cutAt={query.data?.cutAt} advice="These are the latest searches; choose a status above to find an older one." />
    </>
  );
}
