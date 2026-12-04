import { useSearchParams } from 'react-router-dom';
import { useGet } from '../../lib/hooks';
import { day, kwacha, when } from '../../lib/format';
import type { VatOversight } from '../../lib/types';
import { Chip, Empty, ErrorBanner, Kpi, Loading, PageHead, StateChip, Tabs } from '../../components/ui';

// VAT oversight: GET /oversight/vat?late=&as_of=. VAT set aside in a month is due by the
// 18th of the next month. The VAT wallet is a set-aside, not the final liability (BR-07):
// this list is for follow-up, not a tax assessment.

type Show = 'all' | 'late' | 'on_time';

export function Vat() {
  const [params, setParams] = useSearchParams();
  const show = (['late', 'on_time'].includes(params.get('show') ?? '') ? params.get('show') : 'all') as Show;
  const asOf = params.get('as_of') ?? '';
  const { data, error, loading, reload } = useGet<VatOversight>('/oversight/vat', {
    late: show === 'all' ? undefined : show === 'late',
    as_of: asOf,
  });

  const set = (key: string, value: string) => {
    const p = new URLSearchParams(params);
    if (value) p.set(key, value);
    else p.delete(key);
    setParams(p);
  };

  return (
    <>
      <PageHead title="VAT set aside vs VAT paid" />
      <ErrorBanner error={error} onRetry={reload} />
      {loading && !data ? (
        <Loading />
      ) : data ? (
        <>
          <div className="kpis">
            <Kpi label="VAT set aside" value={kwacha(data.totals.vat_allocated)} note="in restricted VAT wallets" />
            <Kpi label="VAT paid to ZRA" value={kwacha(data.totals.vat_paid)} note={`${kwacha(data.totals.vat_pending)} on its way`} />
            <Kpi label="Not yet covered" value={kwacha(data.totals.outstanding)} />
            <Kpi
              label="Suppliers late"
              value={`${data.totals.suppliers_late} of ${data.totals.suppliers}`}
              tone={data.totals.suppliers_late ? 'warn' : undefined}
              note={`due by the ${data.due_day}th of the next month`}
            />
          </div>
          <div className="toolbar">
            <Tabs
              value={show}
              options={[
                { value: 'all', label: 'All suppliers' },
                { value: 'late', label: 'Late' },
                { value: 'on_time', label: 'On time' },
              ]}
              onChange={(s) => set('show', s === 'all' ? '' : s)}
            />
            <label className="inline-label">
              As of <input type="date" value={asOf || data.as_of} onChange={(e) => set('as_of', e.target.value)} />
            </label>
            {asOf && (
              <button type="button" className="link" onClick={() => set('as_of', '')}>
                Today
              </button>
            )}
          </div>
          {data.items.length === 0 ? (
            <Empty>No suppliers here.</Empty>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th>Compliance</th>
                  <th className="num">Set aside</th>
                  <th className="num">Paid</th>
                  <th className="num">On its way</th>
                  <th className="num">Not covered</th>
                  <th>Oldest unpaid</th>
                  <th>Last paid</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((v) => (
                  <tr key={v.business_id} className={v.late ? 'attention' : undefined}>
                    <td>
                      {v.name}
                      <small className="block mono">{v.tpin}</small>
                    </td>
                    <td>
                      <StateChip state={v.compliance_status} />
                    </td>
                    <td className="num">{kwacha(v.vat_allocated)}</td>
                    <td className="num">{kwacha(v.vat_paid)}</td>
                    <td className="num">{kwacha(v.vat_pending)}</td>
                    <td className="num">{kwacha(v.outstanding)}</td>
                    <td>
                      {v.oldest_unpaid ? (
                        <>
                          {kwacha(v.oldest_unpaid.amount)} due {day(v.oldest_unpaid.due_by)}
                          {v.oldest_unpaid.mark_id && <small className="block mono">{v.oldest_unpaid.mark_id}</small>}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>{when(v.last_paid_at)}</td>
                    <td>{v.late ? <Chip tone="warn">Late</Chip> : <Chip tone="ok">On time</Chip>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="sub">{data.note}</p>
        </>
      ) : null}
    </>
  );
}
