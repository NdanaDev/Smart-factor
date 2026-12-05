**FEATURE DEPENDENCY  
& DEVELOPMENT ORDER**

*Dependent-driven development plan*

ZRA–Zamtel Smart-Factor \| Prototype scope \| Draft for team review

# 1. Purpose

This document identifies which Smart-Factor features rely on other features, the order in which the team should build them, and which tasks can proceed in parallel. The aim is to prevent developers from building modules against missing data, unfinished workflows or interfaces that later have to be rewritten.

The team will use a dependency-driven approach within its Agile and V-Model-inspired workflow: agree the prerequisite, define the expected behaviour and test scenario, build a small feature, integrate it with its dependencies, and have Rhoda test the visible increment before it is treated as complete.

# 2. How to read the dependencies

- A prerequisite is a feature, data structure or agreed interface that must exist before another feature can work correctly.

- A hard dependency blocks meaningful completion of the dependent feature. A soft dependency improves the feature but can be simulated or added later.

- Parallel work is possible when developers agree shared data fields, API contracts, status values and mock responses first.

- For the prototype, external institutional services should be represented by clearly labelled mock/sandbox services unless live access is formally authorised.

# 3. Main feature dependency map

The core transaction follows this sequence. The team should treat it as the primary integration path:

**Authentication & Roles → Supplier Profile → Invoice Submission → Mock ZRA Verification  
→ Buyer Review & Delivery Confirmation → Buyer Payment Commitment  
→ Financing Request & Mock Lender Decision → VAT / Operating Allocation  
→ Wallet / Collection Simulation → Split Settlement → Reconciliation**

Cross-cutting features connect to this flow rather than sitting at the end: audit logging records important events throughout; fraud rules consume invoice, buyer, financing and wallet events; notifications respond to status changes; the Virtual Assistant explains approved information and transaction statuses; and the Financial Intelligence and oversight views use records created by the operational modules.

# 4. Dependency register by module

| **Module**                                    | **Feature sequence**                                                                                                                                                                             | **What depends on what**                                                                                                                                                                                                                       | **Integration agreement needed**                                                                                                                                              | **Dependency** |
|-----------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|----------------|
| A. Authentication, user management & supplier | Registration/login → role assignment → supplier/business profile → supplier dashboard → invoice submission.                                                                                      | Invoice submission needs an authenticated supplier, a supplier/business identity and agreed invoice fields. Dashboard status needs persisted invoice and financing records.                                                                    | Agree user, organisation, role and supplier-profile fields first. Provide a working login and seeded test accounts before module integration.                                 | Hard           |
| B. Buyer & invoice verification               | Invoice submission → mock ZRA/Mark ID verification → buyer can retrieve invoice → buyer review → delivery confirmation → payment commitment.                                                     | Buyer review depends on an existing invoice record and verification result. Commitment depends on buyer identity, invoice details and delivery decision.                                                                                       | Requires shared invoice ID, supplier/buyer identifiers, invoice totals, VAT/net values, verification status and buyer decision/status values.                                 | Hard           |
| C. Financing, wallet & settlement engine      | Verified invoice + buyer commitment → financing request → mock lender decision → advance/fee calculation → VAT and operating allocation → collection record → split settlement → reconciliation. | Financing must not proceed on an unverified invoice or without the required buyer confirmation/commitment. Settlement needs a financing record, agreed amounts, wallet references and a payment/collection event.                              | The team must agree calculation inputs, rounding, fee assumptions, status transitions and sample transaction data. Keep lender and payment services mocked for the prototype. | Hard           |
| D. Intelligence, security & oversight         | Role and permission model → audit/event capture → fraud rules → exception/review view. Operational records → financial insights and health dashboard. FAQs/status APIs → Virtual Assistant.      | Fraud monitoring relies on invoice, buyer, financing, credit-note and wallet-change events. Intelligence needs transaction history. Assistant needs approved content and permission-aware status data. Oversight needs role-controlled access. | Start audit/event capture early. Use simple deterministic fraud rules and synthetic data. Build assistant and insight demonstrations against agreed service contracts.        | Mixed          |

# 5. Cross-module dependency details

| **Feature / service**                     | **Downstream features**                                             | **Dependency explanation**                                                                                                                                      | **Practical prototype approach**                                                                                           |
|-------------------------------------------|---------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------------------|
| Authentication & role access              | All protected modules                                               | Users must be logged in and assigned a role before Supplier, Buyer, Zamtel-Admin or ZRA-Admin screens expose protected records/actions.                                | Create roles and test accounts early; enforce simple role checks in the prototype.                                         |
| Shared data model and API contracts       | All four developer workstreams                                      | Each module must use the same IDs, field names and status values for users, organisations, invoices, commitments, financing, wallets and transactions.          | Agree a small shared schema and endpoint/event contract before parallel implementation.                                    |
| Invoice verification                      | Buyer review; financing; fraud rules; assistant; dashboards         | A buyer should see the verification result. Financing and relevant fraud checks use verification status. Assistant/dashboard can explain or display the result. | Use a mock verification response with pass, fail and mismatch examples.                                                    |
| Buyer confirmation and commitment         | Financing request and lender simulation                             | The financing journey needs evidence that the buyer reviewed the invoice, confirmed delivery and recorded the payment commitment.                               | Define accepted, disputed and pending states; only accepted/committed records proceed.                                     |
| Financing calculation and lender decision | VAT allocation; wallet payout; settlement; financial insights       | Allocation and payout depend on the approved/accepted financing amount, fee and terms.                                                                          | Keep calculation logic in one shared service/module; use fixed demo assumptions and test boundary values.                  |
| Wallet and collection records             | Split settlement and reconciliation                                 | The settlement engine needs wallet destinations and a recorded buyer collection/payment event to calculate and record payout legs.                              | Mock wallet IDs and payment statuses; define success, pending and failed outcomes.                                         |
| Audit/event log                           | Fraud review; oversight; dispute investigation; transaction history | These views depend on events being captured when actions happen, not on a log added at the end.                                                                 | Create a common audit helper/event structure early and call it from important actions.                                     |
| Fraud and exception rules                 | Invoice submission, financing, credit-note handling, wallet changes | Rules need the relevant event/data to exist. A flag may hold or block a later action, such as an advance or payout.                                             | Implement a small agreed rule set with visible reason codes and simple review status.                                      |
| Financial Intelligence & health dashboard | Invoice, financing, payment, VAT and settlement data                | Cash-flow indicators, exposure summaries and business health views depend on consistent transaction records.                                                    | Use existing demo records; label calculated insights as prototype estimates, not formal financial advice.                  |
| Virtual Assistant                         | Approved FAQs, authentication context and module status data        | General FAQs can be built early; personalised transaction answers depend on role-aware access and working module status endpoints.                              | Build the assistant shell and scripted/demo responses early; connect to live prototype data after core statuses stabilise. |
| Notifications                             | Events/status changes from all modules                              | Notifications depend on meaningful events such as invoice verified, buyer confirmed, financing approved, payout completed or exception raised.                  | Use in-app demo notifications first; external SMS/push can remain out of scope.                                            |

# 6. Recommended build order (dependency-driven)

## Stage 0 — Agree the shared foundation

- Agree the core entities and IDs: User, Organisation, Supplier Profile, Buyer Profile, Invoice, Verification, Buyer Commitment, Financing Request, Wallet, Settlement, Fraud Alert and Audit Event.

- Agree role names, invoice/financing/payment status values, common error responses and mock API contracts.

- Create repository structure, environment setup, seeded demo accounts and a small set of sample invoices.

## Stage 1 — Authentication and supplier/invoice foundation

- Implement login/registration or seeded login, role routing and basic profiles.

- Build supplier profile and invoice submission/capture.

- Persist invoice details and return a mock ZRA verification response.

- Rhoda tests login, role access, valid invoice, invalid Mark ID and field mismatch.

## Stage 2 — Buyer confirmation

- Build buyer invoice list and invoice detail view using the same invoice records.

- Add review, delivery confirmation/dispute and payment commitment.

- Rhoda tests buyer sees the correct invoice, cannot confirm another buyer's record, and commitment is saved with a timestamp.

## Stage 3 — Financing and settlement core

- Add financing request against an eligible verified invoice with buyer commitment.

- Add mock lender decision and deterministic advance/fee calculation.

- Add VAT/operating allocation and simulated wallet/collection records.

- Implement split settlement and reconciliation using agreed sample amounts.

- Rhoda tests the successful flow and rejected/held cases, including calculation totals and duplicate financing.

## Stage 4 — Cross-cutting controls and visibility

- Connect audit events to key actions across the workflow.

- Add core fraud flags and exception holds; include credit-note and wallet-change examples where practical.

- Build simple oversight metrics, financial indicators, supplier health view and event-driven in-app notifications.

## Stage 5 — Assistant and end-to-end demonstration

- Build the Virtual Assistant shell and approved FAQ content; connect it to selected user-visible statuses once APIs are stable.

- Run the full supplier-to-buyer-to-financing-to-settlement journey with seeded demo data.

- Rhoda conducts end-to-end testing, developers fix defects, and Rhoda retests the fixes.

# 7. What can be developed in parallel?

| **Work items**                    | **Parallel-work guidance**                                                                                                                   |
|-----------------------------------|----------------------------------------------------------------------------------------------------------------------------------------------|
| Authentication + shared schema    | Can start immediately; all developers should consume the agreed contract.                                                                    |
| Supplier UI + buyer UI            | Can be designed/built in parallel using agreed sample invoice objects. Buyer actions cannot be fully integrated until invoice records exist. |
| Mock ZRA service + invoice form   | Can be developed in parallel if the request/response format is agreed first.                                                                 |
| Financing calculator + wallet UI  | Calculator can be unit-tested independently with fixed inputs; real flow integration waits for buyer commitment and lender decision.         |
| Audit helper + module development | Audit helper should be created early; each developer integrates it while implementing their own actions.                                     |
| Assistant shell + FAQ content     | Can start early with static/scripted answers. Personalised transaction status requires working authentication and module endpoints.          |
| Dashboard layouts + data services | Layouts can be built with sample data; final figures require operational records and stable field definitions.                               |

# 8. Suggested ownership and hand-off points

| **Owner**                                                | **Dependency hand-off**                                                                                                                                                 |
|----------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Developer 1 — Authentication, User Management & Supplier | Owns user/role/profile foundation and supplier invoice creation. Hands off shared user, organisation and invoice records plus invoice status contract.                  |
| Developer 2 — Buyer & Invoice Verification               | Consumes invoice records and verification response. Hands off buyer decision, delivery confirmation and commitment records/statuses.                                    |
| Developer 3 — Financing, Wallet & Settlement             | Consumes verified invoice and buyer commitment. Publishes financing, allocation, wallet, settlement and reconciliation records.                                         |
| Developer 4 — Intelligence, Security & Oversight         | Coordinates audit/event structure early; consumes events and operational records for fraud alerts, assistant context, insights and oversight.                           |
| Rhoda — Quality Assurance                                | Prepares/executes feature checks, records defects with steps and evidence, verifies fixes and runs end-to-end scenarios. Testing starts with the first visible feature. |

# 9. Integration gates and feature completion

- Gate 1 — Contract agreed: fields, IDs, statuses and mock request/response examples are documented before dependent modules integrate.

- Gate 2 — Prerequisite works: the upstream feature has a usable increment and sample records for downstream testing.

- Gate 3 — Integration works: dependent feature reads/writes the same records and handles expected success and failure states.

- Gate 4 — Rhoda tests: expected behaviour, basic negative cases and role access are checked; defects are logged and assigned.

- Gate 5 — Retest and accept: developer fixes the defect and Rhoda confirms the fix. The feature is then marked complete for the prototype.

# 10. Minimum end-to-end test scenarios

| **Scenario**               | **Expected prototype behaviour**                                                                                                                                                                                                                          |
|----------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Happy path                 | Supplier logs in → submits valid invoice → mock verification passes → buyer confirms delivery and commitment → mock lender approves → advance and VAT/operating split calculated → buyer payment recorded → settlement split and reconciliation complete. |
| Invoice rejected           | Unknown/invalid Mark ID or invoice mismatch is returned by mock verification; buyer/financing flow cannot proceed.                                                                                                                                        |
| Buyer disputes             | Buyer disputes delivery; financing request is blocked or remains on hold.                                                                                                                                                                                 |
| Duplicate/double financing | Duplicate invoice or existing financing record is detected; second financing attempt is blocked or flagged.                                                                                                                                               |
| Credit note after advance  | Credit note event is recorded, exposure is recalculated/flagged and further advance is held for review.                                                                                                                                                   |
| Settlement exception       | Simulated collection or payout fails/pends; status is visible and reconciliation does not falsely show completion.                                                                                                                                        |
| Role access                | Supplier, Buyer, Zamtel-Admin and ZRA-Admin test users see only the screens/actions and records permitted for their role.                                                                                                                                               |

# 11. Decisions the team must agree before coding in parallel

- Which database tables/collections and field names are shared across modules?

- What are the exact status values and permitted transitions for invoices, buyer commitments, financing, wallet movements and settlement?

- Which developer owns shared backend/API contracts and resolves integration conflicts?

- How will mock ZRA, lender and Zamtel responses be represented and labelled in the UI?

- Where are calculation rules implemented so the same values are not independently calculated in multiple modules?

- Which features are required for the demo and which are optional if time becomes limited?

# 12. Important prototype boundaries

This dependency plan is for a demonstrable prototype. It does not assume live ZRA, Zamtel Money or lender integrations, actual lending, real wallet movement or automatic tax payment. Use synthetic/sample data and labelled mock responses. The VAT set-aside is a prototype allocation and should not be presented as the supplier's final VAT liability. The Virtual Assistant may explain approved information and statuses, but must not approve credit, determine tax liability, change invoices or initiate payments.

# 13. Working principle

**Build the foundation once, then build features in dependency order.** Developers can work in parallel on screens, mock services and isolated logic, but integration should follow the actual data and workflow dependencies. Test every visible increment with Rhoda before treating it as complete.
