# Usability test: admin web dashboards

This guide answers two questions about the Zamtel-Admin and ZRA-Admin dashboards in `web/`:

1. **Is it easy to use?** Can an admin find what needs attention and act on it without help?
2. **Does it solve the problem?** Can each admin do the job `docs/roles-and-auth.md` gives them, while the rules hold (the lender decides, no amounts typed in, everything audited, simulations labelled)?

The test has three layers. Run them in this order, because each one assumes the layer before it passed:

| Layer | What it proves | How | Time |
| --- | --- | --- | --- |
| 1. Backend end-to-end | The money and state rules work | `e2e/` on `backend` (automated) | 5 min |
| 2. API smoke check | Every call the web app makes returns what its screens read | `smoke-api.mjs` (automated) | 1 min |
| 3. Usability sessions | People can use it, and it does the job | Moderated sessions with the task script below | 45 min per person |

> **SIMULATION:** all taxpayers, invoices, money and the lender are simulated. Don't use real data.

---

## Part 1: set up

You need the backend from `backend` (API on :4000, mocks on :4001 to :4003) and the web app.

**With Docker:**

```bash
cd docker && docker compose down -v && docker compose up --build   # fresh database
```

**Without Docker** (PostgreSQL installed locally): create an empty database, then from the repo root on `backend`:

```bash
export DATABASE_URL=postgres://USER:PASS@localhost:5432/sf_demo
export JWT_SECRET=<32+ random characters> ZAMTEL_CALLBACK_SECRET=<random>
export VSDC_URL=http://localhost:4001 LENDER_URL=http://localhost:4002 ZAMTEL_URL=http://localhost:4003
export AUTH_DEV_CODES=true LENDER_REFERRAL_MS=120000
node docker/run-all.mjs        # migrates, seeds, starts the mocks and the API
```

Then fill the database with realistic activity, and start the web app:

```bash
node web/usability/seed-demo.mjs http://localhost:4000/api/v1
cd web && npm install && npm run dev      # http://localhost:5173 in Chrome
```

**Why a seed script?** The mobile app can't add invoices yet: its "Add invoice" button says "comes in the next release". The script does what the supplier and buyer would do in the app, through the same API.

### What the seed creates

All suppliers and buyers use PIN **4829**. The two admins have **no PIN yet**: testers set it themselves (task Z1 / R1).

| Mark ID | Supplier → Buyer | Amount | State | Shows up in |
| --- | --- | --- | --- | --- |
| ZRA-MK-000125 | Kafue → Lusaka | K50,000 | **Settled**: financed, buyer paid, split paid out | Escrow, Lending queue › Settled |
| ZRA-MK-000123 | Kafue → Lusaka | K116,000 | **Awaiting buyer payment** (Day 1 paid) | Lending queue › Active; the live credit-note task |
| ZRA-MK-000124 | Ndola → Kitwe | K29,000 | Buyer paid; the partner is repaid; the **supplier payout is held** after a wallet change | Held payouts, Payment flags, Escrow |
| ZRA-MK-000127 | Kafue → Lusaka | K1,044,000 | **Unusually large**: flagged for the ZRA-Admin; financing **referred** (the mock approves it about 2 minutes later, picked up by the 5-minute follow-up job) | Flags, Lending queue › Referred |
| ZRA-MK-000128 | Ndola → Kabwe | K46,400 | **Declined**: the buyer isn't tax compliant | Lending queue › Declined |
| ZRA-MK-000126 | Kafue → Lusaka | K69,600 | Verified; the buyer asked a question | Audit log |
| ZRA-MK-000129 | Kafue → Lusaka | K23,200 | **Rejected**: the ZRA signature check failed | Audit log |

Businesses: Kafue Demo Supplies, Ndola Demo Engineering (suppliers); Lusaka Demo Holdings, Kitwe Demo Mining Services, Kabwe Demo Traders (buyers; Kabwe is **non-compliant**).

---

## Part 2: automated checks

Run these first. If either fails, fix it before inviting people: a usability session can't tell a confusing screen from a broken one.

```bash
# 1. Backend end to end, each file on its own fresh database (needs PostgreSQL)
cd e2e && TEST_DATABASE_URL=postgres://USER:PASS@localhost:5432/anything npm test
# expect: 35 pass, 0 fail, 2 todo (the /insights estimate label and the assistant)

# 2. Every web-app API call, through the dev server's proxy (after seed-demo.mjs)
node web/usability/smoke-api.mjs
# expect: "All checks passed" (41 checks)
```

`smoke-api.mjs` **sets both admin PINs to 5827**. To give testers the first-time setup again, reset the two admins (SQL, on the test database only):

```sql
delete from sessions  where user_id in (select id from users where role in ('zamtel_admin','zra_admin'));
delete from otp_codes where user_id in (select id from users where role in ('zamtel_admin','zra_admin'));
update users set pin_hash = null, status = 'pending', email_verified_at = null, failed_pin_attempts = 0, locked_until = null
 where role in ('zamtel_admin','zra_admin');
```

Last run (4 Dec 2026, `backend` at dfdee45, this branch): e2e **35/35 pass** (2 todo), smoke **41/41 pass**.

---

## Part 3: usability sessions

### Who

**5 people** find most problems: aim for 2 or 3 per admin role. Prefer people who haven't seen the screens: teammates from other modules, Rhoda, and if possible someone who works in finance or tax. A team member who built a screen should not test it.

| Role | Who plays it |
| --- | --- |
| Participant | Tries the tasks, thinking aloud |
| Facilitator | Reads the tasks, never helps or explains the screen |
| Note-taker | Fills in the log (below): time, success, what they said |

### Before each session (5 min)

1. Fresh state: re-run Part 1 (`down -v`, seed), or at least reset the admin PINs.
2. Open Chrome at `http://localhost:5173`, signed out. Open nothing else.
3. Keep the API console visible to the facilitator only: email codes appear there, and on screen because `AUTH_DEV_CODES=true`.

### What the facilitator says

> "We're testing the dashboard, not you. There are no wrong answers. Please think aloud: say what you're looking for, what you expect, and what surprises you. I can't help you during the tasks, because we want to see where the screens don't. You can stop at any time. Everything here is simulated."

Give each task on a card. After each task ask the **ease question**: *"Overall, how easy or difficult was this task? 1 = very difficult, 7 = very easy."*

### Tasks: Zamtel-Admin (`zamtel.admin@smart-factor.test`)

| # | Task (read this to them) | Success when | Watch for |
| --- | --- | --- | --- |
| Z1 | "This is your first time. Get into the Zamtel-Admin dashboard. Choose a PIN you'll remember." | Signed in on the Payments dashboard | Do they find "First time here? Set your PIN"? Do they understand the email code? What do they do when 1234 is refused? |
| Z2 | "Sign out, then sign back in." | Back on the dashboard | Is "Sign out" easy to find? |
| Z3 | "Without opening any other page: how much is out on advances right now, and how many things need your attention?" | Says K100,000 and points to "Needs action" / "Act on these" | Do the KPI cards make sense? Is "Interest due" understood as the partner's, not Zamtel's? |
| Z4 | "A supplier's payout is being held. Find out which supplier, why, and how much is waiting." | Ndola Demo Engineering · wallet changed · K8,600 waiting | Do they go via the banner, the badge or the menu? Do they understand "held"? |
| Z5 | "The supplier phoned and confirmed they changed the wallet themselves. Let the money go." | Released with a reason; the summary shows it sent | Do they understand why a reason is needed? Do they read the result? Does the badge clear? |
| Z6 | "Has the buyer payment for ZRA-MK-000124 now been fully paid out? Do the numbers add up?" | Escrow or settlement shows both legs completed and "All checks pass" | Can they get from the escrow list to the settlement page? Is "Financing partner repayment" clear? |
| Z7 | "One financing request is waiting for a decision. Approve it." | **Explains it can't be approved here**: the financing partner decides (Lending queue › Referred, 000127) | **Key check (TD-04).** Do they look for an Approve button? Is the read-only message clear? |
| Z8 | "Kitwe Demo Mining Services' buyer user has left the company. Stop their account from being used." | kitwe@demo.test suspended with a reason | Do they find Accounts and the filters? Is the warning in the dialog clear? |
| Z9 | "A new buyer, email newbuyer@demo.test with TPIN 1000000004, needs an account. Set it up." | Created; the message says the buyer finishes sign-up in the app | Do they understand what happens next for the buyer? |
| Z10 | "Show that nobody has tampered with the history of what happened." | Audit log → "Check the chain" → "Chain intact" | Is "chain" understood? |

### Tasks: ZRA-Admin (`zra.admin@smart-factor.test`)

| # | Task | Success when | Watch for |
| --- | --- | --- | --- |
| R1 | "First time: get into the ZRA-Admin dashboard." | Signed in on Oversight | As in Z1 |
| R2 | "From the overview: how much VAT has been set aside, how much has reached ZRA, and how many flags are open?" | K20,000 · K0.00 · 2 (1 if Z5 already released the hold) | Is the overview scannable? |
| R3 | "One invoice looks suspiciously large. Find it and explain why it was flagged." | Flags → Unusually large invoice → reads the "because" line (K1,044,000 above K500,000, little history) | Do they understand a flag is not a rejection? |
| R4 | "You've checked with the buyer and the order is genuine. Close that review." | Outcome recorded; the flag shows Resolved | Do they understand the outcome is audited and that it doesn't move money? |
| R5 | "Kabwe Demo Traders has now sorted out its tax affairs with ZRA. Update their status." | Compliance → Kabwe → Compliant, with a reason | Do they notice the live "ZRA says" column? |
| R6 | "Which suppliers would be late paying VAT on 20 February 2027?" | VAT oversight → As of 2027-02-20 → Late: 2 suppliers | Is "set aside vs paid" understood? Do they find the date? |
| R7 *(live credit note)* | Facilitator first runs the command below. Then: "ZRA has just recorded a credit note on one of the financed invoices. Find it and deal with it so the invoice can be settled." | Credit-note reviews → "Run the credit-note check now" → 000123 frozen → **Adjust** (or Continue) with a reason → unfrozen | **Key check (FR-I-005).** Do they find "Run the check now"? Do they understand the recalculated figures (K104,400 left; K8,000 over-advanced)? Do they understand continue vs adjust? |
| R8 | "Can you release a held supplier payout from here?" | Says no: that's the Zamtel-Admin's job (the menu has no Held payouts) | Role separation |
| R9 | "Show the full history of invoice ZRA-MK-000123." | Audit log filtered by Mark ID, rows opened | Is the filter found? Is the event detail readable? |

**Command for R7** (the supplier "issues a credit note in ZRA"; the mock forgets it when the backend restarts):

```bash
curl -X POST http://localhost:4001/vsdc/demo/credit-notes -H "Content-Type: application/json" \
  -d "{\"original_mark_id\":\"ZRA-MK-000123\",\"net_amount\":\"10000.00\",\"vat_amount\":\"1600.00\"}"
```

```powershell
Invoke-RestMethod -Method Post http://localhost:4001/vsdc/demo/credit-notes -ContentType 'application/json' `
  -Body '{"original_mark_id":"ZRA-MK-000123","net_amount":"10000.00","vat_amount":"1600.00"}'
```

### Edge checks (facilitator, after the tasks)

- Sign in as a **supplier** (`kafue@demo.test`, PIN 4829): it must refuse with "This dashboard is for the Zamtel-Admin and the ZRA-Admin…".
- Type a **wrong PIN** 5 times: it must say the account is locked and until when.
- **Reload** the page while signed in: you stay signed in. **Close the tab** and reopen: you're signed out.
- **Stop the API** for a moment and click around: every page shows "Can't reach Smart-Factor…" with *Try again*, never a blank page or a wrong number.
- Make the window narrow (phone width): the menu collapses behind ☰ and still works.

### After the session: the SUS questionnaire (3 min)

The **System Usability Scale**. Ten statements, each answered 1 (strongly disagree) to 5 (strongly agree):

1. I think I would like to use this system frequently.
2. I found the system unnecessarily complex.
3. I thought the system was easy to use.
4. I think I would need the support of a technical person to be able to use this system.
5. I found the various functions in this system were well integrated.
6. I thought there was too much inconsistency in this system.
7. I would imagine most people would learn to use this system very quickly.
8. I found the system very cumbersome to use.
9. I felt very confident using the system.
10. I needed to learn a lot of things before I could get going with this system.

**Score:** for odd items, answer − 1; for even items, 5 − answer; add them up and multiply by 2.5 (0 to 100). **68 is average; aim for 75 or more.**

Finish with two open questions: *"What was the most confusing moment?"* and *"Is anything you'd need for your real job missing?"*

---

## Part 4: does it solve the problem?

Tick these from what you saw in the sessions, not from reading the code. Each line is a requirement or a team decision.

| # | Must be true | Requirement | Seen in |
| --- | --- | --- | --- |
| P1 | The Zamtel-Admin sees, on one page, what needs action (held, failed, overdue, referred, flags) and can reach each one | flows.md "Payments dashboard" | Z3, Z4 |
| P2 | Nobody at Zamtel approves or declines financing; the partner's decision and reason are shown, and the partner is never named | TD-04 | Z7 |
| P3 | A held payout is released only by the Zamtel-Admin, with a reason, and the waiting money then goes out | FR-I-008 | Z4, Z5, R8 |
| P4 | A failed payout leg can be retried and is never paid twice | flows.md "Payout fails" | Z6 (retry shows when a leg fails) |
| P5 | Buyer accounts can be created; supplier and buyer accounts suspended and reactivated with a reason; admin accounts can't be changed | FR-A-007 | Z8, Z9 |
| P6 | The ZRA-Admin can confirm or reject TPINs and set compliance; a non-compliant supplier can't get new financing | TD-06 | R5 (and the 000128 decline) |
| P7 | VAT set aside and VAT paid per supplier, with late payers, and a clear note that the wallet isn't the tax liability | BR-07, flows.md "VAT" | R2, R6 |
| P8 | A credit note after financing freezes the invoice, shows the recalculated figures, and the ZRA-Admin decides; nothing already paid is reversed | FR-I-005 | R7 |
| P9 | Unusually large invoices are flagged for review, not rejected, with the reason shown | FR-I-006, FR-I-010 | R3, R4 |
| P10 | Both admins can read the audit log and check that the hash chain is intact | FR-M, roles-and-auth.md | Z10, R9 |
| P11 | No screen lets an admin type or change an amount | roles-and-auth.md | All |
| P12 | Every simulated figure carries the SIMULATION label | flows.md "Testing" | All |
| P13 | Each role sees only its own screens; suppliers and buyers can't use the dashboards | flows.md "Testing" | Edge checks, R8 |

A requirement is **met** when every participant who tried it succeeded. **Partly** means it works but some participants needed more than one try or a hint. **Not met** means it's impossible, or participants failed.

---

## Recording and reporting

**Session log** (one row per task per participant):

| Participant | Role | Task | Done? (yes / with difficulty / no) | Time | Ease (1–7) | What they said / did |
| --- | --- | --- | --- | --- | --- | --- |

**Problems** (one row per distinct problem, however many participants hit it):

| # | Screen | Problem | Seen by | Severity | Suggested fix |
| --- | --- | --- | --- | --- | --- |

Severity:

- **Critical:** the task can't be done, or a wrong action is likely (for example, believing money moved when it didn't).
- **Major:** done only with difficulty, or by most participants after a wrong turn.
- **Minor:** slows people down or confuses briefly.
- **Cosmetic:** wording or layout.

**Fix Critical and Major problems before the demo**, then re-test those tasks with 1 or 2 new participants. Raise each one as an issue (or a `frontend-<task>` branch) linked to the problem number.

Done means:

- Parts 1 and 2 pass.
- Every task has at least 80% success.
- The average ease is at least 5 of 7.
- The SUS score is at least 75.
- Every line in Part 4 is **met**.

---

## Known gaps before testing

These are already known. Note them if participants hit them, but they aren't new findings.

- **The mobile app can't add invoices**, so the supplier half of the story can't be done in the app yet (the seed script stands in). It's the biggest gap for the end-to-end demo.
- **No TPIN is "Pending review" in the seed.** A non-compliant TPIN signs up as verified/non-compliant, so the Confirm/Reject buttons only show for a business whose ZRA check couldn't complete.
- **The referred request (000127) moves to approved on its own**, about 2 to 5 minutes after the seed. Run Z7 early, or re-seed.
- **No CORS on the API**, so the deployed web app needs a proxy (see `web/README.md`).
- **"Set your PIN" with a non-admin email** creates a pending supplier sign-up on the server before the app refuses it. Harmless, but it shows up in Accounts.
- The supplier insights `estimate` label and the Virtual Assistant are not built (the e2e `todo`s).
