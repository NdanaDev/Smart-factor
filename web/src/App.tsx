import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './lib/auth';
import type { AdminRole } from './lib/types';
import { Layout } from './components/Layout';
import { Empty, Loading } from './components/ui';
import { Login } from './pages/Login';
import { ZamtelDashboardPage } from './pages/zamtel/Dashboard';
import { HeldPayouts } from './pages/zamtel/HeldPayouts';
import { ZraOverview } from './pages/zra/Overview';
import { Compliance } from './pages/zra/Compliance';
import { Vat } from './pages/zra/Vat';
import { CreditNotes } from './pages/zra/CreditNotes';
import { LendingQueue } from './pages/shared/LendingQueue';
import { Escrow } from './pages/shared/Escrow';
import { SettlementDetail } from './pages/shared/SettlementDetail';
import { FlagDetail, Flags } from './pages/shared/Flags';
import { Accounts } from './pages/shared/Accounts';
import { AuditLog } from './pages/shared/AuditLog';
import { Notifications } from './pages/shared/Notifications';

/** A page only one admin role may open; the API refuses the other anyway. */
function Only({ role, children }: { role: AdminRole; children: ReactNode }) {
  const { user } = useAuth();
  return user?.role === role ? <>{children}</> : <Navigate to="/" replace />;
}

export function App() {
  const { status, user } = useAuth();

  if (status === 'restoring') {
    return (
      <div className="center-page">
        <Loading what="Signing you in" />
      </div>
    );
  }
  if (status === 'signed_out' || !user) return <Login />;

  const zamtel = user.role === 'zamtel_admin';

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={zamtel ? <ZamtelDashboardPage /> : <ZraOverview />} />
        <Route path="lending" element={<LendingQueue />} />
        <Route path="escrow" element={<Escrow />} />
        <Route path="escrow/:financingId" element={<SettlementDetail />} />
        <Route path="flags" element={<Flags />} />
        <Route path="flags/:id" element={<FlagDetail />} />
        <Route path="accounts" element={<Accounts />} />
        <Route path="audit" element={<AuditLog />} />
        <Route path="notifications" element={<Notifications />} />
        <Route
          path="holds"
          element={
            <Only role="zamtel_admin">
              <HeldPayouts />
            </Only>
          }
        />
        <Route
          path="compliance"
          element={
            <Only role="zra_admin">
              <Compliance />
            </Only>
          }
        />
        <Route
          path="vat"
          element={
            <Only role="zra_admin">
              <Vat />
            </Only>
          }
        />
        <Route
          path="credit-notes"
          element={
            <Only role="zra_admin">
              <CreditNotes />
            </Only>
          }
        />
        <Route path="*" element={<Empty>This page doesn't exist.</Empty>} />
      </Route>
    </Routes>
  );
}
