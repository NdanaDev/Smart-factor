import { Link, useParams } from 'react-router-dom';
import { useGet } from '../../lib/hooks';
import { day, humanize, kwacha, legLabel, when } from '../../lib/format';
import type { Settlement } from '../../lib/types';
import { Banner, Empty, ErrorBanner, KV, Loading, PageHead, Panel, StateChip } from '../../components/ui';
import { LegsTable } from '../../components/LegsTable';

// One financing from request to settlement: GET /admin/settlements/{financing_id}.
// Every figure comes from the rules engine; the app only shows it.

const CHECKS: Record<string, string> = {
  operating_plus_vat_equals_advance: 'Operating + VAT wallet = advance',
  advance_plus_interest_equals_repayment: 'Advance + interest = repayment',
  payout_legs_equal_payment: 'Payout legs = buyer payment',
  lender_repaid_in_full: 'Financing partner repaid in full',
  everyone_adds_up_to_invoice: 'Everyone adds up to the invoice',
};

export function SettlementDetail() {
  const { financingId } = useParams();
  const { data: f, error, loading, reload } = useGet<Settlement>(`/admin/settlements/${financingId}`);

  if (loading && !f) return <Loading />;
  if (!f) return <ErrorBanner error={error} onRetry={reload} />;

  const r = f.reconciliation;

  return (
    <>
      <p className="back">
        <Link to="/lending">← Lending queue</Link> · <Link to="/escrow">Escrow</Link>
      </p>
      <PageHead title={`Financing · ${f.mark_id}`}>
        <StateChip state={f.state} />
      </PageHead>
      <ErrorBanner error={error} onRetry={reload} />
      {f.held_from && <Banner kind="hold">On hold while a credit note is reviewed by the ZRA-Admin (was {humanize(f.held_from)}).</Banner>}
      {f.adjusted && (
        <Banner kind="info">
          Adjusted after a credit-note review: the buyer pays {kwacha(f.payable)} instead of {kwacha(f.invoice_total)}.
        </Banner>
      )}

      <div className="cols">
        <Panel title="Terms (from the rules engine)">
          <KV label="Invoice total">{kwacha(f.invoice_total)}</KV>
          {f.adjusted && <KV label="Payable after credit notes">{kwacha(f.payable)}</KV>}
          <KV label="Advance">{kwacha(f.offer.advance)}</KV>
          <KV label="→ operating wallet" indent>
            {kwacha(f.offer.operating)}
          </KV>
          <KV label="→ VAT wallet" indent>
            {kwacha(f.offer.vat_set_aside)}
          </KV>
          <KV label="Interest (2% flat)">{kwacha(f.offer.interest)}</KV>
          <KV label="Repayment from escrow" strong>
            {kwacha(f.offer.repayment)}
          </KV>
          <KV label="Due">
            {day(f.offer.due_date)}
            {f.offer.term_days !== null && ` · ${f.offer.term_days} days (max 90)`}
          </KV>
          <p className="sub">{f.offer.terms_note}</p>
        </Panel>

        <Panel title="Financing partner's decision">
          {f.decision ? (
            <>
              <KV label="Outcome">
                <StateChip state={f.decision.outcome} />
              </KV>
              {f.decision.reason && <KV label="Reason">{f.decision.reason}</KV>}
              <KV label="Decided">{when(f.decision.decided_at)}</KV>
            </>
          ) : (
            <p className="sub">No decision yet. The lender follow-up job asks again every few minutes.</p>
          )}
          <div className="hr" />
          <KV label="Collected into escrow">{kwacha(f.collected)}</KV>
          <KV label="Still to collect" strong>
            {kwacha(f.outstanding)}
          </KV>
        </Panel>
      </div>

      <Panel title="Payouts">
        {f.payouts.length === 0 ? (
          <Empty>No payouts yet.</Empty>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Leg</th>
                <th className="num">Amount</th>
                <th>Status</th>
                <th className="num">Attempts</th>
              </tr>
            </thead>
            <tbody>
              {f.payouts.map((p, i) => (
                <tr key={i}>
                  <td>{legLabel(p.leg)}</td>
                  <td className="num">{kwacha(p.amount)}</td>
                  <td>
                    <StateChip state={p.state} />
                  </td>
                  <td className="num">{p.attempts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      {f.collections.map((c) => (
        <Panel
          key={c.collection_id}
          title={
            <>
              Buyer payment · {kwacha(c.amount)} · <span className="mono">{c.reference ?? '—'}</span>
            </>
          }
          actions={<span className="sub">{when(c.received_at)}</span>}
        >
          <LegsTable legs={c.legs} onChanged={reload} />
        </Panel>
      ))}

      <Panel title="Reconciliation checks">
        {r.balanced ? (
          <Banner kind="ok">All checks pass: the records add up.</Banner>
        ) : (
          <Banner kind="bad">Some records don't add up. Investigate before anything else is paid.</Banner>
        )}
        {r.mismatches.map((m) => (
          <KV key={m.check} label={CHECKS[m.check] ?? humanize(m.check)}>
            expected {kwacha(m.expected)}, found {kwacha(m.actual)} ✖
          </KV>
        ))}
        {r.breakdown && (
          <>
            <div className="hr" />
            <KV label="Supplier received">{kwacha(r.breakdown.supplier_total)}</KV>
            <KV label="VAT set aside">{kwacha(r.breakdown.vat_allocated)}</KV>
            <KV label="Financing partner: principal">{kwacha(r.breakdown.lender_principal)}</KV>
            <KV label="Financing partner: interest">{kwacha(r.breakdown.lender_interest)}</KV>
          </>
        )}
      </Panel>
    </>
  );
}
