# Smart-Factor mobile app (Flutter)

One app for all four roles (docs/roles-and-auth.md). Screens follow
[`docs/ui-mockup.html`](../docs/ui-mockup.html).

## Status

- **Sign-up** (supplier and buyer): email code → phone code (SIMULATION) → TPIN
  "is this you?" → choose PIN → Verified / Pending review. Driven by the API's
  `next_step`, so a resumed sign-up opens the right screen.
- **Admins** (seeded, no sign-up): email code → choose PIN, the first time.
- **Login** for every role: phone or email + PIN. The session's role opens that
  role's home: supplier home, buyer home, or the Zamtel-Admin / ZRA-Admin dashboard.
- **Sign out** from the account button on every home: ends the session on the
  server (`POST /auth/logout`) and deletes the stored refresh token.
- **Stays signed in** between launches: the refresh token is kept in secure
  storage and swapped for a new session on launch (`POST /auth/refresh`).
- Buyer invoices still use the mock buyer service (Module 2). Supplier invoices,
  wallets and the admin pages are empty shells until their API slices exist.

What every screen does: [docs/screens.md](../docs/screens.md).

## Run it

Requires **Flutter 3.44.8** (stable), the version CI uses (`.github/workflows/mobile.yml`). `pubspec.lock` pins packages that ship with the Flutter SDK (`matcher`, `meta`, `test_api`, `vector_math`), so another version rewrites the lock file. Check with `flutter --version`; switch with `flutter downgrade` / `flutter upgrade`, or a version manager such as [FVM](https://fvm.app). To move the team to a newer Flutter, change the version in both places and commit the new `pubspec.lock` in the same pull request.

Start the API first (`api/` on the `backend` branch; see `api/README.md`). For
testing screens without email or SMS, start it with `AUTH_DEV_CODES=true`: the
codes are then shown on the code screens as "Development build: your code is …".

```bash
cd mobile
flutter pub get
flutter test
flutter run                                                    # Windows desktop / iOS simulator
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000/api/v1   # Android emulator
flutter run --dart-define=USE_MOCK_AUTH=true                   # no backend: in-memory mock, every code is 123456
```

### Against the deployed backend (Render)

The `backend` branch is deployed at **<https://smart-factor-backend-oqeo.onrender.com>** (API base `/api/v1`, health check `/api/v1/health`; see `docs/deployment.md` on `backend`). No local server needed: build the app for it and install it on any phone.

```bash
flutter run --dart-define=API_BASE_URL=https://smart-factor-backend-oqeo.onrender.com/api/v1
flutter build apk --dart-define=API_BASE_URL=https://smart-factor-backend-oqeo.onrender.com/api/v1   # an APK to share
```

The free server sleeps after about 15 minutes idle and takes up to ~50 s to wake, so the app waits up to 60 s. Before a demo, open the health check in a browser a minute ahead. Dev codes are on there too.

Sample TPINs (mock ZRA VSDC): suppliers `1000000001`, `1000000003`; buyers
`1000000002`, `1000000004`; `1000000009` is a non-compliant buyer. Admins:
`zamtel.admin@smart-factor.test`, `zra.admin@smart-factor.test`.

## Tests

```bash
flutter test                                       # unit and widget tests, with the mock API
API_BASE_URL=http://localhost:4000/api/v1 flutter test test/http_auth_api_test.dart
                                                   # also runs sign-up → sign out → sign in against a live API
                                                   # (started with AUTH_DEV_CODES=true and a throwaway database)
```

## Configuration

Settings come from `--dart-define` flags, never from committed files. See
`lib/core/config.dart`.

| Flag | Default | Use |
| --- | --- | --- |
| `API_BASE_URL` | `http://localhost:4000/api/v1` | The Smart-Factor API |
| `USE_MOCK_AUTH` | `false` | `true` runs without a backend |
| `API_TIMEOUT_SECONDS` | `60` | How long to wait for the API (the deployed server can take ~50 s to wake) |

## Layout

```
lib/
  core/            theme (mockup colours), config, roles, API client
  core/widgets/    SimulationBadge, AppBanner, StatusChip, step bar, code boxes, PIN pad
  features/auth/   data (API, controller, token store) and the sign-up / login screens
  features/home/   role router and the account sheet with Sign out
  features/supplier/, buyer/, admin/   each role's home
```
