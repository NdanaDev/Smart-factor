# Contributing

The repo is [`NdanaDev/Smart-factor`](https://github.com/NdanaDev/Smart-factor). The **team leader (George, @5054)** still decides scope and the open decisions in the README; the branches and what GitHub enforces are in [docs/BRANCHES.md](docs/BRANCHES.md).

## The rules in short

1. **Push your work straight to `backend` or `frontend`.** No pull request or approval needed there.
2. **`main` is locked.** Changes reach it only through a pull request from `backend` or `frontend` that **a teammate approves** (never your own).
3. **Pull before you push**, and run the tests for what you changed.
4. **If CI goes red, fix it first**: everyone else is pulling that branch.
5. **Never force-push**, and never commit secrets or real data.

## Daily routine

```bash
git checkout backend                 # or frontend
git pull origin backend              # 1. get everyone's latest work
# ...make your change...
npm test                             # 2. in the package you changed (flutter test for the app)
git add <files>
git commit -m "feat: ..."            # 3. short label, see below
git pull origin backend              # 4. again, in case someone pushed meanwhile
git push origin backend              # 5. CI checks it within a few minutes
```

If the push is rejected because someone pushed first: `git pull origin backend`, fix any conflict, run the tests again, push.

## Getting to `main`

When a feature works end to end:

```bash
gh pr create --base main --head backend --title "release: ..."   # or --head frontend
```

Then ask any teammate to approve it, and merge once approved and CI is green.

## Commit messages

`<type>: short description`, with a type from `feat`, `fix`, `test`, `docs`, `chore`, `refactor`, `ci`:

```
feat: add QR scanner to add-invoice screen
fix: correct VAT wallet balance after credit note
test: cover Day-60 settlement split
docs: update demo script
chore: bump dependencies
```

## Never commit

- **Secrets:** `.env` files, passwords, API keys, the JWT secret. They are git-ignored; never force-add them. Each `.env.example` lists the names; get values from the teammate who set them up.
- **Real data:** only the synthetic SIMULATION data (demo TPINs `1000000001` and so on). No real taxpayers, people, phone numbers or money.
- **Video files:** share recordings through the team Google Drive folder.

## Code rules that stay

- **Money is calculated only in `rules-engine/`.** The API and the app never do their own arithmetic on amounts.
- **Simulated screens show the SIMULATION badge**; mock responses say so.
- **Database changes are new numbered migrations** in `database/migrations/`; never edit one that has been pushed.
- **The lender is never named** to users (TD-04).
- Rules-engine and API changes come with tests.

## Docker housekeeping

The whole backend runs with one command (see [docker/README.md](docker/README.md)):

```bash
cd docker
docker compose up --build      # start, rebuilding after you pull
docker compose down            # stop (data kept)
docker compose down -v         # stop and wipe the database: use when things act strangely
docker system df               # how much disk Docker uses
```
