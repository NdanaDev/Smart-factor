# Mock Zamtel Money (SIMULATION)

Module 3 (owner: Ephraim). A stand-in for Zamtel Money, the payment rail and escrow (TD-05): wallets, the collection (escrow) account, payouts, buyer collections and callbacks to the Smart-Factor API. **Not connected to Zamtel; no real money moves.** Every response and callback carries `X-Simulation: ZAMTEL-MOCK`.

Endpoints follow [financing-design.md](../../docs/financing-design.md) section 6.

```bash
cd mock-services/zamtel
ZAMTEL_CALLBACK_SECRET=<same value as in api/.env> npm start   # http://localhost:4003
npm test                                                        # Node 20+; no dependencies
```

| Setting | Default | |
| --- | --- | --- |
| `ZAMTEL_CALLBACK_SECRET` | none: required | Signs every callback. Same value as `ZAMTEL_CALLBACK_SECRET` in `api/.env`. Never commit it |
| `ZAMTEL_CALLBACK_URL` | `http://localhost:4000/api/v1/callbacks/zamtel` | Where events are sent |
| `ZAMTEL_PROCESS_MS` | `1000` | How long a payout or collection takes to complete |
| `PORT` | `4003` | |

## Endpoints

| Method | Path | Does |
| --- | --- | --- |
| `POST` | `/zamtel/payouts` | Moves money between accounts: disbursement (from `LENDER-FUNDING-001`) and settlement legs (from `ZM-ESCROW-001`). `202 { payout_id, idempotency_key, status: "pending", provider_ref, ... }` |
| `GET` | `/zamtel/payouts/{payout_id}` | Current status, if a callback was missed |
| `POST` | `/zamtel/collections` | A buyer payment into the escrow account. `202 { collection_id, status: "pending", provider_ref, ... }` |
| `GET` | `/zamtel/collections/{collection_id}` | Current status |
| `GET` | `/zamtel/wallets/{wallet}/balance` | `{ wallet, balance }` |
| `GET` | `/health` | Liveness |

`purpose` is `advance_operating`, `advance_vat`, `lender_repayment`, `supplier_residual` or `vat_payment`. Amounts are strings like `"64000.00"`.

## Callbacks

After `ZAMTEL_PROCESS_MS`, the mock POSTs one event to the API:

```json
{ "event": "collection.received", "provider_ref": "ZMT-77C0D4", "collection_id": "ZM-COL-0001",
  "mark_id": "ZRA-MK-000123", "payer_tpin": "1000000002", "amount": "116000.00", "occurred_at": "2027-01-31T08:02:00.000Z" }
```

```json
{ "event": "payout.completed", "provider_ref": "ZMT-9F2A11", "payout_id": "ZM-PO-0001",
  "idempotency_key": "ZMT-77C0D4:lender_repayment", "purpose": "lender_repayment",
  "amount": "81600.00", "reason": null, "occurred_at": "..." }
```

`payout.failed` has `reason`: `WALLET_UNREACHABLE` or `INSUFFICIENT_FUNDS`.

- **Signed:** header `X-Zamtel-Signature: sha256=<hex>`, the HMAC-SHA256 of the exact body with the shared secret. The API must check it before trusting the event; `signCallback(body, secret)` in `src/app.js` shows how.
- **Retried:** if the API doesn't answer 2xx, the event is sent again after 1 s, 5 s and 15 s. The API must answer `200` to a repeat and do nothing the second time (`provider_ref` is unique).

## Rules

- **Idempotent payouts:** a repeated `idempotency_key` returns the original payout and never moves money twice. The same key with different details is `409 IDEMPOTENCY_CONFLICT`. If the original **failed**, the same key tries again (one more attempt, a new `provider_ref`); this is how the API retries a failed settlement leg.
- **Collections** may carry an `idempotency_key` too; a repeat returns the original payment.
- **Balances:** `LENDER-FUNDING-001` starts at K10,000,000 and `ZM-ESCROW-001` at zero. A payout fails with `INSUFFICIENT_FUNDS` if its source can't cover it, so the escrow never pays out more than buyers paid in. Buyer wallets aren't tracked: a collection always arrives.
- **Test wallets:** any destination wallet containing `FAIL` (e.g. `ZM-WAL-FAIL-0001`) fails with `WALLET_UNREACHABLE`, to test failed legs.
- `X-Mock-Scenario: unavailable` → `503` and nothing happens; `slow` → answers after 3 seconds.
- Everything is in memory: restarting the mock resets balances and payouts.
