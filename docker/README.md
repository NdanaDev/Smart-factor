# The backend in Docker (one command)

Runs everything the app needs: PostgreSQL, the API, and the SIMULATION mocks (ZRA VSDC, licensed lender, Zamtel Money). Migrations and demo data are applied on every start. Use it when working on the app or for the demo; to work **on** the backend, run the packages directly as their READMEs describe.

```bash
cd docker
cp .env.example .env        # once: then replace every value with your own (never commit .env)
docker compose up --build   # first time, or after pulling backend changes
docker compose up -d        # later: start in the background
docker compose logs -f backend
docker compose down         # stop (data is kept)
docker compose down -v      # stop and wipe the database
```

| What | Where |
| --- | --- |
| API | `http://localhost:4000/api/v1` (Android emulator: `http://10.0.2.2:4000/api/v1`) |
| Mock VSDC · lender · Zamtel | ports 4001 · 4002 · 4003 |
| PostgreSQL | `localhost:5433`, user `smartfactor`, password from `.env` |

Then run the app from `mobile/` on the `frontend` branch: `flutter run` (or with `--dart-define=API_BASE_URL=...` for the emulator).

## How it fits together

| Container | Runs |
| --- | --- |
| `db` | PostgreSQL 16 (data in the `db-data` volume) |
| `backend` | `run-all.mjs`: waits for the database, runs `database` migrations and seed, then starts the three mocks and the API. Logs are prefixed `[api]`, `[vsdc]`, `[lender]`, `[zamtel]`, `[migrate]`, `[seed]`. If one stops, the container stops |

- `AUTH_DEV_CODES=true` by default: sign-up codes come back in API responses (`dev_code`), so screens can be tested without email or SMS. Development only.
- `AUTH_DEV_ADMIN_CODES=true` by default here (local only): the seeded admins' codes come back too, so the admin screens can be tried. Set it to `false` on any server other than your own machine.
- Zamtel's callbacks go to the API inside the container; both use `ZAMTEL_CALLBACK_SECRET` from `.env`.
- PostgreSQL uses port 5433 so it doesn't clash with `database/docker-compose.yml` (5432).
- After pulling backend changes, use `--build` so the image picks them up.

## Demo: credit note after financing

The mock VSDC's seeded credit note (`ZRA-MK-000126`) exists from the start, so that invoice can't be financed first. To show the whole story live:

1. In the app, take **ZRA-MK-000123** to Day 1: the supplier adds it, the buyer confirms and commits, the supplier accepts the offer. The financing shows **Awaiting buyer payment**.
2. The supplier "issues a credit note in ZRA" (the mock's demo endpoint):

   ```bash
   curl -X POST http://localhost:4001/vsdc/demo/credit-notes -H 'Content-Type: application/json' \
     -d '{ "original_mark_id": "ZRA-MK-000123", "net_amount": "10000.00", "vat_amount": "1600.00" }'
   ```

3. The ZRA-Admin runs the credit-note check now instead of waiting for 06:30: `POST /api/v1/admin/zra/credit-note-check` (or `docker compose exec backend node api/src/jobs/run.js credit-notes`). The invoice is **frozen**, the financing **on hold**, the exposure recalculated (K104,400 left; K8,000 over-advanced; K1,600 of VAT no longer needed) and a `CREDIT_NOTE_AFTER_ADVANCE` flag raised for the ZRA-Admin.
4. The ZRA-Admin reviews it (`/admin/zra/credit-note-reviews`, #54): **continue** as invoiced, or **adjust** so the buyer pays the reduced amount. Either way the invoice unfreezes and settles.

Restarting the backend forgets demo credit notes (they live in the mock's memory).

## Checking the stack end to end

With the stack up on a fresh database (`docker compose down -v`, then `up`), the demo story runs against it over HTTP:

```bash
cd e2e
E2E_API_URL=http://localhost:4000/api/v1 E2E_VSDC_URL=http://localhost:4001 npm test
```

See [`e2e/README.md`](../e2e/README.md) for the full suite (it can also start its own stack).
