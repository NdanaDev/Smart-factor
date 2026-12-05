# Branch structure

> **Status: in use.** Proposed by Ephraim. `frontend` and `backend` have been created from the existing branches (see [Where existing work moved](#where-existing-work-moved)). The old `develop`, `feature/*` and `test/qa` branches are kept until the team leader confirms they can be deleted.

## The idea

Three long-lived branches instead of eight: one for the app, one for the server side, and `main` for deployment.

```
frontend ──┐
           ├──→ main  (deployment)
backend ───┘
```

| Branch | What goes in it | Who works in it |
| --- | --- | --- |
| `main` | Deployed, working app only. The version ZRA and the judges see. | Team leader merges only |
| `frontend` | The Flutter app (`mobile/`): every screen, for every module | George, Kelvin, Ephraim, Kondwani (their screens) |
| `backend` | `rules-engine/`, `mock-services/` (ZRA VSDC, lender, Zamtel Money: escrow, payments), PostgreSQL (database), auth API, audit log | Kelvin, Ephraim, Kondwani |

## How work reaches `main`

Several people share `frontend` and `backend`, so nobody pushes to them directly. Each piece of work gets a short-lived branch that is deleted after merging:

```
frontend-<task>  →  pull request  →  frontend  ┐
                                               ├→  pull request  →  main
backend-<task>   →  pull request  →  backend   ┘   (leader only,
                                                    Rhoda has tested)
```

Examples:

| Task branch | Merges into |
| --- | --- |
| `frontend-signup` | `frontend` |
| `frontend-buyer-confirm` | `frontend` |
| `frontend-financing-offer` | `frontend` |
| `backend-rules-engine` | `backend` |
| `backend-mock-zamtel` | `backend` |
| `backend-audit-log` | `backend` |

> **Why a hyphen?** Git can't create `backend/<task>` while a branch called `backend` exists (GitHub refuses the push: *cannot lock ref*). Docs branches can keep `docs/<topic>`, because there is no `docs` branch.

1. Branch from `frontend` or `backend`, named `frontend-<task>` or `backend-<task>` (a hyphen, not a slash).
2. Keep it small: one screen, one endpoint or one rule.
3. Open a pull request into `frontend` or `backend`. Any teammate can approve it (not your own).
4. Rhoda tests `frontend` and `backend` together before a release.
5. The team leader merges into `main` to deploy.

`main`, `frontend` and `backend` are protected: no direct pushes, every merge needs one approval from any teammate.

## Where existing work moved

| Old branch | Now in | Status |
| --- | --- | --- |
| `feature/auth-supplier` (Flutter app, login screens) | `frontend` | Merged |
| `develop` + `feature/buyer-verification` (mock ZRA service) | `backend` | Merged |
| `feature/financing-settlement` (rules engine money arithmetic) | `backend` | Merged |
| `feature/intelligence-oversight` | `backend` / `frontend` | No code; nothing to move |
| `test/qa` | Test plans in `docs/testing/` on `main` | No code; nothing to move |
| `docs/assign-owners` | `main` | Already merged (#4) |

`frontend` starts from `main` + `feature/auth-supplier`. `backend` starts from `develop` + `feature/financing-settlement` + `main`. Old branches are deleted **only after** the team leader confirms, so nothing is lost.

## Docs and tests

- **Docs** (`docs/`, README): pull request straight into `main`, approved by any teammate.
- **Tests** live next to the code they test: Flutter tests in `frontend`, rules-engine and mock-service tests in `backend`.

## Still to do on GitHub (repo admin)

- Run `scripts/protect-branches.sh 5054/Smart-factor` to protect `frontend` and `backend` and drop the `develop` rule.
- Delete the old branches listed above once the team leader confirms.
- The default branch stays `main`.
