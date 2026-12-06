import type { ReactNode } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { useUser } from '../auth';
import { can, type Permission } from '../lib/perm';
import { PageHeader } from '../ui';
import { Account } from './Account';
import { AuditLogs, Settings, Users } from './Admin';
import { Approvals } from './Approvals';
import { ApiClients } from './ApiClients';
import { OrderUpload } from './OrderUpload';
import { Carriers, VehicleCatalogue } from './Catalogue';
import { LiveTrips, MapsProviders } from './Maps';
import { PaymentGateways, Payments } from './Payments';
import { CodRemittances } from './Cod';
import { Cities } from './Cities';
import { ComplianceOverrides, ComplianceRules } from './Compliance';
import { Dashboard } from './Dashboard';
import { DemoMode } from './Demo';
import { Deactivations } from './Deactivations';
import { HelpDesk, TicketPage } from './HelpDesk';
import { Dispatch } from './Dispatch';
import { DriverTerms } from './DriverTerms';
import { Fares } from './Fares';
import { DeliveryCost, Shifts } from './Fleet';
import { Hubs } from './Hubs';
import { RouteDetail, RoutesList } from './DeliveryRoutes';
import { RouteBoard } from './RouteBoard';
import { DeliveryReport } from './DeliveryReport';
import { RoutePlanner } from './RoutePlanner';
import { Invoices, Ledger, Settlements, TrialBalance } from './Finance';
import { GigReport } from './GigReport';
import { LaneRates } from './LaneRates';
import { StaffLayout } from './Layout';
import { LabelsPrint } from './Labels';
import { LrPrint } from './LrPrint';
import { Alerts, DocsExpiring } from './Ops';
import { OrderDetail } from './OrderDetail';
import { OrderNew, OrdersList } from './Orders';
import { PartiesList, PartyDetail, PartyNew } from './Parties';
import { TripDetail } from './TripDetail';
import { TripsList } from './Trips';
import { VehicleDetail, VehicleNew, VehiclesList } from './Vehicles';
import { CityDetail } from './Zones';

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
      <Route path="/orders/:id/labels" element={<LabelsPrint />} />
      <Route element={<StaffLayout />}>
        <Route index element={<Dashboard />} />
        <Route path="orders" element={<OrdersList />} />
        <Route path="orders/new" element={<Guard needs="order.create"><OrderNew /></Guard>} />
        <Route path="orders/upload" element={<Guard needs="order.create"><OrderUpload /></Guard>} />
        <Route path="orders/:id" element={<OrderDetail />} />
        <Route path="dispatch" element={<Guard needs="dispatch.view"><Dispatch /></Guard>} />
        <Route path="routes" element={<RoutesList />} />
        <Route path="routes/plan" element={<Guard needs="route.manage"><RoutePlanner /></Guard>} />
        <Route path="routes/board" element={<RouteBoard />} />
        <Route path="routes/:id" element={<RouteDetail />} />
        <Route path="shifts" element={<Shifts />} />
        <Route path="reports/delivery-cost" element={<Guard needs="cost.manage"><DeliveryCost /></Guard>} />
        <Route path="reports/deliveries" element={<Guard needs="report.deliveries"><DeliveryReport /></Guard>} />
        <Route path="trips" element={<TripsList />} />
        <Route path="trips/:id" element={<TripDetail />} />
        <Route path="parties" element={<PartiesList />} />
        <Route path="parties/new" element={<Guard needs="party.create"><PartyNew /></Guard>} />
        <Route path="parties/:id" element={<PartyDetail />} />
        <Route path="vehicles" element={<VehiclesList />} />
        <Route path="vehicles/new" element={<Guard needs="vehicle.create"><VehicleNew /></Guard>} />
        <Route path="vehicles/:id" element={<VehicleDetail />} />
        <Route path="lane-rates" element={<LaneRates />} />
        <Route path="fares" element={<Fares />} />
        <Route path="vehicle-types" element={<VehicleCatalogue />} />
        <Route path="drivers/deactivations" element={<Guard needs="deactivation.list"><Deactivations /></Guard>} />
        <Route path="drivers/terms" element={<Guard needs="driverTerms.list"><DriverTerms /></Guard>} />
        <Route path="drivers/transactions" element={<Guard needs="gig.report"><GigReport /></Guard>} />
        <Route path="documents/expiring" element={<DocsExpiring />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="helpdesk" element={<Guard needs="ticket.list"><HelpDesk /></Guard>} />
        <Route path="helpdesk/:id" element={<Guard needs="ticket.list"><TicketPage /></Guard>} />
        <Route path="finance/settlements" element={<Settlements />} />
        <Route path="finance/invoices" element={<Guard needs="invoice.list"><Invoices /></Guard>} />
        <Route path="finance/trial-balance" element={<Guard needs="ledger.view"><TrialBalance /></Guard>} />
        <Route path="finance/ledger" element={<Guard needs="ledger.view"><Ledger /></Guard>} />
        <Route path="finance/payments" element={<Guard needs="payment.list"><Payments /></Guard>} />
        <Route path="finance/cod" element={<Guard needs="cod.remit"><CodRemittances /></Guard>} />
        <Route path="compliance/rules" element={<ComplianceRules />} />
        <Route path="compliance/overrides" element={<Guard needs="compliance.overrides"><ComplianceOverrides /></Guard>} />
        <Route path="admin/users" element={<Guard needs="users.manage"><Users /></Guard>} />
        <Route path="admin/settings" element={<Settings />} />
        <Route path="admin/approvals" element={<Approvals />} />
        <Route path="admin/audit" element={<Guard needs="audit.view"><AuditLogs /></Guard>} />
        <Route path="admin/carriers" element={<Guard needs="carrier.list"><Carriers /></Guard>} />
        <Route path="admin/payment-gateways" element={<Guard needs="paymentGateway.list"><PaymentGateways /></Guard>} />
        <Route path="admin/maps" element={<Guard needs="maps.manage"><MapsProviders /></Guard>} />
        <Route path="admin/demo" element={<Guard needs="demo.manage"><DemoMode /></Guard>} />
        <Route path="live" element={<Guard needs="trips.live"><LiveTrips /></Guard>} />
        <Route path="admin/api-clients" element={<Guard needs="apiClient.manage"><ApiClients /></Guard>} />
        <Route path="cities" element={<Cities />} />
        <Route path="cities/:id" element={<CityDetail />} />
        <Route path="hubs" element={<Hubs />} />
        <Route path="account" element={<Account />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
