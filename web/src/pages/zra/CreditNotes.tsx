import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { useAction, useGet } from '../../lib/hooks';
import { humanize, kwacha, when } from '../../lib/format';
import type { CreditNoteCheckResult, CreditNoteDecision, CreditNoteReview } from '../../lib/types';
import { Banner, Empty, ErrorBanner, Json, KV, Loading, PageHead, Panel, StateChip } from '../../components/ui';
import { ReasonDialog } from '../../components/ReasonDialog';

// Credit note after financing (flows.md; FR-I-005):
//   GET  /admin/zra/credit-note-reviews            frozen invoices waiting for a decision
//   POST /admin/zra/credit-note-reviews/{mark_id}  { outcome: continue | adjust, reason }
//   POST /admin/zra/credit-note-check              run the daily check now (demo)
// The rules engine works out the figures. Money already paid out is never reversed automatically.

export function CreditNotes() {
  const { request } = useAuth();
  const { data, error, loading, reload } = useGet<{ items: CreditNoteReview[] }>('/admin/zra/credit-note-reviews');
  const [deciding, setDeciding] = useState<{ review: CreditNoteReview; outcome: 'continue' | 'adjust' } | null>(null);
  const [decided, setDecided] = useState<CreditNoteDecision | null>(null);
  const [checked, setChecked] = useState<CreditNoteCheckResult | null>(null);
  const check = useAction(() => request<CreditNoteCheckResult>('/admin/zra/credit-note-check', { method: 'POST' }));

  return (
    <>
      <PageHead title="Credit-note reviews">
        <button
          type="button"
          className="btn out"
          disabled={check.busy}
          onClick={async () => {
            const res = await check.run();
            if (res) {
              setChecked(res);
              reload();
            }
          }}
        >
          {check.busy ? 'Checking ZRA…' : 'Run the credit-note check now'}
        </button>
      </PageHead>
      <p className="sub">
        When ZRA shows a credit note against a financed invoice, the invoice is frozen and its financing put on hold until you
        decide. Either way the invoice is unfrozen and its flag resolved.
      </p>
      <ErrorBanner error={check.error} />
      {checked && (
        <Banner kind={checked.flagged ? 'hold' : 'ok'}>
          Checked {checked.checked} invoice(s) with ZRA: {checked.flagged} new credit note(s) found
          {checked.unavailable ? `, ${checked.unavailable} skipped (ZRA unavailable)` : ''}
          {checked.failed ? `, ${checked.failed} failed` : ''}.
        </Banner>
      )}
      {decided && (
        <Banner kind="ok">
          {decided.mark_id}: {decided.outcome === 'adjust' ? `adjusted; the buyer now pays ${kwacha(decided.payable)}` : 'continues as invoiced'}.
          {decided.payouts_sent.length > 0 && ` ${decided.payouts_sent.length} payout(s) that waited in escrow were sent.`}
        </Banner>
      )}
      <ErrorBanner error={error} onRetry={reload} />

      {loading && !data ? (
        <Loading />
      ) : !data || data.items.length === 0 ? (
        <Empty>No frozen invoices. Nothing to decide.</Empty>
      ) : (
        <div className="stack">
          {data.items.map((r) => (
            <ReviewCard key={r.mark_id} r={r} onDecide={(outcome) => setDeciding({ review: r, outcome })} />
          ))}
        </div>
      )}

      <ReasonDialog
        open={deciding !== null}
        title={deciding?.outcome === 'adjust' ? `Adjust · ${deciding.review.mark_id}` : `Continue as invoiced · ${deciding?.review.mark_id ?? ''}`}
        intro={deciding?.outcome === 'adjust' ? deciding.review.options.adjust : deciding?.review.options.continue}
        label="What the review found"
        placeholder="e.g. Credit note CN-0007 confirmed with the supplier: wrong price on line 2"
        maxLength={1000}
        confirm={deciding?.outcome === 'adjust' ? 'Adjust and unfreeze' : 'Continue and unfreeze'}
        onClose={() => setDeciding(null)}
        onSubmit={async (reason) => {
          const res = await request<CreditNoteDecision>(`/admin/zra/credit-note-reviews/${encodeURIComponent(deciding!.review.mark_id)}`, {
            method: 'POST',
            body: { outcome: deciding!.outcome, reason },
          });
          setDecided(res);
          reload();
        }}
      />
    </>
  );
}

function ReviewCard({ r, onDecide }: { r: CreditNoteReview; onDecide: (o: 'continue' | 'adjust') => void }) {
  const i = r.impact;
  return (
    <Panel
      title={
        <>
          {r.number ?? r.mark_id} <span className="mono muted">{r.mark_id}</span>
        </>
      }
      actions={<StateChip state="frozen" label="Frozen" />}
    >
      <div className="cols">
        <div>
          <KV label="Supplier">
            {r.supplier.name} · <span className="mono">{r.supplier.tpin}</span>
          </KV>
          <KV label="Buyer">
            {r.buyer.name ?? '—'} · <span className="mono">{r.buyer.tpin}</span>
          </KV>
          <KV label="Frozen">{when(r.frozen_at)}</KV>
          {r.financing && (
            <KV label="Financing">
              <Link to={`/escrow/${r.financing.id}`}>{humanize(r.financing.state)}</Link>
              {r.financing.held_from && ` (was ${humanize(r.financing.held_from)})`}
            </KV>
          )}
          <KV label="Paid into escrow so far">{kwacha(r.paid_into_escrow)}</KV>
          <Json value={r.credit_notes} label={`Credit notes recorded (${r.credit_notes.length})`} />
        </div>
        <div>
          <KV label="Original invoice">{kwacha(r.invoice_total)}</KV>
          {i ? (
            <>
              <KV label="Credit notes (net + VAT)">
                −{kwacha(i.credited_net_amount)} − {kwacha(i.credited_vat_amount)}
              </KV>
              <KV label="Buyer would owe now" strong>
                {kwacha(i.adjusted_gross_amount)}
              </KV>
              <KV label="→ financing partner first" indent>
                {kwacha(i.expected_to_lender)}
              </KV>
              <KV label="→ supplier" indent>
                {kwacha(i.expected_to_supplier)}
              </KV>
              {i.over_advanced_amount !== '0.00' && <KV label="Advance above the new 80%">{kwacha(i.over_advanced_amount)}</KV>}
              {i.vat_wallet_excess !== '0.00' && <KV label="VAT set-aside no longer needed">{kwacha(i.vat_wallet_excess)}</KV>}
              {i.lender_shortfall !== '0.00' && <KV label="Partner shortfall">{kwacha(i.lender_shortfall)}</KV>}
            </>
          ) : (
            <Banner kind="warn">The rules engine couldn't work out an adjusted amount; only "continue" is possible.</Banner>
          )}
        </div>
      </div>
      <div className="actions">
        <button type="button" className="btn out" onClick={() => onDecide('continue')}>
          Continue as invoiced
        </button>
        <button type="button" className="btn" disabled={!i || !r.options.adjust} onClick={() => onDecide('adjust')}>
          Adjust to the credit note
        </button>
      </div>
      <p className="sub">Money already paid out is never reversed automatically.</p>
    </Panel>
  );
}
