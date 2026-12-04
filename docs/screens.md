# Screens guide

Every screen in Smart-Factor, what it's for and how it works today (what is still missing, and how things should work: [status.md](status.md)): the **phone app** (`mobile/`, suppliers and buyers) and the **web dashboards** (`web/`, Zamtel-Admin and ZRA-Admin). Use it to demo, to test, or to find your way around.

> **Everything behind these screens is a SIMULATION:** the ZRA VSDC, the licensed financing partner (lender) and Zamtel Money. Every screen that shows simulated data carries a **SIMULATION** badge. No real money, taxpayer data or credentials.

**Three rules every screen follows**
- **No money is calculated on screen.** Every amount comes from the backend's rules engine; screens only format it.
- **The lender is never named.** Screens say "financing partner". Zamtel holds and moves money; it never lends.
- **Errors are plain words**, never codes, and say what to do next.

**Worked example used below:** invoice `ZRA-MK-000123`, K116,000 (K100,000 net + K16,000 VAT) from Kafue Demo Supplies (supplier, TPIN `1000000001`) to Lusaka Demo Holdings (buyer, TPIN `1000000002`), due 31 Jan 2027.

---

## Phone app: getting in (every role)

| Screen | What it's for | How it works |
| --- | --- | --- |
| **Welcome / sign-up** | Start an account | Choose **I'm a supplier** or **I'm a buyer**, type an email, **Send code**. Admins type their work email here the first time to set a PIN. **I already have an account** goes to login. |
| **Email code** | Prove the email is yours | Six boxes for the code. In a development build the code is printed under the boxes ("Development build: your code is …"). **Resend** unlocks after a short countdown. |
| **Phone** | Prove the phone is yours | Phone number, then an SMS code. SMS goes through the **Africa's Talking sandbox**: it's simulated and doesn't reach the phone; the code shows on screen in development. One account per phone number. |
| **Business (TPIN)** | Link the account to a business | Type the TPIN; it's checked with ZRA: "ZRA records show: **Kafue Demo Supplies Ltd** · Compliant. Is this you?" → **Yes** or **re-enter**. If the TPIN is registered as the other role (a buyer's TPIN on a supplier sign-up), it says so. |
| **Choose a PIN** | Sign-in secret | Four digits on a keypad, typed twice; if they differ it starts again. |
| **Done** | Confirmation | **You're verified**, or **Pending review** if ZRA couldn't confirm the TPIN (a ZRA-Admin checks it; pending suppliers can add invoices but not get financing). **Go to my dashboard**. |
| **Login** | Come back later | Email or phone + PIN. Five wrong PINs lock the account for a while. The account's role decides which home opens. |
| **Account menu** (person icon, top right) | Who am I | Name, role, email, phone, TPIN, **Verified** / **Compliant** chips, **Sign out**. |

---

## Phone app: supplier

| Screen | What it's for | How it works |
| --- | --- | --- |
| **Home** | Today at a glance | Two wallet cards, always apart: **Operating** (teal, spendable) and **VAT** (grey, locked, tax only), with balances or "Not open yet" before the first advance. A reminder that the VAT wallet is an allocation, not what's owed. Then **Invoices**, each with amount, buyer, due date and a coloured state chip, and **+ Add invoice**. Banners if the account is pending review or non-compliant. Pull down to refresh. |
| **Add invoice** | Register a ZRA Smart Invoice | Type **Mark ID**, **buyer TPIN** and **total**, then **Check with ZRA**. Typing mistakes are caught first. **Verified:** "Invoice found", with every value taken from ZRA (number, buyer, dates, net, VAT, total) and what happens next. **Rejected**, with the reason: details don't match (names the field, never ZRA's value), Mark ID not found, signature check failed, already registered, or ZRA not answering (nothing saved). QR scanning is not built yet. |
| **Invoices tab** | All invoices | The same list, full screen. Tap one: an invoice not yet financed opens **Get paid early**; a financed one opens its **tracking**. |
| **Get paid early** | Turn the invoice into cash today | First the eligibility check. **Not ready:** every reason in plain words ("Your buyer hasn't committed to pay yet", "ZRA shows a credit note against this invoice", "more than 90 days away", non-compliant). **Ready:** the offer: advance (K80,000), split into operating (K64,000) and VAT wallet (K16,000), interest (K1,600, 2% flat), repayment from the buyer's payment (K81,600), due date and days, "Funded by a licensed financing partner". Tick the consent (exact wording shown); **Accept** stays grey until then. |
| **Financing tracking** | Follow the money | Amount and state chip, then a timeline: Requested → Approved → Advance paid (K64,000 → operating · K16,000 → VAT) → Awaiting buyer payment → Payment received → Settling → Settled. Banners for **declined** (with the partner's reason), **under review**, **on hold**, **overdue** (nothing taken from you automatically), **not completed**. Payouts with their state (a failed one is retried). "Terms of this advance" folds open. Pull down to refresh. |
| **Settled** (tracking, at the end) | Where the money went | "Your buyer paid K116,000 into the Zamtel escrow", → financing partner K81,600, → you K34,400; **your total K98,400**; VAT allocation K16,000; interest K1,600; and the check **98,400 + 16,000 + 1,600 = 116,000 ✓** (from the backend's reconciliation). |
| **Wallets tab** | Both wallets in detail | **Operating wallet**: card, history (advance, balance at settlement, with references), **Change payout wallet**, and a hold notice when payouts are held. **VAT wallet**: card, **Pay VAT from this wallet** (once open), "VAT allocation is not VAT owed", history. |
| **Pay VAT** | Pay VAT to ZRA from the VAT wallet | Wallet balance and anything already on its way; "**Pay K16,000 of VAT set aside by 18 Jan 2027**" (set aside in a month is due by the 18th of the next); the amount pre-filled with what's due (you can change it). **Pay VAT to ZRA** → confirm → "Payment sent … ref ZMT-…"; payments list: On its way / Paid to ZRA / Failed. Asking for more than the wallet holds shows what's available. A retry or double tap never pays twice. |
| **Change payout wallet** | Where payouts go | Current payout wallet → new Zamtel Money number → **Send code** (SMS, simulated) → six-digit code → **Change wallet**. Result: "changed", or, when a payment is due soon, "**payouts are held until Zamtel confirms the change**", with "nothing is lost, it waits in escrow" (anti-fraud rule). Wrong code / same wallet / wallet in use: the reason. |
| **Assistant tab** | Questions and guidance | Placeholder ("Coming in a later release"). Not built yet: the team still has to decide how. |

---

## Phone app: buyer

| Screen | What it's for | How it works |
| --- | --- | --- |
| **Buyer home** | Invoices addressed to me | "N invoices need your decision" or "Nothing needs your action", then each invoice: supplier, number, amount, due date and state (Waiting for you, Delivery confirmed, Committed to pay, Disputed, Question sent). Pull down to refresh. |
| **Invoice review** | Decide on an invoice | Supplier, buyer, Mark ID, dates, net, VAT, total, status. Buttons by stage: **Confirm delivery** (then "Commit to pay K116,000 to Kafue … on 31 Jan 2027?" → **Commit**), **Dispute** (needs a reason; financing is then blocked), **Ask a question**. Only the buyer named on the invoice can act. |
| **Pay** (on invoice review, once financed) | Pay on the due date | **Pay K116,000.00** with a SIMULATION note → "Pay … into the Zamtel escrow? It is released to Kafue Demo Supplies and its financing partner" → **Pay** → "Payment sent … ref ZMT-…". Also offered when overdue or on hold (the money waits in escrow). Never pays twice. |

---

## Phone app: admins

Admins can sign in on the phone (first time: email code, then a PIN), but they work in the **web dashboards** below. The phone shows a dashboard shell with a side menu and "Coming in a later release" pages.

---

## Web dashboards (Zamtel-Admin and ZRA-Admin)

Run with `cd web && npm run dev` (see `web/README.md`), open <http://localhost:5173>. Every admin action asks for a **reason**, kept in the audit log. Test admins (seeded): `zamtel.admin@smart-factor.test` and `zra.admin@smart-factor.test`.

### Sign in

| Screen | How it works |
| --- | --- |
| **Sign in** | Email + PIN. Suppliers and buyers are told to use the phone app. |
| **Set your PIN** (first time) | "First time here? Set your PIN" → email → **Check your email** (the code shows on screen in development) → **Choose a PIN** (4 digits, not 1234 or 0000) → **Set PIN and sign in**. |

### Zamtel-Admin (payments and accounts)

| Screen | What it's for | How it works |
| --- | --- | --- |
| **Payments dashboard** | Payment operations at a glance | Tiles: **advances outstanding**, **interest due**, **escrow balance**, **needs action**. **Act on these**: failed payouts, held wallets, overdue, on hold, referred, stuck with the partner. **Recent financings** (Mark ID, supplier, advance, state, requested). "The financing partner makes every credit decision. This dashboard follows them; it doesn't approve or reject." |
| **Lending queue** | Every financing request | Mark ID, supplier, buyer, invoice, advance, interest, repayment, due, state and **the partner's decision**; filters (e.g. waiting for decision, declined / failed). **Read-only**: the partner decides. |
| **Escrow & settlement** | Buyer payments and payouts | Payments into the escrow and their payout legs. Open one for the **settlement detail**: the terms from the rules engine (total, payable after credit notes, advance → operating / VAT, interest, repayment, due), the legs (financing partner first, then supplier) with Zamtel references and attempts, and the **reconciliation checks** (e.g. "Financing partner repaid in full", "Everyone adds up to the invoice"). A **failed leg can be retried** (same idempotency key: never pays twice). |
| **Held payouts** | Wallet changes close to a settlement | Each held wallet: payout wallet now, changed from / to, step-up check, what's waiting (Mark ID, payout, amount). **Release** with a reason (e.g. "Supplier confirmed the new wallet by phone; step-up code passed"); waiting payouts then go out. |
| **Flags** | Payment flags to review | Open / resolved, with rule, invoice, supplier, assigned to, raised. Open one: **what was flagged** and **record an outcome**. A flag starts a review; it's never proof of fraud. |
| **Accounts** | People on the platform | List (email, phone, role, business, created, status); **create a buyer account**; **suspend** (signs the person out everywhere at once) or **reactivate**, with a reason. |
| **Audit log** | Everything that happened | Every event with time, type, Mark ID, actor and hash; filter by Mark ID or type. **Check the chain** confirms nothing was edited or removed. |
| **Notifications** | Messages for this role | New flags, failed payouts and so on; mark one or all as read. |

### ZRA-Admin (tax oversight)

| Screen | What it's for | How it works |
| --- | --- | --- |
| **Oversight** | The whole platform from ZRA's side | Tiles: verified invoices, VAT set aside, suppliers late on VAT, open flags; invoices by stage (waiting for buyer, buyer confirmed, disputed, financed, frozen by a credit note, overdue, settled); value financed and requests. |
| **TPINs & supplier compliance** | Who may get financing | Every business: TPIN, roles, signed up, **TPIN status** (verified / pending review / rejected), **compliance**, and what ZRA says now. **Confirm** or **reject** a TPIN, mark **compliant / non-compliant**, with a reason. A rejected TPIN or non-compliant supplier can't request new financing. |
| **VAT oversight** | VAT set aside vs paid | Totals (set aside, paid to ZRA, not yet covered, suppliers late) and per supplier: compliance, set aside, paid, on its way, not covered, oldest unpaid, last paid. "As of" a date for demos. VAT set aside in a month is due by the 18th of the next. |
| **Credit-note reviews** | Invoices frozen by a credit note | **Run the credit-note check now** (asks ZRA). Each frozen invoice: supplier, buyer, financing, paid into escrow so far, original invoice, credit notes (net + VAT), what the buyer would owe now. Record **what the review found**, then **Continue and unfreeze** or **Adjust and unfreeze**. Money already paid out is never reversed. |
| **Flags** | All flags | Same as the Zamtel-Admin's, for every rule (e.g. unusually large invoice, credit note after an advance). |
| **Accounts** | Read-only | The account list; changes are the Zamtel-Admin's. |
| **Audit log** / **Notifications** | As for the Zamtel-Admin | |

---

## The demo story through the screens

| # | Who | Screen | What you see |
| --- | --- | --- | --- |
| 1 | Supplier | Sign-up | Verified, Kafue Demo Supplies |
| 2 | Supplier | Add invoice | Invoice found, K116,000 verified with ZRA |
| 3 | Buyer | Invoice review | Confirm delivery → Commit to pay |
| 4 | Supplier | Get paid early → tracking | Offer K80,000 → Awaiting buyer payment; wallets K64,000 + K16,000 |
| 5 | Supplier | Pay VAT | K16,000 paid to ZRA |
| 6 | Buyer | Invoice review → Pay | K116,000 into escrow |
| 7 | Supplier | Tracking | Settled: K98,400 to you, the check ✓ |
| – | Zamtel-Admin | Dashboard, Escrow & settlement | The advance, the escrow, both payouts completed, reconciliation ✓ |
| – | ZRA-Admin | VAT oversight, Audit log | K16,000 set aside and paid; every step in the log, chain intact |
