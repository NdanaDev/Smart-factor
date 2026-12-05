# Contributing

## Who decides what

The **team leader (George, @5054)** decides scope, branch structure, workflow, tooling and the open decisions in the README.

- Want to change the README, this file, anything in `.github/` or `scripts/`, or the branch setup? **Open an issue first** and wait for the team leader's go-ahead. Pull requests that change these without approval will be closed.
- Changes to `docs/api-contract.md` or `docs/requirements/` need the team leader's approval and should be discussed with the module owners they affect.

## Rules everyone follows

- **Never push directly to `main`, `frontend` or `backend`.** All three are protected.
- App work (`mobile/`): branch from `frontend` as `frontend/<task>`, and open the pull request into **`frontend`**.
- Server work (`rules-engine/`, `mock-services/`, database, auth API): branch from `backend` as `backend/<task>`, and open the pull request into **`backend`**.
- Only the team leader merges `frontend` and `backend` into `main`. Docs-only pull requests go straight into `main`.
- A pull request is merged after one teammate approves it (not the author) and Rhoda has tested it.
- Bug fixes use the same pattern, e.g. `backend/fix-tpin-check` or `frontend/fix-otp-timer`.
- Keep pull requests small (one screen, one endpoint or one rule at a time).
- Resolve every review comment before merge.
- No video files in Git; share recordings through the team Google Drive folder.

## Commit messages

Use a short type prefix:

```
feat: add QR scanner to add-invoice screen
fix: correct VAT wallet balance after credit note
test: cover Day-60 settlement split
docs: update demo script
chore: bump dependencies
```

## Before opening a pull request

- [ ] Code builds and runs locally
- [ ] Tests pass (rules engine changes must include tests)
- [ ] No secrets, API keys, `.env` files or real taxpayer data committed
- [ ] Simulated screens show the "SIMULATION" badge
- [ ] Branch is up to date with `frontend` or `backend`
- [ ] Target branch is `frontend` or `backend` (docs-only: `main`)

## Daily routine

```bash
git fetch origin
git checkout -b backend/<task> origin/backend      # or frontend/<task> origin/frontend
# ...work...
git merge origin/backend      # keep your branch current
git add -A && git commit -m "feat: ..."
git push -u origin backend/<task>
```

When the task is ready, open a pull request from your task branch into `backend` (or `frontend`) and request a review from any teammate. The task branch is deleted after it is merged.
