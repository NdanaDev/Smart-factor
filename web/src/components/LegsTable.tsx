import { useState } from 'react';
import { useAuth } from '../lib/auth';
import { kwacha, legLabel } from '../lib/format';
import type { Leg } from '../lib/types';
import { ErrorBanner, StateChip } from './ui';

// The payout legs released from one buyer payment. The Zamtel-Admin can retry a
// failed leg: POST /admin/settlement-legs/{id}/retry reuses the leg's idempotency
// key, so money never moves twice.

export function LegsTable({ legs, onChanged }: { legs: Leg[]; onChanged: () => void }) {
  const { user, request } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<string | null>(null);
  const canRetry = user?.role === 'zamtel_admin';

  async function retry(leg: Leg) {
    setBusy(leg.leg_id);
    setError(null);
    setDone(null);
    try {
      await request(`/admin/settlement-legs/${leg.leg_id}/retry`, { method: 'POST' });
      setDone(`${legLabel(leg.leg)} sent to Zamtel again with its original reference.`);
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  if (legs.length === 0) return <p className="sub">No payouts released yet.</p>;

  return (
    <>
      <table className="legs">
        <thead>
          <tr>
            <th>Leg</th>
            <th className="num">Amount</th>
            <th>Status</th>
            <th className="num">Attempts</th>
            {canRetry && <th />}
          </tr>
        </thead>
        <tbody>
          {legs.map((l) => (
            <tr key={l.leg_id}>
              <td>{legLabel(l.leg)}</td>
              <td className="num">{kwacha(l.amount)}</td>
              <td>
                <StateChip state={l.state} />
              </td>
              <td className="num">{l.attempts}</td>
              {canRetry && (
                <td className="num">
                  {l.state === 'failed' && (
                    <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void retry(l)}>
                      {busy === l.leg_id ? 'Sending…' : 'Retry'}
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {done && <p className="sub ok-text">{done}</p>}
      <ErrorBanner error={error} />
    </>
  );
}
