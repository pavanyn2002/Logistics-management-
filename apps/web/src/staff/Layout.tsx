import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth, useUser } from '../auth';
import { label } from '../lib/format';
import { can, type Permission } from '../lib/perm';
import { CriticalAlerts } from './Ops';

interface NavItem {
  to: string;
  text: string;
  end?: boolean;
  needs?: Permission;
}

const GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Operations',
    items: [
      { to: '/', text: 'Dashboard', end: true },
      { to: '/orders', text: 'Orders' },
      { to: '/dispatch', text: 'Dispatch board', needs: 'dispatch.view' },
      { to: '/live', text: 'Live map', needs: 'trips.live' },
      { to: '/routes', text: 'Routes' },
      { to: '/routes/board', text: 'Route board' },
      { to: '/routes/plan', text: 'Plan routes', needs: 'route.manage' },
      { to: '/shifts', text: 'Driver shifts' },
      { to: '/reports/delivery-cost', text: 'Delivery cost', needs: 'cost.manage' },
      { to: '/reports/deliveries', text: 'Delivery report', needs: 'report.deliveries' },
      { to: '/trips', text: 'Trips' },
      { to: '/alerts', text: 'Alerts' },
      { to: '/helpdesk', text: 'Help desk', needs: 'ticket.list' },
    ],
  },
  {
    title: 'Supply',
    items: [
      { to: '/parties', text: 'Parties' },
      { to: '/vehicles', text: 'Vehicles' },
      { to: '/documents/expiring', text: 'Documents expiring' },
      { to: '/lane-rates', text: 'Lane rates' },
      { to: '/fares', text: 'Fares' },
      { to: '/vehicle-types', text: 'Vehicle catalogue' },
      { to: '/cities', text: 'Cities and zones' },
      { to: '/hubs', text: 'Stores and hubs' },
    ],
  },
  {
    title: 'Platform drivers',
    items: [
      { to: '/drivers/deactivations', text: 'Deactivations', needs: 'deactivation.list' },
      { to: '/drivers/terms', text: 'Driver terms', needs: 'driverTerms.list' },
      { to: '/drivers/transactions', text: 'State transaction report', needs: 'gig.report' },
    ],
  },
  {
    title: 'Finance',
    items: [
      { to: '/finance/settlements', text: 'Settlements' },
      { to: '/finance/invoices', text: 'Invoices', needs: 'invoice.list' },
      { to: '/finance/trial-balance', text: 'Trial balance', needs: 'ledger.view' },
      { to: '/finance/ledger', text: 'Ledger', needs: 'ledger.view' },
      { to: '/finance/payments', text: 'Online payments', needs: 'payment.list' },
      { to: '/finance/cod', text: 'Cash on delivery', needs: 'cod.remit' },
    ],
  },
  {
    title: 'Compliance',
    items: [
      { to: '/compliance/rules', text: 'Rules' },
      { to: '/compliance/overrides', text: 'Overrides', needs: 'compliance.overrides' },
    ],
  },
  {
    title: 'Admin',
    items: [
      { to: '/admin/users', text: 'Users', needs: 'users.manage' },
      { to: '/admin/settings', text: 'Settings' },
      { to: '/admin/approvals', text: 'Approvals' },
      { to: '/admin/carriers', text: 'Carriers', needs: 'carrier.list' },
      { to: '/admin/payment-gateways', text: 'Payment gateways', needs: 'paymentGateway.list' },
      { to: '/admin/maps', text: 'Maps', needs: 'maps.manage' },
      { to: '/admin/demo', text: 'Demo', needs: 'demo.manage' },
      { to: '/admin/api-clients', text: 'API clients', needs: 'apiClient.manage' },
      { to: '/admin/audit', text: 'Audit log', needs: 'audit.view' },
    ],
  },
];

export function StaffLayout() {
  const user = useUser();
  const { signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);

  return (
    <div className="shell">
      <header className="topbar">
        <button type="button" className="menu-btn" aria-label="Menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span aria-hidden="true">☰</span>
        </button>
        <span className="topbar-title">Logistics</span>
        <NavLink to="/account" className="topbar-user">
          {user.name}
        </NavLink>
      </header>
      <aside className={open ? 'sidebar sidebar-open' : 'sidebar'}>
        <div className="sidebar-brand">
          <img src="/icon.svg" alt="" width="26" height="26" />
          <span>Logistics</span>
        </div>
        <nav aria-label="Main">
          {GROUPS.map((g) => {
            const items = g.items.filter((i) => !i.needs || can(user.role, i.needs));
            if (items.length === 0) return null;
            return (
              <div key={g.title} className="nav-group">
                <div className="nav-title">{g.title}</div>
                {items.map((i) => (
                  <NavLink key={i.to} to={i.to} end={i.end} className={({ isActive }) => (isActive ? 'nav-link nav-link-active' : 'nav-link')}>
                    {i.text}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          <NavLink to="/account" className={({ isActive }) => (isActive ? 'nav-link nav-link-active' : 'nav-link')}>
            <span className="nav-user">{user.name}</span>
            <span className="nav-role">{label(user.role)}</span>
          </NavLink>
          <button type="button" className="nav-link nav-button" onClick={() => void signOut()}>
            Log out
          </button>
        </div>
      </aside>
      {open && <div className="sidebar-scrim" onClick={() => setOpen(false)} aria-hidden="true" />}
      <main className="content">
        <CriticalAlerts />
        <Outlet />
      </main>
    </div>
  );
}
