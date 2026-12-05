import { Link, useSearchParams } from 'react-router-dom';
import { usePaged } from '../../lib/hooks';
import { day, humanize, kwacha } from '../../lib/format';
import type { QueueItem } from '../../lib/types';
import { Chip, Empty, ErrorBanner, LoadMore, Loading, PageHead, StateChip, Tabs } from '../../components/ui';

// Lending queue: GET /admin/lending-queue?tab= (both admins).
// Read-only: the licensed financing partner decides, never the admin (TD-04, gap G3),
// and it is never named. Its decision and reason are shown.

type Tab = 'pending' | 'referred' | 'approved' | 'declined' | 'active' | 'settled';

const TABS: { value: Tab; label: string }[] = [
  { value: 'pending', label: 'Waiting for decision' },
  { value: 'referred', label: 'Referred' },
  { value: 'approved', label: 'Approved' },
  { value: 'active', label: 'Active' },
  { value: 'declined', label: 'Declined / failed' },
  { value: 'settled', label: 'Settled' },
];

export function LendingQueue() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.value === params.get('tab'))?.value ?? 'pending') as Tab;
  const list = usePaged<QueueItem>('/admin/lending-queue', { tab });

  return (
    <>
      <PageHead title="Lending queue" />
      <p className="sub">
        Every financing request from submission to the financing partner's decision and disbursement. The partner decides: this
        view is read-only.
      </p>
      <Tabs value={tab} options={TABS} onChange={(t) => setParams({ tab: t })} />
      <ErrorBanner error={list.error} onRetry={list.reload} />
      {list.loading && list.items.length === 0 ? (
        <Loading />
      ) : list.items.length === 0 ? (
        <Empty>No requests here.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Mark ID</th>
                <th>Supplier</th>
                <th>Buyer</th>
                <th className="num">Invoice</th>
                <th className="num">Advance</th>
                <th className="num">Interest</th>
                <th className="num">Repayment</th>
                <th>Due</th>
                <th>State</th>
                <th>Partner's decision</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((f) => (
                <tr key={f.financing_id}>
                  <td>
                    <Link to={`/escrow/${f.financing_id}`}>{f.mark_id}</Link>
                    <small className="block">{day(f.requested_at)}</small>
                  </td>
                  <td>
                    {f.supplier.name}
                    <small className="block mono">{f.supplier.tpin}</small>
                  </td>
                  <td>
                    {f.buyer.name ?? '—'}
                    <small className="block mono">{f.buyer.tpin}</small>
                  </td>
                  <td className="num">{kwacha(f.invoice_total)}</td>
                  <td className="num">{kwacha(f.advance)}</td>
                  <td className="num">{kwacha(f.interest)}</td>
                  <td className="num">{kwacha(f.repayment)}</td>
                  <td>{day(f.due_date)}</td>
                  <td>
                    <StateChip state={f.state} />
                    {f.held_from && <small className="block">from {humanize(f.held_from)}</small>}
                    {f.open_flags > 0 && (
                      <small className="block">
                        <Chip tone="warn">
                          {f.open_flags} open flag{f.open_flags > 1 ? 's' : ''}
                        </Chip>
                      </small>
                    )}
                  </td>
                  <td>
                    {f.decision ? (
                      <>
                        <StateChip state={f.decision.outcome} />
                        {f.decision.reason && <small className="block">{f.decision.reason}</small>}
                      </>
                    ) : (
                      <span className="muted">Not yet</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={list.loadMore} />
    </>
  );
}
