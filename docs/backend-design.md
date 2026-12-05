# Backend design and build workflow

> **Status: proposal for the team leader's approval.** Built on the approved docs in `main`: [roles-and-auth.md](roles-and-auth.md), [financing-design.md](financing-design.md), [api-contract.md](api-contract.md), [flows.md](flows.md) and [sequence-diagrams.md](sequence-diagrams.md). Where this file and those disagree, those win until this one is approved.
>
> It covers how the backend is structured, every API the screens need (from the app code on `frontend` and Kondwani's [UI mockup](https://github.com/5054/Smart-factor/blob/frontend-ui-mockup/docs/ui-mockup.html), on the `frontend-ui-mockup` branch), the background jobs, and the order to build it in.

## 1. What runs where

| Service | Folder (on `backend`) | Port | Owner | Status |
| --- | --- | --- | --- | --- |
| **Backend API**: auth routes + app routes, one Node.js process | `api/` | 4000 | Auth: Ephraim · Module 2 routes: Kelvin · Module 3: Ephraim · Module 4: Kondwani | To build |
| **PostgreSQL** | `database/` (migrations, seeds, Docker Compose) | 5432 | Ephraim (#8) | Started: auth tables in #13 |
| **Rules engine**: all money and state rules | `rules-engine/` | (library) | Ephraim | `money.js` exists |
| **Buyer verification**: Module 2 domain logic | `buyer-verification/` | (library) | Kelvin | Built on Kelvin's held branches (64 tests); not yet pushed |
| **Mock ZRA VSDC** | `mock-services/vsdc/` | 4001 | Kelvin | Built (+ taxpayer lookup by George) |
| **Mock lender** | `mock-services/lender/` | 4002 | Ephraim | To build |
| **Mock Zamtel Money** | `mock-services/zamtel/` | 4003 | Ephraim | To build |

Auth and app routes live in **one process** with two route groups (`/auth/*` and the rest). The sequence diagrams draw "Auth API" and "Backend API" separately; that's a logical split, not two deployments. One process means one deploy, one token check and no service-to-service auth for the demo.

**Libraries (keep it small):** Express, `pg`, `jsonwebtoken`, `bcrypt`, `zod` (request validation), `nodemailer` (email codes). Tests use Node's built-in `node:test`, like the existing packages. Node 20+, ES modules. Local PostgreSQL 16 runs from `database/docker-compose.yml` (Ephraim, #13).

### Layers inside `api/`

```
api/src/
  app.js                 Express app: middleware + routes, no listen()
  server.js              listen() only
  config.js              reads .env (never committed; .env.example lists the names)
  middleware/            request-id, auth (JWT), requireRole, validate (zod), error handler
  routes/                one file per area: auth, invoices, financing, wallets, vat, admin-zamtel, admin-zra, flags, audit, notifications, callbacks
  services/              the use cases: verifyInvoice, recordBuyerDecision, quoteFinancing, settleCollection, ...
  repositories/          SQL only, one per table group; the only code that talks to PostgreSQL
  clients/               HTTP clients for vsdc, lender, zamtel (timeouts, SIMULATED flag)
  jobs/                  scheduled jobs (section 5)
  lib/                   db transaction helper, audit writer, state-transition helper
```

A request goes **route → validate → service → repositories / clients → response**. Routes never contain business rules, and services never write SQL directly.

### Five rules every endpoint follows

1. **Identity comes from the token, never the body.** `user_id`, `business_id`, `role` and the buyer's TPIN are read from the session token. The app's current `decidedBy` and `buyerTpin` parameters are ignored server-side.
2. **Money comes only from `rules-engine/`.** Amounts are integer ngwee inside, decimal strings (`"116000.00"`) at the API edge. No route or service does arithmetic on money.
3. **State changes go through one helper.** `transition(entity, from, to, actor, reason)` checks the allowed transitions (financing-design §5), then writes the new state, a `status_transitions` row and an `audit_events` row **in one database transaction**, with the entity row locked (`SELECT … FOR UPDATE`) so two requests can't race.
4. **External calls never assume success.** Calls to the VSDC, lender and Zamtel mocks have a timeout (5 s). On a timeout or 5xx the state becomes `pending` or `failed`, never success. Mock responses are marked `"simulated": true` in our responses so the app shows the SIMULATED badge.
5. **Money-moving requests are idempotent.** `POST /financing`, `POST /vat/payments`, `POST /invoices/{mark_id}/payment` and the Zamtel callback need an `Idempotency-Key` header (or the provider reference). A repeat returns the first result and moves nothing.

## 2. API conventions

| | |
| --- | --- |
| Base URL | `/api/v1` |
| Auth | `Authorization: Bearer <access token>`: JWT, 15 minutes, claims `sub` (user), `bid` (business), `role`. Refresh token: 7 days, stored hashed in `sessions` |
| Roles | `supplier`, `buyer`, `zamtel_admin`, `zra_admin`. Every route declares the roles allowed; anything else gets `403 FORBIDDEN` |
| Data scope | Suppliers see their own business's rows; buyers see invoices where their TPIN is the buyer; admins see all (read), and write only what section 3 lists |
| Amounts and dates | Decimal strings with 2 places; ISO 8601 dates and UTC timestamps (as in the contract) |
| Errors | The contract format `{ "error": { "code", "message" } }` with a matching HTTP status. Codes in section 2.1 |
| Lists | `?limit=` (default 20, max 100) and `?cursor=`; response `{ "items": [...], "next_cursor": null }` |
| Simulation | Any response with data from a mock carries `"simulated": true` |
| Request ID | Every response has `X-Request-Id`; it's also stored in audit events and logs |

### 2.1 Error codes

| HTTP | Codes |
| --- | --- |
| 400 | `VALIDATION_FAILED`, `INVALID_DECISION`, `REASON_REQUIRED`, `INVALID_DUE_DATE` |
| 401 | `UNAUTHENTICATED`, `CODE_INVALID`, `CODE_EXPIRED`, `PIN_INVALID` |
| 403 | `FORBIDDEN`, `NOT_INVOICE_BUYER`, `ACCOUNT_SUSPENDED`, `ACCOUNT_LOCKED` |
| 404 | `NOT_FOUND`, `INVOICE_NOT_FOUND`, `TAXPAYER_NOT_FOUND` |
| 409 | `DUPLICATE_MARK_ID`, `ALREADY_COMMITTED`, `ALREADY_FINANCED`, `DECISION_NOT_ALLOWED`, `INVALID_TRANSITION`, `IDEMPOTENCY_CONFLICT` |
| 422 | `SIGNATURE_INVALID`, `MISMATCH`, `NOT_ELIGIBLE` (with `reasons`), `TERM_TOO_LONG`, `SUPPLIER_NOT_COMPLIANT`, `INSUFFICIENT_VAT_BALANCE` |
| 429 | `TOO_MANY_ATTEMPTS` |
| 503 | `VSDC_UNAVAILABLE`, `LENDER_UNAVAILABLE`, `ZAMTEL_UNAVAILABLE`: retryable, nothing was saved as success |

## 3. API catalogue, by screen

**Owner** is who builds the route. Screens are from the app on `frontend` and the UI mockup.

### 3.1 Sign-up and login (all roles) · Auth · Ephraim

| Method and path | Screen | Request → response |
| --- | --- | --- |
| `POST /auth/email-code` | Sign-up: email | `{ email }` → `202 { expires_in: 600 }` |
| `POST /auth/verify-email` | Sign-up: email code | `{ email, code }` → `{ signup_token }` (30 min, used by the next steps) |
| `POST /auth/phone-code` | Sign-up: phone | `{ phone }` + signup token → `202 { simulated: true }` (Africa's Talking sandbox) |
| `POST /auth/verify-phone` | Sign-up: phone code | `{ phone, code }` → `200`. *Not in the sequence diagram yet; the phone code has to be checked somewhere* |
| `POST /auth/business` | Sign-up: TPIN | `{ tpin }` → `{ tpin, name, compliant, simulated: true }` via `GET /vsdc/taxpayers/{tpin}` |
| `POST /auth/business/confirm` | "Is this you?" → Yes | `{ tpin }` → `200` |
| `POST /auth/pin` | Sign-up: choose PIN | `{ pin }` → `201 { access_token, refresh_token, user }`; business `verified` or `pending_review` |
| `POST /auth/login` | Login | `{ identifier (phone or email), pin }` → `{ access_token, refresh_token, user }`; `401 PIN_INVALID`, `403 ACCOUNT_LOCKED` after 5 tries |
| `POST /auth/refresh` · `POST /auth/logout` | (background) | Rotate or revoke the refresh token |
| `GET /me` | Every home screen | `{ user, business: { name, tpin, tpin_status, compliance_status }, role }` |

### 3.2 Supplier · mobile

| Method and path | Screen | Request → response | Owner |
| --- | --- | --- | --- |
| `GET /supplier/dashboard` | Dashboard | `{ operating_balance, vat_balance, invoices: { verified, awaiting_buyer, financed, overdue }, next_payment: { mark_id, amount, due_date } }` | Ephraim |
| `POST /invoices` | Add an invoice | `{ mark_id, buyer_tpin, gross_amount }` → `201` invoice (amounts from VSDC) · `409 DUPLICATE_MARK_ID` · `404 INVOICE_NOT_FOUND` · `422 SIGNATURE_INVALID` · `422 MISMATCH` (with the fields that differ) · `503 VSDC_UNAVAILABLE` (nothing stored) | **Kelvin** |
| `GET /invoices` | Dashboard list, invoice list | `?status=` → own invoices, newest first | **Kelvin** |
| `GET /invoices/{mark_id}` | Invoice detail and status timeline | Invoice + `buyer_decision` + `commitment` + `financing` summary + `timeline` (from `status_transitions`) | **Kelvin** |
| `POST /financing/quote` | Request financing: offer | `{ mark_id }` → `{ advance, interest, vat_set_aside, operating, repayment, due_date, term_days, terms_note: "Funded by a licensed financing partner" }` or `422 NOT_ELIGIBLE { reasons: [...] }` | Ephraim |
| `POST /financing` | Offer: Accept | `{ mark_id, accept: true, consent: true, payout_wallet? }` + `Idempotency-Key` → `201 { financing_id, state: "pending_lender_decision" }` | Ephraim |
| `GET /financing` · `GET /financing/{id}` | "Get paid" tracking (steps 5–8) | State, quote, ledger lines, settlement legs, reconciliation result. The lender is never named | Ephraim |
| `GET /wallets` | Wallets | `{ operating: { balance, transactions }, vat: { balance, transactions, restricted: true } }` | Ephraim |
| `PUT /wallets/payout` | Change payout wallet | `{ wallet_number, otp }` → `200`; a change close to settlement puts a **hold** on payouts (FR-I-008) | Ephraim |
| `POST /vat/payments` | VAT wallet: Pay VAT | `{ amount }` + `Idempotency-Key` → `202 { status: "pending", simulated: true }` · `422 INSUFFICIENT_VAT_BALANCE` | Ephraim |
| `GET /insights` | Business health | Indicators labelled `"estimate": true` | Kondwani |

### 3.3 Buyer · mobile

These match the app's `BuyerService` methods on `frontend` (`invoicesFor`, `confirmDelivery`, `commitToPay`, `dispute`, `askQuestion`) and the held `buyer-verification` logic.

| Method and path | Screen / app method | Request → response | Owner |
| --- | --- | --- | --- |
| `GET /invoices` | Buyer home · `invoicesFor` | Invoices where the caller's TPIN is the buyer, newest first, with `decision` and `commitment` | **Kelvin** |
| `GET /invoices/{mark_id}` | Invoice review | Full invoice from the VSDC record + supplier name + current decision | **Kelvin** |
| `POST /invoices/{mark_id}/decision` | `confirmDelivery`, `dispute`, `askQuestion` | `{ decision: "confirmed" \| "disputed" \| "clarification_requested", reason? }` → updated invoice · `403 NOT_INVOICE_BUYER` · `409 DECISION_NOT_ALLOWED` · `400 REASON_REQUIRED` | **Kelvin** |
| `POST /invoices/{mark_id}/commitment` | `commitToPay` | `{ due_date }` → updated invoice (`commitment: "committed"`) · `409 ALREADY_COMMITTED` · `422 NOT_CONFIRMED` · `400 INVALID_DUE_DATE` | **Kelvin** |
| `GET /buyer/payments-due` | Payments-due calendar | Committed invoices with amount and due date | **Kelvin** |
| `POST /invoices/{mark_id}/payment` | Pay on the due date | `{ payer_wallet }` + `Idempotency-Key` → `202 { status: "pending", simulated: true }` via `POST /zamtel/collections` | Ephraim |

The sequence diagram sends confirm and commit in one call. They're **two calls** here because the app and the held domain logic treat them as two steps (confirm delivery, then commit with a due date). The decision is recorded with the user and time from the token.

### 3.4 Zamtel-Admin · web dashboard

| Method and path | Screen | Request → response | Owner |
| --- | --- | --- | --- |
| `GET /admin/zamtel/dashboard` | Payments dashboard | Advances outstanding, interest due, escrow balance, recent financings, and an "act on these" list (failed legs, holds, overdue, referred) | Ephraim (data) · Kondwani (screen) |
| `GET /admin/lending-queue` | Lending queue | `?state=` → requests with invoice, buyer commitment, terms and the **lender's** decision. **Read-only**: the lender decides, not the admin (TD-04) | Ephraim |
| `GET /admin/escrow/collections` · `GET /admin/settlements/{id}` | Escrow and settlement | Collections, legs, reconciliation checks | Ephraim |
| `POST /admin/settlement-legs/{id}/retry` | Escrow: failed leg | `202`; reuses the leg's idempotency key | Ephraim |
| `POST /admin/payout-holds/{wallet_id}/release` | Act on: held payout | `{ reason }` → `200`; only after the supplier passed step-up | Ephraim |
| `GET /admin/users` · `POST /admin/users` · `PATCH /admin/users/{id}` | Accounts | Create buyer accounts; `{ status: "suspended" \| "active", reason }` (the `user_status` values in #13; FR-A-007's "deactivate" would need a third value) | Ephraim |
| `GET /flags?assigned_role=zamtel_admin` | Act on these | Payment-related flags | Kondwani |

### 3.5 ZRA-Admin · web dashboard

| Method and path | Screen | Request → response | Owner |
| --- | --- | --- | --- |
| `GET /admin/zra/businesses` | TPINs and compliance | `?tpin_status=pending_review` → businesses with their VSDC compliance result | **Kelvin** (VSDC-backed) |
| `PATCH /admin/zra/businesses/{id}` | TPIN review | `{ tpin_status?, compliance_status?, reason }` → `200`; non-compliant suppliers can't request financing | **Kelvin** |
| `GET /oversight/vat` | VAT oversight | Per supplier: VAT allocated, VAT paid, late | Ephraim (data) · Kondwani (screen) |
| `GET /oversight` | Overview | Totals and flags raised | Kondwani |
| `GET /flags` · `GET /flags/{id}` · `POST /flags/{id}/outcome` | Credit-note review | `{ outcome, notes }` → `200` | Kondwani |
| `GET /audit` · `GET /audit/verify` | Audit log | `?mark_id=` → events; verify → `{ valid: true, checked: n }` or the first broken link | Kondwani |

### 3.6 Shared

| Method and path | Purpose | Owner |
| --- | --- | --- |
| `GET /notifications` · `POST /notifications/{id}/read` | In-app notifications ("Kafue Demo Supplies submitted invoice …") | Kondwani |
| `POST /assistant/ask` | Virtual Assistant: reads only the caller's data; never approves, pays or decides tax | Kondwani |
| `POST /callbacks/zamtel` | Zamtel events (`collection.received`, `payout.completed`, `payout.failed`), signed with a shared secret header; idempotent on `provider_ref` | Ephraim |
| `GET /health` | Liveness, plus whether each mock answers | Kelvin (skeleton) |

## 4. Module 2 logic in detail (Kelvin)

The held `buyer-verification/` package already holds the rules. The API wraps it and swaps its in-memory store for PostgreSQL.

**`POST /invoices` (verifyInvoice):**

1. Validate the body: Mark ID format, 10-digit TPIN, amount as a decimal string.
2. Duplicate check against `invoices.mark_id` (unique) → `409 DUPLICATE_MARK_ID`.
3. `vsdcClient.getInvoice(mark_id)` with a 5 s timeout:
   - 404 → store `verification_failed` (`INVOICE_NOT_FOUND`).
   - 422 → store `verification_failed` (`SIGNATURE_INVALID`).
   - timeout or 5xx → `503 VSDC_UNAVAILABLE`, store nothing.
4. The caller's business TPIN must equal the record's `supplier_tpin`, otherwise `403`.
5. Mismatch check: buyer TPIN and gross amount against the record → `verification_failed` (`MISMATCH`) with the differing fields.
6. In one transaction: insert the invoice **from the VSDC record**, `submitted → verified`, a `status_transitions` row, an `invoice_verified` audit event and a notification to the buyer.

**`POST /invoices/{mark_id}/decision` and `/commitment` (recordBuyerDecision):**

1. The caller's business TPIN must equal `invoices.buyer_tpin` → else `403 NOT_INVOICE_BUYER` (FR-B-003).
2. The transitions from `buyer-decisions.js`: `pending → confirmed | disputed | clarification_requested`, `clarification_requested → confirmed | disputed`, and commitment `none → committed` only after `confirmed`.
3. In one transaction:
   - upsert `buyer_commitments` (decision, reason, `decided_by` and `decided_at` from the token);
   - move the invoice `verified → buyer_confirmed` on commit, or `verified → disputed` on dispute;
   - write the audit event (`buyer_confirmed`, `buyer_disputed`);
   - notify the supplier.

**Eligibility hook for Ephraim:** `buyer-verification` exports `canFinance(mark_id)`: verified, confirmed and committed. Ephraim's quote calls it, so Module 3 never re-implements Module 2 rules.

## 5. Background jobs

Run in-process with a simple scheduler (`setInterval`, or `node-cron` if needed). Each job is idempotent and safe to run twice.

| Job | When | What it does | Owner |
| --- | --- | --- | --- |
| Lender follow-up | Every 5 min | Polls `GET /lender/advances/{id}` for `referred`. Requests stuck in `pending_lender_decision` for over 10 min become `failed` | Ephraim |
| Payout retry | Every 5 min | Retries `failed` legs (max 5 attempts, same idempotency key), then flags the Zamtel-Admin | Ephraim |
| Overdue check | Daily 06:00 | `awaiting_buyer_payment` past its due date → `overdue`, notifications, flag | Ephraim |
| Credit-note check | Daily 06:30 | `GET /vsdc/invoices/{mark_id}/credit-notes` for financed invoices → `on_hold` + flag for the ZRA-Admin | Kelvin (VSDC) + Kondwani (flag) |
| VAT reminder | The 15th | Reminds suppliers with a VAT wallet balance before the 18th | Ephraim |
| Audit chain check | Daily | Runs `/audit/verify`; flags a break | Kondwani |

## 6. Build workflow

### 6.1 The loop for every task

```bash
git fetch origin
git checkout -b backend-<task> origin/backend
# 1. write the tests first, from the tables in this file
# 2. implement until they pass
npm test                      # in the package you changed
(cd database && npm run db:up)  # local PostgreSQL, when the task needs it
git merge origin/backend      # stay current
git push -u origin backend-<task>
gh pr create --base backend   # George reviews; Rhoda tests; the branch is deleted after merging
```

A task is **done** when:
- its tests pass, including the failure cases;
- the error codes match section 2.1;
- every state change writes an audit event;
- no amounts are calculated outside `rules-engine/`;
- mock data is marked `simulated`;
- `.env.example` lists any new setting.

### 6.2 Order

Each phase can start once the one before it has merged into `backend`. **Bold** tasks are Kelvin's (Module 2 and the shared skeleton).

> Task branches use a **hyphen**: `backend-<task>`, `frontend-<task>`. Git can't create `backend/<task>` while a `backend` branch exists (#14).

| Phase | Task branch | What | Owner | Done when |
| --- | --- | --- | --- | --- |
| **0. Agree** | `docs/backend-design` | This file approved by George | Kelvin → George | Merged into `main` |
| **1. Foundation** | `backend-database` (#13) | `database/`: Docker Compose, migration runner, auth tables + seed (admins, the VSDC TPINs); then the financing-design §4 tables | Ephraim (#8) | `npm run db:up && npm run migrate && npm run seed` works on a clean database |
| | **`backend-api-skeleton`** | **`api/` folder: config, request-id, error handler, JWT check, `requireRole`, zod validation, db pool + transaction helper, `transition()` helper, `GET /health`** | **Kelvin** (agree on #8 first) | A test token for each role gets `200` on a role-guarded test route and `403` on the others |
| | `backend-auth` | Section 3.1 routes, codes, PIN hashing, lockout, sessions | Ephraim | Sign-up and login flow tests pass, including expiry and lockout |
| | `backend-audit-log` | `audit.write()` (hash chain) + `GET /audit/verify` | Kondwani | A tampered row makes verify fail |
| **2. Module 2** | **`backend-buyer-verification`** | **Rebase the held `invoice-checks` and `buyer-decisions` branches onto `backend`, as the `buyer-verification/` package** (needs George's go-ahead; they're on hold) | **Kelvin** | The 64 package tests pass on `backend` |
| | **`backend-invoices-api`** | **`POST /invoices`, `GET /invoices`, `GET /invoices/{mark_id}` with the PostgreSQL store** | **Kelvin** | API tests cover all VSDC test Mark IDs (000123 to 000129, 999999), mismatch, duplicate and VSDC down |
| | **`backend-buyer-api`** | **Decision, commitment, `GET /buyer/payments-due`, `canFinance()`** | **Kelvin** | Tests: wrong buyer `403`, dispute blocks financing, commit only after confirm |
| | **`backend-zra-admin-api`** | **`GET`/`PATCH /admin/zra/businesses`** | **Kelvin** | A non-compliant supplier gets `422 SUPPLIER_NOT_COMPLIANT` from the quote |
| **3. Money** | `backend-rules-engine` | `quoteAdvance`, `settle`, `reconcile` + the 18 tests in financing-design §7 | Ephraim | All 18 pass |
| | `backend-mock-lender` · `backend-mock-zamtel` | Mocks from financing-design §6 | Ephraim | Mock tests incl. `X-Mock-Scenario` |
| | `backend-financing-api` | Quote, financing, wallets, VAT payments, buyer payment, callbacks | Ephraim | The worked example runs end to end; a repeated callback pays nothing twice |
| **4. Admin and oversight** | `backend-admin-api` · `backend-flags-oversight` | Sections 3.4 and 3.5 (except Kelvin's ZRA routes) | Ephraim · Kondwani | Each dashboard route returns the mockup's numbers for the seed data |
| **5. Jobs and hardening** | `backend-jobs` | Section 5 jobs | Ephraim · Kelvin (credit-note job) | Each job is safe to run twice |
| | `backend-e2e` | The whole demo story against the shared fixture `rules-engine/fixtures/worked-example.json` (named in flows.md; Ephraim creates it with the rules engine) | Rhoda + owners | Sign-up to settled, plus the two showcase side flows (credit note after financing, double financing blocked) |
| **6. Connect the app** | `frontend-<screen>-api` | Swap each `Mock…Service` for an HTTP one (`USE_MOCK_AUTH=false`, `API_BASE_URL`) | Screen owners | Each screen works against the real backend |

### 6.3 What Kelvin can start today

1. Ask George for the go-ahead on the two held branches, now that the design is merged.
2. Agree on #8 with Ephraim that you build `backend-api-skeleton`, so you don't both write it (done: told him on #8).
3. Start the skeleton. It needs nothing from the database to begin: a test role token and an in-memory route are enough to prove the guards.

## 7. Gaps found while writing this (need the owners' decision)

| # | Gap | Proposed fix | Who decides |
| --- | --- | --- | --- |
| G1 | The app's `roles.dart` has `supplier`, `buyer`, `zraOfficer`, `admin`, and lets one user hold several roles. TD-01 has four roles: `zamtel_admin` and `zra_admin`, one per user | Change `roles.dart` to the four roles; one role per user | George |
| G2 | The app's `AuthService` is phone OTP only and still mentions Supabase. TD-02 and the sign-up flow use an email code + a phone code + PIN | Update `AuthService` to the section 3.1 calls | George |
| G3 | The UI mockup shows the Zamtel-Admin approving or rejecting loans. The confirmed TD-04 says the lender decides | Make the lending queue read-only, showing the lender's decision | Kondwani |
| G4 | The sign-up diagram sends a phone code but never checks it | Add `POST /auth/verify-phone` | Ephraim |
| G5 | The buyer diagram sends confirm and commit in one call; the app and the domain logic use two | Two calls, as in section 3.3 | Kelvin (Module 2) |
| G6 | The app's `BuyerService` passes `buyerTpin` and `decidedBy` from the client | The server takes both from the token and ignores the client values | Kelvin |
| G7 | The admin dashboards are "web" in the mockup; nobody owns where they're built | Flutter web from the same `mobile/` app, so the screens share models | George |
| G8 | `backend` doesn't have the approved docs (roles-and-auth, financing-design, flows) that are now in `main` | Merge `main` into `backend` before phase 1 | George |
