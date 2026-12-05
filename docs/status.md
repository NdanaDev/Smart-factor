# Where we are, and how it should work

**As of 5 December 2026.** For each part of Smart-Factor: how it is **now**, how it **should** work for the demo and ZRA's testing, and **what closes the gap**, with an owner and a priority. Screen by screen detail is in [screens.md](screens.md).

**Priority:** **P1** needed for the demo · **P2** should have · **P3** after the hackathon.

## In one paragraph

The whole story works end to end on a real phone against the deployed backend: a supplier adds a ZRA-verified invoice, the buyer confirms and commits, the supplier gets paid early (K80,000 on a K116,000 invoice, K16,000 of it set aside for VAT), pays VAT, the buyer pays into the Zamtel escrow, and the lender is repaid first and the supplier gets the rest. The backend, database, rules engine, mocks, CI and admin web dashboards are built. What's left is mostly **demo readiness** (real email codes, the web dashboards online, a clean demo database, a release build of the app), a few **missing screens** (notifications, insights, the buyer's payment calendar, QR scanning), the **assistant** (not decided), and **team housekeeping** on the new repo.

---

## 1. Team and repository

| Now | Should be | To do | Owner | P |
| --- | --- | --- | --- | --- |
| The team moved to **`NdanaDev/Smart-factor`** (public). Kelvin and Kondwani are collaborators; **George's invite isn't accepted**; **Rhoda isn't invited** (username unknown). | Everyone works in the new repo. | George accepts the invite; Ephraim invites Rhoda; everyone runs `git remote set-url origin https://github.com/NdanaDev/Smart-factor.git`. | Ephraim, George, Rhoda | P1 |
| `backend` and `frontend` take **direct pushes**; `main` takes only PRs with a teammate's approval. Written down in PR **#3**, **not merged yet**. | The rules are in `CONTRIBUTING.md` on `main`. | A teammate approves #3. | Kelvin or Kondwani | P1 |
| `main` still has the docs only: **none of the app or backend code is on `main`**. | `main` is the version ZRA and the judges see. | PRs `backend` → `main` and `frontend` → `main`, approved, once the demo build is final. | Ephraim (+1 approval) | P1 |
| CI runs on every push and PR, but isn't **required** for merging. | A red run is fixed before anyone builds on it. | Keep CI green; make it required later with an always-running summary check. | Everyone | P2 |
| The old repo `5054/Smart-factor` still exists with stale code and open PRs. Old branches `deploy/render` and `docs/task-branch-hyphens` remain in the new repo. | One source of truth. | Archive the old repo (George); delete the two branches once nobody needs them. | George, Ephraim | P2 |

## 2. Deployment

| Now | Should be | To do | Owner | P |
| --- | --- | --- | --- | --- |
| **Backend on Render** (free) at <https://smart-factor-backend-oqeo.onrender.com>, from the new repo's `backend` branch, redeploying on every push. | Same. | — | Ephraim | done |
| The free server **sleeps after ~15 min**; the first request takes up to ~50 s. The app waits up to 60 s. | Instant during the demo. | Open `/api/v1/health` a minute before presenting; or move to a paid instance for demo day. | Whoever presents | P1 |
| The free **database expires 30 days** after creation (early January 2027). | It lasts until judging is over. | Upgrade it, or recreate it before it expires. | Ephraim | P1 |
| **George's old Render service** (`smart-factor-backend.onrender.com`) still runs the old repo. | One backend address. | George deletes it. | George | P2 |
| The **web dashboards** are online at <https://smart-factor-web.vercel.app> (Vercel; `/api/*` is passed on to the Render backend, so no CORS). Deployed by hand from a PC. | Same, redeploying on every push to `frontend`. | In Vercel: Settings → Environments → Production → branch `frontend`. | Ephraim | done |
| The **app** is installed from a debug build over USB. | Testers install a release APK. | `flutter build apk --release --dart-define=API_BASE_URL=https://smart-factor-backend-oqeo.onrender.com/api/v1`, share the APK. | Ephraim | P1 |

## 3. Sign-up and sign-in

| Now | Should be | To do | Owner | P |
| --- | --- | --- | --- | --- |
| **Dev codes are on**: email and SMS codes are shown on screen; **no email is actually sent** (no SMTP set). | As decided: a **real email code** for ZRA's testers, the **SMS through the Africa's Talking sandbox** (simulated), and ZRA told so in advance. | Add `SMTP_URL` on Render (e.g. a Gmail app password), then `AUTH_DEV_CODES=false` and `NODE_ENV=production` for the demo. | Ephraim | P1 |
| Admins are seeded (`zamtel.admin@…`, `zra.admin@…`) and set their PIN with an email code. | Same; real admin emails for the demo. | Decide the demo admin emails, or keep the test ones. | George | P2 |

## 4. Invoices and buyers

| Now | Should be | To do | Owner | P |
| --- | --- | --- | --- | --- |
| **Add invoice** works by typing the Mark ID; checked with the (simulated) ZRA VSDC; every rejection has a clear reason. | Also by **scanning the invoice's QR code**. | Camera plugin + QR screen. | George | P2 |
| Buyer reviews, confirms, commits, disputes, asks a question, **pays**. | Plus a **payments-due calendar**. | Screen on `GET /buyer/payments-due` (API ready). | Kelvin | P2 |
| No **notifications** screen in the app (API ready, admins have one on the web). | Suppliers and buyers see "your buyer confirmed", "advance paid", "payment due". | Screen on `GET /notifications`. | Kondwani | P2 |

## 5. Financing, wallets and settlement (Module 3)

| Now | Should be | To do | Owner | P |
| --- | --- | --- | --- | --- |
| **Works end to end**: quote, consent, lender decision, Day-1 payouts, buyer payment into escrow, lender repaid first, supplier paid the rest, settled only if the records reconcile. Pay VAT and change payout wallet (with the hold rule) work. | Same. | — | Ephraim | done |
| A settlement that **doesn't reconcile** stays open with a flag, but nothing moves it on after a person checks it. | A Zamtel-Admin **re-check** that runs the reconciliation again and settles only if it now balances (never "settle anyway"). | `POST /admin/settlements/{id}/recheck` + a button on Escrow & settlement. | Kelvin | P3 |
| Migration **005** (TRUNCATE guards, ordered transition times) was closed without merging; the code no longer depends on it. | History tables refuse TRUNCATE. | Decide: re-open as a new migration, or drop. | Ephraim, George | P3 |

## 6. Admin dashboards (web)

| Now | Should be | To do | Owner | P |
| --- | --- | --- | --- | --- |
| Zamtel-Admin and ZRA-Admin dashboards built (React): payments, lending queue, escrow, holds, accounts, compliance, VAT oversight, credit-note reviews, flags, audit log. Online at <https://smart-factor-web.vercel.app>. | Same. | — | Kondwani | done |
| On a Windows PC the dev server fails with "Cannot find native binding" (the lockfile was made on another OS). | `npm ci` works everywhere. | Regenerate `web/package-lock.json` so it lists every platform's binding, or note `npm i --no-save @rolldown/binding-win32-x64-msvc@<version>`. | Kondwani | P2 |

## 7. Intelligence (Module 4)

| Now | Should be | To do | Owner | P |
| --- | --- | --- | --- | --- |
| **Insights** API (receivables, expected receipts, VAT due, hints) exists; **no screen**. | Supplier and buyer see their insights and hints, every estimate labelled. | Insights screen in the app. | Kondwani | P2 |
| **Assistant**: a placeholder tab; **not built**. | Answers questions from approved content and the user's own data; never approves, pays or decides tax (FR-J). | **Team decision first**: which model/provider, approved answers vs free text. Then build. | George + Kondwani | P2 |
| Review flags (credit note after advance, wallet change, unusual value, reconciliation mismatch) raised and shown to admins. | Same. | — | Kondwani | done |

## 8. Testing

| Now | Should be | To do | Owner | P |
| --- | --- | --- | --- | --- |
| CI: rules engine, buyer-verification, mocks, database, API (≈300 tests), end-to-end demo story; app analyse + 74 tests. All green. | Same, on every change. | Keep it green. | Everyone | done |
| End-to-end on a phone against Render: steps 1–4 passed; **one bug found and fixed** (Home didn't refresh after accepting an offer). Steps 5–7 (Pay VAT, buyer pays, settled) still to run. | The full story passes on a phone and on the web dashboards. | Finish the run; repeat it on a clean database before the demo. | Ephraim, Rhoda | P1 |
| QA test plan exists (`docs/testing/`). | Rhoda runs it against the deployed system and records defects. | Run it on Render + the release APK. | Rhoda | P1 |

## 9. Demo day checklist

1. **A week before:** clean Render database (recreate it, or a new demo pair), release APK built against Render, web dashboards online, real email codes on, dev codes off.
2. **The day before:** full story on two phones (supplier, buyer) and both admin dashboards; audit chain check passes.
3. **An hour before:** open the health check to wake the server; sign in on every device once.
4. **During:** follow [screens.md, "The demo story through the screens"](screens.md#the-demo-story-through-the-screens). Every screen is labelled SIMULATION; say so.
