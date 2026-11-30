import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { fmtDateTime, toneFor } from '../lib/format';
import { useLang, type Key } from '../lib/i18n';
import { bpsToPercent, formatPaise } from '../lib/money';
import type { OfferListItem, Page, SettlementListItem, SupplierFleet } from '../lib/types';
import { Button, ErrorBanner, Modal, SelectField, useAction } from '../ui';

function QueryStates({ isPending, error, retry }: { isPending: boolean; error: unknown; retry: () => void }) {
  const { t } = useLang();
  if (isPending) return <div className="dstate">{t('loading')}</div>;
  if (error) {
    return (
      <div className="dstate">
        <p className="text-error">{errorMessage(error)}</p>
        <button type="button" className="btn btn-big" onClick={retry}>
          {t('retry')}
        </button>
      </div>
    );
  }
  return null;
}

function OfferCard({ offer, fleet }: { offer: OfferListItem; fleet: SupplierFleet | undefined }) {
  const { t } = useLang();
  const [vehicleId, setVehicleId] = useState('');
  const [driverId, setDriverId] = useState('');
  const [tried, setTried] = useState(false);
  const [declining, setDeclining] = useState(false);
  const accept = useAction(() => api.post(`/offers/${offer.id}/respond`, { accept: true, vehicleId, driverId }), { success: t('offerAccepted') });
  const decline = useAction(() => api.post(`/offers/${offer.id}/respond`, { accept: false }), { success: t('offerDeclined'), onSuccess: () => setDeclining(false) });
  const o = offer.order;
  // Only vehicles of the type the order needs, and only people who can be dispatched.
  const vehicles = (fleet?.vehicles ?? []).filter((v) => v.vehicleType === o.vehicleType && v.status === 'ACTIVE');
  const drivers = (fleet?.drivers ?? []).filter((d) => d.status === 'ACTIVE');
  return (
    <section className="dcard" data-testid="offer-card">
      <div className="dcard-top">
        <span className="mono">{o.orderNo}</span>
        <span className={`badge badge-big badge-${toneFor(offer.status)}`}>{t(`offer_${offer.status}` as Key)}</span>
      </div>
      <div className="droute">
        {o.pickupCity} <span aria-hidden="true">→</span> {o.dropCity}
      </div>
      <div className="muted">
        {o.material}, {o.weightKg.toLocaleString('en-IN')} kg · {o.vehicleType}
      </div>
      <div className="muted">
        {t('reportBy')}: {fmtDateTime(o.reportingAt)}
      </div>
      <div className="dprice">{formatPaise(offer.pricePaise)}</div>
      {offer.note && <p>{offer.note}</p>}
      {offer.vehicle && <div className="muted mono">{offer.vehicle.regNo}</div>}
      {offer.status === 'SENT' && (
        <form
          className="dstack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (vehicleId && driverId) accept.run();
          }}
        >
          <SelectField label={t('chooseVehicle')} placeholder={t('choose')} options={vehicles.map((v) => ({ value: v.id, label: v.regNo }))} value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} />
          <SelectField label={t('chooseDriver')} placeholder={t('choose')} options={drivers.map((d) => ({ value: d.id, label: `${d.name}${d.phone ? ` · ${d.phone}` : ''}` }))} value={driverId} onChange={(e) => setDriverId(e.target.value)} />
          {tried && (!vehicleId || !driverId) && <div className="field-error">{t('chooseBoth')}</div>}
          <ErrorBanner error={accept.error} />
          <Button type="submit" className="btn btn-primary btn-huge btn-block" pending={accept.pending}>
            {t('accept')}
          </Button>
          <button type="button" className="btn btn-big btn-block" onClick={() => setDeclining(true)} disabled={accept.pending}>
            {t('decline')}
          </button>
        </form>
      )}
      {declining && (
        <Modal title={t('confirmDecline')} onClose={() => setDeclining(false)}>
          <div className="dstack">
            <ErrorBanner error={decline.error} />
            <Button className="btn btn-danger btn-big btn-block" pending={decline.pending} onClick={() => decline.run()}>
              {t('decline')}
            </Button>
            <button type="button" className="btn btn-big btn-block" onClick={() => setDeclining(false)} disabled={decline.pending}>
              {t('cancel')}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

export function Offers() {
  const { t } = useLang();
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => api.get<OfferListItem[]>('/offers'), refetchInterval: 60_000 });
  const fleet = useQuery({ queryKey: ['supplier-fleet'], queryFn: () => api.get<SupplierFleet>('/supplier/fleet') });
  return (
    <div className="dstack">
      <h1 className="dh1">{t('offersTitle')}</h1>
      <QueryStates isPending={offers.isPending} error={offers.error ?? fleet.error} retry={() => void Promise.all([offers.refetch(), fleet.refetch()])} />
      {offers.data?.length === 0 && <p className="muted">{t('noOffers')}</p>}
      {offers.data?.map((o) => <OfferCard key={o.id} offer={o} fleet={fleet.data} />)}
    </div>
  );
}

export function Payments() {
  const { t } = useLang();
  const [size, setSize] = useState(30);
  const query = useQuery({ queryKey: ['settlements', 'mine', size], queryFn: () => api.get<Page<SettlementListItem>>('/settlements', { pageSize: size }), placeholderData: (prev) => prev });
  return (
    <div className="dstack">
      <h1 className="dh1">{t('paymentsTitle')}</h1>
      <QueryStates isPending={query.isPending} error={query.error} retry={() => void query.refetch()} />
      {query.data?.items.length === 0 && <p className="muted">{t('noPayments')}</p>}
      {query.data?.items.map((s) => (
        <Link key={s.id} to={`/trips/${s.tripId}`} className="dcard dcard-link" data-testid="payment-card">
          <div className="dcard-top">
            <span className="mono">{s.trip.tripNo}</span>
            <span className={`badge badge-big badge-${toneFor(s.status)}`}>{t(`pay_${s.status}` as Key)}</span>
          </div>
          <dl className="kv">
            <div className="kv-total">
              <dt>{t('netPayable')}</dt>
              <dd>{formatPaise(s.netPayablePaise)}</dd>
            </div>
            <div>
              <dt>
                {t('tds')} ({bpsToPercent(s.tdsRateBps)}%)
              </dt>
              <dd>{formatPaise(s.tdsPaise)}</dd>
            </div>
            {s.paidAt && (
              <div>
                <dt>{t('paidOn')}</dt>
                <dd>{fmtDateTime(s.paidAt)}</dd>
              </div>
            )}
            {s.paymentReference && (
              <div>
                <dt>{t('reference')}</dt>
                <dd>{s.paymentReference}</dd>
              </div>
            )}
          </dl>
        </Link>
      ))}
      {query.data && query.data.total > query.data.items.length && size < 200 && (
        <button type="button" className="btn btn-big btn-block" onClick={() => setSize((n) => Math.min(200, n + 50))}>
          {t('more')}
        </button>
      )}
    </div>
  );
}
