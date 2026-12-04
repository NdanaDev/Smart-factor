-- 007: VAT payments from the supplier's restricted VAT wallet
-- (docs/backend-design.md section 3.2, POST /vat/payments; FR-F-003).
--
-- A VAT payment is a Zamtel payout from the supplier's VAT wallet to the ZRA
-- tax account (simulated). It is recorded here while Zamtel works on it, so
-- the amount already promised can't be spent twice, and so the ZRA-Admin's
-- VAT oversight can add up what was actually paid.
--
--   pending ─ completed            (Zamtel's payout.completed callback; final)
--           └ failed ─ pending     (the supplier retries with the same Idempotency-Key)
--
-- The money itself is the ledger line: one wallet_transactions debit
-- (purpose vat_payment) on the VAT wallet when the payment completes. That
-- table's trigger already refuses to take the VAT wallet below zero.

create type vat_payment_status as enum ('pending', 'completed', 'failed');

create table vat_payments (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references businesses (id),
  wallet_id        uuid not null references wallets (id),
  requested_by     uuid not null references users (id),
  amount_ngwee     bigint not null check (amount_ngwee > 0),
  -- The supplier's Idempotency-Key header: one payment per key per business.
  idempotency_key  text not null check (btrim(idempotency_key) <> '' and length(idempotency_key) <= 200),
  status           vat_payment_status not null default 'pending',
  provider_ref     text unique,              -- Zamtel's reference once completed
  reason           text,                     -- why the last attempt failed
  attempts         integer not null default 1 check (attempts >= 1),
  completed_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  constraint vat_payments_one_per_key unique (business_id, idempotency_key),
  constraint vat_payments_completed check ((status = 'completed') = (completed_at is not null and provider_ref is not null))
);

create index vat_payments_business on vat_payments (business_id, created_at desc);
create index vat_payments_pending on vat_payments (wallet_id) where status = 'pending';

create trigger vat_payments_updated_at before update on vat_payments
  for each row execute function set_updated_at();

-- Only the VAT wallet pays VAT, and only the business's own; the amount, wallet
-- and key never change; a completed payment never changes again.
create function check_vat_payment() returns trigger
language plpgsql as $$
declare
  w wallets;
begin
  if tg_op = 'INSERT' then
    select * into w from wallets where id = new.wallet_id;
    if w.kind <> 'supplier_vat' or w.business_id is distinct from new.business_id then
      raise exception 'VAT is paid only from the business''s own VAT wallet' using errcode = 'check_violation';
    end if;
    if new.status <> 'pending' then
      raise exception 'a VAT payment starts pending' using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    raise exception 'VAT payments are never deleted' using errcode = 'check_violation';
  end if;
  if old.status = 'completed' then
    raise exception 'VAT payment % is completed and can''t be changed', old.id using errcode = 'check_violation';
  end if;
  if (new.business_id, new.wallet_id, new.requested_by, new.amount_ngwee, new.idempotency_key)
     is distinct from (old.business_id, old.wallet_id, old.requested_by, old.amount_ngwee, old.idempotency_key) then
    raise exception 'a VAT payment''s amount, wallet and key never change' using errcode = 'check_violation';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'pending' and new.status in ('completed', 'failed'))
    or (old.status = 'failed' and new.status = 'pending')) then
    raise exception 'VAT payment can''t go from % to %', old.status, new.status using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger vat_payments_check before insert or update or delete on vat_payments
  for each row execute function check_vat_payment();
