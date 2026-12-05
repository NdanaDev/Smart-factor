import { useState } from 'react';
import { useAuth } from '../../lib/auth';
import { useGet } from '../../lib/hooks';
import { kwacha, legLabel, when } from '../../lib/format';
import type { PayoutHold, ReleaseResult } from '../../lib/types';
import { Banner, Empty, ErrorBanner, Json, KV, Loading, PageHead, Panel } from '../../components/ui';
import { ReasonDialog } from '../../components/ReasonDialog';

// Held payouts (FR-I-008): GET /admin/payout-holds, POST /admin/payout-holds/{wallet_id}/release.
// A payout wallet changed close to a settlement is held; nothing is sent to it until the
// Zamtel-Admin confirms the change is genuine. Releasing sends what waited.

export function HeldPayouts() {
  const { request } = useAuth();
  const { data, error, loading, reload } = useGet<{ items: PayoutHold[] }>('/admin/payout-holds');
  const [releasing, setReleasing] = useState<PayoutHold | null>(null);
  const [result, setResult] = useState<ReleaseResult | null>(null);

  return (
    <>
      <PageHead title="Held payouts" />
      <p className="sub">
        A supplier changed their payout wallet close to a settlement. Check the change is genuine (the supplier passed the
        step-up code) before releasing. Release sends the waiting payouts to the new wallet with their original references.
      </p>
      <ErrorBanner error={error} onRetry={reload} />
      {result && <ReleaseSummary result={result} onDismiss={() => setResult(null)} />}

      {loading && !data ? (
        <Loading />
      ) : !data || data.items.length === 0 ? (
        <Empty>No payouts are held.</Empty>
      ) : (
        <div className="stack">
          {data.items.map((h) => {
            const legs = h.waiting.settlement_legs;
            const dayOne = h.waiting.day_one;
            return (
              <Panel
                key={h.wallet_id}
                title={
                  <>
                    {h.supplier.name} <span className="mono muted">{h.supplier.tpin}</span>
                  </>
                }
                actions={
                  <button type="button" className="btn" onClick={() => setReleasing(h)}>
                    Release payout
                  </button>
                }
              >
                <Banner kind="warn">Wallet changed {when(h.changed_at)}. Payouts to it wait until you release them.</Banner>
                <KV label="Payout wallet now">
                  <span className="mono">{h.wallet}</span>
                </KV>
                {h.change && (
                  <>
                    <KV label="Changed from">
                      <span className="mono">{h.change.from ?? '—'}</span>
                    </KV>
                    <KV label="Changed to">
                      <span className="mono">{h.change.to ?? '—'}</span>
                    </KV>
                    <Json value={h.change.step_up} label="Step-up check" />
                  </>
                )}
                <div className="hr" />
                <h3 className="small-h">Waiting</h3>
                {legs.length === 0 && dayOne.length === 0 && <p className="sub">Nothing is waiting yet.</p>}
                {(legs.length > 0 || dayOne.length > 0) && (
                  <table>
                    <thead>
                      <tr>
                        <th>Mark ID</th>
                        <th>Payout</th>
                        <th className="num">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dayOne.map((d) => (
                        <tr key={`d-${d.financing_id}`}>
                          <td>{d.mark_id}</td>
                          <td>Day 1 operating payout</td>
                          <td className="num">{kwacha(d.amount)}</td>
                        </tr>
                      ))}
                      {legs.map((l) => (
                        <tr key={l.leg_id}>
                          <td>{l.mark_id}</td>
                          <td>
                            {legLabel(l.leg)} · {l.state}
                          </td>
                          <td className="num">{kwacha(l.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Panel>
            );
          })}
        </div>
      )}

      <ReasonDialog
        open={releasing !== null}
        title={`Release payouts · ${releasing?.supplier.name ?? ''}`}
        intro="Release only after confirming the wallet change with the supplier. The open wallet-change flag is resolved with this reason."
        placeholder="e.g. Supplier confirmed the new wallet by phone; step-up code passed"
        confirm="Release payouts"
        onClose={() => setReleasing(null)}
        onSubmit={async (reason) => {
          const res = await request<ReleaseResult>(`/admin/payout-holds/${releasing!.wallet_id}/release`, {
            method: 'POST',
            body: { reason },
          });
          setResult(res);
          reload();
        }}
      />
    </>
  );
}

function ReleaseSummary({ result, onDismiss }: { result: ReleaseResult; onDismiss: () => void }) {
  return (
    <Panel
      title={`Released · ${result.wallet}`}
      actions={
        <button type="button" className="link" onClick={onDismiss}>
          Dismiss
        </button>
      }
    >
      <Banner kind="ok">The wallet is active again. {result.sent.length} payout(s) sent.</Banner>
      {result.sent.map((s, i) => (
        <KV key={`s${i}`} label={`${s.mark_id} · sent`}>
          {kwacha(s.amount)}
        </KV>
      ))}
      {result.needs_reissue.length > 0 && (
        <Banner kind="bad">
          {result.needs_reissue.length} payout(s) need a person: Zamtel already has them for the old wallet, so they can't go to
          the new one under the same reference.
        </Banner>
      )}
      {result.needs_reissue.map((s, i) => (
        <KV key={`r${i}`} label={`${s.mark_id} · needs reissue`}>
          {kwacha(s.amount)}
        </KV>
      ))}
      {result.not_sent.map((s, i) => (
        <KV key={`n${i}`} label={`${s.mark_id} · not sent (${s.reason})`}>
          {kwacha(s.amount)}
        </KV>
      ))}
      {result.retried_by_job.length > 0 && (
        <p className="sub">{result.retried_by_job.length} failed payout(s) will be retried by the payout-retry job.</p>
      )}
    </Panel>
  );
}
