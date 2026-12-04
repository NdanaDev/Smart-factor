-- 010: buyer payments in flight, and money Zamtel received that matches nothing.
--
-- payment_requests: one row each time a buyer asks Zamtel to collect a payment
-- (POST /invoices/{mark_id}/payment). Only one may be pending per financing, so
-- a second tap with a new Idempotency-Key can't charge the buyer twice while
-- Zamtel is still collecting the first. It ends as received (Zamtel's callback
-- was recorded), failed (Zamtel refused it, nothing was taken) or expired (no
-- callback in time; the buyer may try again, and a late callback still lands).
--
-- unmatched_collections: a collection Zamtel reported that the platform can't
-- apply (no financing for the Mark ID, more than is owed, or a payer who isn't
-- the buyer). The money is in escrow, so it is recorded here and flagged for
-- the Zamtel-Admin (UNMATCHED_PAYMENT) instead of being refused and lost.

create table payment_requests (
  id              uuid primary key default gen_random_uuid(),
  financing_id    uuid not null references financing_requests (id),
  requested_by    uuid not null references users (id),
  idempotency_key text not null unique,
  amount_ngwee    bigint not null check (amount_ngwee > 0),
  status          text not null default 'pending' check (status in ('pending', 'received', 'failed', 'expired')),
  provider_ref    text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create unique index payment_requests_one_pending on payment_requests (financing_id) where status = 'pending';

create trigger payment_requests_updated_at before update on payment_requests
  for each row execute function set_updated_at();

create table unmatched_collections (
  id           uuid primary key default gen_random_uuid(),
  provider_ref text not null unique,              -- Zamtel's reference: a repeated callback adds nothing
  mark_id      text,
  financing_id uuid references financing_requests (id),
  payer_tpin   text,
  amount_ngwee bigint not null check (amount_ngwee > 0),
  reason       text not null check (reason in ('NOT_FINANCED', 'OVERPAYMENT', 'NOT_INVOICE_BUYER')),
  event        jsonb not null,                    -- the callback as received
  received_at  timestamptz not null,
  created_at   timestamptz not null default now()
);
