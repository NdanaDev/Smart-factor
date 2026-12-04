-- 003: financing, wallets, collections and settlement.
-- Design: docs/financing-design.md sections 1-5. Names match rules-engine/
-- (lifecycle.js states, ledger.js legs and idempotency keys), so values move
-- between the two without translation. Money is integer ngwee; rates are basis
-- points (rules-engine "0.80" = 8000 bp, "0.02" = 200 bp).

-- ------------------------------------------------------------------ consents
-- FR-E-004: the supplier agrees to share the invoice with the licensed lender
-- before a financing request is sent. Not detailed in the design; proposed here.

create type consent_purpose as enum ('share_invoice_with_lender');

create table consents (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references businesses (id),
  user_id      uuid not null references users (id),
  invoice_id   uuid not null references invoices (id),
  purpose      consent_purpose not null,
  wording      text not null,                     -- the exact text the user agreed to
  granted_at   timestamptz not null default now(),
  withdrawn_at timestamptz,
  check (withdrawn_at is null or withdrawn_at >= granted_at)
);

create index consents_invoice on consents (invoice_id);

-- -------------------------------------------------------- financing_requests

-- The same list as FINANCING_STATES in rules-engine/src/lifecycle.js
-- ('eligible' is worked out from the invoice, so it is never stored).
create type financing_state as enum (
  'requested', 'pending_lender_decision', 'referred', 'approved', 'advance_disbursed',
  'awaiting_buyer_payment', 'payment_received', 'settlement_processing', 'settled',
  'declined', 'failed', 'overdue', 'on_hold', 'under_review'
);
create type lender_decision as enum ('approved', 'declined', 'referred');

create table financing_requests (
  id                   uuid primary key default gen_random_uuid(),
  invoice_id           uuid not null references invoices (id),
  supplier_business_id uuid not null references businesses (id),
  requested_by         uuid not null references users (id),
  consent_id           uuid not null references consents (id),
  -- Snapshot of the terms used (BR-05: configurable, so they are recorded per request).
  advance_rate_bp      int not null check (advance_rate_bp between 1 and 10000),
  interest_rate_bp     int not null check (interest_rate_bp between 0 and 10000),
  max_term_days        int not null check (max_term_days > 0),
  -- From the rules engine (quoteAdvance, then applyLenderDecision). Never typed in.
  advance_ngwee        bigint not null check (advance_ngwee > 0),
  interest_ngwee       bigint not null check (interest_ngwee >= 0),
  vat_setaside_ngwee   bigint not null check (vat_setaside_ngwee >= 0),
  operating_ngwee      bigint not null check (operating_ngwee >= 0),
  repayment_ngwee      bigint not null,
  requested_on         date not null default current_date,
  due_date             date not null,             -- from the buyer commitment
  state                financing_state not null default 'requested',
  held_from            financing_state,           -- the open state an on_hold came from
  -- The licensed lender (mock). Never shown to users by name.
  lender_request_id    text unique,               -- our ID sent to the lender
  lender_advance_id    text unique,               -- the lender's ID
  lender_decision      lender_decision,
  lender_reason        text,
  lender_terms         jsonb,                     -- the lender's response, as received
  decided_at           timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  -- The same arithmetic the rules engine checks in reconcile().
  constraint financing_wallets_add_up check (vat_setaside_ngwee + operating_ngwee = advance_ngwee),
  constraint financing_repayment_adds_up check (repayment_ngwee = advance_ngwee + interest_ngwee),
  -- Maximum term (financing-design section 2): 90 days allowed, 91 refused.
  constraint financing_term
    check (due_date > requested_on and due_date - requested_on <= max_term_days),
  constraint financing_held_from
    check ((state = 'on_hold') = (held_from is not null) and held_from is distinct from 'on_hold'),
  constraint financing_lender_decided
    check ((lender_decision is null) = (decided_at is null)),
  constraint financing_declined_has_reason
    check (lender_decision is distinct from 'declined' or lender_reason is not null)
);

-- No double financing (BR-02): one live request per invoice. A declined or
-- failed request ends, so the supplier may try again.
create unique index financing_one_live_per_invoice on financing_requests (invoice_id)
  where state not in ('declined', 'failed');
create index financing_supplier on financing_requests (supplier_business_id);
create index financing_state_idx on financing_requests (state);

create trigger financing_requests_updated_at before update on financing_requests
  for each row execute function set_updated_at();

-- A request needs a buyer-confirmed, committed invoice of the requesting
-- supplier, a compliant supplier (TD-06), live consent, and the buyer's due date.
create function check_financing_request() returns trigger
language plpgsql as $$
declare
  inv        invoices;
  commitment buyer_commitments;
  compliance compliance_status;
begin
  select * into inv from invoices where id = new.invoice_id;
  if inv.status <> 'buyer_confirmed' then
    raise exception 'invoice % is %, not buyer_confirmed', inv.mark_id, inv.status using errcode = 'check_violation';
  end if;
  if inv.supplier_business_id <> new.supplier_business_id then
    raise exception 'only the supplier of invoice % can finance it', inv.mark_id using errcode = 'check_violation';
  end if;
  select * into commitment from buyer_commitments where invoice_id = new.invoice_id;
  if commitment.id is null then
    raise exception 'invoice % has no buyer commitment', inv.mark_id using errcode = 'check_violation';
  end if;
  if commitment.due_date <> new.due_date then
    raise exception 'due date must be the buyer''s committed date for invoice %', inv.mark_id
      using errcode = 'check_violation';
  end if;
  if new.repayment_ngwee > inv.total_ngwee then
    raise exception 'repayment is more than the invoice total of %', inv.mark_id using errcode = 'check_violation';
  end if;
  if new.vat_setaside_ngwee > inv.vat_ngwee then
    raise exception 'VAT set-aside is more than the invoice VAT of %', inv.mark_id using errcode = 'check_violation';
  end if;
  select compliance_status into compliance from businesses where id = new.supplier_business_id;
  if compliance <> 'compliant' then
    raise exception 'a non-compliant supplier cannot request financing' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from consents c
                 where c.id = new.consent_id and c.invoice_id = new.invoice_id
                   and c.business_id = new.supplier_business_id
                   and c.purpose = 'share_invoice_with_lender' and c.withdrawn_at is null) then
    raise exception 'no live consent to share invoice % with the lender', inv.mark_id using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger financing_requests_check before insert on financing_requests
  for each row execute function check_financing_request();

-- ------------------------------------------------------------------- wallets
-- Zamtel Money accounts (mock). Balances are never stored: they are the sum of
-- wallet_transactions (see wallet_balances).

create type wallet_kind as enum (
  'supplier_operating', 'supplier_vat', 'zamtel_collection', 'lender_funding', 'lender_repayment'
);
create type wallet_status as enum ('active', 'held', 'closed');  -- held: payout details changed, awaiting step-up

create table wallets (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid references businesses (id),
  kind                wallet_kind not null,
  provider_wallet_ref text not null unique,       -- Zamtel wallet or account number (mock)
  status              wallet_status not null default 'active',
  changed_at          timestamptz not null default now(),  -- last change of payout details; drives the hold rule
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  -- Supplier wallets belong to a business; escrow and lender accounts belong to the platform.
  constraint wallets_owner
    check ((kind in ('supplier_operating', 'supplier_vat')) = (business_id is not null))
);

-- One open wallet of each kind per business, and one platform account of each kind.
create unique index wallets_one_per_business on wallets (business_id, kind)
  where status <> 'closed' and business_id is not null;
create unique index wallets_one_platform_account on wallets (kind)
  where status <> 'closed' and business_id is null;

create trigger wallets_updated_at before update on wallets
  for each row execute function set_updated_at();

-- -------------------------------------------------------- wallet_transactions
-- The ledger: append-only. Every provider movement is one debit and one credit
-- line with the same provider_ref.

create type wallet_direction as enum ('credit', 'debit');
create type wallet_purpose as enum (
  'advance_operating', 'advance_vat', 'collection', 'lender_repayment', 'supplier_residual', 'vat_payment'
);

create table wallet_transactions (
  id           bigint generated always as identity primary key,
  wallet_id    uuid not null references wallets (id),
  financing_id uuid references financing_requests (id),
  direction    wallet_direction not null,
  amount_ngwee bigint not null check (amount_ngwee > 0),
  purpose      wallet_purpose not null,
  provider_ref text not null,                     -- Zamtel's reference
  created_at   timestamptz not null default now(),

  constraint wallet_transactions_one_line_per_side unique (provider_ref, direction)
);

create index wallet_transactions_wallet on wallet_transactions (wallet_id);
create index wallet_transactions_financing on wallet_transactions (financing_id);

create trigger wallet_transactions_append_only before update or delete on wallet_transactions
  for each row execute function forbid_change();

create view wallet_balances as
  select w.id as wallet_id, w.business_id, w.kind, w.provider_wallet_ref,
         coalesce(sum(case t.direction when 'credit' then t.amount_ngwee else -t.amount_ngwee end), 0)::bigint
           as balance_ngwee
  from wallets w left join wallet_transactions t on t.wallet_id = w.id
  group by w.id;

-- Wallet rules (FR-F-002, BR-06, TD-05):
--  * the VAT wallet is restricted: it can only be debited to pay VAT;
--  * supplier wallets and the escrow can never go below zero, so the escrow
--    can't release more than the buyer paid in;
--  * nothing is paid into a held or closed wallet.
create function check_wallet_transaction() returns trigger
language plpgsql as $$
declare
  w       wallets;
  balance bigint;
begin
  -- Lock the wallet so two debits can't both pass the balance check.
  select * into w from wallets where id = new.wallet_id for update;
  if new.direction = 'credit' and w.status <> 'active' then
    raise exception 'wallet % is %: nothing can be paid into it', w.provider_wallet_ref, w.status
      using errcode = 'check_violation';
  end if;
  if new.direction = 'debit' and w.kind = 'supplier_vat' and new.purpose <> 'vat_payment' then
    raise exception 'the VAT wallet can only be used to pay VAT' using errcode = 'check_violation';
  end if;
  if new.direction = 'debit' and w.kind in ('supplier_operating', 'supplier_vat', 'zamtel_collection') then
    select coalesce(sum(case direction when 'credit' then amount_ngwee else -amount_ngwee end), 0)
      into balance from wallet_transactions where wallet_id = new.wallet_id;
    if balance < new.amount_ngwee then
      raise exception 'wallet % has % ngwee, not enough for %', w.provider_wallet_ref, balance, new.amount_ngwee
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

create trigger wallet_transactions_check before insert on wallet_transactions
  for each row execute function check_wallet_transaction();

-- --------------------------------------------------------------- collections
-- Buyer payments into the Zamtel escrow. provider_ref is the idempotency key:
-- a repeated callback with the same reference is refused here and ignored by
-- the backend (rules-engine recordCollection does the same).

create table collections (
  id           uuid primary key default gen_random_uuid(),
  invoice_id   uuid not null references invoices (id),
  financing_id uuid not null references financing_requests (id),
  payer_tpin   char(10) not null check (payer_tpin ~ '^[0-9]{10}$'),
  amount_ngwee bigint not null check (amount_ngwee > 0),
  provider_ref text not null unique,
  received_at  timestamptz not null,
  created_at   timestamptz not null default now()
);

create index collections_financing on collections (financing_id);

create trigger collections_append_only before update or delete on collections
  for each row execute function forbid_change();

-- The buyer pays, for this invoice's financing, and never more than the invoice total.
create function check_collection() returns trigger
language plpgsql as $$
declare
  inv       invoices;
  fin       financing_requests;
  collected bigint;
begin
  select * into fin from financing_requests where id = new.financing_id for update;
  select * into inv from invoices where id = new.invoice_id;
  if fin.invoice_id <> new.invoice_id then
    raise exception 'collection is for invoice %, but the financing is for another invoice', inv.mark_id
      using errcode = 'check_violation';
  end if;
  if new.payer_tpin <> inv.buyer_tpin then
    raise exception 'only the buyer of invoice % pays into its collection', inv.mark_id using errcode = 'check_violation';
  end if;
  select coalesce(sum(amount_ngwee), 0) into collected from collections where financing_id = new.financing_id;
  if collected + new.amount_ngwee > inv.total_ngwee then
    raise exception 'OVERPAYMENT: invoice % total is %, already collected %', inv.mark_id, inv.total_ngwee, collected
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger collections_check before insert on collections
  for each row execute function check_collection();

-- ---------------------------------------------------------- settlement_legs
-- Payouts released from the escrow: lender first, then supplier
-- (rules-engine recordCollection). One leg per collection and recipient.

create type settlement_leg_kind as enum ('lender_repayment', 'supplier_residual');
create type settlement_leg_state as enum ('pending', 'completed', 'failed');

create table settlement_legs (
  id                    uuid primary key default gen_random_uuid(),
  collection_id         uuid not null references collections (id),
  leg                   settlement_leg_kind not null,
  amount_ngwee          bigint not null check (amount_ngwee > 0),
  destination_wallet_id uuid not null references wallets (id),
  idempotency_key       text not null unique,     -- '<collection provider_ref>:<leg>'
  state                 settlement_leg_state not null default 'pending',
  provider_ref          text unique,              -- Zamtel payout reference once completed
  attempts              int not null default 1 check (attempts >= 1),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  constraint settlement_legs_one_per_recipient unique (collection_id, leg),
  constraint settlement_legs_completed_has_ref check ((state = 'completed') = (provider_ref is not null))
);

create trigger settlement_legs_updated_at before update on settlement_legs
  for each row execute function set_updated_at();

create function check_settlement_leg() returns trigger
language plpgsql as $$
declare
  col       collections;
  fin       financing_requests;
  inv       invoices;
  dest      wallets;
  to_lender bigint;
  leg_total bigint;
begin
  select * into col from collections where id = new.collection_id;
  select * into fin from financing_requests where id = col.financing_id for update;
  select * into inv from invoices where id = fin.invoice_id;
  select * into dest from wallets where id = new.destination_wallet_id;

  if tg_op = 'UPDATE' then
    if (new.collection_id, new.leg, new.amount_ngwee, new.destination_wallet_id, new.idempotency_key)
       is distinct from (old.collection_id, old.leg, old.amount_ngwee, old.destination_wallet_id, old.idempotency_key) then
      raise exception 'a payout leg''s amount, recipient and key never change' using errcode = 'check_violation';
    end if;
    -- pending -> completed | failed; failed -> pending (retry, same key, one more attempt).
    if old.state <> new.state and not (
         (old.state = 'pending' and new.state in ('completed', 'failed'))
      or (old.state = 'failed' and new.state = 'pending' and new.attempts = old.attempts + 1)) then
      raise exception 'payout leg cannot go from % to % (attempts % -> %)', old.state, new.state, old.attempts, new.attempts
        using errcode = 'check_violation';
    end if;
    if old.state = new.state and new.attempts <> old.attempts then
      raise exception 'attempts only change on a retry' using errcode = 'check_violation';
    end if;
  else
    if new.idempotency_key <> col.provider_ref || ':' || new.leg then
      raise exception 'idempotency key must be %:%', col.provider_ref, new.leg using errcode = 'check_violation';
    end if;
    -- The right kind of wallet: the lender's repayment account, or this supplier's operating wallet.
    if (new.leg = 'lender_repayment' and dest.kind <> 'lender_repayment')
       or (new.leg = 'supplier_residual'
           and (dest.kind <> 'supplier_operating' or dest.business_id <> fin.supplier_business_id)) then
      raise exception 'leg % cannot be paid into wallet %', new.leg, dest.provider_wallet_ref
        using errcode = 'check_violation';
    end if;
    -- Legs never add up to more than the payment, and the lender never gets more than the repayment.
    select coalesce(sum(amount_ngwee), 0) into leg_total from settlement_legs where collection_id = new.collection_id;
    if leg_total + new.amount_ngwee > col.amount_ngwee then
      raise exception 'payout legs would exceed collection %', col.provider_ref using errcode = 'check_violation';
    end if;
    if new.leg = 'lender_repayment' then
      select coalesce(sum(l.amount_ngwee), 0) into to_lender
        from settlement_legs l join collections c on c.id = l.collection_id
        where c.financing_id = fin.id and l.leg = 'lender_repayment';
      if to_lender + new.amount_ngwee > fin.repayment_ngwee then
        raise exception 'lender would get more than the repayment of %', fin.repayment_ngwee
          using errcode = 'check_violation';
      end if;
    end if;
  end if;

  -- The wallet-change hold rule: nothing completes into a held or closed wallet.
  if new.state = 'completed' and dest.status <> 'active' then
    raise exception 'wallet % is %: payout held until step-up verification', dest.provider_wallet_ref, dest.status
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger settlement_legs_check before insert or update on settlement_legs
  for each row execute function check_settlement_leg();

create trigger settlement_legs_no_delete before delete on settlement_legs
  for each row execute function forbid_change();
