# Roles and authentication

> **Status: team decision (2026-12-04).** This file replaces the seven stakeholder roles in the Requirements Specification (ST-01 to ST-07) and the Supabase baseline (TECH-02). Where another document disagrees on roles or on the database/login stack, this file wins.

## Decisions

| ID | Decision |
| --- | --- |
| TD-01 | The system has **four user roles**: Supplier, Buyer, Zamtel-Admin and ZRA-Admin. The separate platform administrator, risk/compliance officer and lender users are dropped; their tasks move to the two admin roles below. |
| TD-02 | **Supabase is removed.** The database is **PostgreSQL**, and authentication is our own **Node.js auth API** on top of it. |
| TD-03 | **Ephraim** builds the database and authentication, in addition to Module 3. George keeps the sign-up and login *screens* in the app (Module 1). |
| TD-04 | **A licensed lender funds the advance, behind the scenes.** A BoZ-licensed lender (a mock service in the prototype) funds the advance from its own money, makes the credit decision (`approved`, `declined`, `referred`) and is repaid with **2% interest**: a flat charge on the advance for a term of **at most 90 days**. Users never see the lender; they deal only with Smart-Factor and Zamtel, and no screen calls Smart-Factor or Zamtel the lender. The Zamtel-Admin runs the lending queue. See [financing-design.md](financing-design.md). |
| TD-05 | **Zamtel is the escrow between the buyer and the supplier.** On the due date the buyer pays into a Zamtel escrow account, and the rules engine releases the split from it: the licensed lender's repayment first (principal + interest), then the supplier's balance. Zamtel holds and moves the money but is never repaid as a lender (TD-04). The Zamtel-Admin manages the escrow. |
| TD-06 | **The ZRA-Admin manages VAT, TPINs and supplier compliance.** A supplier the ZRA-Admin marks non-compliant can't request new financing. |

## The four roles

| Role | Database value | Who | How the account is created |
| --- | --- | --- | --- |
| Supplier | `supplier` | VAT-registered SME | Self sign-up in the app |
| Buyer | `buyer` | Corporate buyer user | Self sign-up, or created by a Zamtel-Admin |
| Zamtel-Admin | `zamtel_admin` | Zamtel Money operations staff | Seeded in the database; never self sign-up |
| ZRA-Admin | `zra_admin` | ZRA oversight officer | Seeded in the database; never self sign-up |

The ZRA VSDC, the licensed lender and Zamtel Money's escrow and payment systems are simulated **services** the backend calls. They are not users and have no login.

### What each role does

**Supplier**
- Signs up (email code, phone code, TPIN check, PIN) and logs in.
- Adds invoices by Mark ID or QR code and sees the verification result.
- Requests financing, accepts or declines the offer, and gives consent the first time.
- Sees its operating wallet, VAT wallet, settlements and business health dashboard.

**Buyer**
- Sees only invoices where its business is the buyer.
- Confirms delivery and commits to pay, disputes with a reason, or asks the supplier a question.
- Pays on the due date into the Zamtel escrow account (simulated).

**Zamtel-Admin**: lending, escrow and payments
- **Lending queue:** follows every financing request from submission to the lender's decision (`approved`, `declined`, `referred`) and disbursement. The lender, unseen by users, advances 80% of the net amount at 2% interest, for a term of at most 90 days (simulated).
- **Escrow:** manages the Zamtel escrow account between buyer and supplier. Sees each buyer payment arrive and the split released: the lender's repayment (advance + 2%) first, then the supplier's balance. Acts on failed legs and part payments.
- Manages accounts: creates buyer accounts, and suspends, reactivates or deactivates accounts with a recorded reason (FR-A-007).
- Monitors wallets, collections, payouts and split settlement.
- Reviews **held payouts** after a wallet change and releases them once the supplier re-verifies (FR-I-008).
- Handles reconciliation mismatches, overdue payments and service outages (pending or failed payments).

**ZRA-Admin**: VAT, TPINs and supplier compliance
- **VAT:** tracks VAT allocated in each supplier's VAT wallet and VAT paid, and follows up suppliers whose VAT payment is late.
- **TPINs:** reviews suppliers whose TPIN check came back **Pending review**, and confirms or rejects the TPIN.
- **Supplier compliance:** sets each supplier's compliance status. A non-compliant supplier can't request new financing.
- Views invoice verification results.
- Reviews **failed business verification** (FR-B-005), **credit notes after financing** (frozen invoices) and **unusually large invoices** flagged by the fraud rules, and records the outcome.
- Reads the oversight dashboard and the full audit log, including the hash-chain check.

Both admin roles can read the audit log. Neither can edit invoices or type in amounts: money moves only through the rules engine. The Zamtel-Admin's escrow actions trigger the rules engine; credit decisions come from the lender.

### Who sees what

| Data | Supplier | Buyer | Zamtel-Admin | ZRA-Admin |
| --- | --- | --- | --- | --- |
| Own business profile | Read/edit | Read/edit | Read all | Read all, set TPIN and compliance status |
| Invoices | Own | Where it is the buyer | Read all | Read all |
| Buyer decisions and commitments | Own invoices | Own | Read all | Read all |
| Financing offers and advances | Own | No | Lending queue: track, follow up referred | Read all |
| Escrow account | No | Own payments | Manage | Read |
| Wallets and payouts | Own | Own payments | Read all, release holds | VAT wallets and VAT paid |
| Fraud/risk flags | No | No | Payment flags | All flags |
| Audit log | No | No | Read | Read |
| User accounts | Own | Own | Create buyers, suspend, reactivate | Read |

## Database and authentication (PostgreSQL)

**Owner: Ephraim.** Lives in the `backend` branch.

### Parts

| Part | What it does |
| --- | --- |
| PostgreSQL | All app data: users, businesses, invoices, buyer decisions, financing, wallets, settlements, flags, audit log |
| Migrations and seed data | Schema in version control; seed the two admin accounts and the sample businesses that match the mock VSDC TPINs |
| Auth API (Node.js) | Sign-up, login, codes, PINs, sessions and role checks. The app talks only to this API, never to the database directly |

### How login works

1. **Email code:** the auth API generates a 6-digit code, stores only its hash with an expiry time, and emails it over SMTP. Real and free.
2. **Phone code:** the auth API sends the code through the **Africa's Talking sandbox** (simulated; it appears in the sandbox simulator, not on the phone).
3. **PIN:** chosen by the user, stored only as a salted hash (bcrypt or argon2). Never stored or logged in plain text.
4. **Session:** after a correct PIN the API issues a short-lived signed token (JWT) carrying the user ID, business ID and **role**. The app sends it with every request.
5. **Role check:** every API endpoint checks the role and business in the token before reading or writing. Data isolation is backed by PostgreSQL row-level security policies, so one business can never read another's rows even if an endpoint has a bug.

Codes expire after a few minutes and lock after repeated wrong attempts. Admin accounts log in with email and PIN; they cannot sign up in the app.

### Tables to start with (proposed; Ephraim confirms)

`users` (id, email, phone, role, pin_hash, status) · `businesses` (id, tpin, name, verification_status) · `otp_codes` (user, channel, code_hash, expires_at, attempts) · `sessions` (refresh tokens) · then the module tables: `invoices`, `buyer_decisions`, `financing_requests`, `wallets`, `wallet_transactions`, `settlements`, `flags`, `audit_events`.

### Secrets

The database URL, the JWT signing key, the SMTP password and the Africa's Talking key live in `.env` files only and are never committed. See [SECURITY.md](../SECURITY.md).
