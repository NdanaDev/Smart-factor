# Branch structure

> **Status: in use** in [`NdanaDev/Smart-factor`](https://github.com/NdanaDev/Smart-factor), where the team moved from `5054/Smart-factor` on 4 December 2026 (agreed with the team leader). The rules below are what GitHub enforces there. How to work day to day is in [CONTRIBUTING.md](../CONTRIBUTING.md).

## The three branches

```
backend  ──┐   anyone pushes directly
           ├──→  main   locked: pull request + one teammate's approval
frontend ──┘   anyone pushes directly
```

| Branch | What goes in it | Who pushes | Rules |
| --- | --- | --- | --- |
| `backend` | `api/`, `database/`, `rules-engine/`, `buyer-verification/`, `mock-services/` (SIMULATION: ZRA VSDC, lender, Zamtel Money), `e2e/`, `docker/` | **Anyone, directly** | No force-push, can't be deleted |
| `frontend` | The Flutter app (`mobile/`): every screen, for every module | **Anyone, directly** | No force-push, can't be deleted |
| `main` | The finished, working version. What ZRA and the judges see | **Nobody directly** | Pull request only, **one approval from a teammate who isn't the author** (the owner too), no force-push, can't be deleted |

GitHub never lets you approve your own pull request, so every change to `main` is seen by at least two people.

## Who works where

| Person | Module | Mostly pushes to |
| --- | --- | --- |
| George (team leader) | 1. Sign-up, supplier, invoice submission | `frontend` |
| Kelvin | 2. Buyer and invoice verification; most of the API | `backend`, buyer screens on `frontend` |
| Ephraim | 3. Financing, wallets and settlement; database | `backend`, financing screens on `frontend` |
| Kondwani | 4. Admin dashboards, flags, assistant | `frontend`, his API parts on `backend` |
| Rhoda | 5. Testing | `e2e/` on `backend`, app tests on `frontend` |

## Getting to `main`

When a feature works end to end (not for every small change):

1. Open a pull request **from `backend` (or `frontend`) into `main`**.
2. Wait for the CI checks and for **one teammate's approval**.
3. Merge. `main` is now the version to demo.

## Task branches (optional)

For a bigger or riskier change you can still work on your own branch and open a pull request into `backend` or `frontend`, so someone looks at it first. It isn't required there.

- Name it `backend-<task>` or `frontend-<task>`, **with a hyphen**. Git can't create `backend/<task>` while a branch called `backend` exists.
- Docs branches can be `docs/<topic>`: there is no `docs` branch.

## CI

GitHub Actions runs on every push to `backend`, `frontend` and `main`, and on every pull request:

- **Backend** (`.github/workflows/backend.yml`), when backend code changes: the rules engine, buyer-verification and the mocks; the database (migrations on an empty PostgreSQL, then its tests); the API with its PostgreSQL tests; the end-to-end demo story.
- **Mobile** (`.github/workflows/mobile.yml`), when `mobile/` changes: `flutter analyze` and `flutter test`.

A red result on `backend` or `frontend` means everyone pulling now gets broken code: fix it first. The checks aren't required for merging, because each runs only when its part of the code changes.

## History

The team first used `develop` and `feature/*` branches, then `frontend` / `backend` / `main` with every change through a reviewed pull request (`5054/Smart-factor`). Reviews slowed work down, so in the new repo only `main` keeps the review rule.
