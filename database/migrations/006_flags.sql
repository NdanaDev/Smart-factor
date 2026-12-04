-- 006: review flags (docs/financing-design.md section 4, `flags`).
--
-- A flag starts a review by the Zamtel-Admin or ZRA-Admin; it is never proof
-- of fraud. Raised by the system (api/src/lib/flags.js: the credit-note job,
-- financing, reconciliation, fraud rules), read and resolved through
-- GET /flags and POST /flags/{id}/outcome (docs/backend-design.md section 3.5).
--
-- One open flag per rule and invoice: a second CREDIT_NOTE_AFTER_ADVANCE on an
-- invoice that already has an open one is merged into it by raise()
-- (INSERT ... ON CONFLICT (rule_code, invoice_id) WHERE status = 'open').
-- Once a flag is resolved it is closed for good; the next event opens a new flag.
-- Every raise, merge and resolution is also written to audit_events
-- (flag_raised, flag_updated, flag_resolved).

create type flag_status as enum ('open', 'resolved');

create table flags (
  id             uuid primary key default gen_random_uuid(),
  rule_code      text not null check (rule_code ~ '^[A-Z][A-Z0-9_]*$'),
                 -- e.g. CREDIT_NOTE_AFTER_ADVANCE, WALLET_CHANGED_BEFORE_SETTLEMENT,
                 -- UNUSUAL_VALUE, RECONCILIATION_MISMATCH, LENDER_TERMS_MISMATCH
  status         flag_status not null default 'open',
  assigned_role  user_role not null check (assigned_role in ('zamtel_admin', 'zra_admin')),
  invoice_id     uuid references invoices (id),
  financing_id   uuid references financing_requests (id),
  mark_id        text check (mark_id is null or mark_id = upper(btrim(mark_id))),
  details        jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),

  -- The review's result, set together by POST /flags/{id}/outcome.
  outcome        text check (outcome is null or btrim(outcome) <> ''),
  notes          text,
  resolved_by    uuid references users (id),
  resolved_at    timestamptz,

  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint flags_resolution check (
    (status = 'open' and outcome is null and notes is null and resolved_by is null and resolved_at is null)
    or (status = 'resolved' and outcome is not null and resolved_by is not null and resolved_at is not null)
  )
);

-- One open flag per rule and invoice. Flags without an invoice never merge
-- (NULLs are distinct in a unique index).
create unique index flags_one_open_per_invoice on flags (rule_code, invoice_id) where status = 'open';

-- The admin queues: GET /flags?assigned_role=...&status=open, newest first.
create index flags_queue on flags (assigned_role, status, created_at desc, id desc);
create index flags_invoice on flags (invoice_id);
create index flags_financing on flags (financing_id);

create trigger flags_updated_at before update on flags
  for each row execute function set_updated_at();

-- A resolved flag is a closed record: it can't be changed, reopened or deleted.
create function flags_resolved_are_final() returns trigger
language plpgsql as $$
begin
  if old.status = 'resolved' then
    raise exception 'flag % is resolved and can''t be changed', old.id
      using errcode = 'check_violation';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger flags_resolved_final before update or delete on flags
  for each row execute function flags_resolved_are_final();
