import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { usePaged } from '../../lib/hooks';
import { day, humanize } from '../../lib/format';
import type { Business, ComplianceStatus, TpinStatus } from '../../lib/types';
import { Chip, Empty, ErrorBanner, LoadMore, Loading, PageHead, StateChip } from '../../components/ui';
import { ReasonDialog } from '../../components/ReasonDialog';

// TPINs and supplier compliance (TD-06): GET and PATCH /admin/zra/businesses.
// Resolves the "Pending review" accounts from sign-up. A non-compliant supplier, or one
// whose TPIN is rejected, can't request new financing. Every change needs a reason.

interface Change {
  business: Business;
  tpin_status: TpinStatus;
  compliance_status: ComplianceStatus;
}

function VsdcCell({ b }: { b: Business }) {
  if (!b.vsdc.checked) return <Chip tone="grey">ZRA unavailable</Chip>;
  return <Chip tone={b.vsdc.compliant ? 'ok' : 'bad'}>{b.vsdc.compliant ? 'Compliant in ZRA' : 'Non-compliant in ZRA'}</Chip>;
}

export function Compliance() {
  const { request } = useAuth();
  const [params, setParams] = useSearchParams();
  const tpinStatus = params.get('tpin_status') ?? '';
  const complianceStatus = params.get('compliance_status') ?? '';
  const list = usePaged<Business>('/admin/zra/businesses', { tpin_status: tpinStatus, compliance_status: complianceStatus });
  const [change, setChange] = useState<Change | null>(null);

  const set = (key: string, value: string) => {
    const p = new URLSearchParams(params);
    if (value) p.set(key, value);
    else p.delete(key);
    setParams(p);
  };

  const edit = (b: Business, patch: Partial<Change> = {}) =>
    setChange({ business: b, tpin_status: b.tpin_status, compliance_status: b.compliance_status, ...patch });

  const unchanged = change !== null && change.tpin_status === change.business.tpin_status && change.compliance_status === change.business.compliance_status;

  return (
    <>
      <PageHead title="TPINs & supplier compliance" />
      <p className="sub">
        A non-compliant supplier, or one whose TPIN is rejected, can't request new financing; it can still add invoices. Every change
        is logged with your reason. The ZRA column is a live check <span className="sim">SIMULATION</span>.
      </p>
      <div className="toolbar">
        <select aria-label="TPIN status" value={tpinStatus} onChange={(e) => set('tpin_status', e.target.value)}>
          <option value="">Any TPIN status</option>
          <option value="pending_review">Pending review</option>
          <option value="verified">Verified</option>
          <option value="rejected">Rejected</option>
        </select>
        <select aria-label="Compliance" value={complianceStatus} onChange={(e) => set('compliance_status', e.target.value)}>
          <option value="">Any compliance</option>
          <option value="compliant">Compliant</option>
          <option value="non_compliant">Non-compliant</option>
        </select>
      </div>
      <ErrorBanner error={list.error} onRetry={list.reload} />
      {list.loading && list.items.length === 0 ? (
        <Loading what="Loading and checking with ZRA" />
      ) : list.items.length === 0 ? (
        <Empty>No businesses match.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Business</th>
              <th>TPIN</th>
              <th>Roles</th>
              <th>Signed up</th>
              <th>TPIN status</th>
              <th>Compliance</th>
              <th>ZRA says</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.items.map((b) => (
              <tr key={b.id} className={b.needs_review ? 'attention' : undefined}>
                <td>
                  {b.name}
                  {b.needs_review && <small className="block warn-text">Needs review</small>}
                </td>
                <td className="mono">{b.tpin}</td>
                <td>{b.roles.map(humanize).join(', ') || '—'}</td>
                <td>{day(b.created_at)}</td>
                <td>
                  <StateChip state={b.tpin_status} />
                </td>
                <td>
                  <StateChip state={b.compliance_status} />
                </td>
                <td>
                  <VsdcCell b={b} />
                </td>
                <td className="num nowrap">
                  {b.tpin_status === 'pending_review' ? (
                    <>
                      <button type="button" className="btn sm out" onClick={() => edit(b, { tpin_status: 'rejected' })}>
                        Reject
                      </button>{' '}
                      <button type="button" className="btn sm" onClick={() => edit(b, { tpin_status: 'verified' })}>
                        Confirm
                      </button>
                    </>
                  ) : (
                    <button type="button" className="btn sm out" onClick={() => edit(b)}>
                      Change
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={list.loadMore} />

      <ReasonDialog
        open={change !== null}
        title={`${change?.business.name ?? ''} · ${change?.business.tpin ?? ''}`}
        confirm={unchanged ? 'Nothing changed' : 'Save change'}
        maxLength={1000}
        placeholder="e.g. TPIN confirmed against the ZRA register"
        onClose={() => setChange(null)}
        onSubmit={async (reason) => {
          const c = change!;
          const body: Record<string, string> = { reason };
          if (c.tpin_status !== c.business.tpin_status) body.tpin_status = c.tpin_status;
          if (c.compliance_status !== c.business.compliance_status) body.compliance_status = c.compliance_status;
          await request(`/admin/zra/businesses/${c.business.id}`, { method: 'PATCH', body });
          list.reload();
        }}
      >
        {change && (
          <div className="two">
            <label className="field">
              <span>TPIN status</span>
              <select value={change.tpin_status} onChange={(e) => setChange({ ...change, tpin_status: e.target.value as TpinStatus })}>
                <option value="pending_review">Pending review</option>
                <option value="verified">Verified</option>
                <option value="rejected">Rejected</option>
              </select>
            </label>
            <label className="field">
              <span>Compliance</span>
              <select
                value={change.compliance_status}
                onChange={(e) => setChange({ ...change, compliance_status: e.target.value as ComplianceStatus })}
              >
                <option value="compliant">Compliant</option>
                <option value="non_compliant">Non-compliant</option>
              </select>
            </label>
          </div>
        )}
      </ReasonDialog>
    </>
  );
}
