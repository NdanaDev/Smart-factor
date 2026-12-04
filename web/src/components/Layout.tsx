import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { roleLabel, useAuth } from '../lib/auth';
import type { AdminRole, NotificationPage, Oversight, ZamtelDashboard } from '../lib/types';

// The desktop shell from the mockup: a side menu per role, the page on the right.

interface NavItem {
  to: string;
  label: string;
  badge?: (c: Counts) => number;
}

interface Counts {
  zamtel?: ZamtelDashboard['act_on'] & { lending_pending: number };
  zra?: { tpin_pending_review: number; frozen: number; open_flags: number };
  unread: number;
}

export const NAV: Record<AdminRole, NavItem[]> = {
  zamtel_admin: [
    { to: '/', label: 'Dashboard' },
    { to: '/lending', label: 'Lending queue', badge: (c) => (c.zamtel ? c.zamtel.lending_pending + c.zamtel.referred : 0) },
    { to: '/escrow', label: 'Escrow & settlement', badge: (c) => c.zamtel?.failed_payouts ?? 0 },
    { to: '/holds', label: 'Held payouts', badge: (c) => c.zamtel?.held_payouts ?? 0 },
    { to: '/flags', label: 'Flags', badge: (c) => c.zamtel?.open_flags ?? 0 },
    { to: '/accounts', label: 'Accounts' },
    { to: '/audit', label: 'Audit log' },
    { to: '/notifications', label: 'Notifications', badge: (c) => c.unread },
  ],
  zra_admin: [
    { to: '/', label: 'Overview' },
    { to: '/compliance', label: 'TPINs & compliance', badge: (c) => c.zra?.tpin_pending_review ?? 0 },
    { to: '/vat', label: 'VAT oversight' },
    { to: '/credit-notes', label: 'Credit-note reviews', badge: (c) => c.zra?.frozen ?? 0 },
    { to: '/flags', label: 'Flags', badge: (c) => c.zra?.open_flags ?? 0 },
    { to: '/lending', label: 'Lending queue' },
    { to: '/escrow', label: 'Escrow & settlement' },
    { to: '/accounts', label: 'Accounts' },
    { to: '/audit', label: 'Audit log' },
    { to: '/notifications', label: 'Notifications', badge: (c) => c.unread },
  ],
};

export function Layout() {
  const { user, logout, request } = useAuth();
  const location = useLocation();
  const [counts, setCounts] = useState<Counts>({ unread: 0 });
  const [menuOpen, setMenuOpen] = useState(false);
  const role = user!.role;

  // Refresh the menu's counts on every page change; a failure just leaves the old ones.
  useEffect(() => {
    let live = true;
    const unread = request<NotificationPage>('/notifications', { query: { unread: true, limit: 1 } })
      .then((n) => n.unread_count)
      .catch(() => 0);
    const rest =
      role === 'zamtel_admin'
        ? request<ZamtelDashboard>('/admin/zamtel/dashboard').then((d) => ({
            zamtel: { ...d.act_on, lending_pending: d.lending.pending },
          }))
        : request<Oversight>('/oversight').then((o) => ({
            zra: { tpin_pending_review: o.compliance.tpin_pending_review, frozen: o.invoices.frozen, open_flags: o.flags.open },
          }));
    Promise.all([unread, rest.catch(() => ({}))]).then(([u, r]) => {
      if (live) setCounts({ unread: u, ...r });
    });
    setMenuOpen(false);
    return () => {
      live = false;
    };
  }, [location.pathname, role, request]);

  return (
    <div className="shell">
      <aside className={`side${menuOpen ? ' open' : ''}`}>
        <div className="brand">
          Smart-Factor<small>{roleLabel(role)}</small>
        </div>
        <nav aria-label="Main">
          {NAV[role].map((item) => {
            const n = item.badge?.(counts) ?? 0;
            return (
              <NavLink key={item.to} to={item.to} end={item.to === '/'} className={({ isActive }) => `it${isActive ? ' on' : ''}`}>
                <span>{item.label}</span>
                {n > 0 && <span className="n">{n}</span>}
              </NavLink>
            );
          })}
        </nav>
        <div className="side-foot">
          <div className="who" title={user!.email ?? undefined}>
            {user!.email}
          </div>
          <button type="button" className="btn out sm" onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </aside>
      <div className="main-wrap">
        <header className="topbar">
          <button type="button" className="icon menu-btn" aria-label="Menu" onClick={() => setMenuOpen((o) => !o)}>
            ☰
          </button>
          <span className="crumb">smart-factor / {role === 'zamtel_admin' ? 'zamtel-admin' : 'zra-admin'}{location.pathname === '/' ? '' : location.pathname}</span>
        </header>
        <main className="dmain">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
