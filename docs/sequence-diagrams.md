# Sequence diagrams

One diagram per flow in [flows.md](flows.md). GitHub draws them automatically. To edit, change the text and check it in the [Mermaid live editor](https://mermaid.live).

> **Status: proposal**, same as flows.md. Each flow's owner checks their diagram.

## Who's who

| Participant | What it is | Owner |
| --- | --- | --- |
| Supplier app / Buyer app / Admin app | The Flutter app, opened as that role | George (screens), others for their screens |
| Auth API | Sign-up, login, codes, PINs, sessions, role checks (Node.js) | Ephraim |
| Backend API | Invoices, buyer decisions, financing, wallets, settlement (Node.js) | Kelvin, Ephraim, Kondwani |
| Rules engine | Every money amount, eligibility check and state change (`rules-engine/`) | Ephraim |
| Database | PostgreSQL | Ephraim |
| Mock VSDC | **SIMULATION** of ZRA's Smart Invoice system | Kelvin |
| Mock Lender | **SIMULATION** of the licensed lender. Never shown to users | Ephraim |
| Mock Zamtel | **SIMULATION** of Zamtel Money: escrow (collection account), wallets and payouts | Ephraim |
| AT Sandbox | Africa's Talking sandbox: **simulated** SMS | Ephraim |
| SMTP | Email server: **real** email codes | Ephraim |
| Audit log | Hash-chained audit events | Kondwani |

Every request from an app carries the user's session token, and the API checks the role before doing anything. That check is left out of the diagrams to keep them short.

---

## 1. Sign-up (supplier)

```mermaid
sequenceDiagram
    autonumber
    actor S as Supplier
    participant App as Supplier app
    participant Auth as Auth API
    participant DB as Database
    participant Mail as SMTP
    participant AT as AT Sandbox
    participant VSDC as Mock VSDC

    S->>App: Enter email
    App->>Auth: POST /auth/email-code
    Auth->>DB: Store hashed code + expiry
    Auth->>Mail: Send 6-digit code
    Mail-->>S: Email with code (real)
    S->>App: Enter email code
    App->>Auth: POST /auth/verify-email
    Auth->>DB: Check hash, expiry, attempts
    Auth-->>App: Email verified

    S->>App: Enter phone number
    App->>Auth: POST /auth/phone-code
    Auth->>DB: Store hashed code + expiry
    Auth->>AT: Send SMS code
    Note over AT: SIMULATION: shown in the Africa's Talking simulator, not on the phone
    Auth-->>App: Code sent (SIMULATION badge)

    S->>App: Enter TPIN
    App->>Auth: POST /auth/business {tpin}
    Auth->>VSDC: GET /vsdc/taxpayers/{tpin}
    VSDC-->>Auth: Business name + compliant
    Auth-->>App: "Kafue Demo Supplies Ltd, is this you?"
    S->>App: Yes
    App->>Auth: POST /auth/business/confirm

    S->>App: Choose 4-digit PIN
    App->>Auth: POST /auth/pin
    Auth->>DB: Save user, business, PIN hash
    alt TPIN compliant
        Auth->>DB: business = verified
    else not compliant or not found
        Auth->>DB: business = pending_review
    end
    Auth-->>App: Session token (role = supplier)
    App-->>S: Supplier home
```

## 2. Login (returning user)

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant App as App
    participant Auth as Auth API
    participant DB as Database

    U->>App: Phone or email + PIN
    App->>Auth: POST /auth/login
    Auth->>DB: Find user, check status and attempts
    alt PIN correct and account active
        Auth->>DB: Reset failed attempts, save session
        Auth-->>App: Session token (user, business, role)
        App-->>U: Home screen for that role
    else wrong PIN
        Auth->>DB: Count failed attempt (lock after limit)
        Auth-->>App: "Phone or PIN is wrong"
    else suspended or locked
        Auth-->>App: "Account locked, contact support"
    end
```

Zamtel-Admin and ZRA-Admin accounts are seeded in the database and log in with email + PIN. They never sign up in the app.

## 3. Add an invoice

```mermaid
sequenceDiagram
    autonumber
    actor S as Supplier
    participant App as Supplier app
    participant API as Backend API
    participant VSDC as Mock VSDC
    participant DB as Database
    participant Audit as Audit log

    S->>App: Scan QR or type Mark ID, buyer TPIN, total
    App->>API: POST /invoices
    API->>DB: Mark ID already registered?
    alt already registered
        API-->>App: Rejected: duplicate invoice
    else new
        API->>VSDC: GET /vsdc/invoices/{mark_id}
        alt unknown Mark ID or bad signature
            VSDC-->>API: 404 or 422
            API->>DB: status = verification_failed
            API-->>App: Rejected with reason
        else found
            VSDC-->>API: Invoice record (SIMULATION)
            API->>API: Compare buyer TPIN and total with the record
            alt mismatch
                API->>DB: status = verification_failed
                API-->>App: Rejected: details don't match ZRA
            else match
                API->>DB: Save invoice from the ZRA record, status = verified
                API->>Audit: invoice_verified
                API-->>App: Verified invoice details
                API-)DB: Notify buyer
            end
        end
    end
```

Amounts always come from the ZRA record, never from what the supplier typed.

## 4. Buyer confirms

```mermaid
sequenceDiagram
    autonumber
    actor B as Buyer
    participant App as Buyer app
    participant API as Backend API
    participant DB as Database
    participant Audit as Audit log

    App->>API: GET /invoices (where I am the buyer)
    API-->>App: Invoices awaiting confirmation
    B->>App: Open invoice
    alt confirm delivery
        B->>App: Confirm + commit to pay on due date
        App->>API: POST /invoices/{mark_id}/decision {confirmed}
        API->>DB: Buyer TPIN matches invoice buyer TPIN?
        alt TPIN mismatch
            API-->>App: Blocked: you are not this invoice's buyer
        else match
            API->>DB: decision = confirmed, commitment = committed, who + when
            API->>Audit: buyer_confirmed
            API-->>App: Confirmed
        end
    else dispute
        B->>App: Dispute + reason
        App->>API: POST decision {disputed, reason}
        API->>DB: status = disputed (financing blocked)
        API->>Audit: buyer_disputed
    else ask a question
        B->>App: Question
        App->>API: POST decision {clarification_requested}
        API->>DB: Save question, notify supplier
    end
```

## 5. Request financing (Flow 4)

```mermaid
sequenceDiagram
    autonumber
    actor S as Supplier
    participant App as Supplier app
    participant API as Backend API
    participant RE as Rules engine
    participant DB as Database
    participant Audit as Audit log

    S->>App: Get paid early
    App->>API: POST /financing/quote {mark_id}
    API->>DB: Load invoice, buyer decision, existing financing
    API->>RE: checkEligibility(status, commitment, due date within 90 days, supplier compliant)
    alt not eligible
        RE-->>API: reasons (e.g. ALREADY_FINANCED)
        API-->>App: Not available + reason
    else eligible
        API->>RE: quoteAdvance(invoice, terms)
        RE-->>API: advance 80,000 · interest 1,600 · VAT 16,000 · operating 64,000 · repayment 81,600
        API-->>App: Offer
        opt first financing
            App-->>S: Ask wallet number + consent
            S->>App: Wallet + consent
        end
        S->>App: Accept
        App->>API: POST /financing {mark_id, accept}
        API->>RE: transition(eligible, requested)
        API->>DB: Save offer as accepted, state = requested
        API->>Audit: financing_requested
        API-->>App: Requested
    end
```

## 6. Lender decides and Zamtel pays (Flow 5)

```mermaid
sequenceDiagram
    autonumber
    participant API as Backend API
    participant RE as Rules engine
    participant Lender as Mock Lender
    participant Zamtel as Mock Zamtel
    participant DB as Database
    participant Audit as Audit log
    participant ZA as Zamtel-Admin app
    participant App as Supplier app

    API->>DB: state = pending_lender_decision
    API-)ZA: New request in the lending queue
    API->>Lender: POST /lender/advances {request_id, mark_id, requested_advance, interest_rate}
    alt approved
        Lender-->>API: approved, advance_id, approved_amount, interest
        API->>RE: transition(pending_lender_decision, approved)
        API->>DB: state = approved (not paid yet)
        API->>Zamtel: POST /zamtel/payouts lender funds to operating 64,000 (ref A)
        API->>Zamtel: POST /zamtel/payouts lender funds to VAT wallet 16,000 (ref B)
        alt both payouts confirmed
            Zamtel-->>API: confirmed (ref A, ref B)
            API->>RE: transition(approved, advance_disbursed)
            API->>DB: Wallets +64,000 and +16,000, state = awaiting_buyer_payment
            API->>Audit: advance_paid
            API-->>App: K64,000 in your wallet, K16,000 in your VAT wallet
        else payout fails or Zamtel down
            Zamtel--xAPI: failed / no answer
            API->>DB: state = failed
            API-->>App: Failed, nothing paid (never "success")
        end
    else referred
        Lender-->>API: referred
        API->>DB: state = referred
        API-->>App: Under review
    else declined
        Lender-->>API: declined + reason
        API->>DB: state = declined
        API->>Audit: financing_declined
        API-->>App: Not approved: reason (the lender is not named)
    else lender down
        Lender--xAPI: no answer
        API->>DB: state = failed
        API-->>App: Failed, nothing paid (never "success")
    end
```

## 7. VAT set-aside (Flow 6)

```mermaid
sequenceDiagram
    autonumber
    actor S as Supplier
    participant App as Supplier app
    participant API as Backend API
    participant DB as Database
    participant Zamtel as Mock Zamtel
    participant Admin as ZRA-Admin app

    Note over DB: VAT wallet holds the 16,000 allocation (restricted)
    API-)App: Reminder before the 18th: complete your VAT return
    S->>App: Pay VAT due (amount from the VAT return)
    App->>API: POST /vat/payments {amount}
    API->>DB: Amount within VAT wallet balance?
    alt within balance
        API->>Zamtel: POST /zamtel/payouts purpose vat (SIMULATION)
        Zamtel-->>API: confirmed + reference
        API->>DB: VAT wallet minus amount, record VAT payment
        API-->>App: VAT payment recorded (simulated)
    else more than balance
        API-->>App: Pay the difference from the operating wallet
    end
    Admin->>API: GET /oversight/vat
    API-->>Admin: VAT allocated vs VAT paid per supplier
    Note over API,DB: The VAT wallet can't be spent on anything else. Unused allocation is released only through an approved, audited process.
```

The app never treats the K16,000 allocation as the VAT actually owed. That comes from the supplier's VAT return.

## 8. Buyer pays into Zamtel escrow and the money splits (Flow 7)

```mermaid
sequenceDiagram
    autonumber
    actor B as Buyer
    participant Zamtel as Mock Zamtel
    participant API as Backend API
    participant RE as Rules engine
    participant DB as Database
    participant Audit as Audit log

    B->>Zamtel: Pay 116,000 into Zamtel escrow on the due date
    Zamtel->>API: Payment notification {reference R1, amount 116,000}
    API->>DB: Reference R1 already processed?
    alt duplicate (R1 seen before)
        API-->>Zamtel: 200 OK, already processed
        Note over API: No new payout legs. Nobody is paid twice.
    else new reference
        API->>DB: Store R1 (unique), state = payment_received
        API->>RE: recordBuyerPayment(ledger, R1, 116,000)
        RE-->>API: legs: lender 81,600 · supplier 34,400
        API->>DB: Save legs (pending), state = settlement_processing
        API->>Zamtel: Release from escrow: lender repayment 81,600 (leg R1:lender_repayment)
        API->>Zamtel: Release from escrow: supplier 34,400 (leg R1:supplier_residual)
        Zamtel-->>API: Leg results
        API->>RE: updateLeg + settlementStatus
        alt all legs confirmed and reconcile passes
            API->>DB: state = settled
            API->>Audit: settled
        else a leg failed
            API->>DB: Leg failed, state stays settlement_processing
            Note over API: Retry the failed leg. Zamtel-Admin sees it.
        end
    end
```

Part payment: the lender is repaid first, and the supplier gets anything above K81,600. Until then the money stays in escrow.

## 9. Track and reconcile (Flow 8)

```mermaid
sequenceDiagram
    autonumber
    actor U as Supplier or admin
    participant App as App
    participant API as Backend API
    participant RE as Rules engine
    participant DB as Database
    participant Admin as Zamtel-Admin app

    U->>App: Open transaction
    App->>API: GET /financing/{id}
    API->>DB: Load invoice, quote, ledger, history
    API->>RE: reconcile(invoice, quote, settlement)
    alt balanced
        RE-->>API: balanced
        API-->>App: History + supplier 98,400 · VAT allocation 16,000 · principal 80,000 · interest 1,600
    else mismatch
        RE-->>API: mismatches (e.g. payout legs != payment)
        API->>DB: Raise reconciliation flag
        API-)Admin: Mismatch to investigate
        API-->>App: History + "under review"
    end
```

---

# Exception flows

## Buyer doesn't pay (overdue)

```mermaid
sequenceDiagram
    autonumber
    participant Job as Daily check
    participant RE as Rules engine
    participant DB as Database
    participant App as Supplier app
    participant Admin as Zamtel-Admin app
    participant Audit as Audit log

    Job->>DB: Financings awaiting buyer payment
    loop each financing
        Job->>RE: isOverdue(due_date, today, fully_paid)
        alt overdue
            Job->>RE: transition(awaiting_buyer_payment, overdue)
            Job->>DB: state = overdue, block further financing
            Job->>Audit: financing_overdue
            Job-)App: Your buyer hasn't paid yet
            Job-)Admin: Overdue, flagged in the lending queue
        end
    end
    Note over Job,DB: No automatic supplier debit and no penalties. Recourse is the lender's decision (DEC-03).
```

## Credit note after financing

```mermaid
sequenceDiagram
    autonumber
    participant Job as Credit-note check
    participant VSDC as Mock VSDC
    participant RE as Rules engine
    participant DB as Database
    participant Audit as Audit log
    participant ZRA as ZRA-Admin app
    participant App as Supplier app

    Job->>VSDC: GET /vsdc/invoices/{mark_id}/credit-notes
    VSDC-->>Job: Credit note 10,000 + 1,600
    Job->>RE: applyCreditNotes(invoice, quote, notes)
    RE-->>Job: freeze_and_review · new total 58,000 · over-advanced 8,000 · spare VAT 1,600
    Job->>RE: transition(current, on_hold)
    Job->>DB: state = on_hold, freeze unsettled payouts, save exposure
    Job->>Audit: credit_note_detected
    Job-)App: Your invoice changed and is on hold
    Job-)ZRA: Review needed
    ZRA->>DB: Record decision and agreed adjustment
    ZRA->>Audit: review_resolved
    Note over Job,DB: Money already paid is never reversed automatically. Recovery follows the lender's agreed rules.
```

## Payout wallet changed before settlement

```mermaid
sequenceDiagram
    autonumber
    actor S as Supplier
    participant App as Supplier app
    participant Auth as Auth API
    participant API as Backend API
    participant DB as Database
    participant Admin as Zamtel-Admin app
    participant Audit as Audit log

    S->>App: Change payout wallet
    App->>Auth: Step-up check (PIN + email code)
    Auth-->>App: Verified
    App->>API: PUT /wallets/payout
    API->>DB: Save wallet, hold payouts in the high-risk period
    API->>Audit: wallet_changed + flag_raised
    API-)Admin: Payout held after wallet change
    Admin->>API: Release payout
    API->>DB: Hold released
    API->>Audit: payout_released
```

---

# Admin flows

## Zamtel-Admin: manage accounts

```mermaid
sequenceDiagram
    autonumber
    actor Z as Zamtel-Admin
    participant App as Admin app
    participant Auth as Auth API
    participant DB as Database
    participant Audit as Audit log

    alt create buyer account
        Z->>App: Buyer email, phone, TPIN
        App->>Auth: POST /admin/users {role buyer}
        Auth->>DB: Create user + business
    else suspend, reactivate or deactivate
        Z->>App: Choose account + reason
        App->>Auth: PATCH /admin/users/{id} {status, reason}
        Auth->>DB: Update status, end sessions if suspended
    end
    Auth->>Audit: admin_action (who, what, reason)
    Auth-->>App: Done
```

## ZRA-Admin: oversight and review a flag

```mermaid
sequenceDiagram
    autonumber
    actor R as ZRA-Admin
    participant App as Admin app
    participant API as Backend API
    participant DB as Database
    participant Audit as Audit log

    R->>App: Open oversight dashboard
    App->>API: GET /oversight
    API->>DB: Verified invoices, compliance, VAT allocated and paid, open flags
    API-->>App: Dashboard (read-only)
    R->>App: Open a flag (credit note, large invoice, failed verification)
    App->>API: GET /flags/{id}
    API-->>App: Flag, trigger, history
    R->>App: Record outcome
    App->>API: POST /flags/{id}/outcome
    API->>DB: Save outcome, update state
    API->>Audit: review_resolved
    R->>App: Check audit log
    App->>API: GET /audit/verify
    API->>Audit: Recompute hash chain
    Audit-->>API: Chain intact (or first broken event)
    API-->>App: Result
```

Admins never edit invoices, change amounts or move money by hand.

---

# Helper flows

## Virtual Assistant

```mermaid
sequenceDiagram
    autonumber
    actor U as Supplier or buyer
    participant App as App
    participant VA as Assistant service
    participant API as Backend API

    U->>App: "Why is my invoice on hold?"
    App->>VA: Question + session
    VA->>API: GET my invoice status (only my data)
    API-->>VA: on_hold: credit note found
    VA-->>App: Plain-language explanation + link to the screen
    U->>App: "Approve my financing"
    App->>VA: Request
    VA-->>App: "I can't approve financing. Here's how to request it."
```

## Supplier business health dashboard

```mermaid
sequenceDiagram
    autonumber
    actor S as Supplier
    participant App as Supplier app
    participant API as Backend API
    participant DB as Database

    S->>App: Open dashboard
    App->>API: GET /insights
    API->>DB: My invoices, payments, wallets, due dates
    API->>API: Simple indicators (outstanding, expected receipts, VAT set aside)
    API-->>App: Indicators labelled ESTIMATE + the records behind them
```
