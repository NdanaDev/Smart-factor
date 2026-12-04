// Display helpers. Amounts come from the API as decimal strings ("116000.00") and are
// only formatted here: no arithmetic on money in the app (backend-design.md rule 2).

/** "116000.00" → "K116,000.00"; "-11600.00" → "−K11,600.00". Leaves anything unexpected as it is. */
export function kwacha(amount: string | null | undefined): string {
  if (amount === null || amount === undefined || amount === '') return '—';
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(String(amount).trim());
  if (!m) return String(amount);
  const [, minus, whole, frac = ''] = m;
  const grouped = whole.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const cents = (frac + '00').slice(0, 2);
  return `${minus ? '−' : ''}K${grouped}.${cents}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-04" → "4 Dec 2026". A date-only value is shown as it is, never shifted by the time zone. */
export function day(value: string | null | undefined): string {
  if (!value) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (m) return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** A timestamp in local time: "4 Dec 2026, 09:02". */
export function when(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${hh}:${mm}`;
}

/** "pending_lender_decision" → "Pending lender decision". */
export function humanize(value: string | null | undefined): string {
  if (!value) return '—';
  const s = value.replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "e912ab…5f0" for long hashes and IDs. */
export function short(value: string | null | undefined, head = 6, tail = 4): string {
  if (!value) return '—';
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export type Tone = 'ok' | 'info' | 'teal' | 'warn' | 'bad' | 'hold' | 'rev' | 'grey';

/** Chip colours for states, as in the mockup's "States & shared components". */
export function toneOf(state: string | null | undefined): Tone {
  switch (state) {
    case 'settled':
    case 'completed':
    case 'compliant':
    case 'verified':
    case 'active':
    case 'approved':
    case 'resolved':
    case 'received':
      return 'ok';
    case 'advance_disbursed':
    case 'awaiting_buyer_payment':
    case 'payment_received':
    case 'buyer_confirmed':
    case 'financed':
      return 'teal';
    case 'requested':
    case 'pending_lender_decision':
    case 'referred':
    case 'under_review':
    case 'pending_review':
    case 'pending':
    case 'settlement_processing':
      return 'rev';
    case 'overdue':
    case 'open':
    case 'late':
      return 'warn';
    case 'declined':
    case 'failed':
    case 'rejected':
    case 'non_compliant':
    case 'suspended':
    case 'disputed':
      return 'bad';
    case 'on_hold':
    case 'frozen':
    case 'held':
      return 'hold';
    default:
      return 'grey';
  }
}

/** Plain names for the flag rules (api/README.md "Review flags"). */
export const RULE_LABELS: Record<string, string> = {
  UNUSUAL_VALUE: 'Unusually large invoice',
  CREDIT_NOTE_AFTER_ADVANCE: 'Credit note after financing',
  WALLET_CHANGED_BEFORE_SETTLEMENT: 'Wallet changed before settlement',
  LENDER_TERMS_MISMATCH: "Lender's terms don't match",
  PAYOUT_FAILED: 'Payout failed',
  DAY_ONE_PAYOUT_FAILED: 'Day 1 payout failed',
  BUYER_PAYMENT_OVERDUE: 'Buyer payment overdue',
  AUDIT_CHAIN_BROKEN: 'Audit chain broken',
  RECONCILIATION_MISMATCH: 'Reconciliation mismatch',
};

export const ruleLabel = (code: string): string => RULE_LABELS[code] ?? humanize(code);

/** Payout leg names; the lender is never named (TD-04). */
export const LEG_LABELS: Record<string, string> = {
  lender_repayment: 'Financing partner repayment',
  supplier_residual: 'Supplier balance',
  supplier_operating: 'Supplier operating payout',
  vat_wallet: 'VAT wallet',
};

export const legLabel = (leg: string): string => LEG_LABELS[leg] ?? humanize(leg);
