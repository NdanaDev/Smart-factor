// Response shapes from the API (api/README.md and api/src/services on `backend`).
// Money is a decimal string ("116000.00"): shown as it comes, never calculated here.

export type Role = 'supplier' | 'buyer' | 'zamtel_admin' | 'zra_admin';
export type AdminRole = 'zamtel_admin' | 'zra_admin';

export interface SessionUser {
  id: string;
  role: Role;
  email: string | null;
  phone: string | null;
  status: string;
}

export interface Session {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  user: SessionUser;
  business: { tpin: string; name: string; tpin_status: string; compliance_status: string } | null;
}

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

// ---------------------------------------------------------------- Zamtel-Admin

export interface ZamtelDashboard {
  advances_outstanding: string;
  interest_due: string;
  financings_outstanding: number;
  escrow_balance: string;
  lending: { pending: number; referred: number; active: number; settled: number };
  act_on: { failed_payouts: number; held_payouts: number; overdue: number; referred: number; on_hold: number; open_flags: number };
  recent: { financing_id: string; mark_id: string; supplier: string; state: string; advance: string; at: string }[];
  simulated: boolean;
}

export interface LenderDecision {
  outcome: string;
  reason: string | null;
  decided_at: string | null;
}

export interface QueueItem {
  financing_id: string;
  mark_id: string;
  state: string;
  held_from: string | null;
  supplier: { tpin: string; name: string };
  buyer: { tpin: string; name: string | null };
  invoice_total: string;
  advance: string;
  interest: string;
  repayment: string;
  due_date: string | null;
  decision: LenderDecision | null;
  open_flags: number;
  requested_at: string;
}

export interface Leg {
  leg_id: string;
  leg: string;
  amount: string;
  state: string;
  attempts: number;
}

export interface Collection {
  collection_id: string;
  financing_id: string;
  mark_id: string;
  financing_state: string;
  payer_tpin: string | null;
  amount: string;
  reference: string | null;
  received_at: string;
  legs: Leg[];
}

/** rules-engine reconcile(): the records add up, or the checks that don't. */
export interface Reconciliation {
  balanced: boolean;
  mismatches: { check: string; expected: string; actual: string }[];
  breakdown?: { supplier_total: string; vat_allocated: string; lender_principal: string; lender_interest: string };
}

export interface Settlement {
  financing_id: string;
  mark_id: string;
  state: string;
  held_from: string | null;
  invoice_total: string;
  payable: string;
  adjusted: boolean;
  offer: {
    advance: string;
    interest: string;
    vat_set_aside: string;
    operating: string;
    repayment: string;
    due_date: string | null;
    term_days: number | null;
    terms_note: string;
  };
  decision: LenderDecision | null;
  collected: string;
  outstanding: string;
  payouts: { leg: string; amount: string; state: string; attempts: number }[];
  reconciliation: Reconciliation;
  collections: Omit<Collection, 'financing_id' | 'mark_id' | 'financing_state'>[];
  simulated: boolean;
}

export interface AdminUser {
  id: string;
  role: Role;
  email: string | null;
  phone: string | null;
  status: 'pending' | 'active' | 'suspended';
  created_at: string;
  business: { tpin: string; name: string } | null;
}

export interface PayoutHold {
  wallet_id: string;
  wallet: string;
  changed_at: string | null;
  supplier: { id: string; tpin: string; name: string };
  change: { from: string | null; to: string | null; step_up: unknown } | null;
  waiting: {
    settlement_legs: { leg_id: string; leg: string; state: string; mark_id: string; amount: string }[];
    day_one: { financing_id: string; mark_id: string; amount: string }[];
  };
}

export interface ReleaseResult {
  wallet_id: string;
  wallet: string;
  status: 'active';
  sent: { kind: string; mark_id: string; amount: string }[];
  needs_reissue: { mark_id: string; amount: string; reason: string }[];
  not_sent: { mark_id: string; amount: string; reason: string }[];
  retried_by_job: { leg_id: string; mark_id: string; amount: string }[];
}

// ---------------------------------------------------------------- ZRA-Admin

export interface Oversight {
  invoices: {
    registered: number;
    awaiting_buyer: number;
    confirmed: number;
    disputed: number;
    financed: number;
    frozen: number;
    overdue: number;
    settled: number;
    registered_value: string;
    financed_value: string;
  };
  financing: {
    requested: number;
    waiting_on_lender: number;
    active: number;
    overdue: number;
    on_hold: number;
    settled: number;
    declined_or_failed: number;
  };
  vat: { allocated: string; paid: string; pending: string; not_yet_paid: string; suppliers_late: number };
  compliance: { tpin_pending_review: number; tpin_rejected: number; non_compliant: number };
  flags: {
    open: number;
    raised_30_days: number;
    resolved_30_days: number;
    open_by_rule: { rule_code: string; assigned_role: AdminRole; n: number }[];
  };
  audit: { events: number; last_event_at: string | null };
  simulated: boolean;
}

export interface VatItem {
  business_id: string;
  tpin: string;
  name: string;
  tpin_status: string;
  compliance_status: string;
  vat_allocated: string;
  vat_paid: string;
  vat_pending: string;
  vat_balance: string;
  outstanding: string;
  oldest_unpaid: { on_date: string; due_by: string; mark_id: string | null; amount: string } | null;
  late: boolean;
  last_paid_at: string | null;
}

export interface VatOversight {
  as_of: string;
  due_day: number;
  totals: {
    suppliers: number;
    suppliers_late: number;
    vat_allocated: string;
    vat_paid: string;
    vat_pending: string;
    outstanding: string;
  };
  items: VatItem[];
  note: string;
  simulated: boolean;
}

export type TpinStatus = 'verified' | 'pending_review' | 'rejected';
export type ComplianceStatus = 'compliant' | 'non_compliant';

export interface Business {
  id: string;
  tpin: string;
  name: string;
  tpin_status: TpinStatus;
  compliance_status: ComplianceStatus;
  roles: string[];
  created_at: string;
  updated_at: string;
  vsdc: { checked: true; compliant: boolean; simulated: boolean } | { checked: false; reason: string };
  needs_review: boolean;
}

export interface CreditNoteImpact {
  action: string;
  credited_net_amount: string;
  credited_vat_amount: string;
  adjusted_net_amount: string;
  adjusted_vat_amount: string;
  adjusted_gross_amount: string;
  expected_to_lender: string;
  expected_to_supplier: string;
  lender_shortfall: string;
  over_advanced_amount: string;
  vat_wallet_excess: string;
}

export interface CreditNoteReview {
  mark_id: string;
  number: string | null;
  invoice_total: string;
  frozen_at: string | null;
  supplier: { tpin: string; name: string };
  buyer: { tpin: string; name: string | null };
  financing: { id: string; state: string; held_from: string | null } | null;
  paid_into_escrow: string;
  credit_notes: Record<string, unknown>[];
  impact: CreditNoteImpact | null;
  options: { continue: string; adjust: string | null };
}

export interface CreditNoteDecision {
  mark_id: string;
  outcome: 'continue' | 'adjust';
  payable: string;
  payouts_sent: { leg: string; amount: string }[];
}

export interface CreditNoteCheckResult {
  checked: number;
  flagged: number;
  unavailable: number;
  failed: number;
}

// ---------------------------------------------------------------- shared

export interface Flag {
  id: string;
  rule_code: string;
  status: 'open' | 'resolved';
  assigned_role: AdminRole;
  mark_id: string | null;
  invoice_id: string | null;
  financing_id: string | null;
  invoice_number: string | null;
  supplier: { tpin: string; name: string } | null;
  details: Record<string, unknown>;
  outcome: string | null;
  notes: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditEvent {
  event_id: number | string;
  event_type: string;
  mark_id: string | null;
  actor: string | null;
  payload: Record<string, unknown>;
  request_id: string | null;
  created_at: string;
  prev_hash: string | null;
  hash: string;
}

export interface AuditVerify {
  valid: boolean;
  checked: number;
  first_break?: { event_id: number | string; problem: string };
}

export interface Notification {
  id: string;
  kind: string;
  title: string;
  body: string;
  mark_id: string | null;
  data: Record<string, unknown> | null;
  created_at: string;
  read: boolean;
}

export interface NotificationPage extends Page<Notification> {
  unread_count: number;
}
