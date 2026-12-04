import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { when } from '../../lib/format';
import type { Notification, NotificationPage } from '../../lib/types';
import { Empty, ErrorBanner, LoadMore, Loading, PageHead } from '../../components/ui';

// Notifications for the admin's role: GET /notifications, POST /notifications/{id}/read,
// POST /notifications/read-all. Each admin sees their role's; read state is per user.

export function Notifications() {
  const { request } = useAuth();
  const [items, setItems] = useState<Notification[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(
    async (after: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const page = await request<NotificationPage>('/notifications', { query: { cursor: after } });
        setItems((prev) => (after ? [...prev, ...page.items] : page.items));
        setCursor(page.next_cursor);
        setUnread(page.unread_count);
      } catch (e) {
        setError(e);
      } finally {
        setLoading(false);
      }
    },
    [request],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  async function markRead(n: Notification) {
    if (n.read) return;
    try {
      const res = await request<{ unread_count: number }>(`/notifications/${n.id}/read`, { method: 'POST' });
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
      setUnread(res.unread_count);
    } catch (e) {
      setError(e);
    }
  }

  async function markAll() {
    try {
      const res = await request<{ unread_count: number }>('/notifications/read-all', { method: 'POST' });
      setItems((prev) => prev.map((x) => ({ ...x, read: true })));
      setUnread(res.unread_count);
    } catch (e) {
      setError(e);
    }
  }

  return (
    <>
      <PageHead title="Notifications" sim={false}>
        {unread > 0 && (
          <button type="button" className="btn out" onClick={() => void markAll()}>
            Mark all read ({unread})
          </button>
        )}
      </PageHead>
      <ErrorBanner error={error} onRetry={() => void load(null)} />
      {loading && items.length === 0 ? (
        <Loading />
      ) : items.length === 0 ? (
        <Empty>No notifications yet.</Empty>
      ) : (
        <ul className="notes">
          {items.map((n) => (
            <li key={n.id} className={n.read ? 'read' : 'unread'}>
              <div className="note-main">
                <b>{n.title}</b>
                <p>{n.body}</p>
                <small>
                  {when(n.created_at)}
                  {n.mark_id && <> · <span className="mono">{n.mark_id}</span></>}
                  {n.kind === 'flag_raised' && (
                    <>
                      {' '}
                      · <Link to="/flags">Open flags</Link>
                    </>
                  )}
                </small>
              </div>
              {!n.read && (
                <button type="button" className="btn sm out" onClick={() => void markRead(n)}>
                  Mark read
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <LoadMore hasMore={cursor !== null} loading={loading} onClick={() => void load(cursor)} />
    </>
  );
}
