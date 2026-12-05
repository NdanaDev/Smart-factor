-- 009: the ZRA-Admin's decision after a credit note on a financed invoice
-- (docs/flows.md "Credit note after financing", step 6: "record the
-- resolution and any agreed adjustment").
--
-- When the review agrees that the buyer now pays the reduced amount, one row
-- here records it. Settlement then uses these figures instead of the invoice
-- total: what the buyer owes, when the invoice is fully paid, and the split
-- (the financing partner is still repaid first). The figures come from the
-- rules engine (applyCreditNotes), never typed in. Money already paid out is
-- never reversed automatically.

create table credit_note_adjustments (
  financing_id  uuid primary key references financing_requests (id),
  net_ngwee     bigint not null check (net_ngwee > 0),
  vat_ngwee     bigint not null check (vat_ngwee >= 0),
  gross_ngwee   bigint not null,
  credit_notes  jsonb not null check (jsonb_typeof(credit_notes) = 'array' and jsonb_array_length(credit_notes) > 0),
  reason        text not null check (btrim(reason) <> ''),
  decided_by    uuid not null references users (id),
  created_at    timestamptz not null default now(),

  constraint credit_note_adjustments_adds_up check (gross_ngwee = net_ngwee + vat_ngwee)
);

-- Lower than the invoice, never higher.
create function check_credit_note_adjustment() returns trigger
language plpgsql as $$
declare
  total bigint;
begin
  select i.total_ngwee into total
    from financing_requests f join invoices i on i.id = f.invoice_id where f.id = new.financing_id;
  if new.gross_ngwee >= total then
    raise exception 'an adjustment must be below the invoice total (%), got %', total, new.gross_ngwee
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger credit_note_adjustments_check before insert on credit_note_adjustments
  for each row execute function check_credit_note_adjustment();

create trigger credit_note_adjustments_append_only before update or delete on credit_note_adjustments
  for each row execute function forbid_change();
