# End-to-end tests (SIMULATION)

The demo story and the side flows from [`docs/flows.md`](../docs/flows.md), driven **over HTTP only**, the way the app uses the backend. Every amount comes from the shared fixture [`rules-engine/fixtures/worked-example.json`](../rules-engine/fixtures/worked-example.json). Owner: Rhoda, with the module owners (docs/backend-design.md §6.2, `backend-e2e`).

| File | What it checks |
| --- | --- |
| `test/01-demo-story.e2e.test.js` | The K116,000 story from sign-up to settled: every role signs up or sets a PIN; the invoice is verified against the VSDC; the buyer confirms and commits; the quote matches the worked example; the lender approves (never named); Day 1 fills the operating and VAT wallets; VAT is paid; the buyer pays into escrow; the lender is repaid K81,600 first and the supplier K34,400; settled and reconciled; the supplier dashboard and the ZRA-Admin's oversight agree; every step is in the audit log and the hash chain checks out; each role sees only its own screens |
| `test/02-showcase-side-flows.e2e.test.js` | The two side flows the demo shows. **Double financing blocked**: another supplier can't register the Mark ID, asking twice returns the same financing, a new quote is refused. **Credit note after financing**: a K10,000 + K1,600 note is issued in ZRA after the advance; the check freezes the invoice, holds the financing, recalculates (K104,400 left, K8,000 over-advanced, K1,600 VAT not needed) and alerts the ZRA-Admin; nothing already paid is reversed; the ZRA-Admin agrees the reduced amount; the buyer pays K104,400 and the lender still gets K81,600 first |
| `test/03-side-flows.e2e.test.js` | The rest of the minimum test set: unknown Mark ID, bad signature, mismatch (then the corrected invoice goes through), duplicate, buyer identity, dispute with a reason, unusually large invoice flagged (not rejected), rejected TPIN, non-compliant buyer declined, wallet change before settlement holds the supplier payout and the Zamtel-Admin's release sends it and settles the invoice, a repeated Zamtel notification pays nothing twice, forged callbacks refused, the `/insights` dashboards label every figure as an estimate or not and explain every hint (supplier and buyer; admins get 403), SIMULATION labels. One `todo` marks a requirement not built yet (the assistant) |

## Run it

**Against its own stack (default, as in CI).** Needs only PostgreSQL. Each file creates a fresh database next to `TEST_DATABASE_URL`, starts the three mocks and the API from this repo's code in the same process, and drops the database at the end:

```bash
cd e2e
TEST_DATABASE_URL=postgres://user:password@localhost:5432/anything npm test
```

Run `npm ci` in `api/`, `database/`, `rules-engine/`, `buyer-verification/` and the three `mock-services/` first (the stack imports them). No packages of its own.

**Against a running backend** (e.g. `docker compose up` from [`docker/`](../docker/README.md)):

```bash
cd e2e
E2E_API_URL=http://localhost:4000/api/v1 E2E_VSDC_URL=http://localhost:4001 npm test
```

- The backend must run with `AUTH_DEV_CODES=true` (the docker default): sign-up codes come back in the responses.
- Start from a **fresh database** (`docker compose down -v` first): the seeded admins set their PIN here, and a Mark ID registers once.
- Only the demo story runs this way. Files 02 and 03 reuse the mock's few Mark IDs, so they need their own database: they show as skipped.
- Without `TEST_DATABASE_URL` or `E2E_API_URL` everything is skipped.

The tests take about 20 seconds. Zamtel and the lender answer asynchronously, so the tests wait for each state (`until`) instead of sleeping.
