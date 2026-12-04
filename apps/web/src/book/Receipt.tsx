import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { fmtDateTimeIn } from '../lib/format';
import { formatPaise } from '../lib/money';
import { errorKey } from './booking';
import { useBookT } from './strings';
import type { BookingReceipt } from './types';

/** The receipt or tax invoice of a booking (PRD BKG-5), printable from the browser. */
export function Receipt() {
  const { t, lang } = useBookT();
  const { id = '' } = useParams();
  const query = useQuery({ queryKey: ['booking-orders', id, 'receipt'], queryFn: () => api.get<BookingReceipt>(`/booking/orders/${encodeURIComponent(id)}/receipt`), retry: false });
  if (query.isPending) return <p>{t('loading')}</p>;
  if (query.isError) {
    const key = errorKey(query.error);
    return (
      <div className="dstate">
        <p className="text-error">{key ? t(key) : errorMessage(query.error)}</p>
        <Link to={`/book/bookings/${id}`} className="btn btn-big">
          {t('back')}
        </Link>
      </div>
    );
  }
  const r = query.data;
  const rows: [string, number][] = [
    [t('fare'), r.freightPaise],
    ...(r.chargesPaise ? ([[t('extraCharges'), r.chargesPaise]] as [string, number][]) : []),
    [t('taxable'), r.taxablePaise],
    ...(r.cgstPaise ? ([[t('cgst'), r.cgstPaise], [t('sgst'), r.sgstPaise]] as [string, number][]) : []),
    ...(r.igstPaise ? ([[t('igst'), r.igstPaise]] as [string, number][]) : []),
  ];
  return (
    <div className="stack">
      <Link to={`/book/bookings/${id}`} className="linklike no-print">
        ← {t('back')}
      </Link>
      <section className="dcard book-receipt" data-testid="book-receipt" data-kind={r.kind}>
        <h1>{r.kind === 'INVOICE' ? t('invoice') : t('receipt')}</h1>
        {r.kind === 'PROVISIONAL' && <p className="banner banner-info">{t('provisional')}</p>}
        <p>
          <strong>{r.issuer.name}</strong>
          {r.issuer.gstin && <> · GSTIN {r.issuer.gstin}</>}
          <br />
          {r.issuer.address}
        </p>
        <dl className="kv">
          <div>
            <dt>{t('booking')}</dt>
            <dd className="mono">{r.orderNo}</dd>
          </div>
          {r.invoiceNo && (
            <div>
              <dt>{t('invoice')}</dt>
              <dd className="mono">
                {r.invoiceNo} · {fmtDateTimeIn(r.issuedAt, lang)}
              </dd>
            </div>
          )}
        </dl>
        <dl className="book-lines">
          {rows.map(([label, paise]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{formatPaise(paise)}</dd>
            </div>
          ))}
          <div className="book-total">
            <dt>{t('total')}</dt>
            <dd>{formatPaise(r.totalPaise)}</dd>
          </div>
          {r.paidInCashPaise > 0 && (
            <div>
              <dt>{t('paidCash')}</dt>
              <dd>
                {formatPaise(r.paidInCashPaise)} {r.paidAt && <span className="muted small">{fmtDateTimeIn(r.paidAt, lang)}</span>}
              </dd>
            </div>
          )}
        </dl>
      </section>
      <button type="button" className="btn btn-block no-print" onClick={() => window.print()}>
        {t('print')}
      </button>
    </div>
  );
}
