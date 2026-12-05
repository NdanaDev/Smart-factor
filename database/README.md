# Database (PostgreSQL)

**Owner: Ephraim** (TD-03). Schema, migrations and demo seed data for Smart-Factor. The app never talks to the database directly: only the auth API and the backend services do.

Design: [roles-and-auth.md](../docs/roles-and-auth.md) (accounts and sign-in) and [financing-design.md](../docs/financing-design.md#4-database-tables-postgresql) (invoices, financing, wallets, settlement).

## Run it locally

Needs Docker Desktop (running) and Node 20.6+.

```bash
cd database
cp .env.example .env      # then change the password; .env is never committed
npm install
npm run db:up             # PostgreSQL 16 in Docker
npm run migrate           # applies new files in migrations/
npm run seed              # demo businesses and admin accounts
```

`npm run db:reset` wipes the local database and rebuilds it from scratch.

```bash
npm test                  # builds a throwaway database from the migrations, tests every rule, drops it
```

The tests need the Docker database running; they never touch your development data.

## Rules

- **Never edit a migration that has been merged.** The runner stores each file's checksum and stops if an applied file changes. Add a new numbered file instead (`002_...sql`).
- Each migration runs in one transaction: all of it applies or none of it.
- Money is **integer ngwee** (`bigint`). Decimal strings (`"116000.00"`) exist only at the API edge, converted with `rules-engine/src/money.js`.
- Codes, PINs and refresh tokens are stored as **hashes only**.
- Seed data is **synthetic**. Businesses match the mock VSDC taxpayers (`mock-services/vsdc/src/data/taxpayers.json`).

## Migrations

| File | Adds |
| --- | --- |
| `001_auth.sql` | `businesses`, `users` (four roles), `otp_codes`, `sessions` |
| `002_invoices.sql` | `invoices`, `invoice_verifications`, `buyer_decisions`, `buyer_commitments` |
| `003_financing.sql` | `consents`, `financing_requests`, `wallets`, `wallet_transactions` (+ `wallet_balances` view), `collections`, `settlement_legs` |
| `004_audit.sql` | `status_transitions`, `audit_events` (hash-chained) + `audit_first_break()` |
| `006_flags.sql` | `flags`: review flags for the two admin roles |
| `007_vat_payments.sql` | `vat_payments`: VAT paid from the supplier's VAT wallet |
| `008_notifications.sql` | `notifications` (to a business or an admin role), `notification_reads` (per user) |

| `009_credit_note_adjustments.sql` | `credit_note_adjustments`: the ZRA-Admin's agreed reduced amount after a credit note |

**002** follows `financing-design.md` section 4, split to match Kelvin's records in `buyer-verification/`, so its in-memory store moves to PostgreSQL one-to-one:

- `invoices`: one row per supplier and Mark ID. A Mark ID can be **registered** (verified or later) only once across all suppliers (FR-C-006); failed attempts don't block a retry.
- `invoice_verifications`: every verification attempt with its checks and raw VSDC response. Append-only; one `verified` record per Mark ID.
- `buyer_decisions`: every buyer decision, oldest first. Append-only. Only an active buyer whose business TPIN is the invoice's buyer TPIN can decide (FR-B-003), and not after committing.
- `buyer_commitments`: one per invoice, never changed. Must follow a confirmed latest decision, for exactly the ZRA total, with a due date not in the past.

**003** follows `financing-design.md` sections 1-5 and uses the rules engine's names (states, `lender_repayment` / `supplier_residual`, `<provider_ref>:<leg>` keys). The database refuses:

- figures that don't add up (operating + VAT = advance, advance + interest = repayment), a term over `max_term_days`, or a due date other than the buyer's committed one;
- a request for an invoice that isn't buyer-confirmed and committed, from a non-compliant supplier (TD-06), or without live consent to share it with the lender;
- a second live request for the same invoice (BR-02); a declined or failed one can be retried;
- debiting the VAT wallet for anything but VAT (BR-06), a supplier wallet or the escrow going below zero, paying into a held or closed wallet;
- a payment from anyone but the invoice's buyer, a repeated `provider_ref`, or collecting more than the invoice total (OVERPAYMENT);
- payout legs to the wrong kind of wallet, legs adding up to more than the payment, the lender getting more than the repayment, a wrong idempotency key, completing without Zamtel's reference or into a held wallet, and any leg move other than `pending → completed / failed`, `failed → pending` (one more attempt).

`consents` isn't in the design: it records the supplier's agreement to share the invoice with the lender (FR-E-004).

**004** follows `financing-design.md` section 4 and the audit event in `api-contract.md`:

- `status_transitions`: one row per state change, written by `transition()` in `api/src/lib/transitions.js`. Append-only.
- `audit_events`: append-only. The database computes each `hash` (SHA-256 of the previous hash + the event's canonical JSON) under a lock, so concurrent writers keep one chain and callers can't set it. `audit_first_break()` returns the first broken event, or nothing; Kondwani's `GET /audit/verify` can call it.

**006** follows the `flags` table in `financing-design.md` section 4 (Kondwani):

- One **open** flag per `(rule_code, invoice_id)` (a partial unique index). `api/src/lib/flags.js` raises with `INSERT ... ON CONFLICT (rule_code, invoice_id) WHERE status = 'open' DO UPDATE`, so a second credit note on a flagged invoice updates the open flag. Flags without an invoice never merge.
- `outcome`, `resolved_by` and `resolved_at` are set together, only when `status = 'resolved'`. A resolved flag can't be changed, reopened or deleted (trigger); the next event opens a new flag.
- `005` is `backend-status-transitions` (Ephraim); the runner applies whichever files are missing, so the two can land in either order.

**007** records VAT payments (`POST /vat/payments`) while Zamtel works on them, so the same VAT can't be promised twice, and so VAT oversight can add up what was paid:

- only from the business's own `supplier_vat` wallet; one payment per `(business_id, idempotency_key)`;
- `pending → completed | failed`, `failed → pending` (a retry); a completed payment needs Zamtel's reference and is final; amount, wallet and key never change; never deleted.
- The money is the ledger line: one `wallet_transactions` debit (`vat_payment`) when it completes.

**008** holds in-app notifications (`GET /notifications`). Each goes to exactly one recipient: a business (all its users) or an admin role. Most are made from an audit event in the same transaction and link to it (`event_id`), one per event and recipient. Append-only; read state is per user in `notification_reads`.

**009** records the ZRA-Admin's decision to reduce what the buyer pays after a credit note on a financed invoice (`POST /admin/zra/credit-note-reviews/{mark_id}` with `adjust`). One row per financing, append-only; net + VAT = gross, at least one credit note, and strictly below the invoice total. The API settles against it instead of the invoice total.

Still to come: row-level security.

## Seeded accounts

| Account | Role | Notes |
| --- | --- | --- |
| `zamtel.admin@smart-factor.test` | Zamtel-Admin | `pending` until a PIN is set through an email code |
| `zra.admin@smart-factor.test` | ZRA-Admin | Same |
| TPINs `1000000001`–`1000000004` | Businesses | Verified, compliant |
| TPIN `1000000009` | Business | Non-compliant: can't request financing |
