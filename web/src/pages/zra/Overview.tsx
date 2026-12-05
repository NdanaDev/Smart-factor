import { Link } from 'react-router-dom';
import { roleLabel } from '../../lib/auth';
import { useGet } from '../../lib/hooks';
import { kwacha, ruleLabel, when } from '../../lib/format';
import type { Oversight } from '../../lib/types';
import { Banner, ErrorBanner, KV, Kpi, Loading, PageHead, Panel } from '../../components/ui';

// ZRA-Admin oversight overview: GET /oversight (backend-design §3.5). Read-only totals.

export function ZraOverview() {
  const { data: o, error, loading, reload } = useGet<Oversight>('/oversight');

  if (loading && !o) return <Loading />;
  if (!o) return <ErrorBanner error={error} onRetry={reload} />;

  const toReview = o.compliance.tpin_pending_review + o.invoices.frozen;

  return (
    <>
      <PageHead title="Oversight" />
      <ErrorBanner error={error} onRetry={reload} />
      <div className="kpis">
        <Kpi label="Verified invoices" value={o.invoices.registered} note={kwacha(o.invoices.registered_value)} />
        <Kpi label="VAT set aside" value={kwacha(o.vat.allocated)} note={`${kwacha(o.vat.paid)} paid to ZRA`} />
        <Kpi
          label="Suppliers late on VAT"
          value={o.vat.suppliers_late}
          tone={o.vat.suppliers_late ? 'warn' : undefined}
          note="VAT due by the 18th of the next month"
        />
        <Kpi label="Open flags" value={o.flags.open} tone={o.flags.open ? 'bad' : undefined} note={`${o.flags.raised_30_days} raised in 30 days`} />
      </div>

      {toReview > 0 && (
        <Banner kind="warn">
          {o.compliance.tpin_pending_review > 0 && (
            <>
              <b>{o.compliance.tpin_pending_review}</b> TPIN{o.compliance.tpin_pending_review > 1 ? 's' : ''} pending review (
              <Link to="/compliance?tpin_status=pending_review">review</Link>).{' '}
            </>
          )}
          {o.invoices.frozen > 0 && (
            <>
              <b>{o.invoices.frozen}</b> invoice{o.invoices.frozen > 1 ? 's' : ''} frozen after a credit note (
              <Link to="/credit-notes">decide</Link>).
            </>
          )}
        </Banner>
      )}

      <div className="cols three">
        <Panel title="Invoices">
          <KV label="Waiting for the buyer">{o.invoices.awaiting_buyer}</KV>
          <KV label="Buyer confirmed">{o.invoices.confirmed}</KV>
          <KV label="Disputed">{o.invoices.disputed}</KV>
          <KV label="Financed">{o.invoices.financed}</KV>
          <KV label="Frozen (credit note)">{o.invoices.frozen}</KV>
          <KV label="Overdue">{o.invoices.overdue}</KV>
          <KV label="Settled">{o.invoices.settled}</KV>
          <div className="hr" />
          <KV label="Value financed" strong>
            {kwacha(o.invoices.financed_value)}
          </KV>
        </Panel>

        <Panel title="Financing" actions={<Link to="/lending">Queue →</Link>}>
          <KV label="Requested (all time)">{o.financing.requested}</KV>
          <KV label="Waiting on the partner">{o.financing.waiting_on_lender}</KV>
          <KV label="Active">{o.financing.active}</KV>
          <KV label="Overdue">{o.financing.overdue}</KV>
          <KV label="On hold / under review">{o.financing.on_hold}</KV>
          <KV label="Settled">{o.financing.settled}</KV>
          <KV label="Declined or failed">{o.financing.declined_or_failed}</KV>
        </Panel>

        <Panel title="VAT and compliance" actions={<Link to="/vat">VAT →</Link>}>
          <KV label="VAT set aside">{kwacha(o.vat.allocated)}</KV>
          <KV label="Paid to ZRA">{kwacha(o.vat.paid)}</KV>
          <KV label="On its way">{kwacha(o.vat.pending)}</KV>
          <KV label="Not yet paid" strong>
            {kwacha(o.vat.not_yet_paid)}
          </KV>
          <div className="hr" />
          <KV label="TPINs pending review">{o.compliance.tpin_pending_review}</KV>
          <KV label="TPINs rejected">{o.compliance.tpin_rejected}</KV>
          <KV label="Non-compliant businesses">{o.compliance.non_compliant}</KV>
        </Panel>
      </div>

      <div className="cols">
        <Panel title="Open flags by rule" actions={<Link to="/flags">All flags →</Link>}>
          {o.flags.open_by_rule.length === 0 ? (
            <p className="sub">No open flags.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Assigned to</th>
                  <th className="num">Open</th>
                </tr>
              </thead>
              <tbody>
                {o.flags.open_by_rule.map((r) => (
                  <tr key={`${r.rule_code}-${r.assigned_role}`}>
                    <td>
                      <Link to={`/flags?rule_code=${r.rule_code}`}>{ruleLabel(r.rule_code)}</Link>
                    </td>
                    <td>{roleLabel(r.assigned_role)}</td>
                    <td className="num">{r.n}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="sub">
            {o.flags.resolved_30_days} resolved in the last 30 days. A flag starts a review; it is never proof of fraud.
          </p>
        </Panel>
        <Panel title="Audit log" actions={<Link to="/audit">Open →</Link>}>
          <KV label="Events recorded">{o.audit.events}</KV>
          <KV label="Last event">{when(o.audit.last_event_at)}</KV>
          <p className="sub">Every state change is written to a hash-chained log. Check the chain from the audit log.</p>
        </Panel>
      </div>
    </>
  );
}
