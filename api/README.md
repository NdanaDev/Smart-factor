# Smart-Factor API

The backend API: auth routes and app routes in one Node.js process. Design: [docs/backend-design.md](../docs/backend-design.md).

This folder holds the shared **skeleton**. Feature routes are added by each `backend-<task>` branch.

## Run it

Requires Node.js 20.6 or newer (for `--env-file`).

```bash
cd api
npm install
cp .env.example .env      # then set JWT_SECRET (32+ characters) and the URLs
npm start                 # loads .env; http://localhost:4000/api/v1
npm test
```

For a database, start Ephraim's PostgreSQL first (`cd database && npm run db:up && npm run migrate && npm run seed`, see `database/README.md`) and use the same `DATABASE_URL`. The API also starts without one; `GET /api/v1/health` reports what is connected:

```json
{ "status": "ok", "database": "not_configured", "services": { "vsdc": "ok", "lender": "not_configured", "zamtel": "not_configured" } }
```

## What the skeleton gives every route

| Piece | File | What it does |
| --- | --- | --- |
| CORS | `src/middleware/cors.js` | Lets web screens on another origin call the API. Origins in `CORS_ORIGINS` (comma-separated) get CORS headers and preflight answers; outside production, `http://localhost:<port>` and `http://127.0.0.1:<port>` are also allowed, so `flutter run -d chrome` works on any port. Tokens go in the `Authorization` header, so credentials (cookies) are never allowed. `X-Request-Id` is exposed to the page |
| Request ID | `src/middleware/request-id.js` | `X-Request-Id` on every response, for logs and audit events |
| Auth | `src/middleware/auth.js` | `authenticate` verifies the session token (HS256) and sets `req.user = { id, businessId, role }`. Tokens are issued by the auth routes (Ephraim). With a database it also looks the account up on every request: a suspended account gets `403 ACCOUNT_SUSPENDED` at once, even with an access token issued before the suspension, and a token for an account that no longer exists gets `401` (FR-A-007) |
| Roles | `src/middleware/auth.js` | `requireRole('buyer')`, `requireRole('zamtel_admin', 'zra_admin')`; anything else gets `403 FORBIDDEN` |
| Validation | `src/middleware/validate.js` | `validate({ body, query, params })` with zod schemas; handlers read the checked values from `req.valid` |
| Errors | `src/middleware/errors.js` | `throw new ApiError(status, code, message, details?)`; every error leaves in the contract format |
| Database | `src/lib/db.js` | `db.query` and `db.withTransaction(async (client) => ...)` |
| State changes | `src/lib/transitions.js` | `transition(client, audit, { entity, id, to, actor, auditEvent })`: locks the row, checks the move is allowed (financing-design §5), updates it, records it in `status_transitions` and writes the audit event |

## Slice 1: sign-up and sign-in

Base URL `http://localhost:4000/api/v1`. Errors use the contract format `{ "error": { "code", "message", "details"? } }`.

| Step | Method and path | Token | Body | Success |
| --- | --- | --- | --- | --- |
| 1 | `POST /auth/email-code` | none | `{ email, role: "supplier" \| "buyer" }` | `202 { expires_in, delivery, next_step: "verify_email" }` |
| 2 | `POST /auth/verify-email` | none | `{ email, code }` | `200 { signup_token, role, next_step }` |
| 3 | `POST /auth/phone-code` | sign-up | `{ phone }` (`0977123456` or `+260…`) | `202 { phone, simulated: true, next_step: "verify_phone" }` |
| 4 | `POST /auth/verify-phone` | sign-up | `{ phone, code }` | `200 { phone, next_step: "business" }` |
| 5 | `POST /auth/business` | sign-up | `{ tpin }` | `200 { tpin, name, registered_as, compliant, role_matches, simulated }` ("… is this you?") |
| 6 | `POST /auth/business/confirm` | sign-up | `{ tpin }` | `200 { business, next_step: "pin" }` · `409 BUSINESS_ALREADY_REGISTERED` if the business already has an account |
| 7 | `POST /auth/pin` | sign-up | `{ pin }` (4 digits, not 1234/0000…) | `201` session (below) |
| | `POST /auth/login` | none | `{ identifier (email or phone), pin }` | `200` session |
| | `POST /auth/refresh` | none | `{ refresh_token }` | `200` new session; the old refresh token stops working |
| | `POST /auth/logout` | none | `{ refresh_token }` | `204` |
| | `GET /me` | access | — | `200 { user, business }` |

A **session** is `{ access_token, token_type: "Bearer", expires_in: 900, refresh_token, user, business }`. Send `Authorization: Bearer <access_token>` on protected routes, and `Authorization: Bearer <signup_token>` on sign-up steps 3–7.

**One business, one self sign-up.** A TPIN is printed on every invoice, so knowing one is not enough to join a business. Step 6 is refused with `409 BUSINESS_ALREADY_REGISTERED` when another account already holds the business: one that is active or suspended, one the Zamtel-Admin added (`POST /admin/users`), or a sign-up still in progress (attached less than 30 minutes ago). A sign-up abandoned for longer is detached, so it can't come back as a second owner. More people for a business are added by the Zamtel-Admin.

Admins use steps 1, 2 and 7 only. Two are seeded (`zamtel.admin@smart-factor.test`, `zra.admin@smart-factor.test`); more are added by an admin of the same institution (`POST /admin/admins`). Admins never sign up. The admin dashboard sends `{ email, admin: true }` in step 1: only an existing admin account gets a code, and any other email gets `404 ADMIN_NOT_FOUND` with nothing created. `next_step` tells the app which screen to show.

**Codes in development:** without `SMTP_URL` and `AT_API_KEY`, codes are printed to the API console. With `AUTH_DEV_CODES=true` they are also returned as `dev_code`, so screens can be tested without email or SMS (refused when `NODE_ENV=production`).

Main errors: `CODE_INVALID` (with `attempts_left`), `CODE_EXPIRED`, `TOO_MANY_ATTEMPTS` (429), `SIGNUP_STEP_OUT_OF_ORDER` (with `next_step`), `SIGNUP_EXPIRED`, `ACCOUNT_EXISTS`, `PHONE_IN_USE`, `ROLE_MISMATCH`, `TAXPAYER_NOT_FOUND`, `BUSINESS_ALREADY_REGISTERED`, `PIN_INVALID`, `ACCOUNT_LOCKED` (5 wrong PINs, 15 minutes), `ACCOUNT_SUSPENDED`, `VSDC_UNAVAILABLE`.

## Slice 2: invoices

| Method and path | Roles | Body / query | Success |
| --- | --- | --- | --- |
| `POST /invoices` | supplier | `{ mark_id, buyer_tpin, gross_amount }` (`"116000.00"`; `"116000"` is fine) | `201` invoice, `status: "verified"`, amounts from ZRA |
| `GET /invoices` | all | `?status=&limit=20&cursor=` | `200 { items, next_cursor }`, newest first |
| `GET /invoices/{mark_id}` | all | — | `200` invoice + `verification`, `buyer_decision`, `commitment`, `financing`, `timeline` |

Who sees what: a supplier sees their own invoices, failed ones included; a buyer sees verified invoices where their TPIN is the buyer; the admins see all. Anything else is `404 INVOICE_NOT_FOUND`.

`POST /invoices` checks, in order: duplicate (`409 DUPLICATE_MARK_ID`), the VSDC record (`404 INVOICE_NOT_FOUND`, `422 SIGNATURE_INVALID`), that the caller's business issued it (`403 FORBIDDEN`), then the buyer TPIN and total (`422 MISMATCH`, `details.fields` names what differs, never the ZRA value). A definite "no" is saved as `verification_failed`, so the supplier sees it and can send the corrected invoice again with the same Mark ID. VSDC down is `503 VSDC_UNAVAILABLE` and saves nothing.

Every state change writes a `status_transitions` row and a hash-chained `audit_events` row in the same transaction (`src/lib/transitions.js`, `src/lib/audit.js`).

## Slice 3: the buyer

| Method and path | Roles | Body | Success |
| --- | --- | --- | --- |
| `POST /invoices/{mark_id}/decision` | buyer | `{ decision: "confirmed" \| "disputed" \| "clarification_requested", reason?, delivery_confirmed? }` | `200` updated invoice |
| `POST /invoices/{mark_id}/commitment` | buyer | `{ due_date? }` (`YYYY-MM-DD`; defaults to the ZRA due date) | `200` updated invoice, `status: "buyer_confirmed"` |
| `GET /buyer/payments-due` | buyer | — | `200 { items: [{ mark_id, supplier, amount, due_date, days_left, overdue, status }] }`, soonest first |

Rules (from `buyer-verification/src/buyer-decisions.js`): only the buyer whose TPIN is on the invoice (`403 NOT_INVOICE_BUYER`); `confirmed` needs `delivery_confirmed: true`; `disputed` and `clarification_requested` need a `reason`; pending → any, clarification → any, confirmed → disputed only, disputed is final (`409 DECISION_NOT_ALLOWED`); commit only after `confirmed` (`422 NOT_CONFIRMED`), once (`409 ALREADY_COMMITTED`), for the ZRA total; nothing changes after committing.

Invoice states: a confirmation or a question leaves the invoice `verified`; a dispute moves it to `disputed`; the commitment moves it to `buyer_confirmed`, which financing needs.

**For Module 3:** `services.buyer.canFinance(markId)` returns `{ allowed, reason }` (`INVOICE_NOT_VERIFIED`, `NOT_CONFIRMED`, `NOT_COMMITTED`, or `INVOICE_<STATUS>` when already financed and so on). Call it from the quote instead of re-checking Module 2's rules.

## Buyer payment

| Method and path | Roles | Body | Success |
| --- | --- | --- | --- |
| `POST /invoices/{mark_id}/payment` | buyer (the invoice's) | `{ payer_wallet }` + `Idempotency-Key` | `202 { status, collection_id, reference, amount, simulated }`: Zamtel collects what is still owed into escrow; its callback starts settlement |

Errors: `400 IDEMPOTENCY_KEY_REQUIRED` · `403 NOT_INVOICE_BUYER` · `409 NOT_PAYABLE` · `409 ALREADY_PAID` · `409 PAYMENT_IN_PROGRESS` (`details: { reference, started_at }`) · `409 IDEMPOTENCY_CONFLICT` · `503 ZAMTEL_UNAVAILABLE`.

**One payment at a time** (`payment_requests`, migration 010). While a payment is being collected, a new one with a different `Idempotency-Key` gets `409 PAYMENT_IN_PROGRESS`, so a second tap can't charge the buyer twice. The same key is a replay and returns the same `reference`. If Zamtel refuses, nothing was taken and the buyer can try again at once. A payment Zamtel hasn't confirmed within `PAYMENT_PENDING_MINUTES` (10) stops blocking.

**Money Zamtel took that can't be applied** (`unmatched_collections`, 010). This covers a collection for a Mark ID with no financing, one that would pay more than is owed, or one from a payer who isn't the buyer. The callback is answered `200` so Zamtel stops retrying. The payment is recorded, a `collection_unmatched` audit event is written, and an `UNMATCHED_PAYMENT` flag goes to the Zamtel-Admin. Returning the money is a person's decision.

## ZRA-Admin: TPINs and compliance

| Method and path | Roles | Body / query | Success |
| --- | --- | --- | --- |
| `GET /admin/zra/businesses` | zra_admin | `?tpin_status=&compliance_status=&limit=&cursor=` | `200 { items, next_cursor }` |
| `GET /admin/zra/businesses/{id}` | zra_admin | — | `200` business |
| `PATCH /admin/zra/businesses/{id}` | zra_admin | `{ tpin_status?, compliance_status?, reason }` | `200` business |

A business is `{ id, tpin, name, tpin_status, compliance_status, roles, vsdc, needs_review }`. `vsdc` is a live check on every request (`{ checked: true, compliant, simulated }`, or `{ checked: false, reason }` when the VSDC is down, which never fails the request). `needs_review` is true when the TPIN is `pending_review` or the stored compliance disagrees with the VSDC.

A change needs a `reason` and must change something (`409 NO_CHANGE`). Each one writes a `business_status_changed` audit event with the before and after values.

`POST /admin/zra/credit-note-check` (zra_admin) runs the daily credit-note check now and returns what it found (`{ checked, flagged, unavailable, failed }`). It is the same job, safe to run twice: for a demo, or when the ZRA-Admin knows a credit note was just issued.

**For Module 3 (TD-06):** `services.zraAdmin.assertCanRequestFinancing(supplierBusinessId)` throws `422 SUPPLIER_NOT_COMPLIANT` for a non-compliant supplier and `422 TPIN_REJECTED` for a supplier whose TPIN is `rejected`. Call it from the quote and the financing request; the database refuses a request from a non-compliant supplier as well (003). A rejected TPIN blocks new financing only (George's decision): the business can still add invoices and act as a buyer.

## Supplier wallets, VAT payments and dashboard

| Method and path | Roles | Body / headers | Success |
| --- | --- | --- | --- |
| `GET /supplier/dashboard` | supplier | — | `200 { operating_balance, vat_balance, vat_pending, payout_hold, invoices: { verified, awaiting_buyer, financed, overdue, disputed, settled }, next_payment }` |
| `POST /wallets/payout/code` | supplier | — | `202`: a step-up SMS code to the account's phone (SIMULATED; `dev_code` with `AUTH_DEV_CODES=true`) |
| `PUT /wallets/payout` | supplier | `{ wallet_number, otp }` | `200 { wallet, status, payout_hold }` · `401 CODE_INVALID / CODE_EXPIRED` · `409 SAME_WALLET / WALLET_IN_USE` |
| `POST /vat/payments` | supplier | `{ amount }` + `Idempotency-Key` | `202 { payment_id, amount, status: "pending", simulated }` · `422 INSUFFICIENT_VAT_BALANCE` · `409 IDEMPOTENCY_CONFLICT` · `503 ZAMTEL_UNAVAILABLE` |
| `GET /vat/payments` | supplier | — | `200 { items }`, newest first |

- **Payout hold (FR-I-008).** Every change needs a fresh step-up code. If the supplier has an open financing due within `PAYOUT_HOLD_DAYS` (default 14), or one being paid out right now, the wallet becomes `held` and a `WALLET_CHANGED_BEFORE_SETTLEMENT` flag goes to the Zamtel-Admin. While held, nothing is sent to the wallet: the buyer can still pay, the lender is repaid, and the supplier's leg waits as `pending`. A held wallet stays held after further changes; the Zamtel-Admin's release (`POST /admin/payout-holds/{wallet_id}/release`, below) sends the waiting payouts.
- **VAT payments** are Zamtel payouts from the VAT wallet to the ZRA tax account `ZRA-VAT-001` (SIMULATION). Available = balance minus payments still pending, checked under a lock, so two payments can't spend the same VAT. The `payout.completed` callback writes the ledger debit and a `vat_paid` audit event; a repeat changes nothing. A failed payment is retried with the same `Idempotency-Key`.

## ZRA-Admin: oversight

| Method and path | Roles | Query | Success |
| --- | --- | --- | --- |
| `GET /oversight` | zra_admin | — | `200 { invoices, financing, vat, compliance, flags, audit }`: totals for the overview screen |
| `GET /oversight/vat` | zra_admin | `?late=true\|false&as_of=YYYY-MM-DD` | `200 { as_of, due_day, totals, items }`: one item per supplier with a VAT wallet |

Each VAT item is `{ business_id, tpin, name, tpin_status, compliance_status, vat_allocated, vat_paid, vat_pending, vat_balance, outstanding, oldest_unpaid, late, last_paid_at }`, late first, then the most outstanding.

- **Late** follows the VAT return: VAT set aside in a month is due by the **18th of the next month**. Payments, completed or still on their way, cover the oldest VAT first. A supplier is late when VAT set aside before a passed 18th is still not covered; `oldest_unpaid` says which invoice and by when. `as_of` shows the list as of another day (demos, planning).
- The VAT wallet is a set-aside, not the final VAT liability (BR-07): the VAT return decides what is owed. The list is for follow-up, not a tax assessment.

## Insights

| Method and path | Roles | Query | Success |
| --- | --- | --- | --- |
| `GET /insights` | supplier, buyer | `?as_of=YYYY-MM-DD` (default today) | `200`: the caller's own business health (FR-K) |

Simple, transparent rules over the caller's own records; no model.

- **Supplier:** `receivables` (what buyers owe, by stage), `expected_receipts` (by due date: overdue, next 30 days, 31-60, 61-90, later, no date yet; for a financed invoice, what is left after the financing partner is repaid), `cash` (operating wallet and what is expected within 30 days), `vat` (set aside, on its way, to pay, due by the 18th of the next month), `financing` (committed invoices nobody has financed yet, with an indicative 80% advance).
- **Buyer:** `payables` (what they committed to), `due` (by due date).
- **`hints`**: `{ code, severity, message, estimate, because }`. Supplier: `OVERDUE_RECEIVABLES`, `VAT_DUE` / `VAT_LATE`, `FINANCING_AVAILABLE`, `ONE_BUYER` (60% or more owed by one buyer), `WAITING_ON_BUYERS`, `DISPUTED`, `NOTHING_EXPECTED_SOON`. Buyer: `OVERDUE_PAYABLES`, `PAYMENTS_DUE_SOON` (7 days), `INVOICES_TO_REVIEW`.

Every figure says whether it is an `estimate` (FR-K-008), and every hint lists what it is based on (FR-K-007). Nothing here is a credit decision or a tax determination (FR-K-009): the indicative advance is not an offer, and the VAT wallet is a set-aside, not the final liability.

## Virtual Assistant

| Method and path | Roles | Body | Success |
| --- | --- | --- | --- |
| `POST /assistant/ask` | supplier, buyer | `{ question }` (1 to 500 characters) | `200 { intent, answer, details, actions, sources, can_answer, refused, refer_to, estimate, disclaimer, simulated }` |

Rule-based, with no AI model and no outside service, so it is free, testable and can't invent a figure (FR-J; DEC-04 decided: rules only). Approved content is in `src/lib/assistant-knowledge.js`; the caller's figures come from `/insights`, `/invoices` and `/notifications` through the same services, so it sees only what the caller may see (FR-J-009).

- **It answers:** where an invoice stands and what happens next (ask with its Mark ID), what a status means, cash and what is owed, the VAT wallet and when VAT is due, which invoices can be financed, unread notifications, how-to guides (add an invoice, confirm delivery, commit, request financing, pay VAT, change the payout wallet, pay an invoice) and terms (Mark ID, TPIN, advance, interest, VAT wallet, escrow, settlement, credit note, commitment, SIMULATION, financing partner).
- **It never acts (FR-J-008, BR-11):** a request to approve, pay, send, change, delete and so on gets `refused: true` with who can do it; "how much tax do I owe" is refused too, because the VAT return and ZRA decide that. A refused request reads nothing. How-to questions ("how do I pay VAT?") are answered, not refused.
- **It says when it can't answer (FR-J-007):** `can_answer: false` and `refer_to`.
- **`actions`** are screens for the app to offer as buttons: `{ screen, label, params? }`, with `screen` one of `home`, `invoices`, `invoice` (`params.mark_id`), `submit_invoice`, `financing`, `wallets`, `payout_wallet`, `vat_payment`, `invoice_review`, `payments_due`, `notifications`, `insights`.
- Figures are passed through from `/insights` as they are (the assistant does no arithmetic), and `estimate: true` marks answers built on estimates (FR-K-008). English only for now (FR-J-010 is future).

## Zamtel-Admin: lending, escrow and accounts

| Method and path | Roles | Body / query | Success |
| --- | --- | --- | --- |
| `GET /admin/zamtel/dashboard` | zamtel_admin | — | `200 { advances_outstanding, interest_due, financings_outstanding, escrow_balance, lending, act_on, recent }` |
| `GET /admin/lending-queue` | zamtel_admin, zra_admin | `?tab=pending\|referred\|approved\|declined\|active\|settled&state=&limit=&cursor=` | `200 { items, next_cursor }` |
| `GET /admin/escrow/collections` | zamtel_admin, zra_admin | `?limit=&cursor=` | `200 { items, next_cursor }`: buyer payments into escrow with their legs |
| `GET /admin/settlements/{financing_id}` | zamtel_admin, zra_admin | — | `200`: the financing view plus `collections` with each leg's `leg_id` |
| `POST /admin/settlement-legs/{id}/retry` | zamtel_admin | — | `202` · `409 LEG_NOT_FAILED / PAYOUT_HELD` · `503 ZAMTEL_UNAVAILABLE` |
| `GET /admin/users` | zamtel_admin, zra_admin | `?role=&status=&email=&limit=&cursor=` | `200 { items, next_cursor }` |
| `POST /admin/users` | zamtel_admin | `{ email, tpin }` | `201` a pending buyer · `409 EMAIL_IN_USE / ROLE_MISMATCH` · `404 TAXPAYER_NOT_FOUND` |
| `POST /admin/admins` | zamtel_admin, zra_admin | `{ email }` | `201` a pending admin with **the caller's role**: the Zamtel-Admin adds Zamtel-Admins, the ZRA-Admin adds ZRA-Admins · `409 EMAIL_IN_USE`. The new admin sets a PIN on the dashboard ("First time here? Set your PIN") |
| `PATCH /admin/users/{id}` | zamtel_admin | `{ status: suspended\|active, reason }` | `200` · `409 NO_CHANGE / NOT_SUSPENDED` |

- The **lending queue is read-only**: the licensed lender decides (TD-04), and it is never named; its decision and reason are shown.
- A **retry** sends Zamtel the leg's original idempotency key, so money never moves twice, and the callback completes the leg as usual. That fixes a passing failure (Zamtel down, escrow short). A payout to a wallet that has *changed* needs the hold release (`/admin/payout-holds`, #53), because Zamtel refuses one key for a different destination.
- **Accounts**: the Zamtel-Admin creates buyer accounts from a ZRA buyer TPIN (the buyer then signs up with that email: email code, phone code, PIN) and suspends or reactivates supplier and buyer accounts with a reason. Suspending revokes every session at once; an access token already issued lasts until it expires (15 minutes). Admin accounts can't be changed here. Every change is audited (`account_created`, `account_suspended`, `account_reactivated`).

## Payout holds (Zamtel-Admin)

| Method and path | Roles | Body | Success |
| --- | --- | --- | --- |
| `GET /admin/payout-holds` | zamtel_admin | — | `200 { items }`: each held payout wallet with its supplier, the change (`from`, `to`, `step_up`) and what is `waiting` (settlement legs, Day 1 payouts) |
| `POST /admin/payout-holds/{wallet_id}/release` | zamtel_admin | `{ reason }` | `200 { wallet, status: "active", sent, needs_reissue, not_sent, retried_by_job }` · `409 NOT_HELD` · `404` |

Releasing, in one transaction: the wallet becomes `active`, a `payout_hold_released` audit event records the reason, and the open `WALLET_CHANGED_BEFORE_SETTLEMENT` flag for that wallet is resolved with the same reason. Then the payouts that waited go to the new wallet: the Day 1 operating payout of an approved financing (same keys, through `financing.disburse`) and the settlement legs still pending (their own keys). A failed leg is left to the payout-retry job. A leg Zamtel already tried with the old wallet can't go elsewhere under the same key (`IDEMPOTENCY_CONFLICT`): it is listed in `needs_reissue` for a person, not retried blindly.

## ZRA-Admin: credit-note review

| Method and path | Roles | Body | Success |
| --- | --- | --- | --- |
| `GET /admin/zra/credit-note-reviews` | zra_admin | — | `200 { items }`: frozen invoices with their financing, the credit notes recorded, the rules engine's recalculation (`impact`), money already paid into escrow, and the two options |
| `POST /admin/zra/credit-note-reviews/{mark_id}` | zra_admin | `{ outcome: continue \| adjust, reason }` | `200 { outcome, payable, payouts_sent, financing }` · `409 NOT_FROZEN / PAID_MORE_THAN_ADJUSTED` |

The daily credit-note check freezes a financed invoice and puts its financing on hold (docs/flows.md "Credit note after financing"). The ZRA-Admin then decides, and either way the invoice is unfrozen (`invoice_unfrozen`), the financing returns to the state it was held from (`financing_resumed`), the `CREDIT_NOTE_AFTER_ADVANCE` flag is resolved with the reason, and `credit_note_review_decided` records the decision:

- **`continue`**: the credit note doesn't change what the buyer pays (e.g. it was issued in error or settled outside Smart-Factor). Settlement goes on as invoiced.
- **`adjust`**: the buyer now pays the reduced amount from `applyCreditNotes` (K58,000 in the K69,600 example). It is stored in `credit_note_adjustments` (009) and settlement uses it: what the buyer is asked to pay, when the invoice counts as fully paid, and the split (the financing partner is still repaid first). Refused if the buyer has already paid more than that.

If the buyer paid while the invoice was frozen, that money waited in escrow (`collection_held`); it settles as soon as the decision is made. Money already paid out is never reversed automatically. The financing view shows `payable` and `adjusted`.

## Review flags

Flags start a review; they are never proof of fraud. They are raised by the system through `lib/flags.js` (credit-note job, financing, reconciliation) and stored in `flags` (006).

**Which flags are raised, and where:**

| Rule | When | Assigned to | Raised by |
| --- | --- | --- | --- |
| `UNUSUAL_VALUE` (FR-I-006) | An invoice is verified at more than `UNUSUAL_VALUE_MULTIPLIER` (3) times the supplier's average over their other registered invoices, once they have `UNUSUAL_VALUE_MIN_HISTORY` (3); before that, above `UNUSUAL_VALUE_FIRST_LIMIT` (K500,000.00) | zra_admin | `lib/fraud-rules.js`, from `services/invoices.js` |
| `CREDIT_NOTE_AFTER_ADVANCE` (FR-I-005) | The daily check finds a credit note on an invoice with money out | zra_admin | `jobs/credit-notes.js` |
| `WALLET_CHANGED_BEFORE_SETTLEMENT` (FR-I-008) | A payout wallet changed close to a settlement | zamtel_admin | `services/wallets.js` |
| `LENDER_TERMS_MISMATCH` | The lender's figures don't match the rules engine's | zamtel_admin | `services/financing.js` |
| `RECONCILIATION_MISMATCH` (FR-M-001) | Every payout leg is completed and the buyer paid in full, but `reconcile()` on the stored records doesn't balance. The financing is **not** settled: it stays `settlement_processing`. `details.mismatches` lists each failed check with expected and actual amounts | zamtel_admin | `services/financing.js` |
| `UNMATCHED_PAYMENT` (FR-M-002) | Zamtel collected money the platform can't apply. `details.reason` is `NOT_FINANCED`, `OVERPAYMENT` or `NOT_INVOICE_BUYER`, with the amount, Zamtel's reference, the payer and (for a known invoice) what was still owed. See "Buyer payment" | zamtel_admin | `services/financing.js` |
| `PAYOUT_FAILED`, `DAY_ONE_PAYOUT_FAILED`, `BUYER_PAYMENT_OVERDUE`, `AUDIT_CHAIN_BROKEN` | See "Scheduled jobs" | zamtel_admin / zra_admin | `jobs/` |

A flag never rejects or blocks anything by itself (FR-I-010); the one exception is that a settlement whose records don't reconcile is never marked settled (the money has already moved; only the state waits). Otherwise the invoice stays verified and the supplier is not told. While a flag on an invoice is open it is sent to the lender in `platform_checks.fraud_flags`, so a financing request is referred until someone reviews it. Each `UNUSUAL_VALUE` flag's `details` say why (`rule`, the invoice total, the baseline average and largest, how many invoices, the multiplier or limit, and a `because` sentence).

| Method and path | Roles | Body / query | Success |
| --- | --- | --- | --- |
| `GET /flags` | zamtel_admin, zra_admin | `?assigned_role=&status=open\|resolved&rule_code=&mark_id=&limit=&cursor=` | `200 { items, next_cursor }` |
| `GET /flags/{id}` | zamtel_admin, zra_admin | — | `200` flag |
| `POST /flags/{id}/outcome` | the flag's `assigned_role` | `{ outcome, notes? }` | `200` flag |

A flag is `{ id, rule_code, status, assigned_role, mark_id, invoice_id, financing_id, invoice_number, supplier, details, outcome, notes, resolved_by, resolved_at, created_at, updated_at }`, newest first.

- The **ZRA-Admin** sees every flag; the **Zamtel-Admin** sees only flags assigned to `zamtel_admin` (asking for others is `403`; another role's flag is `404`). Suppliers and buyers get `403`.
- Only the role a flag is assigned to records its outcome (`403` otherwise). An open flag is resolved once (`409 FLAG_ALREADY_RESOLVED` after that), and each resolution writes a `flag_resolved` audit event.
- Resolving records the review. It doesn't unfreeze an invoice, release a hold or move money: those go through their own steps.

## Notifications

| Method and path | Roles | Query | Success |
| --- | --- | --- | --- |
| `GET /notifications` | every role | `?unread=true\|false&limit=&cursor=` | `200 { items, next_cursor, unread_count }`, newest first |
| `POST /notifications/{id}/read` | every role | — | `200 { id, read: true, unread_count }` · `404` for someone else's |
| `POST /notifications/read-all` | every role | — | `200 { marked, unread_count }` |

A notification is `{ id, kind, title, body, mark_id, data, created_at, read }`. Suppliers and buyers see their business's; each admin sees their role's. Read state is per user.

They are made from audit events: `lib/audit.js` calls `lib/notify.js` after each event, **in the same transaction**, so nothing is announced that was rolled back, and each one links to its event. The rules in `notify.js` say who hears about what:

| Event | Who | Kind |
| --- | --- | --- |
| `invoice_verified` | buyer | `invoice_to_review` |
| `buyer_confirmed`, `buyer_disputed`, `buyer_clarification_requested`, `buyer_committed` | supplier | `buyer_confirmed`, `buyer_disputed`, `buyer_question`, `buyer_committed` |
| `financing_approved`, `financing_declined`, `financing_referred`, `financing_failed` | supplier | `financing_approved`, `financing_declined`, `financing_under_review`, `financing_failed` |
| `advance_paid`, `payment_received`, `invoice_frozen`, `vat_paid` | supplier | `advance_paid`, `buyer_paid`, `invoice_on_hold`, `vat_paid` |
| `settled`, `financing_overdue` | supplier and buyer | `settled`, `payment_overdue` |
| `credit_note_review_decided` | supplier; also the buyer when the amount was adjusted | `invoice_released`; buyer `invoice_adjusted` (the new amount to pay) |
| `payout_hold_released` | the wallet's supplier | `payout_hold_released` |
| `account_suspended`, `account_reactivated` | the account's business | `account_suspended` (body is the reason), `account_reactivated` |
| `flag_raised` | the flag's admin role | `flag_raised` |

The lender is never named (TD-04). To notify about a new event, add a rule there.

## Audit log

| Method and path | Roles | Query | Success |
| --- | --- | --- | --- |
| `GET /audit` | zamtel_admin, zra_admin | `?mark_id=&event_type=&actor=&from=&to=&limit=&cursor=` (dates `YYYY-MM-DD`, inclusive; `limit` up to 200, default 50) | `200 { items, next_cursor }` |
| `GET /audit/verify` | zamtel_admin, zra_admin | — | `200 { valid: true, checked }` or `{ valid: false, checked, first_break: { event_id, problem } }` |

An event is `{ event_id, event_type, mark_id, actor, payload, request_id, created_at, prev_hash, hash }`, newest first. Read-only: events are written by `lib/audit.js` in each feature's own transaction, and the database chains them (004). `verify` re-computes the whole chain with `audit_first_break()`; `checked` is how many events came before the first break (all of them when valid).

## Scheduled jobs

Jobs live in `src/jobs/` and are scheduled by `server.js` (`JOBS_ENABLED=false` turns that off). Each is safe to run twice.

| Job | When | What it does |
| --- | --- | --- |
| Credit-note check | Daily at `CREDIT_NOTE_CHECK_AT` (06:30, server time) | For every financed, overdue or frozen invoice, asks the VSDC for credit notes. For each new one: records `credit_note_detected`, freezes the invoice (`financed → frozen`), puts the open financing on hold, recalculates the exposure with `applyCreditNotes`, and raises a `CREDIT_NOTE_AFTER_ADVANCE` flag for the ZRA-Admin. A VSDC outage skips the invoice until the next run. |
| Lender follow-up | Every `LENDER_FOLLOW_UP_MINUTES` (5) | A request with no answer yet (`pending_lender_decision`) is asked again with the same `request_id`; after `LENDER_TIMEOUT_MINUTES` (10) without an answer it becomes `failed`, never approved (flows.md flow 5), and the supplier can ask again. A `referred` request is polled (`GET /lender/advances/{id}`) and the lender's decision recorded once it is made. |
| Payout retry | Every `PAYOUT_RETRY_MINUTES` (5) | A `failed` settlement leg goes back to `pending` (attempts + 1) and is sent to Zamtel again with its original idempotency key; the callback completes or fails it. An approved financing whose Day 1 payout failed is sent again (`financing.disburse`, same keys). After `MAX_PAYOUT_ATTEMPTS` (5) it stops and raises one `PAYOUT_FAILED` (or `DAY_ONE_PAYOUT_FAILED`) flag for the Zamtel-Admin. Legs into a held wallet are left for the Zamtel-Admin. A leg Zamtel did not accept when it was first sent (unreachable or refused) is marked `failed` at once, so this job picks it up; it never stays `pending` without a callback coming. |
| Overdue check | Daily at `OVERDUE_CHECK_AT` (06:00) | A financing still `awaiting_buyer_payment` after its due date becomes `overdue` (and its invoice, if `financed`), with a `BUYER_PAYMENT_OVERDUE` flag for the Zamtel-Admin. A late payment still settles. |
| Audit chain check | Daily at `AUDIT_CHAIN_CHECK_AT` (06:45) | Re-computes the hash chain (`audit_first_break()`). A break raises one `AUDIT_CHAIN_BROKEN` flag for the ZRA-Admin, pointing at the first broken event, not a new one each day. |
| VAT reminder | Daily at `VAT_REMINDER_AT` (08:00); sends on `VAT_REMINDER_DAY` (the 15th) | Every supplier with VAT available in their VAT wallet (balance minus payments on their way) gets a `vat_reminder` notification to pay before the 18th. Once per supplier per month, however often it runs. `run({ asOf })` runs it as of another day. |

Run one by hand (a demo, or after an outage): `npm run job -- <name>` with `credit-notes`, `lender-follow-up`, `payout-retry`, `overdue`, `audit-chain` or `vat-reminder` (`npm run job:credit-notes` and `npm run job:vat-reminder` still work). It prints what it did.

The job raises its flag through `flags.raise()` (`src/lib/flags.js`) into the `flags` table. A second credit note on an invoice whose flag is still open merges into that flag: its ID is added to `details.credit_notes`, `details.impact` is replaced with the latest figures, and a `flag_updated` audit event is written (`flag_raised` when a flag opens). Once the flag is resolved, the next credit note opens a new one. Only open flags are sent to the lender as `platform_checks.fraud_flags`.

## Database tests

Tests named `*.db.test.js` need a migrated, seeded PostgreSQL and are skipped without one. They delete their own test rows (the invoice tests build and drop their own copy, since history tables are append-only), so use a throwaway database, never a shared one:

```bash
docker run -d --name sf-api-test-db -e POSTGRES_USER=sftest -e POSTGRES_PASSWORD=sftest-local-only -e POSTGRES_DB=sftest -p 55432:5432 postgres:16-alpine
cd database && DATABASE_URL=postgres://sftest:sftest-local-only@localhost:55432/sftest node src/migrate.js && DATABASE_URL=postgres://sftest:sftest-local-only@localhost:55432/sftest node src/seed.js
cd ../api && TEST_DATABASE_URL=postgres://sftest:sftest-local-only@localhost:55432/sftest npm test
```

## Adding routes

Protected routes are registered through `mount` in `createApp`; every route on that router already has a verified `req.user`:

```js
const app = createApp({
  config, db,
  mount(router, { db }) {
    router.get('/invoices', requireRole('supplier', 'buyer'), listInvoices(db));
  },
});
```

Rules for every route are in [backend-design.md §1](../docs/backend-design.md#five-rules-every-endpoint-follows): identity from the token, money only from `rules-engine/`, state changes only through `transition()`, external calls never assume success, and money-moving requests are idempotent.
