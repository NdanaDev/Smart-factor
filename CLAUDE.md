# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Smart-Factor is buyer-confirmed invoice finance on ZRA Smart Invoice data. All ZRA VSDC, lender and Zamtel Money integrations are **simulations**.

## Where the code is

`main` holds the docs and only an early `mock-services/vsdc/`. The working code is on two long-lived branches, and some working branches (such as `frontend-emmd`) carry both sets:

| Branch | Contains |
| --- | --- |
| `backend` | `api/`, `database/`, `rules-engine/`, `buyer-verification/`, `mock-services/{vsdc,lender,zamtel}/`, `e2e/`, `docker/`, `render.yaml` |
| `frontend` | `mobile/` (Flutter), `web/` (React admin dashboards) |

Run `ls` first to see what the current checkout has. To read a missing folder without switching, use `git show origin/backend:<path>` or `git ls-tree -r --name-only origin/backend`. Each package has its own README with more detail than this file. The docs on `backend` and `frontend` can lag behind `main`, so read specs from `main`.

## Commands

A root `Makefile` wraps the common tasks (`make` lists them): `make start` for the database, backend and web app together, `make up` / `down` / `logs` for the Docker stack, `make dev` for the services on the host, `make test-unit`, `test-api`, `test-e2e` (the last two start their own throwaway Postgres; run `make install` first). It needs the combined backend and frontend checkout for all targets.

There is no root package; the commands below run inside each package. Backend packages are plain Node ES modules tested with `node:test` and have no lint step.

Backend packages:

```bash
# No dependencies, no database: rules-engine, buyer-verification, mock-services/{vsdc,lender,zamtel}
npm test
node --test test/rules.test.js                       # one file
node --test --test-name-pattern="settle"             # by test name

# Whole stack (Postgres, API :4000, VSDC :4001, lender :4002, Zamtel :4003)
cd docker && cp .env.example .env && docker compose up --build     # Postgres on host port 5433

# database/ (needs .env)
npm run db:up && npm run migrate && npm run seed     # Postgres on 5432
npm run db:reset
npm test                                             # builds and drops throwaway databases

# api/ (needs .env; JWT_SECRET of 32+ characters; see below for the mocks)
npm start
npm test                                             # *.db.test.js are skipped without TEST_DATABASE_URL
TEST_DATABASE_URL=postgres://... node --test test/buyer.db.test.js
npm run job -- credit-notes                          # also lender-follow-up, payout-retry, overdue, audit-chain, vat-reminder

# e2e/ (run npm ci in api, database and the other imported packages first)
TEST_DATABASE_URL=postgres://... npm test
```

To run the backend without Docker, start Postgres (`database/`), then each of these in its own terminal:

```bash
cd mock-services/vsdc && npm start                                    # :4001
cd mock-services/lender && npm start                                  # :4002
cd mock-services/zamtel && ZAMTEL_CALLBACK_SECRET=<secret> npm start  # :4003; exits without it
cd api && npm start                                                   # :4000
```

`ZAMTEL_CALLBACK_SECRET` is blank in `api/.env.example`. Set it in `api/.env` to the same value the Zamtel mock gets, or the API refuses the mock's callbacks.

`TEST_DATABASE_URL` must point at a migrated, seeded, throwaway database: tests write and delete data.

Apps:

```bash
cd mobile
flutter pub get
flutter analyze --no-fatal-infos                     # what CI runs
flutter test                                         # or flutter test test/buyer_flow_test.dart
flutter run --dart-define=USE_MOCK_AUTH=true         # no backend; every code is 123456
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000/api/v1    # Android emulator

cd web
npm run dev          # :5173, proxies /api/v1 (VITE_API_TARGET overrides the backend)
npm run typecheck
npm test             # vitest; one file: npx vitest run src/lib/format.test.ts
npm run build
```

CI: `.github/workflows/backend.yml` and `mobile.yml` (each is on its own long-lived branch; combined branches have both). `web/` has no workflow.

## Architecture

- **Clients:** one Flutter app (suppliers and buyers, plus admin homes) and a React web app for the two admin roles. Neither touches the database or calculates money; both call `/api/v1`.
- **API:** one Express process for auth and app routes, layered route → zod validation → service → repository (the only SQL) or client (HTTP to the mocks). Background jobs in `api/src/jobs/` run in the same process.
- **`rules-engine/`** is the only place money is calculated. Decimal strings in and out, BigInt ngwee inside, integer ngwee (`bigint`) in the database. `fixtures/worked-example.json` holds the shared expected figures used across modules and e2e.
- **`buyer-verification/`** holds the buyer's verification and decision rules; the API wraps it.
- **Cross-package imports:** `api/` imports `rules-engine/` and `buyer-verification/` by relative path. After changing either one's exports or behaviour, run the `api/` tests too.
- **PostgreSQL enforces invariants too** (figures that add up, one live financing per invoice, append-only history, the hash chain), so a rule change may need a new migration as well as code. Never edit a merged migration: the runner checks checksums.
- **Audit and notifications:** the database computes the audit hash chain, and notifications are generated from audit events in the same transaction (`api/src/lib/notify.js`).
- **Mocks** answer the lender and Zamtel flows asynchronously (Zamtel by signed callback).
- **Deployment:** every push to `backend` redeploys the Render demo (`docs/deployment.md` on that branch).

Rules every API endpoint follows:

1. Identity (user, business, role, buyer TPIN) comes from the token, never the request body.
2. Money comes only from `rules-engine/`.
3. State changes go only through `transition()` (`api/src/lib/transitions.js`), which locks the row and writes the status history and audit event in one transaction.
4. External calls never assume success: a timeout or 5xx means pending or failed.
5. Money-moving requests are idempotent (`Idempotency-Key` or provider reference).

## Domain rules

- Invoice amounts come from the VSDC record, never from user input.
- No financing without a verified invoice and a buyer commitment, and never twice on one invoice.
- Credit notes are detected, not blocked: freeze, recalculate, alert, review. Flags start a review and are not proof of fraud.
- The lender is repaid first from escrow and is **never named to users**.
- VAT goes to a ring-fenced VAT wallet that only pays VAT.
- Simulated data is labelled: `X-Simulation` on mock responses, `"simulated": true` from the API, a visible SIMULATION badge on screens.
- Only synthetic TPINs, invoices and phone numbers.

## Specs

- `docs/api-contract.md`: shared fields (`snake_case`), the error shape `{ "error": { "code", "message" } }`.
- `docs/financing-design.md`, `docs/flows.md`, `docs/roles-and-auth.md`, `docs/sequence-diagrams.md`, `docs/backend-design.md`.
- If documents disagree: `roles-and-auth.md` wins on roles and the database/login stack, then the Requirements Specification, then the Feature Dependencies document (both in `docs/requirements/`).
- The concept brief's original model (Day-0 buyer escrow, VAT paid straight to ZRA, Zamtel as lender) is superseded; see the README table.

## Workflow

- Never push to `main`, `frontend` or `backend`. Branch from `frontend` or `backend` and open the pull request back into it; docs-only pull requests go into `main`. Only the team leader merges into `main`.
- Name task branches `backend-<task>` or `frontend-<task>` with a **hyphen** (`docs/BRANCHES.md`). The slash form still shown in `README.md` and `CONTRIBUTING.md` cannot be pushed.
- Changes to `README.md`, `CONTRIBUTING.md`, `.github/`, `scripts/`, `docs/api-contract.md` or `docs/requirements/` need the team leader's approval first. Don't decide the README's open decisions (DEC-01 to DEC-07) in a pull request.
- Keep pull requests to one screen, endpoint or rule. Commit prefixes: `feat:`, `fix:`, `test:`, `docs:`, `chore:`.
- Rules engine changes require tests.
