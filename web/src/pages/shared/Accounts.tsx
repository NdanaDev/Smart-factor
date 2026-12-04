import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { roleLabel, useAuth } from '../../lib/auth';
import { useAction, usePaged } from '../../lib/hooks';
import { day } from '../../lib/format';
import type { AdminUser } from '../../lib/types';
import { Banner, Empty, ErrorBanner, LoadMore, Loading, Modal, PageHead, StateChip } from '../../components/ui';
import { ReasonDialog } from '../../components/ReasonDialog';

// Accounts: GET /admin/users (both admins read), POST /admin/users and PATCH /admin/users/{id}
// (Zamtel-Admin only). The Zamtel-Admin creates buyer accounts from a ZRA buyer TPIN, and
// suspends or reactivates supplier and buyer accounts with a reason (FR-A-007).
// POST /admin/admins (both admins): add a colleague, who gets the same role as you, so the
// Zamtel-Admin adds Zamtel-Admins and the ZRA-Admin adds ZRA-Admins.

export function Accounts() {
  const { user, request } = useAuth();
  const canManage = user?.role === 'zamtel_admin';
  const [params, setParams] = useSearchParams();
  const role = params.get('role') ?? '';
  const status = params.get('status') ?? '';
  const email = params.get('email') ?? '';
  const [emailInput, setEmailInput] = useState(email);
  const list = usePaged<AdminUser>('/admin/users', { role, status, email });
  const [changing, setChanging] = useState<{ user: AdminUser; to: 'suspended' | 'active' } | null>(null);
  const [creating, setCreating] = useState(false);
  const [addingAdmin, setAddingAdmin] = useState(false);
  const [created, setCreated] = useState<string | null>(null);

  const set = (key: string, value: string) => {
    const p = new URLSearchParams(params);
    if (value) p.set(key, value);
    else p.delete(key);
    setParams(p);
  };

  return (
    <>
      <PageHead title="Accounts" sim={false}>
        <button type="button" className="btn out" onClick={() => setAddingAdmin(true)}>
          Add {user ? roleLabel(user.role) : 'admin'}
        </button>
        {canManage && (
          <button type="button" className="btn" onClick={() => setCreating(true)}>
            Create buyer account
          </button>
        )}
      </PageHead>
      {!canManage && <p className="sub">Supplier and buyer accounts are managed by the Zamtel-Admin. You can add ZRA-Admins.</p>}
      {created && <Banner kind="ok">{created}</Banner>}
      <div className="toolbar">
        <select aria-label="Role" value={role} onChange={(e) => set('role', e.target.value)}>
          <option value="">All roles</option>
          <option value="supplier">Suppliers</option>
          <option value="buyer">Buyers</option>
          <option value="zamtel_admin">Zamtel-Admins</option>
          <option value="zra_admin">ZRA-Admins</option>
        </select>
        <select aria-label="Status" value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">Any status</option>
          <option value="active">Active</option>
          <option value="pending">Pending sign-up</option>
          <option value="suspended">Suspended</option>
        </select>
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            set('email', emailInput.trim().toLowerCase());
          }}
        >
          <input aria-label="Email" placeholder="Email" value={emailInput} onChange={(e) => setEmailInput(e.target.value)} />
          <button type="submit" className="btn out sm">
            Find
          </button>
        </form>
      </div>
      <ErrorBanner error={list.error} onRetry={list.reload} />
      {list.loading && list.items.length === 0 ? (
        <Loading />
      ) : list.items.length === 0 ? (
        <Empty>No accounts match.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Phone</th>
              <th>Role</th>
              <th>Business</th>
              <th>Created</th>
              <th>Status</th>
              {canManage && <th />}
            </tr>
          </thead>
          <tbody>
            {list.items.map((u) => {
              const managed = u.role === 'supplier' || u.role === 'buyer';
              return (
                <tr key={u.id}>
                  <td>{u.email ?? '—'}</td>
                  <td className="mono">{u.phone ?? '—'}</td>
                  <td>{roleLabel(u.role)}</td>
                  <td>
                    {u.business ? (
                      <>
                        {u.business.name}
                        <small className="block mono">{u.business.tpin}</small>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>{day(u.created_at)}</td>
                  <td>
                    <StateChip state={u.status} />
                  </td>
                  {canManage && (
                    <td className="num">
                      {managed && u.status === 'active' && (
                        <button type="button" className="btn sm out red-text" onClick={() => setChanging({ user: u, to: 'suspended' })}>
                          Suspend
                        </button>
                      )}
                      {managed && u.status === 'suspended' && (
                        <button type="button" className="btn sm" onClick={() => setChanging({ user: u, to: 'active' })}>
                          Reactivate
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={list.loadMore} />

      <ReasonDialog
        open={changing !== null}
        title={changing?.to === 'suspended' ? `Suspend ${changing.user.email}` : `Reactivate ${changing?.user.email ?? ''}`}
        intro={
          changing?.to === 'suspended'
            ? 'Suspending signs the account out everywhere at once and blocks every request until it is reactivated.'
            : 'The account can sign in again with its PIN.'
        }
        confirm={changing?.to === 'suspended' ? 'Suspend account' : 'Reactivate account'}
        danger={changing?.to === 'suspended'}
        onClose={() => setChanging(null)}
        onSubmit={async (reason) => {
          await request(`/admin/users/${changing!.user.id}`, { method: 'PATCH', body: { status: changing!.to, reason } });
          list.reload();
        }}
      />

      <AddAdmin
        open={addingAdmin}
        roleName={user ? roleLabel(user.role) : 'admin'}
        onClose={() => setAddingAdmin(false)}
        onCreated={(u) => {
          setCreated(
            `${roleLabel(u.role)} account created for ${u.email}. They open this dashboard, choose "First time here? Set your PIN" and use this email.`,
          );
          list.reload();
        }}
      />

      <CreateBuyer
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(u) => {
          setCreated(`Buyer account created for ${u.email} (${u.business?.name ?? u.business?.tpin ?? ''}). They finish sign-up in the app with this email: email code, phone code, then a PIN.`);
          list.reload();
        }}
      />
    </>
  );
}

function AddAdmin({ open, roleName, onClose, onCreated }: { open: boolean; roleName: string; onClose: () => void; onCreated: (u: AdminUser) => void }) {
  const { request } = useAuth();
  const [email, setEmail] = useState('');
  const action = useAction((body: { email: string }) => request<AdminUser>('/admin/admins', { method: 'POST', body }));

  const close = () => {
    setEmail('');
    action.clearError();
    onClose();
  };

  return (
    <Modal title={`Add a ${roleName}`} open={open} onClose={close}>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          const u = await action.run({ email: email.trim() });
          if (u) {
            onCreated(u);
            close();
          }
        }}
      >
        <p className="sub">
          The new account is a <strong>{roleName}</strong>, like you: each institution adds its own admins. They set their PIN on
          this dashboard with an email code.
        </p>
        <label className="field">
          <span>Their work email</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </label>
        <ErrorBanner error={action.error} />
        <div className="actions">
          <button type="button" className="btn out" onClick={close} disabled={action.busy}>
            Cancel
          </button>
          <button type="submit" className="btn" disabled={action.busy || !email.trim()}>
            {action.busy ? 'Adding…' : `Add ${roleName}`}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function CreateBuyer({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (u: AdminUser) => void }) {
  const { request } = useAuth();
  const [email, setEmail] = useState('');
  const [tpin, setTpin] = useState('');
  const action = useAction((body: { email: string; tpin: string }) => request<AdminUser>('/admin/users', { method: 'POST', body }));

  const close = () => {
    setEmail('');
    setTpin('');
    action.clearError();
    onClose();
  };

  return (
    <Modal title="Create a buyer account" open={open} onClose={close}>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          const u = await action.run({ email: email.trim(), tpin });
          if (u) {
            onCreated(u);
            close();
          }
        }}
      >
        <p className="sub">
          The buyer's business is looked up in ZRA by TPIN <span className="sim">SIMULATION</span>. The buyer then signs up in the
          app with this email.
        </p>
        <label className="field">
          <span>Buyer's email</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </label>
        <label className="field">
          <span>Buyer's TPIN (10 digits)</span>
          <input inputMode="numeric" maxLength={10} value={tpin} onChange={(e) => setTpin(e.target.value.replace(/\D/g, ''))} required />
        </label>
        <ErrorBanner error={action.error} />
        <div className="actions">
          <button type="button" className="btn out" onClick={close} disabled={action.busy}>
            Cancel
          </button>
          <button type="submit" className="btn" disabled={action.busy || !email.trim() || tpin.length !== 10}>
            {action.busy ? 'Creating…' : 'Create account'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
