import { readFileSync } from 'node:fs';

/** The shared K116,000 worked example (fixtures/worked-example.json). */
export const FIXTURE = JSON.parse(
  readFileSync(new URL('./worked-example.json', import.meta.url), 'utf8'),
);

export const WORKED_EXAMPLE = FIXTURE.invoice;
export const DATES = FIXTURE.dates;

// Same sample invoices as mock-services/vsdc/src/data/invoices.json.
export const ZERO_RATED = {
  mark_id: 'ZRA-MK-000125',
  net_amount: '50000.00',
  vat_amount: '0.00',
  gross_amount: '50000.00',
};
export const WITH_CREDIT_NOTE = {
  mark_id: 'ZRA-MK-000126',
  net_amount: '60000.00',
  vat_amount: '9600.00',
  gross_amount: '69600.00',
};
export const CREDIT_NOTE = {
  credit_note_id: 'ZRA-CN-000501',
  original_mark_id: 'ZRA-MK-000126',
  reason_code: '02',
  net_amount: '10000.00',
  vat_amount: '1600.00',
  issue_date: '2026-11-30',
};
