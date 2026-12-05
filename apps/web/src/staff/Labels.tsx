import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { code128Bars } from '../lib/barcode';
import type { Labels } from '../lib/parcels';
import { can } from '../lib/perm';
import { ActionButton, QueryView } from '../ui';

/** A label's barcode as SVG bars, two pixels a module, readable by phone cameras and handheld scanners. */
export function Barcode({ code }: { code: string }) {
  const { bars, width } = code128Bars(code);
  return (
    <svg className="barcode" viewBox={`0 0 ${width} 60`} width={width * 2} height={120} role="img" aria-label={`Barcode ${code}`} preserveAspectRatio="none">
      <rect x={0} y={0} width={width} height={60} fill="#fff" />
      {bars.map((b) => (
        <rect key={b.x} x={b.x} y={0} width={b.w} height={60} fill="#000" />
      ))}
    </svg>
  );
}

/**
 * An order's parcel labels (PRD RTS-3), one per package, laid out to print and stick on: barcode, code, parcel number
 * and where it goes. No phone numbers or prices. The toolbar is hidden when printing.
 */
export function LabelsPrint() {
  const { id = '' } = useParams();
  const user = useUser();
  const query = useQuery({ queryKey: ['labels', id], queryFn: () => api.get<Labels>(`/orders/${id}/labels`), retry: false });
  const missing = query.data ? (query.data.order.packages ?? 1) - query.data.items.length : 0;
  return (
    <div className="labels-page">
      <div className="lr-toolbar no-print">
        <Link to={`/orders/${id}`}>← Back to order</Link>
        {can(user.role, 'route.manage') && (
          <ActionButton action={() => api.post(`/orders/${id}/labels`)} success="Labels ready" testId="labels-make" disabled={!query.data || missing <= 0}>
            {query.data?.items.length ? `Add ${Math.max(missing, 0)} label(s)` : 'Make the labels'}
          </ActionButton>
        )}
        <button type="button" className="btn btn-primary" onClick={() => window.print()} disabled={!query.data?.items.length}>
          Print
        </button>
      </div>
      <QueryView query={query}>
        {(data) =>
          data.items.length === 0 ? (
            <p className="muted no-print">No labels yet: make one per parcel, then print them and stick one on each parcel.</p>
          ) : (
            <div className="labels-sheet" data-testid="labels">
              {data.items.map((p) => (
                <article key={p.id} className="parcel-label" data-testid="parcel-label">
                  <div className="parcel-label-top">
                    <strong>{data.order.dropCity}{data.order.dropPincode ? ` ${data.order.dropPincode}` : ''}</strong>
                    <span>
                      Parcel {p.seq} of {data.order.packages ?? data.items.length}
                    </span>
                  </div>
                  <Barcode code={p.code} />
                  <div className="parcel-label-code mono">{p.code}</div>
                  <div className="parcel-label-to">
                    <strong>{data.order.dropName}</strong>
                    <div>{data.order.dropAddress}</div>
                  </div>
                  <div className="muted small">
                    {data.order.orderNo} · from {data.order.pickupCity}
                  </div>
                </article>
              ))}
            </div>
          )
        }
      </QueryView>
    </div>
  );
}
