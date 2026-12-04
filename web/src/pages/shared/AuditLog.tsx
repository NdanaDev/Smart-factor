import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { useAction, usePaged } from '../../lib/hooks';
import { short, when } from '../../lib/format';
import type { AuditEvent, AuditVerify } from '../../lib/types';
import { Banner, Empty, ErrorBanner, LoadMore, Loading, PageHead } from '../../components/ui';

// Audit log: GET /audit and GET /audit/verify (both admins). Read-only. Every event
// is chained to the one before it by a SHA-256 hash; "Check the chain" recomputes it.

export function AuditLog() {
  const { request } = useAuth();
  const [params, setParams] = useSearchParams();
  const filters = {
    mark_id: params.get('mark_id') ?? '',
    event_type: params.get('event_type') ?? '',
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
  };
  const [form, setForm] = useState(filters);
  const list = usePaged<AuditEvent>('/audit', filters);
  const [verify, setVerify] = useState<AuditVerify | null>(null);
  const check = useAction(() => request<AuditVerify>('/audit/verify'));
  const [open, setOpen] = useState<string | null>(null);

  return (
    <>
      <PageHead title="Audit log" sim={false}>
        <button
          type="button"
          className="btn out"
          disabled={check.busy}
          onClick={async () => {
            const res = await check.run();
            if (res) setVerify(res);
          }}
        >
          {check.busy ? 'Checking…' : 'Check the chain'}
        </button>
      </PageHead>
      <ErrorBanner error={check.error} />
      {verify &&
        (verify.valid ? (
          <Banner kind="ok">Chain intact: all {verify.checked} events match the hash of the event before them.</Banner>
        ) : (
          <Banner kind="bad">
            Chain broken at event #{verify.first_break?.event_id}: {verify.first_break?.problem}. The {verify.checked} events before
            it are intact.
          </Banner>
        ))}

      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          const p = new URLSearchParams();
          for (const [k, v] of Object.entries(form)) if (v.trim()) p.set(k, v.trim());
          setParams(p);
        }}
      >
        <input aria-label="Mark ID" placeholder="Mark ID" value={form.mark_id} onChange={(e) => setForm({ ...form, mark_id: e.target.value })} />
        <input
          aria-label="Event type"
          placeholder="Event type, e.g. flag_raised"
          value={form.event_type}
          onChange={(e) => setForm({ ...form, event_type: e.target.value })}
        />
        <label className="inline-label">
          From <input type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} />
        </label>
        <label className="inline-label">
          To <input type="date" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} />
        </label>
        <button type="submit" className="btn out sm">
          Filter
        </button>
      </form>

      <ErrorBanner error={list.error} onRetry={list.reload} />
      {list.loading && list.items.length === 0 ? (
        <Loading />
      ) : list.items.length === 0 ? (
        <Empty>No events match.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>When</th>
              <th>Event</th>
              <th>Mark ID</th>
              <th>Actor</th>
              <th>Hash</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((e) => {
              const id = String(e.event_id);
              return (
                <AuditRow key={id} e={e} open={open === id} onToggle={() => setOpen(open === id ? null : id)} />
              );
            })}
          </tbody>
        </table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={list.loadMore} />
    </>
  );
}

function AuditRow({ e, open, onToggle }: { e: AuditEvent; open: boolean; onToggle: () => void }) {
  return (
    <>
      <tr className="clickable" onClick={onToggle} aria-expanded={open}>
        <td className="mono">{String(e.event_id)}</td>
        <td>{when(e.created_at)}</td>
        <td className="mono">{e.event_type}</td>
        <td className="mono">{e.mark_id ?? '—'}</td>
        <td className="mono">{e.actor === 'system' ? 'system' : short(e.actor, 8, 4)}</td>
        <td className="mono" title={e.hash}>
          {short(e.hash)}
        </td>
      </tr>
      {open && (
        <tr className="expanded">
          <td colSpan={6}>
            <div className="meta">
              <span>
                Previous hash <b className="mono">{e.prev_hash ?? '—'}</b>
              </span>
              <span>
                Hash <b className="mono">{e.hash}</b>
              </span>
              {e.request_id && (
                <span>
                  Request <b className="mono">{e.request_id}</b>
                </span>
              )}
            </div>
            <pre>{JSON.stringify(e.payload, null, 2)}</pre>
          </td>
        </tr>
      )}
    </>
  );
}
