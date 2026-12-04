-- 008: in-app notifications (docs/backend-design.md section 3.6,
-- GET /notifications and POST /notifications/{id}/read).
--
-- A notification goes either to a business (every user of that supplier or
-- buyer) or to an admin role (every Zamtel-Admin or every ZRA-Admin). Most are
-- made from audit events in the same transaction (api/src/lib/notify.js), so
-- nothing is announced that didn't happen; event_id links back to the event.
-- Jobs can add others (e.g. the VAT reminder), without an event.
--
-- Read state is per user (notification_reads), so one admin reading a
-- notification doesn't mark it read for the others.

create table notifications (
  id                 uuid primary key default gen_random_uuid(),
  recipient_business uuid references businesses (id),
  recipient_role     user_role check (recipient_role in ('zamtel_admin', 'zra_admin')),
  kind               text not null check (kind ~ '^[a-z][a-z_]*$'),
  title              text not null check (btrim(title) <> ''),
  body               text not null default '',
  mark_id            text check (mark_id is null or mark_id = upper(btrim(mark_id))),
  data               jsonb not null default '{}' check (jsonb_typeof(data) = 'object'),
  event_id           bigint references audit_events (event_id),
  created_at         timestamptz not null default now(),

  constraint notifications_one_recipient check ((recipient_business is null) <> (recipient_role is null))
);

-- One notification per event and recipient.
create unique index notifications_one_per_event_business on notifications (event_id, recipient_business)
  where event_id is not null and recipient_business is not null;
create unique index notifications_one_per_event_role on notifications (event_id, recipient_role)
  where event_id is not null and recipient_role is not null;
create index notifications_business on notifications (recipient_business, created_at desc, id desc);
create index notifications_role on notifications (recipient_role, created_at desc, id desc);

create trigger notifications_append_only before update or delete on notifications
  for each row execute function forbid_change();

create table notification_reads (
  notification_id uuid not null references notifications (id),
  user_id         uuid not null references users (id),
  read_at         timestamptz not null default now(),
  primary key (notification_id, user_id)
);
