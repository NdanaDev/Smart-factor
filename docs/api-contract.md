# API contract (draft — to be confirmed by the team leader with module owners)

All services are **simulations**. Amounts are in Zambian kwacha as decimal strings with 2 decimal places (e.g. `"116000.00"`) so no precision is lost. Dates are ISO 8601 (`"2026-12-02"`). Field names use `snake_case`.

## Shared objects

### Invoice

| Field | Type | Example | Notes |
| --- | --- | --- | --- |
| `mark_id` | string | `"ZRA-MK-000123"` | Unique ZRA Smart Invoice ID |
| `invoice_number` | string | `"INV-2026-0042"` | Supplier's own number |
| `supplier_tpin` | string | `"1000000001"` | 10 digits, synthetic |
| `buyer_tpin` | string | `"1000000002"` | 10 digits, synthetic |
| `supplier_name` | string | `"Kafue Demo Supplies Ltd"` | Registered name for `supplier_tpin`; shown on review screens (FR-C-003) |
| `buyer_name` | string | `"Lusaka Demo Holdings Plc"` | Registered name for `buyer_tpin` |
| `issue_date` | date | `"2026-12-02"` | |
| `due_date` | date | `"2027-01-31"` | |
| `net_amount` | decimal string | `"100000.00"` | |
| `vat_amount` | decimal string | `"16000.00"` | |
| `gross_amount` | decimal string | `"116000.00"` | `net_amount + vat_amount` |
| `vat_rate` | decimal string | `"0.16"` | `"0.00"` for zero-rated/exempt |
| `status` | enum | `"verified"` | Set by Smart-Factor after verification; **not** part of the VSDC response. See statuses below |

**Invoice `status` values:** `submitted` → `verified` → `buyer_confirmed` → `financed` → `settled`; side states `verification_failed` (unknown Mark ID, failed signature, duplicate Mark ID or mismatch), `disputed` (buyer disputed), `frozen` (credit note found), `overdue`.

### Buyer decision and commitment

| Field | Values |
| --- | --- |
| Buyer decision | `pending` · `confirmed` · `disputed` · `clarification_requested` |
| Commitment | `none` · `committed` |

### User roles

| Field | Values |
| --- | --- |
| `role` | `supplier` · `buyer` · `zamtel_admin` · `zra_admin` |

Carried in every session token. See [roles-and-auth.md](roles-and-auth.md).

### Invoice submission

The supplier enters the **Mark ID**, the **buyer TPIN** and the **gross amount**. Verification compares the buyer TPIN and gross amount with the VSDC record; any difference is a mismatch (FR-C-005, FR-I-002). All other invoice values come from the VSDC record.

**Sample QR codes** encode only the Mark ID (e.g. `ZRA-MK-000123`), with manual entry as a fallback. This is **our own prototype format, not the official ZRA Smart Invoice QR specification**, and sample QR codes must be labelled that way.

### Credit note

| Field | Type | Notes |
| --- | --- | --- |
| `credit_note_id` | string | |
| `original_mark_id` | string | Links to the invoice |
| `reason_code` | string | `01` wrong product · `02` wrong price · `03` damaged goods · `04` wrong customer · `05` duplicated invoice · `06` excess supplies · `07` other |
| `net_amount`, `vat_amount` | decimal string | Amounts being reversed |
| `issue_date` | date | |

## Errors (all modules)

Every service and mock returns errors in this format, with an HTTP status that matches:

```json
{ "error": { "code": "INVOICE_NOT_FOUND", "message": "No Smart Invoice with Mark ID ZRA-MK-999999" } }
```

`code` is a stable `UPPER_SNAKE_CASE` value that code can rely on; `message` is for people and may change.

## Mock service endpoints (`/vsdc`: Kelvin · `/lender`, `/zamtel`: Ephraim)

Every mock response carries the header `X-Simulation` naming the mock (e.g. `X-Simulation: ZRA-VSDC-MOCK`, BR-12). Test scenarios are triggered by fixed sample IDs per scenario, plus the request header `X-Mock-Scenario: unavailable | slow` for outage tests; each mock lists its scenarios in its README.

| Method | Path | Returns |
| --- | --- | --- |
| `GET` | `/vsdc/invoices/{mark_id}` | Invoice object (without `status`); `404 INVOICE_NOT_FOUND` if unknown; `422 SIGNATURE_INVALID` if the signature check fails (FR-C-004) |
| `GET` | `/vsdc/invoices/{mark_id}/credit-notes` | List of credit notes; `404 INVOICE_NOT_FOUND` if the invoice is unknown |
| `GET` | `/vsdc/taxpayers/{tpin}` | `{ "tpin", "name", "role": "supplier" \| "buyer", "compliant": true/false }` for the sign-up TPIN check; `404 TAXPAYER_NOT_FOUND` if unknown |
| `GET` | `/vsdc/taxpayers/{tpin}/compliance` | `{ "tpin", "compliant": true/false }`; `404 TAXPAYER_NOT_FOUND` if unknown |
| `POST` | `/lender/advances` | The licensed lender (never shown to users). Body and response in [financing-design.md](financing-design.md#licensed-lender-lender-ephraim-mock); `decision` is `approved`, `declined` or `referred` |
| `GET` | `/lender/advances/{advance_id}` | Current decision, for `referred` requests |
| `POST` | `/zamtel/collections` | Buyer payment into the Zamtel escrow account. Body `{ mark_id, payer_tpin, amount }` → `{ collection_id, status }` |
| `POST` | `/zamtel/payouts` | Body `{ wallet_id, amount, purpose }` → `{ payout_id, status }`; `purpose` is `advance_operating`, `advance_vat`, `lender_repayment`, `supplier_residual`, `vat_payment`. Settlement payouts are released from the escrow (collection) account; full shape in [financing-design.md](financing-design.md#zamtel-money-zamtel-ephraim-mock) |

## Rules engine outputs (Ephraim)

`quote_advance(invoice, advance_rate=0.80, interest_rate=0.02, max_term_days=90)` →

```json
{
  "advance_amount": "80000.00",
  "interest_amount": "1600.00",
  "vat_wallet_amount": "16000.00",
  "operating_wallet_amount": "64000.00",
  "repayment_amount": "81600.00"
}
```

`settle(invoice, advance)` → `{ "to_lender": "81600.00", "to_supplier": "34400.00" }`

Interest is a flat 2% of the advance for the whole term. Financing is refused if the due date is more than 90 days away.

## Audit event

| Field | Notes |
| --- | --- |
| `event_id` | sequence number |
| `event_type` | `invoice_submitted`, `invoice_verified`, `buyer_confirmed`, `advance_paid`, `credit_note_detected`, `settled`, `flag_raised` |
| `mark_id` | |
| `actor` | user id or `system` |
| `payload` | JSON of the change |
| `created_at` | timestamp |
| `prev_hash` | hash of previous event |
| `hash` | SHA-256 of `prev_hash` + this event's canonical JSON |

Any change to this file needs the team leader's approval and should be discussed with the module owners it affects.
