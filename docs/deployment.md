# Backend deployment (Render)

The backend from the `backend` branch of [`NdanaDev/Smart-factor`](https://github.com/NdanaDev/Smart-factor) runs on [Render](https://render.com) for the demo, in Ephraim's Render account. Every push to `backend` redeploys it automatically.

> **Moved 4 December 2026.** The first deployment (George's account, `smart-factor-backend.onrender.com`) deployed the old repo `5054/Smart-factor`. It is replaced by this one; the address below is the new service's.

> **Prototype notice:** the ZRA VSDC, lender and Zamtel Money services in this deployment are **simulations**. Don't use real taxpayer data, money or credentials.

## Addresses

| What | URL |
| --- | --- |
| API base (use this in the app) | `https://smart-factor-backend-oqeo.onrender.com/api/v1` |
| Health check | `https://smart-factor-backend-oqeo.onrender.com/api/v1/health` |

The health check returns `"status": "ok"`. It also reports whether the database and the three mock services answer.

Run the app against it:

```bash
flutter run --dart-define=API_BASE_URL=https://smart-factor-backend-oqeo.onrender.com/api/v1
```

## What runs where

| Render resource | What it is |
| --- | --- |
| `smart-factor-backend` (web service, free, Frankfurt) | `docker/backend.Dockerfile`: runs the migrations and demo seed, then starts the API and the SIMULATION mocks (VSDC, lender, Zamtel) |
| `smart-factor-db` (PostgreSQL 16, free, Frankfurt) | The database. The backend reaches it over Render's private network |

`render.yaml` at the repository root describes the same setup as a Render Blueprint, for recreating it.

The settings match local Docker. `AUTH_DEV_CODES=true`, so sign-up codes come back in API responses (`dev_code`) and screens can be tested without email or SMS. This is acceptable only while everything is simulated. Before real users, set `AUTH_DEV_CODES=false` and `NODE_ENV=production`, and add `SMTP_URL` or `AT_USERNAME`/`AT_API_KEY`.

Secrets (`JWT_SECRET`, `ZAMTEL_CALLBACK_SECRET`, `DATABASE_URL`) are set on the service in Render. They are never committed.

## Before a demo

- **The free service sleeps after about 15 minutes without requests.** The first request after that takes about 50 seconds. Open the health check a minute before presenting.
- **The free database expires 30 days after it was created.** Upgrade it, or create a new one and point `DATABASE_URL` at it. Migrations and demo data are applied on the next start.

## Database access for the team

The database is closed to the internet by default: only the backend can connect. Most work doesn't need direct access. Use the API, or run your own copy with `docker compose up` (see [`docker/README.md`](../docker/README.md)). Direct access is for checking or fixing data, for example during QA.

To get direct access:

1. **Send your IP to Ephraim** (who owns the Render account). Open <https://api.ipify.org> and send the number. Home and mobile IPs change, so you may need to send it again later.
2. **Ephraim adds it** in the Render dashboard: **smart-factor-db → Networking → Access Control → Add source**, as `YOUR_IP/32`. Never add `0.0.0.0/0`, which opens the database to the whole internet.
3. **Ephraim sends you the login privately** (a direct message, not a group chat, issue or commit). It is the **External Database URL** from **smart-factor-db → Connections**, or a personal login if one was made for you.
4. **Connect** with pgAdmin, DBeaver or `psql`, pasting the URL.

Rules:

- Never commit or post a database URL or password. Anyone who has one can change or delete all the data.
- Changes to the schema go through migrations in `database/migrations/`, pushed to `backend`, not by hand on the live database.
- When someone leaves the project, remove their IP and their login.

## Redeploying

- **Automatic:** push or merge into `backend` and Render builds and deploys it (about 5 to 10 minutes). CI runs on the same push; if it goes red, fix it, because the deploy goes out anyway.
- **Manual:** in the Render dashboard, open **smart-factor-backend → Manual Deploy → Deploy latest commit**.
- **Logs:** **smart-factor-backend → Logs**. Lines are prefixed `[api]`, `[vsdc]`, `[lender]`, `[zamtel]`, `[migrate]` and `[seed]`.

## Setting it up (once, already described in `render.yaml`)

1. Sign in to <https://render.com> with GitHub (`NdanaDev`) and let Render's GitHub app see `NdanaDev/Smart-factor`.
2. **New → Blueprint**, pick `NdanaDev/Smart-factor`, branch **`backend`**. Render reads `render.yaml` and proposes the web service and the database.
3. Leave `SMTP_URL` and `AT_API_KEY` empty for the demo (dev codes are on). **Apply.**
4. Wait for the first deploy (5 to 10 minutes), open `/api/v1/health`, then put the address in the table above and in the app's `API_BASE_URL`.
