import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { roleLabel, useAuth } from '../../lib/auth';
import { useGet, usePaged } from '../../lib/hooks';
import { RULE_LABELS, day, ruleLabel, when } from '../../lib/format';
import type { Flag } from '../../lib/types';
import { Banner, Empty, ErrorBanner, Json, KV, LoadMore, Loading, PageHead, Panel, StateChip, Tabs } from '../../components/ui';
import { ReasonDialog } from '../../components/ReasonDialog';

// Review flags: GET /flags, GET /flags/{id}, POST /flags/{id}/outcome.
// The ZRA-Admin sees every flag; the Zamtel-Admin sees payment flags only.
// A flag starts a review; it is never proof of fraud. Only the role it is assigned
// to records the outcome, once. Recording it doesn't unfreeze, release or pay.

type Status = 'open' | 'resolved';

export function Flags() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') === 'resolved' ? 'resolved' : 'open') as Status;
  const rule = params.get('rule_code') ?? '';
  const mark = params.get('mark_id') ?? '';
  const [markInput, setMarkInput] = useState(mark);
  const list = usePaged<Flag>('/flags', { status, rule_code: rule, mark_id: mark });

  const set = (next: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p);
  };

  return (
    <>
      <PageHead title={user?.role === 'zra_admin' ? 'Review flags' : 'Payment flags'} />
      <p className="sub">
        Flags start a review; they never reject anything by themselves.
        {user?.role === 'zra_admin'
          ? ' You see every flag, and record outcomes for those assigned to the ZRA-Admin.'
          : ' You see the flags assigned to the Zamtel-Admin.'}
      </p>
      <div className="toolbar">
        <Tabs
          value={status}
          options={[
            { value: 'open', label: 'Open' },
            { value: 'resolved', label: 'Resolved' },
          ]}
          onChange={(s) => set({ status: s })}
        />
        <select aria-label="Rule" value={rule} onChange={(e) => set({ rule_code: e.target.value })}>
          <option value="">All rules</option>
          {Object.entries(RULE_LABELS).map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            set({ mark_id: markInput.trim() });
          }}
        >
          <input aria-label="Mark ID" placeholder="Mark ID" value={markInput} onChange={(e) => setMarkInput(e.target.value)} />
          <button type="submit" className="btn out sm">
            Filter
          </button>
        </form>
      </div>
      <ErrorBanner error={list.error} onRetry={list.reload} />
      {list.loading && list.items.length === 0 ? (
        <Loading />
      ) : list.items.length === 0 ? (
        <Empty>{status === 'open' ? 'No open flags.' : 'No resolved flags.'}</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Raised</th>
              <th>Rule</th>
              <th>Invoice</th>
              <th>Supplier</th>
              <th>Assigned to</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((f) => (
              <tr key={f.id}>
                <td>
                  <Link to={`/flags/${f.id}`}>{day(f.created_at)}</Link>
                </td>
                <td>
                  <Link to={`/flags/${f.id}`}>{ruleLabel(f.rule_code)}</Link>
                </td>
                <td>
                  {f.invoice_number ?? '—'}
                  {f.mark_id && <small className="block mono">{f.mark_id}</small>}
                </td>
                <td>{f.supplier?.name ?? '—'}</td>
                <td>{roleLabel(f.assigned_role)}</td>
                <td>
                  <StateChip state={f.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={list.loadMore} />
    </>
  );
}

export function FlagDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user, request } = useAuth();
  const { data: f, error, loading, reload } = useGet<Flag>(`/flags/${id}`);
  const [resolving, setResolving] = useState(false);
  const [outcome, setOutcome] = useState('');

  if (loading && !f) return <Loading />;
  if (!f) return <ErrorBanner error={error} onRetry={reload} />;

  const mine = f.assigned_role === user?.role;
  const because = typeof f.details.because === 'string' ? f.details.because : null;

  return (
    <>
      <p className="back">
        <button type="button" className="link" onClick={() => navigate(-1)}>
          ← Back
        </button>
      </p>
      <PageHead title={ruleLabel(f.rule_code)}>
        <StateChip state={f.status} />
      </PageHead>
      <ErrorBanner error={error} onRetry={reload} />

      <div className="cols">
        <Panel title="What was flagged">
          <KV label="Rule">
            <span className="mono">{f.rule_code}</span>
          </KV>
          <KV label="Raised">{when(f.created_at)}</KV>
          <KV label="Assigned to">{roleLabel(f.assigned_role)}</KV>
          {f.mark_id && (
            <KV label="Mark ID">
              <span className="mono">{f.mark_id}</span>
            </KV>
          )}
          {f.invoice_number && <KV label="Invoice">{f.invoice_number}</KV>}
          {f.supplier && (
            <KV label="Supplier">
              {f.supplier.name} · <span className="mono">{f.supplier.tpin}</span>
            </KV>
          )}
          {f.financing_id && (
            <KV label="Financing">
              <Link to={`/escrow/${f.financing_id}`}>Open the financing →</Link>
            </KV>
          )}
          {because && <Banner kind="info">{because}</Banner>}
          <Json value={f.details} label="Details recorded with the flag" />
        </Panel>

        <Panel title="Outcome">
          {f.status === 'resolved' ? (
            <>
              <KV label="Outcome">{f.outcome}</KV>
              {f.notes && <KV label="Notes">{f.notes}</KV>}
              <KV label="Resolved">{when(f.resolved_at)}</KV>
            </>
          ) : mine ? (
            <>
              <p className="sub">
                Record what the review found. It is kept in the audit log. Recording it doesn't unfreeze an invoice, release a
                hold or move money: those have their own steps.
              </p>
              {f.rule_code === 'CREDIT_NOTE_AFTER_ADVANCE' && (
                <Banner kind="hold">
                  To unfreeze the invoice and settle it, decide it from <Link to="/credit-notes">Credit-note reviews</Link>; that
                  resolves this flag too.
                </Banner>
              )}
              {f.rule_code === 'WALLET_CHANGED_BEFORE_SETTLEMENT' && (
                <Banner kind="warn">
                  To send the waiting payouts, release them from <Link to="/holds">Held payouts</Link>; that resolves this flag
                  too.
                </Banner>
              )}
              <label className="field">
                <span>Outcome (short)</span>
                <input value={outcome} maxLength={200} onChange={(e) => setOutcome(e.target.value)} placeholder="e.g. Genuine large order, confirmed with the buyer" />
              </label>
              <button type="button" className="btn" disabled={outcome.trim().length < 3} onClick={() => setResolving(true)}>
                Record outcome
              </button>
            </>
          ) : (
            <p className="sub">Assigned to the {roleLabel(f.assigned_role)}, who records the outcome.</p>
          )}
        </Panel>
      </div>

      <ReasonDialog
        open={resolving}
        title="Record outcome"
        intro={
          <>
            Outcome: <b>{outcome.trim()}</b>
          </>
        }
        label="Notes (optional detail)"
        placeholder="What you checked and who you spoke to"
        minLength={0}
        maxLength={2000}
        confirm="Record outcome"
        onClose={() => setResolving(false)}
        onSubmit={async (notes) => {
          await request(`/flags/${f.id}/outcome`, { method: 'POST', body: { outcome: outcome.trim(), ...(notes ? { notes } : {}) } });
          setOutcome('');
          reload();
        }}
      />
    </>
  );
}
