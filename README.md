# ZRA–Zamtel Smart-Factor

Mobile app entry for the **Zamtel–ZRA 2026 Innovation Challenge** (ZCAS University team).

Smart-Factor is buyer-confirmed invoice finance built on ZRA Smart Invoice data. A supplier scans a verified Smart Invoice, the buyer confirms delivery and commits to pay on the due date, a licensed lender, unseen by users, advances cash on Day 1 at 2% interest, and the VAT share goes into a ring-fenced VAT wallet so it reaches ZRA on time. On the due date the buyer pays into a Zamtel escrow account, and the payment is split automatically between the lender's repayment and the supplier.

> **Prototype notice:** All ZRA VSDC, lender and Zamtel Money (escrow and payments) integrations in this repository are **simulations**. No real taxpayer data, money or credentials may be used. Every simulated screen shows a visible **SIMULATION** badge.

## Team leadership

**Team leader: George Kasanga ([@5054](https://github.com/5054)).** The team leader owns this repository and decides scope, branch structure, workflow, tooling and the open decisions listed below. Changes to this README, `CONTRIBUTING.md`, `.github/`, `scripts/` or branch rules are made by the team leader, or proposed in an issue first and approved by the leader before any pull request.

## Team and modules

Taken from the team's [Division of Work](docs/requirements/Smart_Factor_Division_of_Work.md).

| Module | Owner | Covers |
| --- | --- | --- |
| 1. Authentication, user management and supplier | George (team leader) | Sign-up and login screens, profiles, supplier dashboard, invoice submission |
| 2. Buyer and invoice verification | Kelvin | Mock ZRA verification, buyer dashboard, invoice review, delivery confirmation |
| 3. Financing, wallet and settlement engine | Ephraim | Financing requests, advance calculation, VAT allocation, split settlement |
| Database and authentication | Ephraim | PostgreSQL schema, migrations and seed data; auth API (email/SMS codes, hashed PINs, sessions, the four roles) |
| 4. Intelligence, security and oversight | Kondwani | Virtual Assistant, financial intelligence, fraud monitoring, audit log, ZRA-Admin and Zamtel-Admin dashboards |
| 5. Quality assurance | Rhoda | Tests every feature, records defects, verifies fixes, end-to-end testing |

## Branch guide

Three long-lived branches. Full details in [docs/BRANCHES.md](docs/BRANCHES.md).

| Branch | What goes in it | Who works in it |
| --- | --- | --- |
| `main` | Deployed, working app only. The version ZRA and the judges see. | Team leader merges only |
| `frontend` | The Flutter app (`mobile/`): every screen, for every module | George, Kelvin, Ephraim, Kondwani (their screens) |
| `backend` | `rules-engine/`, `mock-services/` (ZRA VSDC, lender, Zamtel Money: escrow, payments), PostgreSQL (database), auth API, audit log | Kelvin, Ephraim, Kondwani |

## How work reaches `main`

```
frontend/<task>  →  pull request  →  frontend  ┐
                                               ├→  pull request  →  main
backend/<task>   →  pull request  →  backend   ┘   (leader only,
                                                    Rhoda has tested)
```

1. Branch from `frontend` or `backend`, named `frontend/<task>` or `backend/<task>` (e.g. `frontend/buyer-confirm`, `backend/mock-zamtel`).
2. Keep it small: one screen, one endpoint or one rule.
3. Open a pull request into `frontend` or `backend`. Any teammate can approve it (not your own).
4. Rhoda tests `frontend` and `backend` together before a release.
5. The team leader merges into `main` to deploy.

Docs (`docs/`, README) go by pull request straight into `main`, approved by any teammate.

`main`, `frontend` and `backend` are protected: direct pushes are rejected and every merge needs one approval from any teammate.

## Users and roles

The system has **four roles**. Full details, permissions and the login design are in [docs/roles-and-auth.md](docs/roles-and-auth.md).

| Role | Who | Main tasks |
| --- | --- | --- |
| **Supplier** | VAT-registered SME | Signs up, adds Smart Invoices, requests financing, tracks wallets and settlement |
| **Buyer** | Corporate buyer | Reviews invoices, confirms delivery and commits to pay, or disputes or asks a question |
| **Zamtel-Admin** | Zamtel Money operations | Runs the lending queue (advances at 2% interest, terms up to 90 days, funded by a licensed lender users never see) and the Zamtel escrow account between buyer and supplier; manages user accounts, wallets, payouts and settlement; releases held payouts |
| **ZRA-Admin** | ZRA oversight | Manages VAT (allocated and paid), supplier TPINs and supplier compliance; reviews credit-note and risk flags; reads the audit log |

The ZRA VSDC, the licensed lender and Zamtel's payment systems are simulated **services**, not users: nobody logs in as them.

## Requirements and reference documents

Read these before building. Each has a Markdown copy for reading on GitHub and the original Word file in [`docs/requirements/docx/`](docs/requirements/docx/).

| Document | Use it for |
| --- | --- |
| [Prototype Requirements Specification](docs/requirements/ZRA_Zamtel_Smart_Factor_Prototype_Requirements_Specification.md) | **Primary spec**: functional requirements, business rules, MVP scope, acceptance scenarios, open decisions |
| [Feature Dependencies and Development Order](docs/requirements/ZRA_Zamtel_Smart_Factor_Feature_Dependencies_and_Development_Order.md) | What depends on what, build stages and test scenarios |
| [Division of Work](docs/requirements/Smart_Factor_Division_of_Work.md) | Module ownership |
| [Concept Brief](docs/requirements/ZRA_Zamtel_Smart_Factor_Concept_Brief_Final_With_Findings_and_AI_Assistant.md) | Original pitch, Virtual Assistant and Financial Intelligence concepts |
| [Concept and Technical Documentation](docs/ZRA_Zamtel_Smart_Factor_Documentation.docx) | Research, legal framework, worked money flow, fraud rules, risks |
| [API contract (draft)](docs/api-contract.md) | Shared JSON fields, mock endpoints, rules-engine outputs, audit event format |
| [Roles and authentication](docs/roles-and-auth.md) | The four roles, what each can do, and the PostgreSQL login design |
| [Financing design (for review)](docs/financing-design.md) | Database tables, mock lender/Zamtel APIs and the settlement calculation with its tests |
| [User flows (proposed)](docs/flows.md) | Every screen-by-screen flow, with who reviews each one |
| [Sequence diagrams (proposed)](docs/sequence-diagrams.md) | One diagram per flow: who calls whom, in order |
| [Branch structure](docs/BRANCHES.md) | `frontend` / `backend` / `main` branches and where old work moved |

**If documents disagree,** [Roles and authentication](docs/roles-and-auth.md) wins on roles and the database/login stack. Otherwise the Requirements Specification wins, then the Feature Dependencies document. Anything still unclear goes to the team leader.

The concept brief's original model is replaced on these points:

| Original concept brief | Build this instead |
| --- | --- |
| Buyer locks the full amount in escrow on Day 0 | Buyer gives a payment commitment and pays into the Zamtel escrow account on the due date |
| VAT paid straight to ZRA at settlement | VAT goes to a ring-fenced VAT wallet that pays ZRA through the normal return |
| Platform blocks credit notes | Detect, don't block: freeze, recalculate, alert, review |
| Zamtel advances the money | A BoZ-licensed lender advances the money at 2% interest, terms up to 90 days, behind the scenes: users deal only with Smart-Factor and Zamtel. Zamtel Money provides wallets, escrow and payouts |

## Worked example

K116,000 invoice (K100,000 net + K16,000 VAT), 60-day terms (90 days at most), 80% advance, 2% interest. Demo values only; rates are configurable.

| Stage | Operating wallet | VAT wallet | Lender | ZRA |
| --- | ---: | ---: | ---: | ---: |
| Day 1: advance 80% of net (K80,000) | +64,000 | +16,000 | −80,000 | |
| By the 18th: VAT return paid | | −16,000 | | +16,000 |
| Day 60: buyer pays K116,000 into Zamtel escrow | +34,400 | | +81,600 | |
| **Net** | **98,400** | **0** | **+1,600 interest** | **16,000** |

## Rules every module follows

- **Rules decide money.** All amounts, splits and eligibility come from one tested rules engine; no screen recalculates them.
- **Verify, don't trust.** Invoice amounts come from the mock ZRA record, never from what the user types.
- **No financing** without a verified invoice and a buyer commitment, and never twice on the same invoice.
- **The assistant explains; it never** approves financing, decides tax, edits invoices or starts payments.
- **Every state change is audited**, and users see only their own organisation's data.

## Open decisions

The team leader confirms each of these before parallel coding starts. Propose options in an issue; do not decide them in a pull request.

| ID | Decision |
| --- | --- |
| DEC-01 | Buyer payment mechanism (commitment vs collection account) |
| DEC-02 | Exact VAT wallet funding and remittance flow |
| DEC-03 | Recourse if the buyer doesn't pay (interest is set at 2%, terms up to 90 days) |
| DEC-04 | Which assistant features ship in the MVP |
| DEC-05 | Financial intelligence: rule-based indicators or a small forecast |
| DEC-06 | Test devices and deployment environment |
| DEC-07 | Data fields, consent wording and retention |

## Technology baseline (proposed)

Flutter (Dart) app · PostgreSQL database with our own Node.js auth API (email and SMS codes, hashed PINs, role-based sessions), built by Ephraim · Node.js mock services for `/vsdc`, `/lender` and `/zamtel` (escrow, payments) · SHA-256 hash-chained audit log. Supabase is no longer used.

See [CONTRIBUTING.md](CONTRIBUTING.md) for workflow rules and [SECURITY.md](SECURITY.md) for security practice.
