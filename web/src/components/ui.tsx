import { useEffect, useRef, type ReactNode } from 'react';
import { ApiError } from '../lib/api';
import { humanize, toneOf, type Tone } from '../lib/format';

// Shared pieces, styled after docs/ui-mockup.html (desktop admin section).

/** The orange SIMULATION badge: shown wherever data comes from a mock service. */
export function Sim() {
  return (
    <span className="sim" title="Simulated data from the mock ZRA, lender or Zamtel services">
      SIMULATION
    </span>
  );
}

export function Chip({ tone, children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`chip c-${tone ?? 'grey'}`}>{children}</span>;
}

/** A chip for an API state value, coloured by state. */
export function StateChip({ state, label }: { state: string | null | undefined; label?: string }) {
  return <Chip tone={toneOf(state)}>{label ?? humanize(state)}</Chip>;
}

const ICONS = { ok: '✓', info: 'ℹ', warn: '⚠', bad: '✖', hold: '⏸' } as const;

export function Banner({ kind, children }: { kind: keyof typeof ICONS; children: ReactNode }) {
  return (
    <div className={`banner ${kind}`} role={kind === 'bad' ? 'alert' : undefined}>
      <i aria-hidden>{ICONS[kind]}</i>
      <span>{children}</span>
    </div>
  );
}

/** Shows an API error in plain words; nothing when there is no error. */
export function ErrorBanner({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const message = error instanceof ApiError ? error.message : 'Something went wrong.';
  const code = error instanceof ApiError && error.code !== 'NETWORK_ERROR' ? error.code : null;
  return (
    <Banner kind="bad">
      {message}
      {code && <span className="mono"> · {code}</span>}
      {onRetry && (
        <button type="button" className="link" onClick={onRetry}>
          Try again
        </button>
      )}
    </Banner>
  );
}

export function PageHead({ title, sim = true, children }: { title: ReactNode; sim?: boolean; children?: ReactNode }) {
  return (
    <div className="dhead">
      <h1 className="t">{title}</h1>
      {children}
      {sim && <Sim />}
    </div>
  );
}

export function Kpi({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: 'bad' | 'warn' | 'ok' }) {
  return (
    <div className="kpi">
      <small>{label}</small>
      <b className={tone ? `t-${tone}` : undefined}>{value}</b>
      {note && <em>{note}</em>}
    </div>
  );
}

export function Panel({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel">
      {(title || actions) && (
        <div className="panel-head">
          {title && <h2>{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function KV({ label, children, strong, indent }: { label: ReactNode; children: ReactNode; strong?: boolean; indent?: boolean }) {
  return (
    <div className={`kv${strong ? ' b' : ''}${indent ? ' ind' : ''}`}>
      <span>{label}</span>
      <span>{children}</span>
    </div>
  );
}

export function Loading({ what = 'Loading' }: { what?: string }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden /> {what}…
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function LoadMore({ hasMore, loading, onClick }: { hasMore: boolean; loading: boolean; onClick: () => void }) {
  if (!hasMore) return null;
  return (
    <div className="more">
      <button type="button" className="btn out" disabled={loading} onClick={onClick}>
        {loading ? 'Loading…' : 'Load more'}
      </button>
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          className={value === o.value ? 'on' : undefined}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A modal dialog on <dialog>: Esc and the backdrop close it. */
export function Modal({ title, open, onClose, children }: { title: ReactNode; open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="modal"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {open && (
        <div className="modal-body">
          <div className="modal-head">
            <h2>{title}</h2>
            <button type="button" className="icon" aria-label="Close" onClick={onClose}>
              ×
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** Collapsible raw JSON, for details the screens don't lay out yet. */
export function Json({ value, label = 'Details' }: { value: unknown; label?: string }) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object' && Object.keys(value as object).length === 0) return null;
  return (
    <details className="json">
      <summary>{label}</summary>
      <pre>{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
}
