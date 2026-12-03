import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { TRIP_STATUS_LABEL, fmtDateTime } from '../lib/format';
import { formatPaise } from '../lib/money';
import { TRIP_STATUSES, type Page, type TripListItem } from '../lib/types';
import { Badge, PageHeader, Pagination, QueryView, SearchInput, Table, useListParams } from '../ui';

export function TripsList() {
  const p = useListParams();
  const status = p.get('status');
  const q = p.get('q');
  const active = p.get('active') === 'true';
  const query = useQuery({
    queryKey: ['trips', status, q, active, p.page],
    queryFn: () => api.get<Page<TripListItem>>('/trips', { status: active ? undefined : status, active: active ? 'true' : undefined, q, page: p.page, pageSize: p.pageSize }),
    placeholderData: (prev) => prev,
    refetchInterval: 60_000,
  });
  return (
    <>
      <PageHeader title="Trips" />
      <div className="filters">
        <SearchInput label="Search trips" placeholder="Trip no., LR no. or vehicle" value={q} onChange={(v) => p.set('q', v)} />
        <select className="input" aria-label="Status" value={active ? '' : status} disabled={active} onChange={(e) => p.set('status', e.target.value)}>
          <option value="">All statuses</option>
          {TRIP_STATUSES.map((s) => (
            <option key={s} value={s}>
              {TRIP_STATUS_LABEL[s]}
            </option>
          ))}
        </select>
        <label className="check check-inline">
          <input type="checkbox" checked={active} onChange={(e) => p.set('active', e.target.checked ? 'true' : '')} />
          <span>Active only</span>
        </label>
      </div>
      <QueryView query={query} empty={status || q || active ? 'No trips match these filters.' : 'No trips yet. Assign a vehicle to an order to create one.'}>
        {(data) => (
          <>
            <Table>
              <thead>
                <tr>
                  <th>Trip</th>
                  <th>Customer</th>
                  <th>Route</th>
                  <th>Vehicle</th>
                  <th>Driver</th>
                  <th>Planned delivery</th>
                  <th className="num">Hire</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <Link to={`/trips/${t.id}`} className="mono">
                        {t.tripNo}
                      </Link>
                      {t.lrNumber && <div className="muted small mono">{t.lrNumber}</div>}
                    </td>
                    <td>{t.order.customer.name}</td>
                    <td>
                      {t.order.pickupCity} → {t.order.dropCity}
                    </td>
                    <td className="mono">{t.vehicle?.regNo ?? t.carrierBooking?.courierVehicle ?? '—'}</td>
                    <td>
                      {t.driver ? (
                        <>
                          {t.driver.name}
                          {t.driver.phone && (
                            <div className="small">
                              <a href={`tel:${t.driver.phone}`}>{t.driver.phone}</a>
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          {t.carrierBooking?.courierName ?? 'Not yet assigned'}
                          <div className="small muted">{t.carrierBooking?.carrierAccount.name ?? 'Carrier'}</div>
                        </>
                      )}
                    </td>
                    <td>{fmtDateTime(t.plannedEndAt)}</td>
                    <td className="num">{formatPaise(t.hirePricePaise)}</td>
                    <td>
                      <Badge code={t.status} />
                      {t.complianceOverride && (
                        <div>
                          <Badge code="WARN" text="Override" />
                        </div>
                      )}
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
