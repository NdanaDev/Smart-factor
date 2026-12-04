# Mock licensed lender (SIMULATION)

Module 3 (owner: Ephraim). A stand-in for the BoZ-licensed lender that funds advances (TD-04). **Not a real lender:** users never see it, nothing is lent and no money moves here. Every response carries `X-Simulation: LENDER-MOCK`.

Endpoints follow [financing-design.md](../../docs/financing-design.md) section 6. Interest is calculated with `rules-engine/` (`applyRate`), so the lender's figures always match the API's; the API refuses a response that doesn't (`LENDER_TERMS_MISMATCH`).

```bash
cd mock-services/lender
npm start   # http://localhost:4002 (PORT to change)
npm test    # Node 20+; no dependencies
```

## Endpoints

| Method | Path | Does |
| --- | --- | --- |
| `POST` | `/lender/advances` | Asks the lender to fund an advance. Returns the decision straight away |
| `GET` | `/lender/advances/{advance_id}` | The current decision, for `referred` requests |
| `GET` | `/health` | `{ status: "ok", service: "lender", simulation: true }` |

`POST /lender/advances`

```json
{
  "request_id": "fr_7f3c", "mark_id": "ZRA-MK-000123",
  "supplier_tpin": "1000000001", "buyer_tpin": "1000000002",
  "invoice_total": "116000.00", "buyer_committed": true, "due_date": "2027-01-31",
  "requested_advance": "80000.00", "interest_rate": "0.02",
  "platform_checks": { "vsdc_verified": true, "fraud_flags": [] }
}
```

→ `200`

```json
{
  "advance_id": "LND-ADV-0001", "decision": "approved",
  "approved_amount": "80000.00", "interest_amount": "1600.00", "repayment_amount": "81600.00",
  "due_date": "2027-01-31", "reason": null, "decided_at": "2026-12-03T09:14:00.000Z"
}
```

For `declined` and `referred`, the amounts are `null` and `reason` says why. The reason may be shown to the supplier, but never the lender's name.

## How it decides

| Case | Decision |
| --- | --- |
| `platform_checks.vsdc_verified` is false | `declined`: invoice not verified |
| `buyer_committed` is false | `declined`: no buyer commitment |
| `ZRA-MK-000127` | `referred`, approved after the review time (2 minutes; `LENDER_REFERRAL_MS`) the next time it is polled |
| `ZRA-MK-000128` | `declined`: buyer is not tax compliant |
| Any open `fraud_flags` | `referred` |
| A request above K500,000 | `approved` at K500,000; the API recalculates with `applyLenderDecision` |
| Anything else | `approved` as requested, interest = rate × advance |

## Safety

- **Idempotent on `request_id`:** the same request again returns the same advance. The same `request_id` with different details is `409 IDEMPOTENCY_CONFLICT`.
- `X-Mock-Scenario: unavailable` → `503 SERVICE_UNAVAILABLE` and nothing is recorded; `slow` → answers after 3 seconds. The API must treat both as `pending` or `failed`, never success.
- Bad input is `400 VALIDATION_FAILED` (amounts must be strings like `"80000.00"`); bad JSON `400 INVALID_JSON`; a malformed path `400 BAD_PATH` instead of a crash.
- Decisions are kept in memory: restarting the mock forgets them.
