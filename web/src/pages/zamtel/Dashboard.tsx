import { Link } from 'react-router-dom';
import { useGet } from '../../lib/hooks';
import { kwacha } from '../../lib/format';
import type { ZamtelDashboard } from '../../lib/types';
import { StateChip } from '../../components/ui';
import { Icon, type IconName } from '../../components/icons';

// Zamtel-Admin payments dashboard: GET /admin/zamtel/dashboard (backend-design §3.4).
// Read-only: the financing partner decides, this page follows.

type ActKey = 'failed_payouts' | 'held_payouts' | 'overdue' | 'referred' | 'on_hold';

// In order of severity.
const ACTIONS: { key: ActKey; chip: string; tone: 'bad' | 'warn'; to: string | null; text: (n: number) => string }[] = [
  { key: 'failed_payouts', chip: 'Failed', tone: 'bad', to: '/escrow', text: (n) => `${n} failed payout leg${n === 1 ? '' : 's'}` },
  { key: 'overdue', chip: 'Overdue', tone: 'bad', to: '/lending?tab=active', text: (n) => `${n} buyer payment${n === 1 ? '' : 's'} overdue` },
  { key: 'held_payouts', chip: 'Held', tone: 'warn', to: '/holds', text: (n) => `${n} payout${n === 1 ? '' : 's'} held` },
  { key: 'referred', chip: 'Referred', tone: 'warn', to: '/lending?tab=referred', text: (n) => `${n} waiting for the financing partner` },
  // A credit note under ZRA review: nothing for Zamtel to open.
  { key: 'on_hold', chip: 'On hold', tone: 'warn', to: null, text: (n) => `${n} on hold for ZRA review` },
];

const CHIP_ORDER: ActKey[] = ['referred', 'held_payouts', 'failed_payouts', 'overdue', 'on_hold'];

/** An amount with a smaller, muted "K". A dash when there is no figure, never a false zero. */
function Amount({ value }: { value: string | undefined }) {
  const [sign, number] = kwacha(value).split('K');
  if (number === undefined) return <>{sign}</>;
  return (
    <>
      {sign}
      <span className="cur">K</span>
      {number}
    </>
  );
}

function Stat(props: { label: string; icon: IconName; loading: boolean; warn?: boolean; value: React.ReactNode; children?: React.ReactNode }) {
  return (
    <section className={`stat${props.warn ? ' warn' : ''}`} aria-label={props.label}>
      <div className="stat-head">
        <span>{props.label}</span>
        <span className="stat-icon">
          <Icon name={props.icon} />
        </span>
      </div>
      <div className="stat-value">{props.loading ? <span className="skeleton" /> : props.value}</div>
      {props.children}
    </section>
  );
}

export function ZamtelDashboardPage() {
  const { data, error, loading, reload } = useGet<ZamtelDashboard>('/admin/zamtel/dashboard');
  const pending = loading && !data;
  const act = data?.act_on;
  const needsAction = act ? ACTIONS.reduce((sum, a) => sum + act[a.key], 0) : 0;
  const todo = act ? ACTIONS.filter((a) => act[a.key] > 0) : [];
  const n = data?.financings_outstanding;

  return (
    <div className="dash" aria-busy={pending}>
      <div className="page-title">
        <h1>Payments dashboard</h1>
        <p>Advances, interest and escrow at a glance. Synthetic data only.</p>
      </div>

      {error ? (
        <div className="load-error" role="alert">
          <Icon name="warning" size={20} />
          <div>
            <h2>We couldn't load the dashboard</h2>
            <p>Some figures may be missing or out of date. Try again.</p>
            <button type="button" className="link" onClick={reload}>
              Retry
            </button>
          </div>
        </div>
      ) : null}

      <div className="stats">
        <Stat label="Advances outstanding" icon="banknote" loading={pending} value={<Amount value={data?.advances_outstanding} />}>
          {data && <p>{`${n} financing${n === 1 ? '' : 's'}`}</p>}
        </Stat>
        <Stat label="Interest due" icon="percent" loading={pending} value={<Amount value={data?.interest_due} />}>
          {data && <p>2% flat per advance, to the financing partner</p>}
        </Stat>
        <Stat label="Escrow balance" icon="vault" loading={pending} value={<Amount value={data?.escrow_balance} />}>
          {data && <p>Zamtel escrow account</p>}
        </Stat>
        <Stat label="Needs action" icon={needsAction ? 'warning' : 'check'} warn={needsAction > 0} loading={pending} value={act ? needsAction : '—'}>
          {act && (
            <ul className="counts">
              {CHIP_ORDER.map((key) => {
                const a = ACTIONS.find((x) => x.key === key)!;
                return (
                  <li key={key} className={act[key] > 0 ? a.tone : undefined}>
                    {a.chip} <b>{act[key]}</b>
                  </li>
                );
              })}
            </ul>
          )}
        </Stat>
      </div>

      <div className="dash-row">
        <section className="box recent" aria-labelledby="recent-h">
          <header>
            <h2 id="recent-h">Recent financings</h2>
            <Link to="/lending">
              Lending queue <Icon name="arrow" size={14} />
            </Link>
          </header>
          <div className="recent-cols" aria-hidden>
            <span>Reference</span>
            <span>Supplier</span>
            <span>Amount</span>
            <span>Status</span>
          </div>
          {pending && (
            <div className="recent-empty">
              <span className="skeleton" />
            </div>
          )}
          {!pending && !data && <div className="recent-empty">—</div>}
          {data && data.recent.length === 0 && (
            <div className="recent-empty">
              <span className="circle">
                <Icon name="tray" size={22} />
              </span>
              <h3>No financing requests yet</h3>
              <p>New requests will show up here as they come in.</p>
              <Link className="btn out" to="/lending">
                Open lending queue
              </Link>
            </div>
          )}
          {data && data.recent.length > 0 && (
            <>
              <ul>
                {data.recent.slice(0, 5).map((f) => (
                  <li key={f.financing_id}>
                    <Link to={`/escrow/${f.financing_id}`}>
                      <span className="ref">{f.mark_id}</span>
                      <span className="supplier">{f.supplier}</span>
                      <span className="amount">{kwacha(f.advance)}</span>
                      <span>
                        <StateChip state={f.state} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              <footer>
                <Link to="/lending">
                  View all in Lending queue <Icon name="arrow" size={14} />
                </Link>
              </footer>
            </>
          )}
        </section>

        <section className="box act" aria-labelledby="act-h">
          <h2 id="act-h">Act on these</h2>
          {pending && <span className="skeleton" />}
          {!pending && !act && <p>—</p>}
          {act && needsAction === 0 && act.open_flags === 0 && (
            <div className="all-clear" role="status">
              <span>
                <Icon name="check" size={14} />
              </span>
              <div>
                <h3>All clear</h3>
                <p>Nothing needs your attention right now.</p>
              </div>
            </div>
          )}
          {act && (todo.length > 0 || act.open_flags > 0) && (
            <ul className="todo">
              {todo.map((a) => (
                <li key={a.key}>
                  <span className={`tag ${a.tone}`}>{a.chip}</span>
                  <span>{a.text(act[a.key])}</span>
                  {a.to && <Link to={a.to}>Review</Link>}
                </li>
              ))}
              {act.open_flags > 0 && (
                <li>
                  <span className="tag warn">Flags</span>
                  <span>{`${act.open_flags} open payment flag${act.open_flags === 1 ? '' : 's'}`}</span>
                  <Link to="/flags">Review</Link>
                </li>
              )}
            </ul>
          )}
          <p className="note">
            <Icon name="info" size={16} />
            The financing partner makes every credit decision. This dashboard follows them; it doesn't approve or reject.
          </p>
        </section>
      </div>
    </div>
  );
}
