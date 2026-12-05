# Smart-Factor admin web

The web dashboards for the **Zamtel-Admin** and the **ZRA-Admin** (docs/roles-and-auth.md, docs/backend-design.md §3.4–3.5), built with React, TypeScript and Vite. Suppliers and buyers use the Flutter app in `mobile/`; a supplier or buyer who signs in here is signed out again.

> **Prototype notice:** the ZRA VSDC, lender and Zamtel Money data behind these screens are **simulations** (marked SIMULATION). Don't use real taxpayer data, money or credentials.

What every screen does: [docs/screens.md](../docs/screens.md).

## Run it

Requires Node.js 20+ and the backend API (`api/` on the `backend` branch, or `docker compose up`).

```bash
cd web
npm install
cp .env.example .env      # optional: VITE_API_TARGET if the API isn't on http://localhost:4000
npm run dev               # http://localhost:5173
```

The dev server proxies `/api/v1` to the API, so the browser sees one origin and the API needs no CORS settings. To use the deployed backend instead: `VITE_API_TARGET=https://smart-factor-backend-oqeo.onrender.com npm run dev`.

```bash
npm run typecheck
npm test                  # unit tests (vitest)
npm run build             # dist/, served as static files
```

**Deploying the build** on another origin than the API needs either a reverse proxy that sends `/api/v1` to the API (simplest), or `VITE_API_BASE_URL=https://…/api/v1` at build time **and** CORS for that origin on the API, which it doesn't have yet.

**Live:** <https://smart-factor-web.vercel.app> (Vercel project `smart-factor-web`, Root Directory `web`).

**On Vercel:** `vercel.json` is that reverse proxy. Deploy from the repository root with `npx vercel deploy --prod` (`.vercelignore` uploads only `web/`), or connect the repository with **Root Directory** `web` and production branch `frontend`. `/api/*` is passed on to the Render backend by Vercel's servers, so the browser only ever talks to the Vercel address and the API needs no CORS. Other paths fall back to `index.html`. If the backend moves, change the address in `vercel.json`.

## Signing in

Admins never sign up. Two are seeded: `zamtel.admin@smart-factor.test` and `zra.admin@smart-factor.test`. More are added under **Accounts → Add Zamtel-Admin / Add ZRA-Admin**. The new admin gets **your** role, so each institution adds its own people (`POST /admin/admins`).

- **First time:** "First time here? Set your PIN" → email code → choose a 4-digit PIN. With `AUTH_DEV_CODES=true` on the API, the code is shown on screen.
- **After that:** email + PIN. 5 wrong PINs lock the account for 15 minutes.

The access token (15 minutes) is kept in memory only, and the refresh token in `sessionStorage`: a reload keeps you signed in, and closing the tab signs you out. A suspended account is signed out at once.

## Screens

| Menu | Zamtel-Admin | ZRA-Admin | API |
| --- | --- | --- | --- |
| Dashboard / Overview | Payments dashboard, "act on these" | Oversight totals | `GET /admin/zamtel/dashboard` · `GET /oversight` |
| Lending queue | Read-only | Read-only | `GET /admin/lending-queue` |
| Escrow & settlement | Retry a failed payout leg | Read | `GET /admin/escrow/collections`, `GET /admin/settlements/{id}`, `POST /admin/settlement-legs/{id}/retry` |
| Held payouts | Release with a reason | — | `GET /admin/payout-holds`, `POST /admin/payout-holds/{wallet_id}/release` |
| TPINs & compliance | — | Confirm or reject TPINs, set compliance | `GET`/`PATCH /admin/zra/businesses` |
| VAT oversight | — | Set aside vs paid, late suppliers | `GET /oversight/vat` |
| Credit-note reviews | — | Continue or adjust; run the check now | `GET`/`POST /admin/zra/credit-note-reviews`, `POST /admin/zra/credit-note-check` |
| Flags | Payment flags | All flags | `GET /flags`, `GET /flags/{id}`, `POST /flags/{id}/outcome` |
| Accounts | Create buyers, suspend, reactivate; add Zamtel-Admins | Read; add ZRA-Admins | `GET`/`POST`/`PATCH /admin/users`, `POST /admin/admins` |
| Audit log | Read, check the chain | Read, check the chain | `GET /audit`, `GET /audit/verify` |
| Notifications | Own role's | Own role's | `GET /notifications`, `POST …/read`, `POST /notifications/read-all` |

Rules the screens follow:

- **The lending queue is read-only.** The licensed financing partner decides (TD-04), and it is never named.
- **No amounts are typed or calculated here.** Every figure comes from the API (the rules engine), shown as it comes.
- **Every admin action needs a reason**, which the API keeps in the audit log.
- Resolving a flag records the review only. Unfreezing an invoice and releasing a payout have their own screens.

## Layout

```
web/src/
  lib/          api client, session (auth.tsx), hooks, formatting, API types
  components/   layout + side menu, shared UI, reason dialog, payout legs
  pages/        Login, zamtel/, zra/, shared/ (pages both admins open)
```
