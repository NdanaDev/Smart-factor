-- 004: status transitions and the hash-chained audit log.
-- Design: docs/financing-design.md section 4 (status_transitions, audit_events)
-- and docs/api-contract.md ("Audit event"). Written by api/src/lib/transitions.js
-- and api/src/lib/audit.js, always inside the transaction that changes the state.

-- ------------------------------------------------------- status_transitions
-- One row per state change of an invoice, financing request or settlement leg.
-- The allowed moves are checked by transition() (financing-design section 5).

create table status_transitions (
  id             bigint generated always as identity primary key,
  entity_type    text not null check (entity_type in ('invoice', 'financing', 'settlement_leg')),
  entity_id      uuid not null,
  from_state     text not null,
  to_state       text not null check (to_state <> from_state),
  actor_user_id  uuid references users (id),
  actor          text not null check (actor in ('user', 'system')),
  reason         text,
  at             timestamptz not null default now(),

  constraint transitions_actor check ((actor = 'system') = (actor_user_id is null))
);

create index status_transitions_entity on status_transitions (entity_type, entity_id, at);

create trigger status_transitions_append_only before update or delete on status_transitions
  for each row execute function forbid_change();

-- ------------------------------------------------------------ audit_events
-- Append-only and hash-chained: each event's hash covers the previous hash and
-- the event itself, so editing or removing any past event breaks every hash
-- after it. The chain is computed here, not by the API, so no caller can get it
-- wrong; an advisory lock makes concurrent writers take turns.
--
-- hash = sha256_hex(coalesce(prev_hash, '') || audit_canonical(event))

create table audit_events (
  event_id    bigint generated always as identity primary key,
  event_type  text not null check (event_type ~ '^[a-z][a-z_]*$'),
  mark_id     text check (mark_id is null or mark_id = upper(btrim(mark_id))),
  actor       text not null check (actor <> ''),     -- a user id, or 'system'
  payload     jsonb not null default '{}'::jsonb,
  request_id  text,                                  -- X-Request-Id, to trace an event to its request
  created_at  timestamptz not null default now(),
  prev_hash   text check (prev_hash ~ '^[0-9a-f]{64}$'),
  hash        text not null unique check (hash ~ '^[0-9a-f]{64}$')
);

create index audit_events_mark_id on audit_events (mark_id, event_id);

-- The exact text that is hashed. jsonb sorts its keys, so the same event always
-- gives the same text; created_at is UTC with microseconds.
create function audit_canonical(e audit_events) returns text
language sql immutable as $$
  select jsonb_build_object(
    'event_id', e.event_id,
    'event_type', e.event_type,
    'mark_id', e.mark_id,
    'actor', e.actor,
    'payload', e.payload,
    'request_id', e.request_id,
    'created_at', to_char(e.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  )::text;
$$;

create function audit_hash(prev text, e audit_events) returns text
language sql immutable as $$
  select encode(sha256(convert_to(coalesce(prev, '') || audit_canonical(e), 'UTF8')), 'hex');
$$;

create function audit_chain() returns trigger
language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtext('audit_events_chain'));
  -- The ID is drawn again under the lock, so IDs follow the chain order. (The
  -- one drawn before the trigger ran is skipped; gaps are fine, order is not.)
  new.event_id := nextval(pg_get_serial_sequence('audit_events', 'event_id'));
  select hash into new.prev_hash from audit_events order by event_id desc limit 1;
  new.hash := audit_hash(new.prev_hash, new);
  return new;
end;
$$;

create trigger audit_events_chain before insert on audit_events
  for each row execute function audit_chain();

create trigger audit_events_append_only before update or delete on audit_events
  for each row execute function forbid_change();

-- For GET /audit/verify: walks the chain and returns the first event whose
-- link or hash is wrong, or no row when the whole chain is intact.
create function audit_first_break()
returns table (event_id bigint, problem text)
language plpgsql stable as $$
declare
  e    audit_events;
  prev text := null;
begin
  for e in select * from audit_events order by event_id loop
    if e.prev_hash is distinct from prev then
      event_id := e.event_id; problem := 'prev_hash does not match the event before it'; return next; return;
    end if;
    if e.hash <> audit_hash(e.prev_hash, e) then
      event_id := e.event_id; problem := 'hash does not match the event contents'; return next; return;
    end if;
    prev := e.hash;
  end loop;
end;
$$;
