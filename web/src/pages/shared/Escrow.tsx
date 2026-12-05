import { Link } from 'react-router-dom';
import { usePaged } from '../../lib/hooks';
import { kwacha, when } from '../../lib/format';
import type { Collection } from '../../lib/types';
import { Empty, ErrorBanner, LoadMore, Loading, PageHead, StateChip } from '../../components/ui';
import { LegsTable } from '../../components/LegsTable';

// Escrow: GET /admin/escrow/collections. Each buyer payment into the Zamtel escrow
// account, and the split released from it: the financing partner first, then the supplier.

export function Escrow() {
  const list = usePaged<Collection>('/admin/escrow/collections');

  return (
    <>
      <PageHead title="Escrow & settlement" />
      <p className="sub">
        Buyer payments into the Zamtel escrow account and the payouts released from each one. A repeated payment notice with the
        same reference is recognised and pays nothing twice.
      </p>
      <ErrorBanner error={list.error} onRetry={list.reload} />
      {list.loading && list.items.length === 0 ? (
        <Loading />
      ) : list.items.length === 0 ? (
        <Empty>No buyer payments have reached escrow yet.</Empty>
      ) : (
        <div className="stack">
          {list.items.map((c) => (
            <section key={c.collection_id} className="panel">
              <div className="panel-head">
                <h2>
                  <Link to={`/escrow/${c.financing_id}`}>{c.mark_id}</Link> · {kwacha(c.amount)} received
                </h2>
                <StateChip state={c.financing_state} />
              </div>
              <div className="meta">
                <span>From buyer TPIN <b className="mono">{c.payer_tpin ?? '—'}</b></span>
                <span>Reference <b className="mono">{c.reference ?? '—'}</b></span>
                <span>{when(c.received_at)}</span>
              </div>
              <LegsTable legs={c.legs} onChanged={list.reload} />
            </section>
          ))}
        </div>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={list.loadMore} />
    </>
  );
}
