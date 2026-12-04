-- 001: accounts and sign-in.
-- Design: docs/roles-and-auth.md (four roles, TD-01..TD-03) and docs/flows.md (sign-up).
-- Sign-up order: email code -> phone code (Africa's Talking sandbox) -> TPIN confirm -> PIN.
-- Secrets never stored in plain text: codes, PINs and refresh tokens are hashes only.

-- Keeps updated_at current on every UPDATE.
create function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------- businesses
-- One row per TPIN. Suppliers and buyers belong to a business; admins don't.

create type tpin_status as enum ('verified', 'pending_review', 'rejected');
create type compliance_status as enum ('compliant', 'non_compliant');

create table businesses (
  id                uuid primary key default gen_random_uuid(),
  tpin              char(10) not null unique check (tpin ~ '^[0-9]{10}$'),
  name              text not null check (length(trim(name)) > 0),
  tpin_status       tpin_status not null default 'pending_review',       -- set by the ZRA-Admin or the VSDC check
  compliance_status compliance_status not null default 'compliant',      -- non_compliant blocks new financing (TD-06)
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create trigger businesses_updated_at before update on businesses
  for each row execute function set_updated_at();

-- --------------------------------------------------------------------- users

create type user_role as enum ('supplier', 'buyer', 'zamtel_admin', 'zra_admin');
-- pending: sign-up started, not finished · active: can log in · suspended: blocked by an admin
create type user_status as enum ('pending', 'active', 'suspended');

create table users (
  id                  uuid primary key default gen_random_uuid(),
  role                user_role not null,
  business_id         uuid references businesses (id),
  email               text not null check (email = lower(email) and email like '%_@_%'),
  phone               text check (phone ~ '^\+260[0-9]{9}$'),      -- Zambian numbers in +260 format
  email_verified_at   timestamptz,
  phone_verified_at   timestamptz,
  pin_hash            text,                                        -- salted hash only, never the PIN
  status              user_status not null default 'pending',
  failed_pin_attempts int not null default 0 check (failed_pin_attempts >= 0),
  locked_until        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint users_email_unique unique (email),
  constraint users_phone_unique unique (phone),
  -- Admins never belong to a business.
  constraint admins_have_no_business
    check (role not in ('zamtel_admin', 'zra_admin') or business_id is null),
  -- A supplier or buyer can only be active once the whole sign-up is done.
  constraint active_users_finished_signup
    check (
      status = 'pending'
      or role in ('zamtel_admin', 'zra_admin')
      or (business_id is not null and phone_verified_at is not null
          and email_verified_at is not null and pin_hash is not null)
    )
);

create index users_business_id on users (business_id);

create trigger users_updated_at before update on users
  for each row execute function set_updated_at();

-- ----------------------------------------------------------------- otp_codes
-- One-time sign-up and login codes. Email codes are real; SMS codes go to the
-- Africa's Talking sandbox (simulated). Only the hash is stored.

create type otp_channel as enum ('email', 'sms');
create type otp_purpose as enum ('signup', 'login', 'step_up');

create table otp_codes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users (id) on delete cascade,
  channel     otp_channel not null,
  purpose     otp_purpose not null,
  destination text not null,                                      -- the email or phone the code went to
  code_hash   text not null,
  expires_at  timestamptz not null,
  attempts    int not null default 0 check (attempts between 0 and 5), -- locked after 5 wrong tries
  consumed_at timestamptz,
  created_at  timestamptz not null default now(),
  check (expires_at > created_at)
);

-- Lookup of the live code for a user and channel.
create index otp_codes_live on otp_codes (user_id, channel, purpose)
  where consumed_at is null;

-- ------------------------------------------------------------------ sessions
-- Refresh tokens behind the short-lived JWTs. Only the token's hash is stored.

create table sessions (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references users (id) on delete cascade,
  refresh_token_hash text not null unique,
  expires_at         timestamptz not null,
  revoked_at         timestamptz,
  user_agent         text,
  created_at         timestamptz not null default now(),
  check (expires_at > created_at)
);

create index sessions_user_id on sessions (user_id) where revoked_at is null;
