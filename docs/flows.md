# User flows

> **Status: proposal.** Every flow here needs the team leader's approval before it is built. Each module owner reviews the flows for their module and adds comments or changes.

## Review tracker

| Flow | Module owner | Reviewer | Status |
| --- | --- | --- | --- |
| [Sign-up and login](#sign-up-supplier) | George (screens) + Ephraim (database and auth API) | Ephraim | Drafted — awaiting George |
| [Add an invoice](#2-add-an-invoice) | George | George | To review |
| [Buyer confirms](#3-buyer-confirms) | Kelvin | Kelvin | To review |
| [Request financing → split settlement](#4-request-financing) | Ephraim | Ephraim | Reviewed: revised for VAT treatment, non-payment, credit notes, idempotency |
| [Side flows](#side-flows-when-things-go-wrong) | Kondwani (fraud) + owners | Kondwani | To review |
| [Admin flows](#admin-flows) | Kondwani (dashboards) + Ephraim (accounts) | Kondwani | To review |
| [Helper flows](#helper-flows-should-have) | Kondwani | Kondwani | To review |
| [Test scenarios for every flow](#testing) | Rhoda | Rhoda | To review |

When you review a flow, check: are the steps right, is anything missing, and is it simple enough for a demo? Then update its status.

Each flow has a sequence diagram showing which app, service and database talk to each other: [sequence-diagrams.md](sequence-diagrams.md).

## Users

Four roles use the system (details in [roles-and-auth.md](roles-and-auth.md)):

| Role | Main flows |
| --- | --- |
| **Supplier** | Sign-up, add an invoice, request financing, track wallets and settlement |
| **Buyer** | Buyer confirms, pays on the due date |
| **Zamtel-Admin** | Manage accounts, monitor payments and settlement, release held payouts |
| **ZRA-Admin** | Oversight: verification, VAT remittance, credit-note and risk reviews, audit log |

The lender and the ZRA VSDC are simulated services, not users.

## Sign-up (supplier)

Goal: a supplier is signed up in about a minute. Details only the lender needs (NRC, PACRA, consent, payout wallet) are asked for later, the first time the supplier requests financing.

| Step | Screen | User enters | What happens |
| --- | --- | --- | --- |
| 1 | Email | Email address | Our auth API emails a 6-digit code over SMTP. **Real and free.** |
| 2 | Email code | The code from the email | Email is verified. |
| 3 | Phone number | Mobile number, e.g. `0977123456` | An SMS code is sent through the **Africa's Talking sandbox**. **SIMULATION:** it appears in the Africa's Talking online simulator, not on the user's phone. |
| 4 | Business | TPIN | The app checks the TPIN with the mock ZRA service and shows the registered business name: *"Kafue Demo Supplies Ltd — is this you?"* The user taps **Yes**. |
| 5 | PIN | A 4-digit PIN | The PIN is stored hashed in PostgreSQL. **It is never sent anywhere.** |
| — | Done | — | Account is **Verified** if ZRA confirms the TPIN is compliant, otherwise **Pending review**. Only verified suppliers can request financing. |

On the phone-number screen the app shows:

> **SIMULATION:** SMS codes are shown in the Africa's Talking test simulator, not sent to your phone. Use the code from your email to sign in.

### Code vs PIN

- **Code:** one-time, 6 digits, sent *to* the user (by email, and by simulated SMS) to prove the address or number is theirs.
- **PIN:** chosen *by* the user, 4 digits, stored hashed in our database, used to log in next time.

## Login (returning user)

1. Phone number or email
2. PIN
3. In. The auth API issues a session carrying the user's role (Supplier, Buyer, Zamtel-Admin or ZRA-Admin), and the app opens that role's home screen.

Zamtel-Admin and ZRA-Admin accounts are created in the database (seeded), never through sign-up. They log in with email and PIN.

## Asked later: first financing request

| What | Why it waits until then |
| --- | --- |
| Zamtel Money wallet number | Money only needs somewhere to go once there is an advance |
| Consent to share the invoice with the lender | Consent is clearest right before the data is shared |
| NRC and PACRA number (if the lender needs them) | Only lenders need these; nobody else sees the question |

## Why SMS is simulated

ZRA will test the app themselves, so a code must really arrive: that is the email code. Live SMS through Africa's Talking costs money per message, so the SMS step uses the free sandbox for the prototype. Going live later means switching to a paid Africa's Talking account (our auth API calls Africa's Talking directly); the app itself doesn't change.

FR-A-003 allows this: *"phone-based OTP and a secure PIN **or another approved authentication method**."*

## Note for ZRA testers

> **Testing Smart-Factor:** Sign up with your **email address**; your sign-in code will arrive there. SMS codes to your phone are **simulated** in this prototype (via Africa's Talking's test environment) to avoid live messaging costs; live SMS can be switched on in production. All ZRA, Zamtel Money and lender connections are demonstrations using sample data. Please use the sample TPINs provided, not real taxpayer details.

---

# The main flow (the demo story)

The core transaction, in order. Each step needs the one before it.

**Sign-up → Add invoice → Buyer confirms → Request financing → Zamtel pays → VAT set-aside → Buyer pays into Zamtel escrow and money splits → Track and reconcile**

Worked example used in every flow: K116,000 invoice (K100,000 net + K16,000 VAT), 60-day terms, 80% advance, 2% interest. Demo values only.

> **Who lends.** A **BoZ-licensed lender** funds the advance from its own money, makes the credit decision and is repaid with **2% interest**, for a term of **at most 90 days**. Users never see the lender: suppliers and buyers deal only with **Smart-Factor** and **Zamtel**. Zamtel is the payment rail and the **escrow**: the buyer pays into a Zamtel collection (escrow) account, and the split is released from there. The **Zamtel-Admin** runs the lending queue and the escrow. No screen calls Smart-Factor or Zamtel the lender. In the prototype the lender is a mock service. Full design: [financing-design.md](financing-design.md).

## 2. Add an invoice

**Owner:** George (Module 1) · uses Kelvin's mock ZRA service

1. Supplier taps **Add invoice**.
2. Scans the Smart Invoice QR code, or types the Mark ID (e.g. `ZRA-MK-000123`).
3. Types the **buyer TPIN** and the **total amount** from the invoice.
4. The app fetches the invoice from the mock ZRA service and shows: invoice number, supplier, buyer, date, net, VAT and total. Labelled **SIMULATION**.
5. If everything matches → status **Verified**, and the buyer is notified.

Rejected with a clear reason when: the Mark ID is unknown, the signature check fails, the buyer TPIN or amount doesn't match, or the Mark ID is already registered.

## 3. Buyer confirms

**Owner:** Kelvin (Module 2)

1. Buyer gets a notification: *"Kafue Demo Supplies submitted invoice INV-2026-0042 for K116,000."*
2. Opens the invoice and checks the details.
3. Chooses one:
   - **Confirm delivery** → then **Commit to pay K116,000 on 31 Jan 2027**
   - **Dispute** (with a reason) → financing is blocked
   - **Ask a question** → supplier is notified
4. The decision, the buyer's name and the time are recorded.

The app blocks the confirmation if the buyer's TPIN doesn't match the invoice's buyer TPIN.

## 4. Request financing

**Owner:** Ephraim (Module 3) · every amount comes from the rules engine (`rules-engine/`); no screen or service recalculates it.

1. On a confirmed invoice, the supplier taps **Get paid early**.
2. The rules engine checks eligibility: invoice **verified**, buyer **confirmed and committed**, invoice **not already financed**, not disputed, frozen or overdue, due date **no more than 90 days** away, supplier **compliant** (set by the ZRA-Admin). If not eligible, the supplier sees the reason.
3. First time only: enter the Zamtel Money wallet number and accept consent to share the invoice with the financing partner (see "Asked later" above).
4. The app shows the offer, calculated by the rules engine:

   | | |
   | --- | ---: |
   | Advance today (80% of K100,000 net) | K80,000 |
   | → To your restricted VAT wallet | K16,000 |
   | → To your operating wallet | K64,000 |
   | Interest (2% of the advance, paid at settlement) | K1,600 |
   | Repaid from the buyer's payment (K80,000 principal + K1,600 interest) | K81,600 |
   | Paid to you when the buyer pays | K34,400 |

5. Supplier taps **Accept** or **Decline**. Accepting moves the financing to **Requested**.

The 80%, the 2% interest and the 90-day maximum are configurable terms, not fixed values (BR-05). The 2% is a flat charge for the whole term (up to 90 days), not a monthly rate.

## 5. Lender decides and Zamtel pays

**Owner:** Ephraim (Module 3) · mock lender and mock Zamtel (labelled **SIMULATION**)

1. Smart-Factor sends the request to the licensed lender (mock) → **Pending lender decision**. It also appears in the **Zamtel-Admin**'s lending queue. The supplier never sees the lender.
2. The lender decides:
   - **Approved** → the advance is booked. Approval is *not* payment yet.
   - **Declined** → the supplier sees the reason. Nothing moves.
   - **Referred** → the lender reviews it by hand; the supplier sees **Under review**.
   - **Failed** (service down or error) → shown as failed, never as success. The Zamtel-Admin sees it.
3. The lender's funds are paid out through mock Zamtel → **Advance disbursed**: K64,000 into the operating wallet, K16,000 into the VAT wallet. Each movement has its own transaction reference.
4. Status moves to **Awaiting buyer payment**. The supplier sees both balances.

## 6. VAT set-aside

**Owner:** Ephraim (Module 3)

The system keeps three things separate:

| | What it is | In the example |
| --- | --- | --- |
| **VAT allocation** | VAT charged on the invoice, reserved in the restricted VAT wallet | K16,000 |
| **VAT liability** | What the supplier actually owes, worked out in its VAT return after input VAT and adjustments | Decided by the VAT return, not by the app |
| **VAT payment** | The supplier pays the amount actually due through the normal process | Simulated in the prototype |

1. The K16,000 is allocated to a **restricted VAT wallet**. The supplier can't spend it; it can only be used for approved tax payments.
2. Before the VAT deadline (the 18th), the supplier is reminded to complete their VAT return.
3. The prototype simulates the VAT payment process, while recognising that the actual VAT liability may differ after input VAT and adjustments.
4. Any VAT allocation left unused is released only through an approved, audited process (FR-F-006). The app never releases it on its own.

The app never shows the K16,000 as "VAT owed to ZRA". The **ZRA-Admin** manages the VAT side: VAT allocated and VAT paid per supplier, and follow-up on suppliers who haven't paid.

## 7. Buyer pays into Zamtel escrow and the money splits

**Owner:** Ephraim (Module 3) · mock Zamtel Money

Zamtel is the escrow between the buyer and the supplier: the buyer's money lands in a **Zamtel escrow account**, not with the supplier, and leaves it only as the split below.

1. Due date: the buyer pays K116,000 into the Zamtel escrow account (simulated). The payment arrives with Zamtel's **unique transaction reference** → **Payment received**.
2. The rules engine splits it, **the lender's repayment first**:
   - K81,600 → lender (K80,000 principal + K1,600 interest)
   - K34,400 → supplier
3. Each payout is a separate **payment leg** with amount, destination, reference and status → **Settlement processing**.
4. When both legs are confirmed by Zamtel and reconciliation passes → **Settled**.

**Duplicate payments (idempotency).** Before processing a payment, the backend checks whether that transaction reference has already been processed. A repeated notification with the same reference is recognised and ignored: no second K81,600 or K34,400 payout is created. This is enforced in the backend and the database (a unique reference), not in the app.

**Failed payouts.** If a payout leg fails, the money stays in escrow, the financing stays in **Settlement processing**, the leg is retried, and the Zamtel-Admin sees it. It is never marked settled until every leg is confirmed.

**Part payment.** The lender is repaid first; the supplier gets anything above K81,600. The rest stays outstanding. This is a prototype assumption until DEC-03.

## 8. Track and reconcile

**Owner:** Ephraim (Module 3)

Everyone sees their side, with the full transaction history (every advance, allocation, payment and payout leg with its reference and time), not just totals.

Final position in the example:

| Party | Amount | What it is |
| --- | ---: | --- |
| Supplier | K98,400 | K64,000 on Day 1 + K34,400 from the buyer's payment |
| VAT allocation | K16,000 | Reserved in the VAT wallet; the amount actually paid to ZRA follows the VAT return |
| Lender principal | K80,000 | The advance, paid back |
| Lender interest | K1,600 | The lender's **only** income (2% of the advance). The K81,600 repayment is not profit |

The buyer's K116,000 = supplier K98,400 + VAT allocation K16,000 + interest K1,600. The lender's K80,000 principal went out on Day 1 and came back on Day 60.

Checks the rules engine runs on stored records:
- Operating wallet + VAT wallet = advance (K64,000 + K16,000 = K80,000)
- Advance + interest = lender repayment (K80,000 + K1,600 = K81,600)
- Payout legs = buyer payment (K81,600 + K34,400 = K116,000)
- Supplier total + VAT allocation + interest = invoice (K98,400 + K16,000 + K1,600 = K116,000)

Any mismatch is flagged to the Zamtel-Admin.

## Financing states

One list of states, used by every module (from `rules-engine/src/lifecycle.js`). Nobody invents their own.

```
Eligible → Requested → Pending lender decision → Approved → Advance disbursed
  → Awaiting buyer payment → Payment received → Settlement processing → Settled
```

| Exception | When |
| --- | --- |
| **Declined** | The lender says no |
| **Referred** | The lender is reviewing by hand; the supplier sees **Under review** |
| **Failed** | Disbursement through Zamtel fails |
| **Overdue** | Due date passes without full payment |
| **On hold** | Frozen: credit note after financing, or payout wallet changed |
| **Under review** | A ZRA-Admin or Zamtel-Admin is deciding |

Approval is not disbursement, and receiving the buyer's payment is not the same as a completed split settlement.

## If the buyer doesn't pay

The lender has already advanced K80,000, so this needs a clear rule. For the prototype:

1. If the due date passes without full payment, the financing is marked **Overdue**.
2. The supplier is notified and the transaction is flagged for the Zamtel-Admin.
3. No further financing against that invoice.
4. **No automatic debit of the supplier and no penalties** unless those rules are agreed.

Who bears the loss, and whether the lender pursues the buyer or the supplier (recourse), is for the lender and partners to decide (DEC-03).

## Credit note after financing

Money that has already moved can't be reversed as if it never happened. When a credit note is found against a financed invoice:

1. Detect the credit note against the original invoice (mock VSDC).
2. Freeze any further financing and any unsettled payouts → **On hold**.
3. Recalculate the outstanding exposure. Example: a K10,000 + K1,600 credit note on a K69,600 invoice leaves K58,000. The advance is now K8,000 more than 80% of the new net, and K1,600 of the VAT allocation is no longer needed.
4. Create an exception for manual review → **Under review** by the ZRA-Admin.
5. Notify the supplier, the Zamtel-Admin and the ZRA-Admin.
6. Record the resolution and any agreed adjustment in the audit log.

The rules engine reports the numbers; how much is recovered from whom follows the lender's agreed rules, not an automatic assumption.

## Shared test fixture

The K116,000 example is one shared test file, `rules-engine/fixtures/worked-example.json`, with the invoice, the terms and every expected amount. All four developers and Rhoda test against exactly the same transaction.

---

# Side flows (when things go wrong)

**Owner:** Kondwani (fraud rules and audit), with the owner of each affected step.

| Flow | Trigger | What happens | Step owner |
| --- | --- | --- | --- |
| Rejected invoice | Unknown Mark ID, bad signature, mismatch, duplicate | Clear reason shown; nothing moves forward | George / Kelvin |
| Buyer disputes | Goods not delivered or wrong | Invoice marked **disputed**; financing blocked | Kelvin |
| Double financing | Supplier tries to finance the same invoice twice | Blocked | Ephraim |
| Duplicate payment notification | Zamtel reports the same buyer payment twice | Same transaction reference recognised; no second payout | Ephraim |
| Payout fails | A lender repayment or supplier payout leg fails | Stays **Settlement processing**, retried, shown to the Zamtel-Admin; never marked settled | Ephraim |
| Credit note after financing | Supplier issues a credit note in ZRA after the advance | **On hold**, exposure **recalculated**, everyone **alerted**, the **ZRA-Admin** reviews and decides. Money already paid is never reversed automatically. Not blocked. See [Credit note after financing](#credit-note-after-financing). | Ephraim + Kondwani |
| Wallet change | Payout wallet changed just before settlement | Payout **held** until the supplier re-verifies; the **Zamtel-Admin** releases it | Kondwani |
| Unusually large invoice | Far above the supplier's usual invoices | Flagged for the **ZRA-Admin** to review, not rejected | Kondwani |
| Buyer pays late | Due date passes | Marked **overdue**, supplier notified, flagged for the Zamtel-Admin, no further financing; no automatic debit or penalty. See [If the buyer doesn't pay](#if-the-buyer-doesnt-pay). | Ephraim |
| Service down | Mock ZRA or Zamtel unavailable | Shows **pending** or **failed**, never success | Each owner |

Every one of these is written to the audit log.

---

# Admin flows

| Flow | Role | What happens | Owner |
| --- | --- | --- | --- |
| Manage accounts | Zamtel-Admin | Creates buyer accounts; suspends, reactivates or deactivates an account with a reason. Logged. | Ephraim (auth API) + Kondwani (screen) |
| Payments dashboard | Zamtel-Admin | Advances outstanding, interest earned, escrow balance, wallets, collections, payouts and settlements; held payouts, overdue invoices and failed payments to act on | Kondwani (screen) + Ephraim (data) |
| Lending queue | Zamtel-Admin | Follows each request (invoice, buyer commitment, 2% interest, term up to 90 days) through the lender's decision and disbursement; follows up referred and failed requests. The lender decides, not the admin. Logged. | Ephraim (data) + Kondwani (screen) |
| Escrow | Zamtel-Admin | Sees each buyer payment arrive in the Zamtel escrow account and the split released from it; acts on failed legs and part payments | Ephraim (data) + Kondwani (screen) |
| Release a held payout | Zamtel-Admin | After the supplier re-verifies a changed wallet, the admin releases the payout. Logged. | Kondwani |
| TPINs and supplier compliance | ZRA-Admin | Reviews suppliers whose TPIN check came back **Pending review**, confirms or rejects the TPIN, and sets each supplier's compliance status. A non-compliant supplier can't request new financing. Logged. | Ephraim (data) + Kondwani (screen) |
| VAT | ZRA-Admin | VAT allocated and VAT paid per supplier; follows up suppliers whose VAT payment is late | Kondwani |
| Oversight dashboard | ZRA-Admin | Verified invoices, supplier compliance, VAT set aside and remitted, flags raised | Kondwani |
| Review a flag | ZRA-Admin | Opens a frozen invoice, large-invoice flag or failed business verification, records the outcome. Logged. | Kondwani |
| Audit log | Zamtel-Admin, ZRA-Admin | Reads the hash-chained history and checks the chain is unbroken | Kondwani |

Admins never edit invoices or change amounts, and money moves only through the rules engine. The Zamtel-Admin's escrow actions trigger the rules engine; they never type in an amount. Credit decisions come only from the lender.

---

# Helper flows (should-have)

**Owner:** Kondwani (Module 4)

| Flow | Who | What happens |
| --- | --- | --- |
| Virtual Assistant | Supplier, buyer | Explains statuses, answers questions, points to the right screen. Never approves, pays or decides tax. Says so when it can't answer. |
| Business health dashboard | Supplier | Outstanding invoices, expected payments, VAT set aside, simple cash-flow hints labelled **estimates** |

---

# Testing

**Owner:** Rhoda (Module 5)

Each flow above needs at least one test scenario. Minimum set from the requirements spec:

- Valid invoice all the way to settlement
- Unknown invoice rejected
- Data mismatch rejected or flagged
- Duplicate invoice blocked
- Double financing blocked
- Credit note after financing: frozen, recalculated, alerted
- Buyer identity mismatch blocked
- Wallet change: payout held
- Settlement: repeated payment notification doesn't pay twice
- Assistant refuses to approve, pay or decide tax
- Dashboards labelled as estimates
- Every simulated screen shows **SIMULATION**
- Each role sees only its own screens and data; Supplier and Buyer cannot open admin screens

# Build order (hackathon)

1. Main flow 2 → 3 → 4 → 5 → 7 — the full demo story
2. Two side flows that impress judges: **credit note after financing** and **double financing blocked**
3. Then the assistant or dashboards if time allows
