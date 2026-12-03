import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { fmtDateTime, stateName } from '../lib/format';
import { formatRupees } from '../lib/money';
import type { LrData } from '../lib/types';
import { QueryView } from '../ui';

/** Printable consignment note (lorry receipt). Laid out for one A4 page; the toolbar is hidden when printing. */
export function LrPrint() {
  const { id = '' } = useParams();
  const query = useQuery({ queryKey: ['lr', id], queryFn: () => api.get<LrData>(`/trips/${id}/lr`), retry: false });
  return (
    <div className="lr-page">
      <div className="lr-toolbar no-print">
        <Link to={`/trips/${id}`}>← Back to trip</Link>
        <button type="button" className="btn btn-primary" onClick={() => window.print()} disabled={!query.data}>
          Print
        </button>
      </div>
      <QueryView query={query}>
        {(lr) => (
          <article className="lr" data-testid="lr">
            <header className="lr-head">
              <div>
                <div className="lr-carrier">{lr.carrier.name}</div>
                {lr.carrier.address && <div>{lr.carrier.address}</div>}
                <div>
                  {lr.carrier.gstin ? `GSTIN ${lr.carrier.gstin} · ` : ''}
                  {stateName(lr.carrier.stateCode)}
                  {lr.carrier.carrierRegistrationNo ? ` · Carrier regn. ${lr.carrier.carrierRegistrationNo}` : ''}
                </div>
              </div>
              <div className="lr-title">
                <div className="lr-doc">Consignment Note</div>
                <div className="lr-no">{lr.lrNumber}</div>
                <div>Date: {fmtDateTime(lr.lrIssuedAt)}</div>
                <div>Trip: {lr.tripNo}</div>
              </div>
            </header>
            <section className="lr-row lr-row-2">
              <div className="lr-box">
                <h3>Consignor (from)</h3>
                <strong>{lr.consignor.name}</strong>
                <div>{lr.consignor.address}</div>
                <div>
                  {lr.consignor.city}, {stateName(lr.consignor.stateCode)}
                </div>
              </div>
              <div className="lr-box">
                <h3>Consignee (to)</h3>
                <strong>{lr.consignee.name}</strong>
                <div>{lr.consignee.address}</div>
                <div>
                  {lr.consignee.city}, {stateName(lr.consignee.stateCode)}
                </div>
              </div>
            </section>
            <section className="lr-row lr-row-2">
              <div className="lr-box">
                <h3>Billed to</h3>
                <strong>{lr.billedTo.name}</strong>
                <div>GSTIN: {lr.billedTo.gstin ?? 'Not provided'}</div>
              </div>
              <div className="lr-box">
                <h3>Vehicle and driver</h3>
                <div>
                  Vehicle: <strong>{lr.vehicle.regNo ?? 'as advised by the carrier'}</strong> ({lr.vehicle.vehicleType})
                </div>
                {lr.vehicle.carrier && <div>Carried by: {lr.vehicle.carrier}</div>}
                <div>
                  Driver: {lr.driver.name ?? 'as advised by the carrier'}
                  {lr.driver.phone ? `, ${lr.driver.phone}` : ''}
                </div>
              </div>
            </section>
            <table className="lr-table">
              <thead>
                <tr>
                  <th>Description of goods</th>
                  <th>Packages</th>
                  <th>Weight (kg)</th>
                  <th>Declared value</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    {lr.goods.material}
                    {lr.goods.isHazmat && <strong> · HAZARDOUS GOODS</strong>}
                    {lr.goods.isOdc && <strong> · OVER-DIMENSIONAL CARGO</strong>}
                  </td>
                  <td>{lr.goods.packages ?? '—'}</td>
                  <td>{lr.goods.weightKg.toLocaleString('en-IN')}</td>
                  <td>{lr.goods.declaredValueRupees != null ? formatRupees(lr.goods.declaredValueRupees) : 'As per invoice'}</td>
                </tr>
              </tbody>
            </table>
            <section className="lr-row lr-row-2">
              <div className="lr-box">
                <h3>E-way bill</h3>
                {lr.ewayBillNo ? (
                  <div>
                    No. <strong>{lr.ewayBillNo}</strong>, valid until {fmtDateTime(lr.ewayValidUntil)}
                  </div>
                ) : (
                  <div>Not applicable / not recorded</div>
                )}
              </div>
              <div className="lr-box">
                <h3>GST</h3>
                <div>{lr.gstNote}</div>
              </div>
            </section>
            <p className="lr-note">{lr.liabilityNote}</p>
            <footer className="lr-sign">
              <div>Consignor’s signature</div>
              <div>Driver’s signature</div>
              <div>Received in good condition
                <br />
                Consignee’s signature, name, stamp and date
              </div>
            </footer>
          </article>
        )}
      </QueryView>
    </div>
  );
}
