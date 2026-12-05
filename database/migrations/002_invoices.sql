-- 002: invoices, verification attempts, buyer decisions and commitments.
-- Design: docs/financing-design.md section 4, shaped to match the records in
-- buyer-verification/ (Kelvin, module 2) so its in-memory store maps one-to-one:
--   verification record -> invoice_verifications
--   decision record     -> buyer_decisions
--   commitment record   -> buyer_commitments
-- Money is integer ngwee. Mark IDs are stored trimmed and upper-case.

-- Shared guard for append-only tables: history is never edited or deleted.
create function forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception '% is append-only: % is not allowed', tg_table_name, lower(tg_op)
    using errcode = 'restrict_violation';
end;
$$;

-- ------------------------------------------------------------------ invoices
-- One row per supplier and Mark ID. Created on submission; the ZRA fields are
-- filled in when verification succeeds. A Mark ID can be registered (verified
-- or beyond) only once across all suppliers (FR-C-006), but failed attempts
-- don't block a retry.

create type invoice_status as enum (
  'submitted', 'verified', 'verification_failed', 'buyer_confirmed', 'disputed',
  'financed', 'frozen', 'overdue', 'settled'
);

create table invoices (
  id                    uuid primary key default gen_random_uuid(),
  mark_id               text not null check (mark_id = upper(btrim(mark_id)) and mark_id <> ''),
  supplier_business_id  uuid not null references businesses (id),
  submitted_by          uuid not null references users (id),
  -- What the supplier entered, compared with ZRA by the mismatch check.
  submitted_buyer_tpin  char(10) not null check (submitted_buyer_tpin ~ '^[0-9]{10}$'),
  submitted_total_ngwee bigint not null check (submitted_total_ngwee > 0),
  status                invoice_status not null default 'submitted',
  rejection_code        text,                      -- e.g. INVOICE_NOT_FOUND, DETAILS_MISMATCH, DUPLICATE_MARK_ID
  -- Authoritative fields from the verified VSDC record (null until verified).
  invoice_number        text,
  buyer_tpin            char(10) check (buyer_tpin ~ '^[0-9]{10}$'),
  buyer_business_id     uuid references businesses (id),  -- set when the buyer has an account
  issue_date            date,
  due_date              date,
  net_ngwee             bigint check (net_ngwee > 0),
  vat_ngwee             bigint check (vat_ngwee >= 0),
  total_ngwee           bigint,
  vsdc_record           jsonb,                     -- the VSDC response exactly as received
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  constraint invoices_one_per_supplier unique (supplier_business_id, mark_id),
  constraint invoices_total_adds_up check (total_ngwee = net_ngwee + vat_ngwee),
  constraint invoices_due_after_issue check (due_date >= issue_date),
  -- Once verified, every ZRA field must be there.
  constraint invoices_verified_fields
    check (
      status in ('submitted', 'verification_failed')
      or (invoice_number is not null and buyer_tpin is not null and issue_date is not null
          and due_date is not null and net_ngwee is not null and vat_ngwee is not null
          and total_ngwee is not null and vsdc_record is not null)
    ),
  constraint invoices_rejection_code
    check ((status = 'verification_failed') = (rejection_code is not null))
);

-- FR-C-006: one registered invoice per Mark ID, whoever submits it.
create unique index invoices_registered_mark_id on invoices (mark_id)
  where status not in ('submitted', 'verification_failed');

create index invoices_supplier on invoices (supplier_business_id);
create index invoices_buyer_tpin on invoices (buyer_tpin);

create trigger invoices_updated_at before update on invoices
  for each row execute function set_updated_at();

-- ----------------------------------------------------- invoice_verifications
-- One row per verification attempt (FR-C-007, DR-02), never changed.

create type verification_outcome as enum ('verified', 'verification_failed', 'pending');

create table invoice_verifications (
  id              uuid primary key default gen_random_uuid(),   -- verification_id
  invoice_id      uuid not null references invoices (id),
  mark_id         text not null check (mark_id = upper(btrim(mark_id))),
  outcome         verification_outcome not null,
  reason_code     text,
  reason_message  text,
  checks          jsonb not null check (jsonb_typeof(checks) = 'array' and jsonb_array_length(checks) > 0),
  invoice         jsonb,                     -- ZRA invoice fields, only when verified
  simulation      boolean not null,          -- true when any source was a mock (show SIMULATION)
  actor_user_id   uuid references users (id),  -- null when the system ran it
  created_at      timestamptz not null default now(),

  constraint verifications_reason
    check ((outcome = 'verified') = (reason_code is null)),
  constraint verifications_invoice_only_when_verified
    check ((outcome = 'verified') = (invoice is not null))
);

-- Mirrors the verification store's final guard: one verified record per Mark ID.
create unique index invoice_verifications_one_verified on invoice_verifications (mark_id)
  where outcome = 'verified';
create index invoice_verifications_invoice on invoice_verifications (invoice_id, created_at);

create trigger invoice_verifications_append_only before update or delete on invoice_verifications
  for each row execute function forbid_change();

-- ----------------------------------------------------------- buyer_decisions
-- Every decision the buyer makes, oldest first (FR-D-003, FR-D-004). "pending"
-- is the absence of a row. Only a user of the buyer business named on the
-- verified invoice can decide (FR-B-003).

create type buyer_decision as enum ('confirmed', 'disputed', 'clarification_requested');

create table buyer_decisions (
  id                 uuid primary key default gen_random_uuid(),  -- decision_id
  seq                bigint generated always as identity unique,  -- decision order, oldest first
  invoice_id         uuid not null references invoices (id),
  verification_id    uuid not null references invoice_verifications (id),
  decision           buyer_decision not null,
  reason             text check (reason is null or btrim(reason) <> ''),
  delivery_confirmed boolean not null,
  decided_by         uuid not null references users (id),
  created_at         timestamptz not null default now(),

  constraint decisions_reason_required
    check (decision = 'confirmed' or reason is not null),
  constraint decisions_confirm_needs_delivery
    check ((decision = 'confirmed') = delivery_confirmed)
);

create index buyer_decisions_invoice on buyer_decisions (invoice_id, seq);

create trigger buyer_decisions_append_only before update or delete on buyer_decisions
  for each row execute function forbid_change();

-- --------------------------------------------------------- buyer_commitments
-- The buyer's commitment to pay the ZRA total by the due date (FR-D-005).
-- At most one per invoice, never changed.

create table buyer_commitments (
  id              uuid primary key default gen_random_uuid(),  -- commitment_id
  invoice_id      uuid not null unique references invoices (id),
  decision_id     uuid not null references buyer_decisions (id),
  verification_id uuid not null references invoice_verifications (id),
  committed_ngwee bigint not null,
  due_date        date not null,
  terms           text,
  signed          boolean not null default false,  -- FR-D-006 (signed commitment) is simulated
  committed_by    uuid not null references users (id),
  created_at      timestamptz not null default now()
);

create trigger buyer_commitments_append_only before update or delete on buyer_commitments
  for each row execute function forbid_change();

-- ------------------------------------------------------- cross-table checks
-- Rules a CHECK constraint can't express because they read other tables.

-- The user must be a buyer whose business TPIN is the verified invoice's buyer TPIN.
create function assert_invoice_buyer(p_invoice_id uuid, p_user_id uuid) returns invoices
language plpgsql as $$
declare
  inv invoices;
  ok  boolean;
begin
  select * into inv from invoices where id = p_invoice_id;
  if inv.buyer_tpin is null then
    raise exception 'invoice % is not verified', inv.mark_id using errcode = 'check_violation';
  end if;
  select exists (
    select 1 from users u join businesses b on b.id = u.business_id
    where u.id = p_user_id and u.role = 'buyer' and u.status = 'active' and b.tpin = inv.buyer_tpin
  ) into ok;
  if not ok then
    raise exception 'only the buyer named on invoice % can act on it', inv.mark_id
      using errcode = 'check_violation';
  end if;
  return inv;
end;
$$;

create function check_buyer_decision() returns trigger
language plpgsql as $$
declare
  inv invoices;
begin
  inv := assert_invoice_buyer(new.invoice_id, new.decided_by);
  if not exists (select 1 from invoice_verifications v
                 where v.id = new.verification_id and v.invoice_id = new.invoice_id and v.outcome = 'verified') then
    raise exception 'decision must point to the verified record of invoice %', inv.mark_id
      using errcode = 'check_violation';
  end if;
  if exists (select 1 from buyer_commitments c where c.invoice_id = new.invoice_id) then
    raise exception 'the buyer has already committed to pay invoice %', inv.mark_id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger buyer_decisions_check before insert on buyer_decisions
  for each row execute function check_buyer_decision();

create function check_buyer_commitment() returns trigger
language plpgsql as $$
declare
  inv    invoices;
  latest buyer_decisions;
begin
  inv := assert_invoice_buyer(new.invoice_id, new.committed_by);
  select * into latest from buyer_decisions
    where invoice_id = new.invoice_id order by seq desc limit 1;
  if latest.id is distinct from new.decision_id or latest.decision <> 'confirmed' then
    raise exception 'commitment must follow the latest decision, and it must be confirmed (invoice %)', inv.mark_id
      using errcode = 'check_violation';
  end if;
  if new.committed_ngwee <> inv.total_ngwee then
    raise exception 'committed amount must equal the ZRA total of invoice %', inv.mark_id
      using errcode = 'check_violation';
  end if;
  if new.due_date < inv.issue_date or new.due_date < current_date then
    raise exception 'due date cannot be in the past or before the invoice date (invoice %)', inv.mark_id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger buyer_commitments_check before insert on buyer_commitments
  for each row execute function check_buyer_commitment();
