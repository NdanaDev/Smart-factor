# Buyer and invoice verification

Module 2 (owner: Kelvin). Verification logic for Smart-Factor. No dependencies: it uses only Node's built-in `fetch` and test runner.

> A library used by the API (`api/`), as planned in [docs/backend-design.md](../docs/backend-design.md) (#17). The in-memory store here is replaced by a PostgreSQL store when the invoice and buyer routes are added (`backend-invoices-api`, `backend-buyer-api`); the rules stay in this package.

## Run the tests

Requires Node.js 20 or newer. The tests start the [mock VSDC service](../mock-services/vsdc/README.md) in-process, so nothing else needs to be running.

```bash
cd buyer-verification
npm test
```

## VSDC client (`src/vsdc-client.js`)

```js
import { createVsdcClient } from './src/vsdc-client.js';

const vsdc = createVsdcClient({ baseUrl: 'http://localhost:4001', timeoutMs: 5000 });
const result = await vsdc.getInvoice('ZRA-MK-000123');

if (result.ok) {
  // result.data is the ZRA invoice record
} else if (result.error.retryable) {
  // VSDC is down or slow: keep the invoice pending and try again later (IR-A-006)
} else {
  // Final: reject the invoice with result.error.code (FR-C-004)
}
// Store result.source with the verification result (FR-C-007)
```

| Method | Endpoint |
| --- | --- |
| `getInvoice(markId)` | `GET /vsdc/invoices/{mark_id}` |
| `getCreditNotes(markId)` | `GET /vsdc/invoices/{mark_id}/credit-notes` |
| `getTaxpayerCompliance(tpin)` | `GET /vsdc/taxpayers/{tpin}/compliance` |

Calls never throw for service problems. They return `{ ok: true, data, source }` or `{ ok: false, error: { code, message, retryable }, source }`.

`source` holds the URL, request time, HTTP status, raw response body and `simulation` (true when the response carried `X-Simulation`, so screens can show the SIMULATION badge).

| Error code | Retryable | Meaning |
| --- | --- | --- |
| `INVOICE_NOT_FOUND`, `TAXPAYER_NOT_FOUND` | No | Unknown Mark ID or TPIN |
| `SIGNATURE_INVALID` | No | ZRA signature check failed |
| `INVALID_INPUT` | No | Empty ID; VSDC was not called |
| `INVALID_RESPONSE` | No | VSDC answered with something unexpected |
| `SERVICE_UNAVAILABLE` | Yes | VSDC returned 5xx |
| `TIMEOUT` | Yes | No answer within `timeoutMs` |
| `NETWORK_ERROR` | Yes | VSDC could not be reached |

Pass `{ scenario: 'unavailable' | 'slow' }` as a second argument to force outages against the mock.

## Verification record (`src/verification-record.js`, `src/verification-store.js`)

One record per verification attempt (FR-C-007, FR-B-004, DR-02). It holds every check that ran, the raw source response behind each one, the outcome and, only when verified, the authoritative invoice fields from ZRA.

```js
import { checkFromVsdc, createVerificationRecord } from './src/verification-record.js';
import { createVerificationStore } from './src/verification-store.js';

const store = createVerificationStore();
const lookup = await vsdc.getInvoice(markId);
const record = store.add(createVerificationRecord({
  markId,
  checks: [checkFromVsdc('invoice_lookup', lookup)], // mismatch and duplicate checks are added here later
  invoice: lookup.ok ? lookup.data : null,
  actor: userId,
}));
// record.outcome: 'verified' | 'verification_failed' | 'pending'
```

| Field | Notes |
| --- | --- |
| `verification_id` | UUID |
| `mark_id` | |
| `outcome` | `verification_failed` if any check failed, else `pending` if any service did not answer, else `verified` |
| `reason_code`, `reason_message` | From the first failed check (or the first pending one); `null` when verified |
| `invoice` | ZRA invoice fields, only when `verified`; otherwise `null` |
| `simulation` | `true` when any source was the mock |
| `checks` | `{ name, passed: true / false / null, code, message, source }` per check |
| `actor` | User ID, or `system` |
| `created_at` | ISO timestamp |

Records are frozen when built. A retry creates a new record, so `store.history(markId)` shows every attempt and `store.latest(markId)` the current one. The store is in memory until the team picks a database.

`verified` and `verification_failed` are the invoice statuses agreed in issue #5 (point 7); while an attempt is `pending`, the invoice stays `submitted`. The names live in `OUTCOMES`. The tamper-evident audit log (hash chain, FR-M-004) belongs to module 4; verification will send it an event once that interface is agreed.

## Duplicate Mark ID check (`src/duplicate-check.js`)

FR-C-006: one invoice can only be registered once, so it cannot be financed twice. A Mark ID is registered when it has a `verified` record. Pending and failed attempts do not count, so a supplier can retry after an outage or a typo.

```js
import { checkDuplicate } from './src/duplicate-check.js';

const duplicate = checkDuplicate(markId, store);
if (!duplicate.passed) {
  store.add(createVerificationRecord({ markId, checks: [duplicate], actor: userId })); // verification_failed, DUPLICATE_MARK_ID
} else {
  // ...VSDC lookup, then store.add(...) as above
}
```

- Run it **before** the VSDC lookup, so duplicates never reach ZRA.
- `store.add` also refuses a second verified record for the same Mark ID (error `code: 'DUPLICATE_MARK_ID'`). This catches two submissions that passed the check at the same time; record the second one as a duplicate rejection.
- Mark IDs are trimmed and upper-cased everywhere (`src/mark-id.js`), so `zra-mk-000123` matches `ZRA-MK-000123`.
- The message does not say who registered the invoice; the existing `verification_id` is kept in the check's `source` for admins and fraud review.

## Mismatch check (`src/mismatch-check.js`)

FR-C-005, FR-I-002: reject the invoice when what the supplier entered differs from the ZRA record. Run it after a successful VSDC lookup.

```js
import { checkMismatch } from './src/mismatch-check.js';

const lookup = await vsdc.getInvoice(markId);
const checks = [checkFromVsdc('invoice_lookup', lookup)];
if (lookup.ok) checks.push(checkMismatch({ buyer_tpin, gross_amount }, lookup.data));
store.add(createVerificationRecord({ markId, checks, invoice: lookup.ok ? lookup.data : null, actor: userId }));
```

The compared fields are in `MISMATCH_FIELDS`: buyer TPIN and total amount, as agreed in issue #5 point 4 and the contract's "Invoice submission" section. VAT amount and invoice date are supported too; add them to the list to switch them on.

| Code | Meaning |
| --- | --- |
| `DETAILS_MISMATCH` | One or more fields differ; `source.fields` lists them |
| `INVALID_INPUT` | A field is missing or malformed (TPIN not 10 digits, amount not like `116000.00`, date not `YYYY-MM-DD`) |

- Amounts are compared in cents, so `116000`, `116000.0` and `116000.00` all match. Commas and negative amounts are refused.
- The message names the fields that differ but never the ZRA values, so it cannot be used to look them up.

## Buyer TPIN check (`src/buyer-check.js`)

FR-B-003: only the buyer named on the invoice can act on it. Run it before every buyer action (review, delivery confirmation, dispute, commitment).

```js
import { checkBuyerTpin } from './src/buyer-check.js';

// account comes from module 1's signed-in session: { user_id, business_tpin }
const check = checkBuyerTpin({ markId, account, store });
if (!check.passed) {
  // refuse the action; show check.message
}
```

| Code | Meaning |
| --- | --- |
| `INVOICE_NOT_VERIFIED` | No verified record for this Mark ID (unknown, pending or `verification_failed`): nobody can approve it |
| `BUYER_TPIN_MISMATCH` | The account's business is not the invoice's buyer (this includes the supplier) |
| `INVALID_INPUT` | The account has no `user_id` or no 10-digit business TPIN |

- The buyer TPIN comes from the verified ZRA record, never from what the supplier typed.
- Messages never name the real buyer, because the account may belong to another business (NFR-A-004).
- The account's role and business approval (FR-B-002) are module 1's job; this check only compares TPINs.

## Buyer decision flow (`src/buyer-decisions.js`)

Buyer review, decision and payment commitment (FR-D-003 to FR-D-005, FR-D-007). Every action runs the buyer TPIN check first, so only the buyer on the verified invoice can act.

```js
import { createBuyerDecisions } from './src/buyer-decisions.js';

const buyerFlow = createBuyerDecisions({ verifications: store, onEvent: (event) => { /* audit log, notifications */ } });

buyerFlow.decide({ markId, account, decision: 'confirmed', deliveryConfirmed: true });
buyerFlow.decide({ markId, account, decision: 'disputed', reason: 'Goods damaged' });
buyerFlow.commit({ markId, account, dueDate: '2027-01-31', terms: '60 days' }); // dueDate defaults to the ZRA due date
buyerFlow.canFinance(markId); // { allowed, reason } — for module 3 (FR-D-007)
```

Decisions: `pending` → `confirmed` | `disputed` | `clarification_requested`. Commitment: `none` → `committed`. These are the values agreed in issue #5 point 7 and the contract; they live in `DECISIONS` and `COMMITMENT`.

| From | Can become |
| --- | --- |
| `pending`, `clarification_requested` | `confirmed`, `disputed`, `clarification_requested` |
| `confirmed` | `disputed` (only before the commitment) |
| `disputed` | nothing; reopening is an admin review (FR-H-006) |

- `confirmed` needs `deliveryConfirmed: true`; `disputed` and `clarification_requested` need a reason.
- `commit` needs a current `confirmed` decision and happens once. The amount is always the ZRA total; the due date cannot be in the past or before the invoice date.
- `canFinance` is `true` only for a verified, confirmed and committed invoice. Credit notes and fraud holds are checked by their own modules.
- Each recorded action calls `onEvent` once with `{ event_type, mark_id, actor, payload, created_at }`, the audit event shape from `docs/api-contract.md` without the hash-chain fields that module 4 adds. Only `buyer_confirmed` is in the contract; `buyer_disputed`, `buyer_clarification_requested` and `buyer_committed` are proposals (`EVENTS`). A failing listener does not undo the action.

Not built yet, because they depend on other modules: delivery details beyond yes/no (FR-D-002, module 1's submission form), buyer notifications (FR-D-001), the signed commitment (FR-D-006, should-have), and step-up verification before committing (FR-A-008, module 1).
