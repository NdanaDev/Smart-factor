# Rules engine (module 3)

Every money amount and financing decision in Smart-Factor comes from here. **No screen or service recalculates them.** Plain Node.js, no dependencies, no floating-point maths: amounts are decimal strings in and out (`"116000.00"`, per `docs/api-contract.md`) and BigInt ngwee inside. The database stores the same amounts as integer ngwee (`bigint`).

Design: [financing-design.md](../docs/financing-design.md) sections 2, 3, 5 and 7 (confirmed 4 December 2026).

```bash
cd rules-engine
npm test        # Node 20+
```

## Functions

| Function | Use it for | Requirements |
| --- | --- | --- |
| `checkEligibility({ status, commitment, supplier_compliance, today, due_date })` | Can this invoice be financed? Returns `{ eligible, reasons[] }` with every reason that applies | BR-01, BR-02, BR-09, FR-D-007, TD-06 |
| `quoteAdvance(invoice, { today, due_date }, terms?)` | The Day-1 offer: advance, interest, VAT set-aside, operating amount, repayment, term | FR-E-002, FR-E-003, FR-F-001 |
| `applyLenderDecision(invoice, quote, lenderResponse)` | Replace the offer with the lender's decision; recalculates if it approved less | financing-design §2 |
| `settle(invoice, quote, collected?)` | Split the buyer's payment: lender first, then supplier | FR-G-002, FR-G-003, FR-G-008 |
| `recordCollection(invoice, quote, ledger, { provider_ref, amount })` | Turn a Zamtel payment callback into payout legs, once per `provider_ref` | FR-G-008 |
| `updateLeg(ledger, idempotency_key, state)` / `settlementStatus(...)` | Track payout legs (`pending → completed / failed`, retry `failed → pending`); settled only when all are completed | FR-G-002 |
| `applyCreditNotes(invoice, quote, creditNotes)` | Recalculate after a credit note: freeze, new split, over-advance, spare VAT | FR-H-003, FR-I-005 |
| `reconcile(invoice, quote, settlement?)` | Check stored records still add up; once paid, shows where the money went | FR-M-001, FR-M-002 |
| `transition(from, to)` / `nextStates(state)` / `isOverdue(...)` | The financing lifecycle: refuses any move not in the list | flows.md "Financing states" |

```js
import { checkEligibility, quoteAdvance, settle } from './src/index.js';

const invoice = { mark_id: 'ZRA-MK-000123', net_amount: '100000.00', vat_amount: '16000.00', gross_amount: '116000.00' };
const dates = { today: '2026-12-02', due_date: '2027-01-31' };

checkEligibility({ status: 'buyer_confirmed', commitment: 'committed', supplier_compliance: 'compliant', ...dates });
// { eligible: true, reasons: [] }

const quote = quoteAdvance(invoice, dates);
// advance 80000.00 · interest 1600.00 · VAT wallet 16000.00 · operating 64000.00 · repayment 81600.00 · term 60 days

settle(invoice, quote);
// to_lender 81600.00 · to_supplier 34400.00 · fully_paid true
```

Errors are thrown as `RulesError` with a stable `code` (e.g. `TERM_TOO_LONG`, `OVERPAYMENT`, `LENDER_TERMS_MISMATCH`), matching the contract's error format.

## Shared test fixture

[`fixtures/worked-example.json`](fixtures/worked-example.json) holds the K116,000 example: the invoice, dates, terms and every expected figure (quote, lender response, settlement, payout legs, breakdown). Every module and Rhoda test against these exact numbers.

## Rules and assumptions

| Rule | Value in the prototype | Decided by |
| --- | --- | --- |
| Advance | 80% of the **net** amount | Configurable (BR-05); financing-design §2 |
| Interest | 2% of the advance, flat for the whole term (not monthly) | Configurable; Q3 |
| Maximum term | 90 days from today to the buyer's due date; 90 is allowed, 91 is not | Configurable; financing-design §2 |
| VAT set-aside | The invoice VAT, taken out of the Day 1 advance (never more than the advance) | Q2 |
| Lender decision | May approve less than requested; everything is recalculated. Its figures must match ours to the ngwee | financing-design §2 |
| Part payments | Lender repaid first, supplier gets the rest | DEC-03 (recourse) |
| Overpayment | Refused, never paid out automatically | Rules engine |
| Rounding | To the nearest ngwee, halves rounded up; only `money.js` rounds | Team |

- **Repeated payment callbacks:** `recordCollection` ignores a `provider_ref` it has seen, and pays out only the difference between the cumulative split and what was already instructed. Each leg's `idempotency_key` is `<provider_ref>:<leg>`, the same key the database (`settlement_legs`) and the mock Zamtel use, so a retry never moves money twice.
- **VAT is a set-aside, not a tax ruling (BR-06).** Spare VAT after a credit note is reported as `vat_wallet_excess`; releasing it needs an approved process (FR-F-006).
- **Credit notes are never blocked (BR-08):** the result says `freeze_and_review` and reports the new exposure.
- **On hold** goes back to the state it came from (`transition('on_hold', to, { held_from })`) or to `under_review`.
