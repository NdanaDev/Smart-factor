import { Link } from 'react-router-dom';
import { useGet } from '../../lib/hooks';
import { day, kwacha } from '../../lib/format';
import type { ZamtelDashboard } from '../../lib/types';
import { Banner, Empty, ErrorBanner, Kpi, Loading, PageHead, Panel, StateChip } from '../../components/ui';

// Zamtel-Admin payments dashboard: GET /admin/zamtel/dashboard (backend-design §3.4).

export function ZamtelDashboardPage() {
  const { data, error, loading, reload } = useGet<ZamtelDashboard>('/admin/zamtel/dashboard');

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBanner error={error} onRetry={reload} />;

  const a = data.act_on;
  const needsAction = a.failed_payouts + a.held_payouts + a.overdue + a.referred + a.on_hold;

  return (
    <>
      <PageHead title="Payments dashboard" />
      <ErrorBanner error={error} onRetry={reload} />
      <div className="kpis">
        <Kpi label="Advances outstanding" value={kwacha(data.advances_outstanding)} note={`${data.financings_outstanding} financings`} />
        <Kpi label="Interest due" value={kwacha(data.interest_due)} note="2% flat per advance, to the financing partner" />
        <Kpi label="Escrow balance" value={kwacha(data.escrow_balance)} note="Zamtel escrow account" />
        <Kpi label="Needs action" value={needsAction} tone={needsAction ? 'bad' : undefined} note="referred · held · failed · overdue · on hold" />
      </div>

      <div className="cols">
        <Panel title="Recent financings" actions={<Link to="/lending">Lending queue →</Link>}>
          {data.recent.length === 0 ? (
            <Empty>No financing requests yet.</Empty>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Mark ID</th>
                  <th>Supplier</th>
                  <th className="num">Advance</th>
                  <th>State</th>
                  <th>Requested</th>
                </tr>
              </thead>
              <tbody>
                {data.recent.map((f) => (
                  <tr key={f.financing_id}>
                    <td>
                      <Link to={`/escrow/${f.financing_id}`}>{f.mark_id}</Link>
                    </td>
                    <td>{f.supplier}</td>
                    <td className="num">{kwacha(f.advance)}</td>
                    <td>
                      <StateChip state={f.state} />
                    </td>
                    <td>{day(f.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title="Act on these">
          {a.held_payouts > 0 && (
            <Banner kind="warn">
              <b>{a.held_payouts} held payout{a.held_payouts > 1 ? 's' : ''}</b> · wallet changed before settlement. <Link to="/holds">Review →</Link>
            </Banner>
          )}
          {a.failed_payouts > 0 && (
            <Banner kind="bad">
              <b>{a.failed_payouts} failed payout leg{a.failed_payouts > 1 ? 's' : ''}</b> · retried automatically; retry by hand from escrow.{' '}
              <Link to="/escrow">Escrow →</Link>
            </Banner>
          )}
          {a.overdue > 0 && (
            <Banner kind="warn">
              <b>{a.overdue} overdue</b> · the buyer hasn't paid by the due date. <Link to="/lending?tab=active">See them →</Link>
            </Banner>
          )}
          {a.referred > 0 && (
            <Banner kind="info">
              <b>{a.referred} referred</b> · waiting for the financing partner's decision. <Link to="/lending?tab=referred">Follow up →</Link>
            </Banner>
          )}
          {a.on_hold > 0 && (
            <Banner kind="hold">
              <b>{a.on_hold} on hold</b> · a credit note is under ZRA review.
            </Banner>
          )}
          {a.open_flags > 0 && (
            <Banner kind="info">
              <b>{a.open_flags} open payment flag{a.open_flags > 1 ? 's' : ''}</b>. <Link to="/flags">Review →</Link>
            </Banner>
          )}
          {needsAction === 0 && a.open_flags === 0 && <Banner kind="ok">Nothing needs your attention right now.</Banner>}
          <p className="sub">The financing partner makes every credit decision. This dashboard follows them; it doesn't approve or reject.</p>
        </Panel>
      </div>
    </>
  );
}
