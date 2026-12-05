**ZRA–ZAMTEL SMART-FACTOR**

**SOFTWARE REQUIREMENTS SPECIFICATION**

*Buyer-Confirmed Smart Invoice Finance with Ring-Fenced VAT Set-Aside,  
AI-Assisted Support and Automated Split Settlement*

| **Document purpose** | Define functional, non-functional, integration, security and business requirements. |
|----------------------|-------------------------------------------------------------------------------------|
| **Product**          | ZRA–Zamtel Smart-Factor                                                             |
| **Version**          | 1.1 – Prototype Requirements                                                        |
| **Status**           | Prototype scope – draft for team review                                             |

*Prepared from the Smart-Factor concept brief and technical specification.*

# Document Control and Interpretation

This document consolidates requirements for the proposed Smart-Factor platform. It is based on the supplied concept brief and technical specification, including the restored proposal for an animated, AI-assisted Virtual Assistant and the Financial Intelligence System.

Requirement scope labels:

- MVP – functionality intended for the Innovation Challenge prototype, using clearly labelled sandbox simulations where live institutional integrations are unavailable.

- Should-have – valuable capability that may be demonstrated in a limited form if time and resources permit.

- Future – capability requiring further validation, institutional agreement, data availability or additional implementation effort.

- Must-have / Should-have / Future indicate priority; the Scope column identifies the intended delivery stage.

Important boundary: Smart-Factor is an orchestration and software platform. Credit must be provided by an appropriately licensed financing partner. Zamtel Money is treated as the payment/wallet rail subject to the relevant authorisations and agreements. The prototype must not imply that sandbox connections are live or institutionally approved.

# 1. Product Overview

Smart-Factor is a formal-sector B2B invoice-financing and tax-compliance platform connecting ZRA Smart Invoice verification with Zamtel Money payment and settlement services. It is intended to help eligible VAT-registered suppliers access working capital against verified receivables while supporting VAT set-aside, buyer confirmation, monitoring and automated settlement.

The platform serves VAT-registered SME suppliers, corporate buyers, a Bank of Zambia-licensed bank or non-bank financial institution (NBFI), and authorised ZRA/Zamtel oversight users.

## 1.1 Product objectives

- Enable suppliers to submit and verify Smart Invoice identifiers and request early financing.

- Allow corporate buyers to confirm delivery and record a payment commitment.

- Support a restricted VAT wallet/set-aside workflow, subject to approved tax and payment arrangements.

- Calculate financing, repayment, VAT allocation and settlement using deterministic, auditable rules.

- Detect invoice inconsistencies, duplicate submissions, double financing and suspicious transaction events.

- Provide users with clear transaction status, financial visibility and guided assistance.

- Demonstrate institutional interactions through labelled sandbox services in the prototype.

# 2. Stakeholders and User Roles

| **ID**    | **Requirement**                                                                                                              | **Priority**     | **Scope**                   |
|-----------|------------------------------------------------------------------------------------------------------------------------------|------------------|-----------------------------|
| **ST-01** | Supplier (VAT-registered SME): submits Smart Invoices, views verification results, requests financing and tracks settlement. | Primary          | MVP                         |
| **ST-02** | Corporate buyer: reviews invoice and delivery details, confirms or disputes the transaction, and records payment commitment. | Primary          | MVP                         |
| **ST-03** | Zamtel-Admin (Zamtel Money operations): manages user accounts, wallets, collections, payouts and settlement; releases held payouts. | Internal         | MVP                         |
| **ST-04** | ZRA-Admin (ZRA oversight): views invoice verification and compliance, tracks VAT remittance, reviews credit-note and risk flags and the audit history. | Oversight        | Sandbox MVP                 |

> **Team decision (2026-12-04):** the system has four user roles: Supplier, Buyer, Zamtel-Admin and ZRA-Admin. The licensed finance partner, the Zamtel Money payment rail and the ZRA VSDC are simulated services, not users. The platform administrator and risk/compliance officer roles are covered by the two admin roles. A BoZ-licensed lender funds each advance behind the scenes (2% flat interest, terms of at most 90 days; a mock in the prototype), so BR-03 holds. Users deal only with Smart-Factor and Zamtel, and Zamtel is the escrow account between buyer and supplier. The ZRA-Admin manages VAT, TPINs and supplier compliance. See [Roles and authentication](../roles-and-auth.md).

## 2.1 Role and access principles

- Users shall only access records and actions permitted by their assigned role and organisation.

- Supplier and buyer data shall be isolated so one business cannot access another business's confidential records.

- Administrative and oversight access shall be limited, authenticated and logged.

- The finance partner shall access only the information required to assess and administer financing, subject to consent and agreements.

# 3. Functional Requirements

The following requirements describe what the system shall do. Requirements marked MVP are intended for the challenge prototype; external services may be simulated.

## 3.1 User Registration, Authentication and Profile Management

| **ID**       | **Requirement**                                                                                                                                | **Priority** | **Scope** |
|--------------|------------------------------------------------------------------------------------------------------------------------------------------------|--------------|-----------|
| **FR-A-001** | The system shall allow a supplier user to register an account using the required business and authorised-user information.                     | Must-have    | MVP       |
| **FR-A-002** | The system shall allow a corporate buyer user to register or be provisioned by an administrator.                                               | Must-have    | MVP       |
| **FR-A-003** | The system shall authenticate users using phone-based OTP and a secure PIN or another approved authentication method.                          | Must-have    | MVP       |
| **FR-A-004** | The system shall support role-based access for four roles: Supplier, Buyer, Zamtel-Admin and ZRA-Admin.                   | Must-have    | MVP       |
| **FR-A-005** | The system shall allow authorised users to view and update permitted profile information.                                                      | Should-have  | MVP       |
| **FR-A-006** | The system shall support account recovery and credential reset using a verified process.                                                       | Should-have  | MVP       |
| **FR-A-007** | The system shall allow administrators to suspend, reactivate or deactivate accounts with a recorded reason.                                    | Should-have  | MVP       |
| **FR-A-008** | The system shall require additional verification for sensitive actions, such as changing a payout wallet or approving a high-risk transaction. | Must-have    | MVP       |

## 3.2 Business and Identity Verification

| **ID**       | **Requirement**                                                                                                                                  | **Priority** | **Scope**                    |
|--------------|--------------------------------------------------------------------------------------------------------------------------------------------------|--------------|------------------------------|
| **FR-B-001** | The system shall capture the business identity details required for onboarding, including applicable business registration and TPIN information. | Must-have    | MVP – simulated verification |
| **FR-B-002** | The system shall associate each user account with an approved business and role.                                                                 | Must-have    | MVP                          |
| **FR-B-003** | The system shall verify that the buyer account approving an invoice corresponds to the buyer identity/TPIN recorded on the invoice.              | Must-have    | MVP                          |
| **FR-B-004** | The system shall record the verification source, result, timestamp and any exception.                                                            | Must-have    | MVP                          |
| **FR-B-005** | The system shall support review of failed or incomplete business verification by an authorised administrator.                                    | Should-have  | MVP                          |

## 3.3 Smart Invoice Submission and Verification

| **ID**       | **Requirement**                                                                                                                                                           | **Priority** | **Scope**     |
|--------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------|---------------|
| **FR-C-001** | The system shall allow a supplier to capture or enter a Smart Invoice QR code or Mark ID.                                                                                 | Must-have    | MVP           |
| **FR-C-002** | The system shall retrieve or simulate retrieval of the corresponding invoice record from the ZRA VSDC interface.                                                          | Must-have    | MVP – sandbox |
| **FR-C-003** | The system shall display the verified invoice number/Mark ID, supplier, buyer, invoice date, net amount, VAT amount and total where provided by the verification service. | Must-have    | MVP           |
| **FR-C-004** | The system shall reject an unknown Mark ID or failed verification/signature check.                                                                                        | Must-have    | MVP           |
| **FR-C-005** | The system shall reject or flag discrepancies between submitted details and the authoritative invoice record.                                                             | Must-have    | MVP           |
| **FR-C-006** | The system shall detect and reject an invoice Mark ID already registered in Smart-Factor.                                                                                 | Must-have    | MVP           |
| **FR-C-007** | The system shall maintain the verification result and source response in the transaction history.                                                                         | Must-have    | MVP           |
| **FR-C-008** | The system shall not create, issue, amend or cancel ZRA tax invoices on behalf of ZRA.                                                                                    | Must-have    | MVP           |

## 3.4 Buyer Confirmation and Payment Commitment

| **ID**       | **Requirement**                                                                                                                                                                                     | **Priority** | **Scope**       |
|--------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------|-----------------|
| **FR-D-001** | The system shall notify the relevant corporate buyer when a supplier submits an invoice requiring confirmation.                                                                                     | Must-have    | MVP             |
| **FR-D-002** | The system shall allow an authorised buyer user to review the invoice and associated delivery details.                                                                                              | Must-have    | MVP             |
| **FR-D-003** | The system shall allow the buyer to confirm, reject or request clarification on the transaction.                                                                                                    | Must-have    | MVP             |
| **FR-D-004** | The system shall capture the buyer's confirmation decision, user identity, timestamp and reason where applicable.                                                                                   | Must-have    | MVP             |
| **FR-D-005** | The system shall record the agreed payment due date and payment commitment terms.                                                                                                                   | Must-have    | MVP             |
| **FR-D-006** | Where supported by the agreed legal and technical arrangement, the system shall capture the buyer's irrevocable payment commitment as a digitally signed or otherwise verifiable electronic record. | Should-have  | MVP – simulated |
| **FR-D-007** | The system shall prevent a financing request from proceeding until the required buyer confirmation and commitment conditions are satisfied.                                                         | Must-have    | MVP             |

## 3.5 Financing Request and Finance Partner Workflow

| **ID**       | **Requirement**                                                                                                                                                                            | **Priority** | **Scope**                                      |
|--------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------|------------------------------------------------|
| **FR-E-001** | The system shall allow an eligible supplier to request an early advance against a verified and buyer-confirmed invoice.                                                                    | Must-have    | MVP                                            |
| **FR-E-002** | The system shall calculate an indicative advance amount using configured financing rules and the eligible net invoice value.                                                               | Must-have    | MVP                                            |
| **FR-E-003** | The system shall display the proposed advance, fee, repayment amount, duration and applicable terms before supplier acceptance.                                                            | Must-have    | MVP                                            |
| **FR-E-004** | The system shall record supplier acceptance or rejection of the financing offer.                                                                                                           | Must-have    | MVP                                            |
| **FR-E-005** | The system shall submit the financing request to the licensed finance partner or a clearly labelled simulated lender service.                                                              | Must-have    | MVP – sandbox                                  |
| **FR-E-006** | The system shall record the finance partner's decision, approved amount, pricing, conditions and decision timestamp.                                                                       | Must-have    | MVP – simulated                                |
| **FR-E-007** | The system shall prevent Smart-Factor from representing itself or Zamtel as the lender unless the required authorisation and arrangement are confirmed.                                    | Must-have    | MVP                                            |
| **FR-E-008** | The system shall prevent a receivable from being financed more than once within the platform and shall check available security-interest information where an approved integration exists. | Must-have    | MVP – internal check; external registry future |
| **FR-E-009** | The system shall display financing application status and the reason for rejection or referral where the finance partner provides it.                                                      | Should-have  | MVP                                            |

## 3.6 VAT Set-Aside and Tax Information

| **ID**       | **Requirement**                                                                                                                                                           | **Priority** | **Scope**         |
|--------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------|-------------------|
| **FR-F-001** | The system shall calculate an indicative VAT allocation from verified invoice data using configured tax rules.                                                            | Must-have    | MVP – test cases  |
| **FR-F-002** | The system shall support a distinct supplier VAT wallet or restricted VAT sub-account where the payment provider and approved arrangements permit it.                     | Must-have    | MVP – simulated   |
| **FR-F-003** | The system shall restrict the VAT wallet's permitted use to approved tax-payment flows, subject to payment-provider capability and legal validation.                      | Must-have    | MVP – simulated   |
| **FR-F-004** | The system shall display VAT set-aside balances and related transaction history to authorised supplier users.                                                             | Should-have  | MVP               |
| **FR-F-005** | The system shall not represent the VAT shown on a single sales invoice as the supplier's final VAT liability without accounting for applicable input VAT and adjustments. | Must-have    | MVP               |
| **FR-F-006** | The system shall support the release or treatment of any unused VAT set-aside balance only through an approved and auditable process.                                     | Should-have  | Future / validate |
| **FR-F-007** | The system shall provide VAT due-date reminders based on configured tax periods and verified/approved tax information.                                                    | Should-have  | MVP – simulated   |
| **FR-F-008** | The system shall not submit VAT returns or make tax determinations on behalf of ZRA unless an approved service and authority explicitly support that function.            | Must-have    | MVP               |

## 3.7 Wallets, Collection and Automated Split Settlement

| **ID**       | **Requirement**                                                                                                                     | **Priority** | **Scope**       |
|--------------|-------------------------------------------------------------------------------------------------------------------------------------|--------------|-----------------|
| **FR-G-001** | The system shall maintain a transaction view of the supplier operating wallet, VAT wallet, collection account and financing ledger. | Must-have    | MVP – simulated |
| **FR-G-002** | The system shall generate a settlement schedule from verified invoice, financing and payment data.                                  | Must-have    | MVP             |
| **FR-G-003** | The system shall calculate lender repayment, fees, VAT allocation and supplier residual using deterministic rules.                  | Must-have    | MVP             |
| **FR-G-004** | The system shall display the proposed split before settlement execution where user or operator confirmation is required.            | Should-have  | MVP             |
| **FR-G-005** | The system shall initiate or simulate collection of the buyer's payment through the authorised Zamtel Money payment rail.           | Must-have    | MVP – sandbox   |
| **FR-G-006** | The system shall route settlement amounts to the appropriate recipient accounts according to approved settlement instructions.      | Must-have    | MVP – simulated |
| **FR-G-007** | The system shall record each settlement leg, amount, destination, status, timestamp and provider reference.                         | Must-have    | MVP             |
| **FR-G-008** | The system shall handle failed, delayed, partial or duplicate payment notifications without silently duplicating a payout.          | Must-have    | MVP             |
| **FR-G-009** | The system shall reconcile the buyer payment against the invoice and settlement schedule.                                           | Must-have    | MVP             |
| **FR-G-010** | The system shall support late-payment status and escalation according to the agreed financing and buyer commitment terms.           | Should-have  | MVP – simulated |

## 3.8 Credit Notes, Amendments and Exception Handling

| **ID**       | **Requirement**                                                                                                                                         | **Priority** | **Scope**            |
|--------------|---------------------------------------------------------------------------------------------------------------------------------------------------------|--------------|----------------------|
| **FR-H-001** | The system shall monitor the status of financed invoices for authorised credit-note or adjustment events where the ZRA interface supports this.         | Must-have    | MVP – simulated      |
| **FR-H-002** | The system shall not categorically block legitimate credit notes or invoice corrections.                                                                | Must-have    | MVP                  |
| **FR-H-003** | When a credit note is detected, the system shall flag the transaction, freeze further advances where appropriate and recalculate the affected exposure. | Must-have    | MVP                  |
| **FR-H-004** | The system shall notify relevant supplier, buyer, finance partner and oversight users according to configured permissions.                              | Should-have  | MVP                  |
| **FR-H-005** | The system shall record the original invoice reference, credit-note reference, reason code, changed amounts and verification outcome where available.   | Must-have    | MVP                  |
| **FR-H-006** | The system shall support manual review and an auditable resolution of disputed or exceptional cases.                                                    | Must-have    | MVP                  |
| **FR-H-007** | The system shall support special handling for zero-rated, exempt and VAT-withholding-agent transactions based on validated business rules.              | Should-have  | MVP – test scenarios |

## 3.9 Fraud Detection and Risk Monitoring

| **ID**       | **Requirement**                                                                                                                                                | **Priority** | **Scope** |
|--------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------|-----------|
| **FR-I-001** | The system shall reject an invoice when its Mark ID is unknown or its verification/signature check fails.                                                      | Must-have    | MVP       |
| **FR-I-002** | The system shall reject or flag invoice data mismatches, including amount, VAT, buyer TPIN or invoice date discrepancies.                                      | Must-have    | MVP       |
| **FR-I-003** | The system shall detect duplicate invoice identifiers already registered on Smart-Factor.                                                                      | Must-have    | MVP       |
| **FR-I-004** | The system shall block an advance when the receivable is already financed within the platform.                                                                 | Must-have    | MVP       |
| **FR-I-005** | The system shall flag a credit note detected after financing and trigger exposure recalculation and review.                                                    | Must-have    | MVP       |
| **FR-I-006** | The system shall flag invoice values that exceed configured supplier baselines for manual risk review.                                                         | Should-have  | MVP       |
| **FR-I-007** | The system shall block buyer approval when the approving buyer identity does not match the invoice buyer identity.                                             | Must-have    | MVP       |
| **FR-I-008** | The system shall hold a payout and require step-up verification when payout wallet details are changed within a configured high-risk period before settlement. | Must-have    | MVP       |
| **FR-I-009** | The system shall record fraud/risk alerts, trigger conditions, actions taken and reviewer outcomes.                                                            | Must-have    | MVP       |
| **FR-I-010** | The system shall treat a risk flag as an indication for investigation, not conclusive proof of fraud.                                                          | Must-have    | MVP       |

## 3.10 AI-Assisted Smart-Factor Virtual Assistant

| **ID**       | **Requirement**                                                                                                                                                      | **Priority** | **Scope**          |
|--------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------|--------------------|
| **FR-J-001** | The system shall provide an interactive Virtual Assistant for supplier and corporate buyer users.                                                                    | Should-have  | MVP – bounded demo |
| **FR-J-002** | The assistant shall be presented through a conversational interface and may use an animated on-screen character.                                                     | Should-have  | MVP – UI demo      |
| **FR-J-003** | The assistant shall guide users through invoice submission, verification, buyer confirmation, financing application and payment tracking.                            | Should-have  | MVP – bounded demo |
| **FR-J-004** | The assistant shall answer common questions about platform workflows, invoice statuses, financing terminology and VAT information using approved knowledge and data. | Should-have  | MVP – bounded demo |
| **FR-J-005** | The assistant shall explain system-generated verification outcomes, alerts and application statuses in plain language.                                               | Should-have  | MVP – simulated    |
| **FR-J-006** | The assistant shall direct users to relevant screens or next steps rather than performing unauthorised actions.                                                      | Should-have  | MVP                |
| **FR-J-007** | The assistant shall identify when it cannot answer reliably and direct the user to an appropriate support or authorised institution contact.                         | Must-have    | MVP                |
| **FR-J-008** | The assistant shall not independently approve financing, calculate binding tax liability, amend invoices, change account details or initiate payments.               | Must-have    | MVP                |
| **FR-J-009** | The assistant shall use only data the authenticated user is authorised to access.                                                                                    | Must-have    | MVP                |
| **FR-J-010** | The system may extend the assistant to additional Zambian languages, including Bemba and Nyanja, subject to language quality validation.                             | Future       | Future             |

## 3.11 Financial Intelligence System

| **ID**       | **Requirement**                                                                                                                             | **Priority** | **Scope**                |
|--------------|---------------------------------------------------------------------------------------------------------------------------------------------|--------------|--------------------------|
| **FR-K-001** | The system shall provide a Financial Intelligence capability that analyses authorised invoice, payment, financing and VAT-related records.  | Should-have  | MVP – simulated insights |
| **FR-K-002** | The system shall summarise outstanding invoices and expected customer receipts.                                                             | Should-have  | MVP                      |
| **FR-K-003** | The system shall provide cash-flow indicators based on recorded receivables, expected payments and known obligations.                       | Should-have  | MVP                      |
| **FR-K-004** | The system shall identify upcoming payment commitments and potential cash-flow pressure.                                                    | Should-have  | MVP                      |
| **FR-K-005** | The system shall provide VAT-related reminders and explanatory insights based on approved tax data.                                         | Should-have  | MVP – simulated          |
| **FR-K-006** | The system may provide trend analysis and forecasts where sufficient reliable historical data is available.                                 | Future       | Future                   |
| **FR-K-007** | The system shall explain the key data or factors contributing to a generated insight where feasible.                                        | Should-have  | MVP                      |
| **FR-K-008** | The system shall label estimates and forecasts as estimates and shall not present them as guaranteed outcomes.                              | Must-have    | MVP                      |
| **FR-K-009** | The Financial Intelligence System shall support decisions but shall not replace lender credit approval or authoritative tax determinations. | Must-have    | MVP                      |

## 3.12 Smart Business Health Dashboard and Notifications

| **ID**       | **Requirement**                                                                                                                                                                     | **Priority** | **Scope** |
|--------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------|-----------|
| **FR-L-001** | The system shall provide suppliers with a dashboard showing outstanding invoices, expected receipts, financing applications and balances, VAT information and settled transactions. | Should-have  | MVP       |
| **FR-L-002** | The system shall provide corporate buyers with invoices awaiting confirmation, confirmed commitments, due dates and payment status.                                                 | Should-have  | MVP       |
| **FR-L-003** | The system shall provide authorised oversight users with operational metrics and exception summaries.                                                                               | Should-have  | MVP       |
| **FR-L-004** | The system shall notify relevant users about invoice verification results, buyer actions, financing decisions, payment events and exceptions.                                       | Should-have  | MVP       |
| **FR-L-005** | The system shall provide reminders for upcoming due dates and overdue transactions based on configured rules.                                                                       | Should-have  | MVP       |
| **FR-L-006** | The system shall allow users to view notification history.                                                                                                                          | Could-have   | MVP       |

## 3.13 Reconciliation, Reporting and Audit Trail

| **ID**       | **Requirement**                                                                                                                                        | **Priority** | **Scope** |
|--------------|--------------------------------------------------------------------------------------------------------------------------------------------------------|--------------|-----------|
| **FR-M-001** | The system shall reconcile invoice values, financing advances, fees, buyer payments, lender repayments, VAT allocations and supplier payouts.          | Must-have    | MVP       |
| **FR-M-002** | The system shall flag mismatches between expected and received transaction amounts or statuses.                                                        | Must-have    | MVP       |
| **FR-M-003** | The system shall maintain an event history for invoice submission, verification, buyer confirmation, financing decisions, credit notes and settlement. | Must-have    | MVP       |
| **FR-M-004** | The system shall generate tamper-evident audit records using a hash-chained log or equivalent control.                                                 | Must-have    | MVP       |
| **FR-M-005** | The system shall allow authorised users to view or export permitted transaction and reconciliation reports.                                            | Should-have  | MVP       |
| **FR-M-006** | The system shall record administrative actions and changes to sensitive configuration.                                                                 | Must-have    | MVP       |

# 4. Business Rules

| **ID**    | **Requirement**                                                                                                                          | **Priority** | **Scope** |
|-----------|------------------------------------------------------------------------------------------------------------------------------------------|--------------|-----------|
| **BR-01** | Only invoices verified against an authoritative ZRA Mark ID/record may proceed to financing assessment.                                  | Mandatory    | MVP       |
| **BR-02** | Buyer confirmation and required payment commitment conditions must be satisfied before an advance is eligible.                           | Mandatory    | MVP       |
| **BR-03** | Credit must originate from an appropriately licensed finance partner.                                                                    | Mandatory    | MVP       |
| **BR-04** | Zamtel Money payment and wallet functions must operate within applicable authorisations and approved arrangements.                       | Mandatory    | MVP       |
| **BR-05** | Financing percentages, fees, terms and eligibility are configurable commercial parameters, not universal constants.                      | Mandatory    | MVP       |
| **BR-06** | VAT shown on an invoice must not automatically be treated as final VAT payable; applicable input VAT and adjustments must be considered. | Mandatory    | MVP       |
| **BR-07** | A VAT wallet/set-aside is distinct from a determination of final VAT liability and must follow an approved tax-payment process.          | Mandatory    | MVP       |
| **BR-08** | Legitimate credit notes and corrections must remain possible and must trigger appropriate monitoring and recalculation.                  | Mandatory    | MVP       |
| **BR-09** | The same receivable must not be financed more than once through Smart-Factor; external checks depend on available authorised data.       | Mandatory    | MVP       |
| **BR-10** | All money calculations and settlement instructions must be deterministic, tested and auditable.                                          | Mandatory    | MVP       |
| **BR-11** | AI-assisted features may explain and analyse but may not override financial rules or regulated decisions.                                | Mandatory    | MVP       |
| **BR-12** | All prototype institutional integrations and synthetic records must be clearly labelled as simulations.                                  | Mandatory    | MVP       |

# 5. Non-Functional Requirements

These requirements describe the quality attributes and operational constraints of the platform. Numeric targets should be agreed and tested by the team; the source documents do not define production service-level figures.

| **ID**        | **Requirement**                                                                                                                            | **Priority** | **Scope**                  |
|---------------|--------------------------------------------------------------------------------------------------------------------------------------------|--------------|----------------------------|
| **NFR-A-001** | The system shall enforce authentication and role-based authorisation for all protected functions.                                          | Must-have    | MVP                        |
| **NFR-A-002** | The system shall encrypt sensitive information in transit and protect stored sensitive information using appropriate encryption controls.  | Must-have    | MVP                        |
| **NFR-A-003** | The system shall maintain audit records for security-sensitive and financial events.                                                       | Must-have    | MVP                        |
| **NFR-A-004** | The system shall isolate supplier, buyer and oversight data according to organisation and role permissions.                                | Must-have    | MVP                        |
| **NFR-A-005** | The system shall minimise collection and retention of personal and business data to what is necessary for defined purposes.                | Must-have    | MVP                        |
| **NFR-A-006** | The system shall obtain and record appropriate user consent where required for data processing and external sharing.                       | Must-have    | MVP                        |
| **NFR-A-007** | The system shall support secure API authentication, input validation and protection against unauthorised requests.                         | Must-have    | MVP                        |
| **NFR-A-008** | The system shall provide clear feedback for successful, pending, rejected and failed operations.                                           | Must-have    | MVP                        |
| **NFR-A-009** | The mobile interface shall be usable on supported Android and iOS devices and accommodate common mobile screen sizes.                      | Must-have    | MVP                        |
| **NFR-A-010** | The system shall preserve transaction consistency and prevent duplicate financial actions when requests or callbacks are repeated.         | Must-have    | MVP                        |
| **NFR-A-011** | The system shall provide error handling and operational logs to support diagnosis of failed integrations and transactions.                 | Must-have    | MVP                        |
| **NFR-A-012** | The system architecture should support additional users, businesses and transaction volumes without requiring a complete redesign.         | Should-have  | Architecture               |
| **NFR-A-013** | The system should provide backup and recovery procedures appropriate to the selected hosting and database services.                        | Should-have  | MVP / deployment           |
| **NFR-A-014** | The system should meet performance targets agreed by the team for login, invoice lookup, dashboard loading and transaction status updates. | Should-have  | MVP – target to be defined |

# 6. External Interface and Integration Requirements

| **ID**       | **Requirement**                                                                                                                                                        | **Priority** | **Scope**       |
|--------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------|-----------------|
| **IR-A-001** | The platform shall provide a ZRA VSDC integration adapter for invoice Mark ID verification; the challenge prototype may use a mock service.                            | Must-have    | MVP – sandbox   |
| **IR-A-002** | The platform shall use ZRA-sourced invoice data as the authoritative source for invoice amounts and identity details where such integration is approved.               | Must-have    | MVP – simulated |
| **IR-A-003** | The platform shall provide a Zamtel Money integration adapter for wallet, collection and payout operations; the prototype may simulate these operations.               | Must-have    | MVP – sandbox   |
| **IR-A-004** | The platform shall provide a lender integration interface for financing application, decision, disbursement and repayment status; the prototype may use a mock lender. | Must-have    | MVP – sandbox   |
| **IR-A-005** | The platform shall define request/response formats, authentication, error codes, timeout handling and transaction references for each integration.                     | Must-have    | MVP             |
| **IR-A-006** | The platform shall handle unavailable external services by showing a clear pending or failed state and shall not assume a transaction succeeded without confirmation.  | Must-have    | MVP             |
| **IR-A-007** | The platform should support an authorised security-interest or collateral registry check if access and integration are available.                                      | Future       | Future          |

# 7. Data Requirements

The following data groups are expected. Exact fields, retention periods and lawful bases must be confirmed during detailed design and institutional/regulatory review.

| **ID**    | **Requirement**                                                                                                                            | **Priority** | **Scope**                          |
|-----------|--------------------------------------------------------------------------------------------------------------------------------------------|--------------|------------------------------------|
| **DR-01** | User and business profile: user ID, business ID, role, contact details, TPIN and verification status as applicable.                        | MVP          | Access-controlled                  |
| **DR-02** | Invoice record: Mark ID, invoice reference, supplier/buyer identifiers, issue date, net amount, VAT, total and verification response.      | MVP          | Authoritative fields from ZRA/mock |
| **DR-03** | Buyer commitment: buyer identity, decision, delivery confirmation, payment due date, commitment record and timestamp.                      | MVP          | Auditable                          |
| **DR-04** | Financing record: request, eligibility result, approved amount, fee, terms, lender decision and disbursement status.                       | MVP          | Restricted                         |
| **DR-05** | Wallet and payment record: wallet references, collection, payout legs, provider references, statuses and timestamps.                       | MVP          | Highly restricted                  |
| **DR-06** | Tax-related record: VAT set-aside amount, VAT wallet balance, due-date information and tax-payment references where available.             | MVP          | Sensitive                          |
| **DR-07** | Credit-note and exception record: original invoice reference, reason code, changed values, review status and resolution.                   | MVP          | Auditable                          |
| **DR-08** | Risk and audit record: rule triggered, event details, action, reviewer and hash-chain metadata.                                            | MVP          | Tamper-evident                     |
| **DR-09** | Assistant and intelligence context: approved FAQs, user-authorised transaction context, generated insights and relevant source timestamps. | MVP / future | Minimise and permission            |

# 8. MVP Scope and Delivery Priorities

| **ID**     | **Requirement**                                                                                                                           | **Priority**                                    | **Scope**         |
|------------|-------------------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------|-------------------|
| **MVP-01** | Phone OTP/PIN login, business profiles and role-based access.                                                                             | Must-have                                       | MVP               |
| **MVP-02** | Smart Invoice QR/Mark ID capture and simulated ZRA verification.                                                                          | Must-have                                       | MVP               |
| **MVP-03** | Buyer invoice/delivery confirmation and payment commitment simulation.                                                                    | Must-have                                       | MVP               |
| **MVP-04** | Financing quote, acceptance and mock lender decision/disbursement.                                                                        | Must-have                                       | MVP               |
| **MVP-05** | VAT set-aside wallet simulation and transparent calculation.                                                                              | Must-have                                       | MVP               |
| **MVP-06** | Deterministic split-settlement and reconciliation engine.                                                                                 | Must-have                                       | MVP               |
| **MVP-07** | Fraud rules covering unknown/mismatched/duplicate invoice, double financing, credit note, unusual value, TPIN mismatch and wallet change. | Must-have                                       | MVP               |
| **MVP-08** | Tamper-evident audit log and MFA/step-up verification demonstration.                                                                      | Must-have                                       | MVP               |
| **MVP-09** | Animated Virtual Assistant with a bounded set of conversational guidance and status explanations.                                         | Should-have                                     | MVP demo          |
| **MVP-10** | Financial Intelligence demonstration using synthetic invoice/payment/VAT data and simple cash-flow indicators.                            | Should-have                                     | MVP demo          |
| **MVP-11** | Supplier business health dashboard and basic oversight metrics.                                                                           | Should-have                                     | MVP demo          |
| **MVP-12** | VAT-specific credit application/assessment journey.                                                                                       | Explore                                         | Future / validate |
| **MVP-13** | Production integrations, live lending, binding tax determination and live ZRA/Zamtel approvals.                                           | Out of prototype scope unless formally approved | Future            |

# 9. Proposed Technology Baseline

| **ID**      | **Requirement**                                                                                                 | **Priority** | **Scope** |
|-------------|-----------------------------------------------------------------------------------------------------------------|--------------|-----------|
| **TECH-01** | Mobile application: Flutter (Dart) for Android and iOS.                                                         | Proposed     | MVP       |
| **TECH-02** | Backend and authentication: PostgreSQL with a Node.js auth API (email/SMS OTP, hashed PIN, role-based sessions) and row-level security. Supabase is not used. Owner: Ephraim.                | Proposed     | MVP       |
| **TECH-03** | Mock institutional APIs: Node.js/Express endpoints for VSDC, Zamtel and lender workflows.                       | Proposed     | MVP       |
| **TECH-04** | Rules and audit engine: pure TypeScript/Dart functions with unit-tested calculations and SHA-256 hash chaining. | Proposed     | MVP       |

This is the technology baseline stated in the technical specification. The team should confirm final architecture, hosting, API contracts and implementation responsibilities before development.

# 10. Acceptance and Validation Approach

The team should create test cases for each requirement. At minimum, the prototype should demonstrate the following end-to-end scenarios:

- Valid invoice: Mark ID is found, details match, buyer confirms, financing is approved in the mock lender, and settlement is calculated correctly.

- Unknown invoice: verification fails and the submission is rejected.

- Data mismatch: invoice amount, VAT, buyer TPIN or date differs from the verified record and the system rejects or flags it.

- Duplicate invoice: the same Mark ID cannot be registered and financed twice.

- Double financing: an already-financed receivable is blocked from another advance.

- Credit note after financing: exposure is frozen/recalculated and relevant parties are alerted; legitimate credit-note handling remains possible.

- Buyer identity mismatch: approval is blocked when the buyer account does not match the invoice buyer.

- Payout wallet change: payout is held and step-up verification is required.

- Settlement: the system calculates and records each payout leg, handles repeated callbacks safely and reconciles the result.

- Assistant: the assistant explains supported statuses and FAQs, respects user permissions and refuses to make unauthorised financial or tax decisions.

- Financial intelligence: dashboard insights are calculated from synthetic data, labelled as estimates and traceable to source records.

- Sandbox labelling: all simulated institutional responses are clearly identified as demonstrations.

# 11. Assumptions, Dependencies and Open Decisions

- Availability and permitted use of ZRA VSDC/Smart Invoice verification APIs must be confirmed with ZRA. The prototype uses mock/sandbox services unless access is formally granted.

- Zamtel Money wallet, collection, escrow-like controls and split-payout capabilities must be validated with Zamtel and the relevant payment rules.

- A licensed bank or NBFI must agree to the financing product, underwriting, pricing, disbursement and repayment arrangements.

- The legal and operational structure of the buyer payment commitment, escrow/collection arrangement and receivable security must be reviewed by qualified legal and regulatory stakeholders.

- The restricted VAT wallet model, permitted flows and treatment of unused balances require tax, payment and legal validation.

- Financing advance percentages, fees, eligibility criteria, tenor, recourse and late-payment handling are configurable assumptions and require partner agreement.

- Access to PACRA collateral registry or other external double-pledging information is not assumed unless an approved integration is available.

- The AI assistant's chosen model/provider, approved knowledge sources, language support, data handling and operating cost remain to be selected.

- Financial Intelligence forecasting requires sufficient reliable data; prototype insights may use synthetic data and simple rules rather than production machine learning.

- Production performance, availability, recovery and retention targets must be agreed before deployment.

# 12. Items Requiring Team Confirmation

| **ID**     | **Requirement**                                                                                                                                                                                                 | **Priority**                 | **Scope** |
|------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|------------------------------|-----------|
| **DEC-01** | Confirm whether the buyer payment mechanism is an escrow lock, irrevocable payment commitment, or collection-account arrangement. The technical specification favours buyer commitment without Day-0 cash lock. | Team + partners              | Open      |
| **DEC-02** | Confirm the precise VAT wallet funding and remittance flow and ensure it aligns with actual VAT liability and normal VAT return processes.                                                                      | Team + tax/legal review      | Open      |
| **DEC-03** | Confirm lender partner role, financing product structure, fee model, underwriting and recourse.                                                                                                                 | Team + lender                | Open      |
| **DEC-04** | Confirm which AI assistant functions can be delivered in the challenge prototype and whether the animated character is in the MVP.                                                                              | Team                         | Open      |
| **DEC-05** | Confirm whether the Financial Intelligence System MVP uses rule-based indicators only or includes a small forecasting demonstration.                                                                            | Team                         | Open      |
| **DEC-06** | Agree numeric non-functional targets, test devices, supported platforms and prototype deployment environment.                                                                                                   | Development team             | Open      |
| **DEC-07** | Confirm data fields, consent wording, retention, privacy and security controls.                                                                                                                                 | Team + relevant stakeholders | Open      |

# 13. Source Basis

This requirements baseline was prepared from the supplied ZRA–Zamtel Smart-Factor Concept Brief and the seven-page ZRA–Zamtel Smart-Factor Concept & Technical Specification. It consolidates their stated workflows, stakeholder roles, rules, proposed technology, fraud controls and MVP roadmap, and includes the previously proposed AI-assisted animated Virtual Assistant and Financial Intelligence System as proposed product capabilities.

This document is a working requirements baseline, not legal, tax, regulatory or lender approval. Any live financial, tax or institutional workflow must be validated with the relevant authorised organisations before production use.

# 14. Prototype Development Methodology and Testing Approach

Smart-Factor is an Innovation Challenge prototype, not a production financial platform. The requirements should therefore remain achievable within the team's time and resources. The goal is to demonstrate the main user journeys and core system logic using sample data and mock services where live integrations are unavailable.

## 14.1 Agile and V-Model Approach

- **Agile-style development:** Build the application in small, visible features or short iterations. Review progress regularly and adjust the backlog when the team agrees a change is needed.

- **V-Model testing principles:** Think about how each feature will be tested while agreeing its requirements and design. Prepare simple test scenarios before or during development, then run them when the feature is ready.

- **Feature-by-feature testing:** Test each visible feature as soon as a usable version is available. Fix important defects and retest before treating the feature as complete.

- **Prototype flexibility:** Requirements can be refined as the team learns. Record agreed changes, especially if they affect the main transaction workflow.

## 14.2 Testing Responsibilities

Rhoda will be the primary application tester and will carry out most feature testing. Developers remain responsible for checking their own work, fixing reported defects and supporting retesting. Other team members may help review important calculations and the overall user experience.

- Rhoda tests each completed feature against its agreed purpose and simple acceptance criteria.

- Record issues with a short description, steps to reproduce, expected result, actual result and screenshot where useful.

- The relevant developer investigates and fixes the issue.

- Rhoda retests the fix and records whether it is resolved.

- A feature may be marked complete when its main demonstration flow works and no critical issue prevents its use. Minor cosmetic issues can be recorded for later if they do not affect the demonstration.

## 14.3 Prototype-Level Testing Expectations

- Prioritise the main user journeys: supplier invoice submission, invoice verification, buyer confirmation, financing request, VAT set-aside display, settlement calculation and transaction tracking.

- Use sample or synthetic data. Clearly label mocked ZRA, Zamtel Money and lender responses as simulations.

- Where a live API is unavailable, test the mock integration and how the application handles success, failure and pending responses.

- Test common invalid inputs and important exceptions, such as duplicate invoices, buyer-detail mismatches, credit-note changes and repeated payment callbacks.

- Test the Virtual Assistant with a small set of approved questions and expected answers; a full production AI service is not required.

- Demonstrate the Financial Intelligence System with sample data and simple indicators; sophisticated predictive modelling is not required.

- Check login, role access and key transaction screens. Independent penetration testing or production security certification is outside the prototype scope.

- Use practical manual testing and a small number of automated unit tests for important calculations and rules where feasible.

## 14.4 Simplified Feature Completion Criteria

- The feature can be opened and used through the intended prototype interface.

- The main workflow works using sample data or the relevant mock service.

- Basic validation and error messages work for common mistakes.

- Important issues found by Rhoda have been fixed or recorded with an agreed workaround.

- The feature is ready for an internal review or challenge demonstration.

## 14.5 Outside the Prototype Scope

- Live production integration with ZRA, Zamtel Money, PACRA or a lender unless access is formally provided.

- Real lending, movement of real customer funds or actual VAT remittance.

- Production-grade underwriting, binding tax calculations or automated legal commitments.

- A fully trained or multilingual AI assistant; a bounded demonstrator is sufficient.

- Advanced machine-learning fraud detection or forecasting; deterministic rules and simple sample insights are acceptable.

- Formal production service-level guarantees, large-scale load testing, 24/7 support or external security certification.

- Full commercial onboarding, production deployment and disaster-recovery operations.

**Prototype principle: Demonstrate the concept convincingly and safely with a working end-to-end flow. Avoid production complexity that is unnecessary for the challenge demonstration.**
