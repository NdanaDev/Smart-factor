import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { roleLabel, useAuth } from '../lib/auth';
import type { AdminRole, NotificationPage, Oversight, ZamtelDashboard } from '../lib/types';
import { Icon, type IconName } from './icons';
import { Sim } from './ui';

// The desktop shell: a side menu per role, a breadcrumb bar and the page on the right.

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  badge?: (c: Counts) => number;
}

interface Counts {
  zamtel?: ZamtelDashboard['act_on'] & { lending_pending: number };
  zra?: { tpin_pending_review: number; frozen: number; open_flags: number };
  unread: number;
}

export const NAV: Record<AdminRole, NavItem[]> = {
  zamtel_admin: [
    { to: '/', label: 'Dashboard', icon: 'grid' },
    { to: '/lending', label: 'Lending queue', icon: 'list', badge: (c) => (c.zamtel ? c.zamtel.lending_pending + c.zamtel.referred : 0) },
    { to: '/escrow', label: 'Escrow & settlement', icon: 'vault', badge: (c) => c.zamtel?.failed_payouts ?? 0 },
    { to: '/holds', label: 'Held payouts', icon: 'clock', badge: (c) => c.zamtel?.held_payouts ?? 0 },
    { to: '/flags', label: 'Flags', icon: 'flag', badge: (c) => c.zamtel?.open_flags ?? 0 },
    { to: '/accounts', label: 'Accounts', icon: 'person' },
    { to: '/audit', label: 'Audit log', icon: 'document' },
    { to: '/notifications', label: 'Notifications', icon: 'bell', badge: (c) => c.unread },
  ],
  zra_admin: [
    { to: '/', label: 'Overview', icon: 'grid' },
    { to: '/compliance', label: 'TPINs & compliance', icon: 'person', badge: (c) => c.zra?.tpin_pending_review ?? 0 },
    { to: '/vat', label: 'VAT oversight', icon: 'percent' },
    { to: '/credit-notes', label: 'Credit-note reviews', icon: 'document', badge: (c) => c.zra?.frozen ?? 0 },
    { to: '/flags', label: 'Flags', icon: 'flag', badge: (c) => c.zra?.open_flags ?? 0 },
    { to: '/lending', label: 'Lending queue', icon: 'list' },
    { to: '/escrow', label: 'Escrow & settlement', icon: 'vault' },
    { to: '/accounts', label: 'Accounts', icon: 'person' },
    { to: '/audit', label: 'Audit log', icon: 'document' },
    { to: '/notifications', label: 'Notifications', icon: 'bell', badge: (c) => c.unread },
  ],
};

export function Layout() {
  const { user, logout, request } = useAuth();
  const location = useLocation();
  const [counts, setCounts] = useState<Counts>({ unread: 0 });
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
    return () => {
      live = false;
    };
  }, [location.pathname, role, request]);

  const page = NAV[role].find((i) => (i.to === '/' ? location.pathname === '/' : location.pathname.startsWith(i.to)));
  const email = user!.email ?? '';

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">
          <svg width="32" height="32" viewBox="0 0 36 36" aria-hidden>
            <rect width="36" height="36" rx="9" fill="#0B5D3B" />
            <path d="m10 18.5 5.5 5.5L26 13" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div>
            Smart-Factor<small>{roleLabel(role)}</small>
          </div>
        </div>
        <nav aria-label="Main">
          {NAV[role].map((item) => {
            const n = item.badge?.(counts) ?? 0;
            return (
              <NavLink key={item.to} to={item.to} end={item.to === '/'} className={({ isActive }) => `it${isActive ? ' on' : ''}`}>
                <Icon name={item.icon} />
                <span className="label">{item.label}</span>
                {n > 0 && <span className="n">{n}</span>}
              </NavLink>
            );
          })}
        </nav>
        <div className="side-foot">
          <div className="me">
            <span className="avatar" aria-hidden>
              {email.charAt(0).toUpperCase()}
            </span>
            <div>
              <b>Signed in</b>
              <span className="who" title={email}>
                {email}
              </span>
            </div>
          </div>
          <button type="button" className="btn out" onClick={() => void logout()}>
            <Icon name="logout" size={16} /> Sign out
          </button>
        </div>
      </aside>
      <div className="main-wrap">
        <header className="topbar">
          <nav aria-label="Breadcrumb">
            <ol className="crumbs">
              <li>
                <Link to="/">Smart-Factor</Link>
              </li>
              <li>
                <Icon name="chevron" size={12} />
                <Link to="/">{roleLabel(role)}</Link>
              </li>
              {page && (
                <li>
                  <Icon name="chevron" size={12} />
                  <span aria-current="page">{page.label}</span>
                </li>
              )}
            </ol>
          </nav>
          <Sim />
        </header>
        <main className="dmain">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
