# Zamtel–ZRA Smart Factor System

Application Development: Division of Work

# Overview

The application is divided into six work areas, each with one responsible team member. Ephraim owns both Module 3 and the database and authentication.

| **Module**                                              | **Responsible** |
|---------------------------------------------------------|-----------------|
| 1\. Authentication, User Management and Supplier Module | George          |
| 2\. Buyer Module and Invoice Verification               | Kelvin          |
| 3\. Financing, Wallet and Settlement Engine             | Ephraim         |
| Database and Authentication (PostgreSQL)                | Ephraim         |
| 4\. Intelligence, Security and Oversight Module         | Kondwani        |
| 5\. Quality Assurance                                   | Rhoda           |

# 1. Authentication, User Management and Supplier Module

**Responsible:** George

- Registration and login screens, and user profiles (the database and auth API behind them are built by Ephraim).

- Supplier dashboard.

- Invoice submission.

# 2. Buyer Module and Invoice Verification

**Responsible:** Kelvin

- Buyer dashboard.

- Invoice review.

- Delivery confirmation.

- Mock ZRA invoice verification.

# 3. Financing, Wallet and Settlement Engine

**Responsible:** Ephraim

- Financing requests.

- Advance calculations.

- VAT allocation.

- Split settlement.

# Database and Authentication (PostgreSQL)

**Responsible:** Ephraim

- PostgreSQL schema, migrations and seed data (including the Zamtel-Admin and ZRA-Admin accounts).

- Auth API: email and SMS codes, hashed PINs, sessions.

- Role-based access for the four roles: Supplier, Buyer, Zamtel-Admin and ZRA-Admin.

# 4. Intelligence, Security and Oversight Module

**Responsible:** Kondwani

- Virtual Assistant.

- Financial Intelligence.

- Fraud monitoring.

- Audit logs.

- ZRA-Admin oversight dashboard and Zamtel-Admin payments dashboard.

# 5. Quality Assurance

**Responsible:** Rhoda

- Test every completed feature.

- Record and report defects.

- Verify fixes.

- Conduct end-to-end testing.
