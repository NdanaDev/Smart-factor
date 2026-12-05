# Financing design: tables, mock APIs and settlement

> **Status: confirmed by Kelvin on 4 December 2026; awaiting the team leader's merge into `main`.** Covers the invoice-financing flow: invoice → ZRA verification → buyer commitment → financing request → lender decision → disbursement → collection → split settlement → reconciliation. Screens can now be built against it.
>
> **Database owner: Ephraim** (TD-03). Module 3 (financing, wallets, settlement) is also Ephraim's; the `/vsdc` mock is Kelvin's.

## 1. Who holds and lends the money

| Party | What it does | Seen by users? |
| --- | --- | --- |
| **Licensed lender** (BoZ-licensed bank or NBFI; a mock in the prototype) | The **only** party that lends. Funds the advance from its own money, keeps the loan on its books, makes the final credit decision (`approved`, `declined`, `referred`) and receives repayment. | **No.** It has no login and no screens. Suppliers and buyers deal only with Smart-Factor and Zamtel. |
| **Zamtel Money** | Payment rail and escrow: holds wallets, runs the collection (escrow) account the buyer pays into, and executes payout instructions. Never lends, never owns the loan. | Yes: wallets, payments, and the **Zamtel-Admin** role |
| **Smart-Factor** | Verification and decision support: checks the invoice, the buyer commitment and the fraud rules, calculates an indicative offer and sends the lender a financing request. Never lends and never approves credit. | Yes: the app |
| **Supplier** | Submits invoices, requests advances, receives payouts | Yes |
| **Buyer** | Confirms delivery, commits to pay on the due date, pays into the Zamtel collection account | Yes |
| **ZRA-Admin** | VAT, TPINs and supplier compliance | Yes |

**Wording rule:** no screen, message or code comment calls Smart-Factor or Zamtel the lender. The supplier sees "Get paid early", "advance" and "interest", with the money arriving in their Zamtel Money wallet.

> This is **TD-04** in [roles-and-auth.md](roles-and-auth.md). Zamtel is the escrow (TD-05).

## 2. Terms (configurable, never hard-coded)

| Term | Value in the example | Stored as |
| --- | --- | --- |
| Advance rate | 80% of the **net** amount | `advance_rate_bp` = 8000 (basis points) |
| Interest | Flat **2%** of the advance for the whole term | `interest_rate_bp` = 200 |
| Maximum term | 90 days from disbursement to the buyer's due date | `max_term_days` = 90 |

The lender may approve a different amount or terms. The lender's figures then replace the indicative offer, recalculated by the same rules-engine function.

## 3. Worked example

K116,000 invoice (K100,000 net + K16,000 VAT), 60-day terms.

| Step | Amount | Goes to |
| --- | ---: | --- |
| Day 1 advance (80% of net), funded by the lender | K80,000 | |
| → VAT set-aside | K16,000 | Supplier's restricted VAT wallet |
| → Operating | K64,000 | Supplier's operating wallet |
| Interest (2% of K80,000) | K1,600 | Lender, at settlement |
| Day 60: buyer pays into the Zamtel collection account | K116,000 | |
| → Lender repayment (principal + interest) | K81,600 | Lender account |
| → Supplier residual | K34,400 | Supplier's operating wallet |

Checks: 64,000 + 16,000 = 80,000 · 81,600 + 34,400 = 116,000 · supplier 98,400 + VAT 16,000 + interest 1,600 = 116,000.

The VAT is set aside **from the Day 1 advance** so it's ready before the 18th; waiting for Day 60 would miss the VAT deadline. The VAT wallet is never paid straight to ZRA and is never shown as the final VAT liability. See open question **Q2** for the alternative.

## 4. Database tables (PostgreSQL)

All money is **integer ngwee** (`bigint`, K1 = 100 ngwee). JSON at the API edges uses decimal strings (`"116000.00"`) as in the [API contract](api-contract.md), converted once with `toNgwee` / `toKwacha` from `rules-engine/src/money.js`. All IDs are `uuid` unless stated. Every table has `created_at timestamptz not null default now()`.

`users` and `businesses` come from the auth design in [roles-and-auth.md](roles-and-auth.md). `businesses` adds `tpin char(10) unique`, `tpin_status` (`verified`, `pending_review`, `rejected`) and `compliance_status` (`compliant`, `non_compliant`), both set by the ZRA-Admin.

### `invoices`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `mark_id` | text, **unique** | The unique index is the duplicate check |
| `invoice_number` | text | From VSDC |
| `supplier_business_id` | uuid FK → businesses | |
| `buyer_tpin` | char(10) | From VSDC |
| `buyer_business_id` | uuid FK → businesses, null | Set when the buyer has an account |
| `issue_date`, `due_date` | date | From VSDC |
| `net_ngwee`, `vat_ngwee`, `total_ngwee` | bigint | `check (total_ngwee = net_ngwee + vat_ngwee)`, all ≥ 0 |
| `vsdc_record` | jsonb | The VSDC response exactly as received |
| `status` | enum | `submitted`, `verified`, `verification_failed`, `buyer_confirmed`, `disputed`, `financed`, `frozen`, `overdue`, `settled` |
| `rejection_code` | text, null | e.g. `INVOICE_NOT_FOUND`, `SIGNATURE_INVALID`, `MISMATCH`, `DUPLICATE_MARK_ID` |
| `submitted_by` | uuid FK → users | |

### `buyer_commitments`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `invoice_id` | uuid FK, **unique** | One decision per invoice |
| `decision` | enum | `pending`, `confirmed`, `disputed`, `clarification_requested` |
| `dispute_reason` | text, null | Required when `disputed` |
| `commitment` | enum | `none`, `committed` |
| `committed_ngwee` | bigint, null | Must equal the invoice total |
| `due_date` | date, null | Required when `committed` |
| `decided_by` | uuid FK → users | Must belong to the business whose TPIN = `invoices.buyer_tpin` |
| `decided_at` | timestamptz | |

### `financing_requests`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `invoice_id` | uuid FK | **Partial unique index** on `invoice_id` where `state not in ('declined','failed','cancelled')`: the database refuses double financing |
| `supplier_business_id` | uuid FK | |
| `advance_rate_bp`, `interest_rate_bp`, `max_term_days` | int | Snapshot of the terms used |
| `advance_ngwee`, `interest_ngwee`, `vat_setaside_ngwee`, `operating_ngwee`, `repayment_ngwee` | bigint | From the rules engine. Recalculated if the lender approves different figures |
| `due_date` | date | From the buyer commitment; must be ≤ `max_term_days` after the request |
| `state` | enum | See section 5 |
| `consent_id` | uuid FK | Consent to share the invoice with the lender |
| `lender_request_id` | text, null | Our ID sent to the lender |
| `lender_advance_id` | text, null | The lender's ID |
| `lender_decision` | enum, null | `approved`, `declined`, `referred` |
| `lender_reason` | text, null | Shown to the supplier without naming the lender |
| `lender_terms` | jsonb, null | The lender's response, as received |
| `decided_at` | timestamptz, null | |

### `wallets`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `business_id` | uuid FK, null | Null for platform accounts |
| `kind` | enum | `supplier_operating`, `supplier_vat` (restricted), `zamtel_collection` (escrow), `lender_funding`, `lender_repayment` |
| `provider_wallet_ref` | text | Zamtel wallet or account number (mock) |
| `status` | enum | `active`, `held` (wallet change awaiting step-up), `closed` |
| `changed_at` | timestamptz | Last change of the payout details; drives the wallet-change hold rule |

Balances are not stored; they are the sum of `wallet_transactions`.

### `wallet_transactions` (ledger, append-only)

| Field | Type | Notes |
| --- | --- | --- |
| `id` | bigserial PK | |
| `wallet_id` | uuid FK | |
| `financing_id` | uuid FK, null | |
| `direction` | enum | `credit`, `debit` |
| `amount_ngwee` | bigint | `check (amount_ngwee > 0)` |
| `purpose` | enum | `advance_operating`, `advance_vat`, `collection`, `lender_repayment`, `supplier_residual`, `vat_payment` |
| `provider_ref` | text, **unique** | Zamtel's reference; one ledger line per provider movement |

### `collections`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `invoice_id`, `financing_id` | uuid FK | |
| `payer_tpin` | char(10) | |
| `amount_ngwee` | bigint | |
| `provider_ref` | text, **unique** | The idempotency key: a repeated callback with the same reference is ignored |
| `received_at` | timestamptz | |

### `settlement_legs`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `collection_id` | uuid FK | |
| `leg` | enum | `lender_repayment`, `supplier_residual` |
| `amount_ngwee` | bigint | |
| `destination_wallet_id` | uuid FK | |
| `idempotency_key` | text, **unique** | `<collection provider_ref>:<leg>`, so a leg is never created twice |
| `state` | enum | `pending`, `completed`, `failed` |
| `provider_ref` | text, null | Zamtel payout reference once completed |
| `attempts` | int | Retries after `failed` reuse the same key |

### `status_transitions` (append-only)

One row per state change of an invoice, financing request or settlement leg: `entity_type`, `entity_id`, `from_state`, `to_state`, `actor_user_id` (null for `system`), `actor` (`user` or `system`), `reason`, `at`. The backend rejects any transition not in section 5.

### `flags`

Fraud and review items: `invoice_id`, `financing_id`, `rule_code` (e.g. `CREDIT_NOTE_AFTER_ADVANCE`, `WALLET_CHANGED_BEFORE_SETTLEMENT`, `UNUSUAL_VALUE`, `RECONCILIATION_MISMATCH`), `status` (`open`, `resolved`), `assigned_role` (`zamtel_admin`, `zra_admin`), `outcome`, `resolved_by`, `resolved_at`. A flag starts a review; it is never proof of fraud.

### `audit_events` (append-only, hash-chained)

As in the [API contract](api-contract.md#audit-event): `event_id bigserial`, `event_type`, `mark_id`, `actor`, `payload jsonb`, `created_at`, `prev_hash`, `hash` = SHA-256 of `prev_hash` + the event's canonical JSON. `UPDATE` and `DELETE` are revoked for the app's database user.

## 5. States

Only these transitions are allowed. Each one is written to `status_transitions` and `audit_events`.

**Invoice:** `submitted → verified | verification_failed`; `verified → buyer_confirmed | disputed`; `buyer_confirmed → financed`; `financed → settled | overdue | frozen`; `overdue → settled`; `frozen → financed` (after review).

**Financing:** `requested → pending_lender_decision → approved | declined | referred`; `referred → approved | declined`; `approved → advance_disbursed | failed`; `advance_disbursed → awaiting_buyer_payment → payment_received → settlement_processing → settled`; `awaiting_buyer_payment → overdue`; any open state `→ on_hold` (credit note or wallet change) `→` back to the state it came from.

**Settlement leg:** `pending → completed | failed`; `failed → pending` (retry, same idempotency key).

These match the lifecycle in [flows.md](flows.md#financing-states), plus `referred` and `declined` from the lender. **Q4** covers naming.

## 6. Mock APIs

All three mocks follow the contract: decimal-string amounts, ISO dates, the shared error format, the `X-Simulation` response header, and `X-Mock-Scenario: unavailable | slow` for failure tests. The app shows a **SIMULATED** label on every screen that displays mock data. On a timeout or 5xx, the backend records `pending` or `failed`, never success.

### ZRA VSDC (`/vsdc`, Kelvin, already built)

`GET /vsdc/invoices/{mark_id}` → `200`

```json
{
  "mark_id": "ZRA-MK-000123", "invoice_number": "INV-2026-0042",
  "supplier_tpin": "1000000001", "supplier_name": "Kafue Demo Supplies Ltd",
  "buyer_tpin": "1000000002", "buyer_name": "Lusaka Demo Holdings Plc",
  "issue_date": "2026-12-02", "due_date": "2027-01-31",
  "net_amount": "100000.00", "vat_amount": "16000.00", "gross_amount": "116000.00", "vat_rate": "0.16"
}
```

`404 INVOICE_NOT_FOUND` · `422 SIGNATURE_INVALID`. Also `GET /vsdc/invoices/{mark_id}/credit-notes` and `GET /vsdc/taxpayers/{tpin}/compliance`. Mismatch and duplicate checks happen in our backend.

### Licensed lender (`/lender`, Ephraim, mock)

`POST /lender/advances`

```json
{
  "request_id": "fr_7f3c", "mark_id": "ZRA-MK-000123",
  "supplier_tpin": "1000000001", "buyer_tpin": "1000000002",
  "invoice_total": "116000.00", "buyer_committed": true, "due_date": "2027-01-31",
  "requested_advance": "80000.00", "interest_rate": "0.02",
  "platform_checks": { "vsdc_verified": true, "fraud_flags": [] }
}
```

→ `200`

```json
{
  "advance_id": "LND-ADV-0001", "decision": "approved",
  "approved_amount": "80000.00", "interest_amount": "1600.00", "repayment_amount": "81600.00",
  "due_date": "2027-01-31", "reason": null, "decided_at": "2026-12-03T09:14:00Z"
}
```

`decision` is `approved`, `declined` (with a `reason`) or `referred` (the lender's manual review; poll `GET /lender/advances/{advance_id}` for the outcome). Test IDs: `ZRA-MK-000123` approved, `ZRA-MK-000127` referred, `ZRA-MK-000128` declined (buyer not compliant).

### Zamtel Money (`/zamtel`, Ephraim, mock)

`POST /zamtel/payouts` moves money between accounts, for disbursement and for settlement legs:

```json
{
  "idempotency_key": "fr_7f3c:advance_operating",
  "source_account": "LENDER-FUNDING-001", "destination_wallet": "ZM-WAL-260977123456",
  "amount": "64000.00", "purpose": "advance_operating"
}
```

→ `202 { "payout_id": "ZM-PO-0001", "status": "pending", "provider_ref": "ZMT-9F2A11" }`. A repeated `idempotency_key` returns the original payout and never moves money twice. `purpose` is `advance_operating`, `advance_vat`, `lender_repayment`, `supplier_residual` or `vat_payment`.

`POST /zamtel/collections` starts a buyer payment into the collection (escrow) account:

```json
{ "mark_id": "ZRA-MK-000123", "payer_tpin": "1000000002", "payer_wallet": "ZM-WAL-260966000002", "amount": "116000.00" }
```

→ `202 { "collection_id": "ZM-COL-0001", "status": "pending", "provider_ref": "ZMT-77C0D4" }`

Callbacks from Zamtel to our backend at `POST /callbacks/zamtel`:

```json
{ "event": "collection.received", "provider_ref": "ZMT-77C0D4", "mark_id": "ZRA-MK-000123", "amount": "116000.00", "occurred_at": "2027-01-31T08:02:00Z" }
```

`event` is `collection.received`, `payout.completed` or `payout.failed`. The backend answers `200` even for a repeat, and does nothing the second time because `provider_ref` is unique.

`GET /zamtel/wallets/{wallet}/balance` → `{ "wallet": "...", "balance": "64000.00" }`


## 7. Settlement calculation (rules engine)

One module, `rules-engine/`, used by every service. No other code calculates money. Inputs and outputs are integer ngwee. Decimal strings are converted only at the API edge. Floats are rejected. Rates are basis points. Rounding is half-up to the ngwee, using the existing `applyRate` in `money.js`.

```text
quoteAdvance(invoice{net, vat, total}, terms{advanceRateBp, interestRateBp, maxTermDays}, today, dueDate)
  -> { advance, interest, vatSetAside, operating, repayment }
     advance     = round(net * advanceRateBp / 10000)
     interest    = round(advance * interestRateBp / 10000)
     vatSetAside = min(vat, advance)
     operating   = advance - vatSetAside
     repayment   = advance + interest
  errors: TERM_TOO_LONG (dueDate - today > maxTermDays), INVALID_AMOUNT, INVALID_RATE

settle(quote, collected)
  -> { legs: [{ leg: "lender_repayment", amount }, { leg: "supplier_residual", amount }], outstanding }
     lender_repayment  = min(collected, repayment)
     supplier_residual = collected - lender_repayment
     outstanding       = max(0, invoiceTotal - collected)

reconcile(invoice, quote, legs, collected)
  -> { balanced: true } | { balanced: false, mismatches: [...] }
     sum(legs) == collected
     operating + vatSetAside == advance
     fully paid: supplierTotal + vatSetAside + interest == invoiceTotal
```

### Unit tests to write

| # | Case | Expected |
| --- | --- | --- |
| 1 | Worked example: net 10,000,000 · VAT 1,600,000 · 80% · 2% · 60 days | advance 8,000,000 · interest 160,000 · VAT 1,600,000 · operating 6,400,000 · repayment 8,160,000 |
| 2 | Settle the worked example with 11,600,000 collected | lender 8,160,000 · supplier 3,440,000 · outstanding 0; 8,160,000 + 3,440,000 = 11,600,000 |
| 3 | Reconcile the worked example | balanced; 9,840,000 + 1,600,000 + 160,000 = 11,600,000 |
| 4 | Rounding: net 3,333,333 ngwee at 80% | advance 2,666,666 (half-up); interest 53,333 |
| 5 | Exact half: a value ending in .5 ngwee | rounds up, the same way every time |
| 6 | Part payment: 5,000,000 collected | lender 5,000,000 · supplier 0 · outstanding 6,600,000 |
| 7 | Payment covers the repayment exactly: 8,160,000 | lender 8,160,000 · supplier 0 |
| 8 | Overpayment: 12,000,000 collected | reconcile flags `OVERPAYMENT`; no extra payout is created |
| 9 | Zero-rated invoice (VAT 0) | vatSetAside 0 · operating = advance |
| 10 | VAT larger than the advance (low advance rate) | vatSetAside = advance · operating 0 |
| 11 | Due date 91 days away | `TERM_TOO_LONG` |
| 12 | Due date exactly 90 days away | allowed |
| 13 | Float or decimal-string input to the core function | `INVALID_AMOUNT` |
| 14 | Negative or zero net, rate < 0 or > 10000 bp | `INVALID_AMOUNT` / `INVALID_RATE` |
| 15 | Terms passed in, not constants: 75% and 3% | advance 7,500,000 · interest 225,000 |
| 16 | Lender approves less (7,000,000) | quote recalculated from the approved amount |
| 17 | Legs don't add up (a tampered leg) | reconcile returns `LEGS_NOT_EQUAL_COLLECTED` |
| 18 | Credit note after the advance (K10,000 + K1,600 on the K69,600 example in flows.md) | exposure recalculated; freeze recommended, not a block |

Service-level tests, outside the pure function:

- A repeated `collection.received` with the same `provider_ref` creates no new legs.
- A failed payout leg stays `failed` and is retried with the same idempotency key. Financing stays in `settlement_processing`.
- A lender or Zamtel timeout leads to `pending` or `failed`, never success.
- A wallet changed within the hold window leads to the payout being held until step-up verification.
- Eligibility refuses an invoice that is unverified, disputed, not committed, already financed or past 90 days, or a supplier that is non-compliant.

## 8. Decisions (confirmed 4 December 2026)

| # | Question | Decision |
| --- | --- | --- |
| Q1 | Users never see the lender. Does the offer still name it? | One line in the offer's terms: "Funded by a licensed financing partner." No lender screen or login |
| Q2 | VAT set-aside from the Day 1 advance or from the buyer's payment on Day 60? | **Day 1 advance**, so the VAT is there before the 18th: lender K81,600 · supplier K34,400 at settlement |
| Q3 | 2% or 2.5%? | **2% flat interest** on the advance, up to 90 days, configurable |
| Q4 | Status naming | Lower-case snake_case, as in the contract and flows.md |
| Q5 | Supabase or PostgreSQL? | **PostgreSQL** with our own auth API (TD-02) |
| Q6 | Who follows up a `referred` request? | The lender decides; the supplier sees **Under review**; the Zamtel-Admin sees it in the lending queue |
