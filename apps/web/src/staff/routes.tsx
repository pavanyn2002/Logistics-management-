import type { ReactNode } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { useUser } from '../auth';
import { can, type Permission } from '../lib/perm';
import { PageHeader } from '../ui';
import { Account } from './Account';
import { AuditLogs, Settings, Users } from './Admin';
import { ComplianceOverrides, ComplianceRules } from './Compliance';
import { Dashboard } from './Dashboard';
import { Invoices, Ledger, Settlements, TrialBalance } from './Finance';
import { LaneRates } from './LaneRates';
import { StaffLayout } from './Layout';
import { LrPrint } from './LrPrint';
import { Alerts, DocsExpiring } from './Ops';
import { OrderDetail } from './OrderDetail';
import { OrderNew, OrdersList } from './Orders';
import { PartiesList, PartyDetail, PartyNew } from './Parties';
import { TripDetail } from './TripDetail';
import { TripsList } from './Trips';
import { VehicleDetail, VehicleNew, VehiclesList } from './Vehicles';

function NotFound() {
  return (
    <>
      <PageHeader title="Page not found" />
      <p>
        There is nothing at this address. <Link to="/">Go to the dashboard</Link>.
      </p>
    </>
  );
}

/** Hides a page from roles the API would refuse anyway. */
function Guard({ needs, children }: { needs: Permission; children: ReactNode }) {
  const user = useUser();
  if (can(user.role, needs)) return <>{children}</>;
  return (
    <>
      <PageHeader title="Not available for your role" />
      <p>
        Your role cannot open this page. <Link to="/">Go to the dashboard</Link>.
      </p>
    </>
  );
}

export default function StaffApp() {
  return (
    <Routes>
      <Route path="/trips/:id/lr" element={<LrPrint />} />
      <Route element={<StaffLayout />}>
        <Route index element={<Dashboard />} />
        <Route path="orders" element={<OrdersList />} />
        <Route path="orders/new" element={<Guard needs="order.create"><OrderNew /></Guard>} />
        <Route path="orders/:id" element={<OrderDetail />} />
        <Route path="trips" element={<TripsList />} />
        <Route path="trips/:id" element={<TripDetail />} />
        <Route path="parties" element={<PartiesList />} />
        <Route path="parties/new" element={<Guard needs="party.create"><PartyNew /></Guard>} />
        <Route path="parties/:id" element={<PartyDetail />} />
        <Route path="vehicles" element={<VehiclesList />} />
        <Route path="vehicles/new" element={<Guard needs="vehicle.create"><VehicleNew /></Guard>} />
        <Route path="vehicles/:id" element={<VehicleDetail />} />
        <Route path="lane-rates" element={<LaneRates />} />
        <Route path="documents/expiring" element={<DocsExpiring />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="finance/settlements" element={<Settlements />} />
        <Route path="finance/invoices" element={<Guard needs="invoice.list"><Invoices /></Guard>} />
        <Route path="finance/trial-balance" element={<Guard needs="ledger.view"><TrialBalance /></Guard>} />
        <Route path="finance/ledger" element={<Guard needs="ledger.view"><Ledger /></Guard>} />
        <Route path="compliance/rules" element={<ComplianceRules />} />
        <Route path="compliance/overrides" element={<Guard needs="compliance.overrides"><ComplianceOverrides /></Guard>} />
        <Route path="admin/users" element={<Guard needs="users.manage"><Users /></Guard>} />
        <Route path="admin/settings" element={<Settings />} />
        <Route path="admin/audit" element={<Guard needs="audit.view"><AuditLogs /></Guard>} />
        <Route path="account" element={<Account />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
