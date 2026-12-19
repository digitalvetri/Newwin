# NEW WIN MICROFINANCE CRM

**Master Requirements, Architecture, Database and Implementation Document**

| | |
|---|---|
| File | `NEW_WIN_MICROFINANCE_CRM.md` |
| Version | 2.0: Docker on an office computer, Google Drive for copies and backups, two-release plan |
| Date | 18 December 2026 |
| Location of operations | Coimbatore, Tamil Nadu, India |
| Document type | BRD + SRS + System Architecture + Database Design + Implementation Plan |
| Status | Ready to build. Release 1 can start today; only going live waits for company answers |

## How to read this document

Every requirement carries one of four labels.

| Label | Meaning | What a developer should do |
|---|---|---|
| **[C]** | Confirmed business requirement, taken from the project brief or the official form | Build it |
| **[R]** | Recommended improvement, not asked for by the company | Build it only after the company accepts it |
| **[T]** | Technical implementation decision | Follow it, or raise a change request |
| **[Q-nn]** | Open question for the company, listed in Section 35 | Build the configuration point, never hardcode a guess |

Rules that apply to the whole document:

1. Every amount, rate, name, ID and date in an example is **DUMMY DATA** unless it is listed as an option from the official form.
2. Where a policy is unknown, the value is **TBD**. The software must refuse to go live with a TBD policy; it must not fall back silently to a default.
3. Section 30 is technical research, not legal advice. A lawyer or company secretary must confirm it before launch.

## Fast start

| You are | Read |
|---|---|
| Owner or client | §1, §32.1 to §32.3, §35.1 |
| Developer | §32.4 to find your slice, then only the sections it names |
| Claude Code | `CLAUDE.md` and one prompt from Appendix C at a time. Do not load this whole file |

To open one section without reading the rest: `grep -n "^# 19\." docs/NEW_WIN_MICROFINANCE_CRM.md`, then read from that line.

**Release tags.** **R1** is needed to lend and collect safely. **R2** follows after launch. An endpoint or table without a tag is R1.

## Source material and its limits

| Source | Used for | Limit |
|---|---|---|
| Project brief | All confirmed requirements | None |
| Official form 1, Income Generation Loan application | Section 13 | The image itself was not available when this document was written. The field list comes from the brief's description, so layout, field order and printed wording must be checked against the original **[Q-56]** |
| Official form 2, Tamil terms and undertaking | Section 14 | The image was not available. The eleven Tamil terms are **not** reproduced, translated or summarised here **[Q-57]** |
| Signal Loans dashboard screenshot | Section 2 | Known only from the module list in the brief |
| Regulator and government publications | Section 30 | Read on 17 and 18 December 2026; rules change |

## Contents

1. [Executive Summary](#1-executive-summary)
2. [Project Background](#2-project-background)
3. [Business Requirements](#3-business-requirements)
4. [User Roles and Permissions](#4-user-roles-and-permissions)
5. [Navigation Structure](#5-navigation-structure)
6. [Dashboard Design](#6-dashboard-design)
7. [Organizational Hierarchy](#7-organizational-hierarchy)
8. [Verification Workflows](#8-verification-workflows)
9. [Customer Management](#9-customer-management)
10. [Group Loan Management](#10-group-loan-management)
11. [Individual Loan Management](#11-individual-loan-management)
12. [Business Loan Management](#12-business-loan-management)
13. [Official Application Form Mapping](#13-official-application-form-mapping)
14. [Tamil Undertaking](#14-tamil-undertaking)
15. [Sales Workflow](#15-sales-workflow)
16. [Loan Approval](#16-loan-approval)
17. [Disbursement](#17-disbursement)
18. [Repayment Schedule Engine](#18-repayment-schedule-engine)
19. [Collection Management](#19-collection-management)
20. [Overdue Management](#20-overdue-management)
21. [Field Agent Management](#21-field-agent-management)
22. [Reports](#22-reports)
23. [Document Generation](#23-document-generation)
24. [Database Schema](#24-database-schema)
25. [ER Diagram](#25-er-diagram)
26. [System Architecture Diagram](#26-system-architecture-diagram)
27. [API Specifications](#27-api-specifications)
28. [UI/UX Specifications](#28-uiux-specifications)
29. [Security](#29-security)
30. [Regulatory Compliance](#30-regulatory-compliance)
31. [Directory Structure](#31-directory-structure)
32. [Development Roadmap](#32-development-roadmap)
33. [Testing Strategy](#33-testing-strategy)
34. [Deployment and Maintenance](#34-deployment-and-maintenance)
35. [Company Clarification Checklist](#35-company-clarification-checklist)
36. [Final Technical Recommendations](#36-final-technical-recommendations)

Appendices: [A. Consistency review](#appendix-a-consistency-review) · [B. Regulatory sources](#appendix-b-regulatory-sources) · [C. Build prompts for Claude Code](#appendix-c-build-prompts-for-claude-code)

---

# 1. Executive Summary

New Win Microfinance needs a custom CRM to replace Signal Loans. It must run the full loan cycle for **group**, **individual** and **business** loans: customer registration, verification, application, approval, disbursement, weekly collection, overdue follow-up and reporting.

There are two login roles. **Admins** see the whole organization and make decisions. **Field agents** register customers and collect repayments, and see only what is assigned to them.

## 1.1 The design in eight decisions

| # | Decision | Why |
|---|---|---|
| 1 | One permanent customer record per person, across all groups, loans and cycles | Prevents duplicates and shows full history |
| 2 | Every borrower has their own loan account, including inside a group **[Q-30]** | Members can have different amounts, and one can pay while another does not |
| 3 | Approval, disbursement and collection are separate records with separate permissions | Approving a loan does not mean money moved |
| 4 | A collection entry is not the ledger. A posted payment is allocated, then written to an append-only ledger | Balances can always be rebuilt and checked |
| 5 | Interest, fees, rounding and late rules live in versioned policies that need a signed company document to activate | No invented financial policy can reach a live loan |
| 6 | Official forms are versioned templates, not code | The company can change a form without a software release |
| 7 | Mock verification is impossible to mistake for real verification | No fake credit score or identity result can enter a real file |
| 8 | Docker on one office computer. Google Drive holds encrypted backups and selected copies, never the live database | No server rent, and sensitive files stay in the office |

## 1.2 What must be settled before real loans go through the system

These four items can stop a launch. They need a lawyer or company secretary, not a developer.

1. **Who is the lender? [Q-01 to Q-04]** The form says *Newwin Women Foundation*; the project says *New Win Microfinance*. Almost every rule in Section 30 depends on the answer.
2. **Tamil Nadu registration [Q-16].** The Tamil Nadu Money Lending Entities (Prevention of Coercive Actions) Act, 2025 was not in the brief. It requires lenders in the state to register, unless they are banks, RBI-registered NBFCs or co-operatives. An August 2026 order set the deadline for existing lenders at 270 days from 19 November 2025, which works out to about **16 August 2026** and has passed. Lending without registration carries up to three years' imprisonment.
3. **Credit bureau access [Q-17].** Bureau data is available only to eligible members and specified users. The company's eligibility is not established.
4. **Deposit and Withdrawal in the old system [Q-20].** If these modules hold money from members, that may be public-deposit taking, which is restricted. The new CRM leaves them out until this is explained.

## 1.3 Goals and measures

Targets marked TBD need a baseline from the current system.

| Goal | Measure | Target |
|---|---|---|
| Accurate money records | Daily difference between ledger, payments and cash handover | ₹0.00 unexplained |
| Faster registration | Median time for an agent to complete one member | TBD after the pilot baseline |
| Same-day collection visibility | Payments posted on the day collected | TBD **[Q-44]** |
| No duplicate customers | Duplicates confirmed in the monthly review | TBD |
| Complete evidence | Active loans with signed undertaking and disbursement proof | 100% |

## 1.4 Out of scope for version 1

| Item | Reason |
|---|---|
| Savings, deposits and withdrawals | Legal status unclear **[Q-20]** |
| Automatic credit decisions | Admins decide; nothing in the brief asks for scoring |
| Direct UIDAI OTP authentication | Needs legal authorization the company has not confirmed |
| Borrower-facing app or portal | Not requested |
| Full accounting system | Export only, until **[Q-71]** is answered |
| Rented servers and Supabase | Decided against on 18 December 2026. One office computer runs everything, so the office's power and internet decide whether the CRM is available (§34.3) |
| Expenses module | Exists in Signal Loans but not in the new sidebar **[Q-75]** |

---

# 2. Project Background

## 2.1 Current system

The company uses **Signal Loans**. Its dashboard shows Dashboard, Members, Loans - Active, Loan Applications, Deposit, Withdrawal, Settings, Reports, Expenses, Profile and Logout. **[C]**

| Signal Loans module | New CRM location |
|---|---|
| Dashboard | Dashboard, split by role |
| Members | Customers |
| Loans - Active | Customers → Loans, Collection, and the Active Loan Report |
| Loan Applications | Sales and Loan Approval |
| Deposit, Withdrawal | **Not carried over** until **[Q-20]** is answered |
| Settings, Reports, Profile, Logout | Same names |
| Expenses | **Not in the requested sidebar [Q-75]** |

## 2.2 Why replace it

The brief describes the current system as providing basic loan and financial management. The company wants a system built around its own operations: centralized customers, three loan types, identity and credit verification, approval, disbursement, schedules, field collection, overdue tracking, agent monitoring, reports and a complete audit history. **[C]**

## 2.3 Names and branding

| Name | Where it appears | Status |
|---|---|---|
| NEWWIN WOMEN FOUNDATION | Heading of the official application form | **[C]** as printed |
| NEW WIN MICROFINANCE | Project and CRM name | **[C]** as project name |

These may or may not be the same legal entity. The system does not assume that they are:

- The database can hold more than one organization, each with its own legal name, display name, entity type and registration numbers.
- Application forms and the undertaking use the **NEWWIN WOMEN FOUNDATION** heading in draft until the company confirms branding **[Q-05]**.
- The application screens use the project name "New Win Microfinance CRM".
- Receipts, sanction letters and agreements print `{{lender.legal_name}}`. They cannot be activated while `organizations.is_lender` is unset.

## 2.4 Moving data from Signal Loans **[R]**

The brief does not cover migration, but a replacement needs it **[Q-73]**. The proposed approach:

1. Get an export of members, active loans, schedules and payments. Check the contract on data ownership.
2. Load into staging tables, never straight into live tables.
3. Deduplicate customers with an admin reviewing matches.
4. Bring each active loan in with an opening-balance ledger entry that an admin signs off.
5. Run both systems in parallel for an agreed period, and cut over only when balances match.

**Faster option [R]:** put only **new** loans in the new CRM and let existing loans finish in Signal Loans. That removes migration from Release 1. Agents use two systems for a while, and an admin must check Signal Loans for an existing loan before approving. This depends on keeping Signal Loans available **[Q-73]**.

---

# 3. Business Requirements

## 3.1 Requirement register

| ID | Requirement | Label | Detail |
|---|---|---|---|
| BR-01 | Centralized customer management with one permanent Customer ID | [C] | §9 |
| BR-02 | Group loan management with member-wise allocation | [C] | §10 |
| BR-03 | Individual loan management | [C] | §11 |
| BR-04 | Business loan management with a linked business profile | [C] | §12 |
| BR-05 | Aadhaar, PAN, credit bureau and identity document verification, with manual review | [C] | §8 |
| BR-06 | Application generation as HTML and PDF, using the official form | [C] | §13, §23 |
| BR-07 | Tamil undertaking generated with every application | [C] | §14 |
| BR-08 | Admin-only approval with full history | [C] | §16 |
| BR-09 | Disbursement with evidence, kept separate from approval | [C] | §17 |
| BR-10 | Configurable repayment schedule engine | [C] | §18 |
| BR-11 | Group, individual and business collection with receipts | [C] | §19 |
| BR-12 | Overdue tracking and follow-up | [C] | §20 |
| BR-13 | Agent management, assignment history and performance | [C] | §21 |
| BR-14 | Fifteen reports in PDF and Excel, reconciled to the ledger | [C] | §22 |
| BR-15 | Admin and Field Agent dashboards | [C] | §6 |
| BR-16 | Complete audit history | [C] | §29 |
| BR-17 | Backend role-based access control | [C] | §4 |
| BR-18 | Mobile-first agent interface | [C] | §28 |
| BR-19 | Offline collection, only if the company approves | [C] | §19.7, [Q-44] |
| BR-20 | Borrower documents and messages in Tamil | [R] | §30.3 |
| BR-21 | End-of-day cash handover | [R] | §19.8 |
| BR-22 | Borrower loan card, terms statement and closure certificate | [R] | §23 |
| BR-23 | Grievance register | [R] | §30.6 |
| BR-24 | Data migration from Signal Loans | [R] | §2.4 |

## 3.2 User stories

**Field agent**

- I want to register a customer once and reuse the profile, so I do not collect the same documents for every loan.
- I want to save a half-finished group application, so I can continue at the next meeting.
- I want to see who is due today and record each member's payment separately, so one absent member does not hold up the rest.
- I want a receipt ready immediately after a payment, so the borrower leaves with proof.

**Admin**

- I want each application's documents, verification and existing liabilities on one screen, so I can decide without calling the agent.
- I want to send an application back with a specific reason, so the agent fixes the right thing.
- I want to see collections by agent and branch today, so I can act before the day closes.
- I want every correction to show who asked, who approved and why.

## 3.3 Rules that hold everywhere

| ID | Rule | Label |
|---|---|---|
| GR-01 | Money uses `NUMERIC(14,2)` in rupees, and decimal arithmetic in code. Floating point is forbidden | [T] |
| GR-02 | Times are stored in UTC and shown in Asia/Kolkata. A business day is the IST calendar day | [T] |
| GR-03 | Amounts display in Indian grouping, for example ₹1,00,000.00. Dates display as DD-MM-YYYY | [T] |
| GR-04 | The financial year runs April to March | [T] |
| GR-05 | Financial records are never deleted or overwritten; corrections are new entries | [C] |
| GR-06 | Group loan amount, member requested amount, member sanctioned amount and disbursed amount are four different values | [C] |
| GR-07 | Religion and caste are never read by any eligibility, approval, ranking or report logic | [C] |
| GR-08 | Dashboards use live database queries. Demonstration data carries a visible "DUMMY DATA" banner | [C] |

---

# 4. User Roles and Permissions

## 4.1 Roles

There are two primary login roles, **ADMIN** and **FIELD_AGENT**. **[C]**

Permissions are checked one by one, so an Admin account can be narrowed later (for example to a cashier) without adding a third role type. **[T]** This matters because a single person who can sanction *and* release money has no second check. Whether two people are required is **[Q-64]**.

## 4.2 Permission matrix

Scope `All` means the whole organization. Scope `Own` means records assigned to the agent. `*` marks a sensitive permission whose every use is written to the audit log.

| Permission code | Admin | Field agent | Covers |
|---|---|---|---|
| `dashboard.view` | All | Own | Dashboard |
| `branch.read` | All | Own | View branches and centers |
| `branch.manage` | All | – | Create and edit branches and centers |
| `user.manage` * | All | – | Users, roles and permission bundles |
| `agent.read` | All | Own | Agent profile and performance |
| `agent.manage` | All | – | Create, edit and deactivate agents |
| `assignment.manage` | All | – | Assign and reassign centers, groups, customers and loans |
| `customer.read` | All | Own | Customer profile with masked identifiers |
| `customer.write` | All | Own | Register and edit customers |
| `customer.merge` * | All | – | Resolve duplicates |
| `customer.sensitive` * | All | – | Reveal full PAN or bank number, with a reason |
| `document.upload` | All | Own | Upload photos and documents |
| `document.view` * | All | Own | Open a document through a short-lived link |
| `group.read` | All | Own | View groups |
| `group.write` | All | Own | Create groups, add members, choose the leader |
| `business.read` | All | Own | View business profiles |
| `business.write` | All | Own | Create and edit business profiles |
| `product.read` | All | Active only | View products and options |
| `product.manage` | All | – | Manage products and options |
| `policy.manage` * | All | – | Draft and approve interest policies |
| `application.read` | All | Own | View applications |
| `application.write` | All | Own | Create, edit drafts and submit |
| `verification.read` | All | Own, status only | View verification status |
| `verification.initiate` | All | Own | Start a verification |
| `verification.review` * | All | – | Decide manual reviews |
| `credit_report.view` * | All | – | Open credit report detail |
| `approval.decide` * | All | – | Review, sanction, reject, request correction |
| `loan.read` | All | Own | Loans, schedules and balances |
| `schedule.revise` * | All | – | Create a new schedule version |
| `disbursement.read` | All | Own, status only | View disbursement status |
| `disbursement.prepare` * | All | – | Prepare an instruction and record the result |
| `disbursement.authorise` * | All | – | Release the money |
| `collection.read` | All | Own | View collections and receipts |
| `collection.record` | All | Own | Record a payment |
| `collection.confirm` * | All | – | Confirm UPI and bank payments |
| `reversal.request` | All | Own | Ask for a correction |
| `reversal.decide` * | All | – | Approve or reject a correction |
| `handover.submit` | – | Own | Submit the day's cash |
| `handover.accept` | All | – | Count and accept cash |
| `overdue.read` | All | Own | Overdue list |
| `followup.write` | All | Own | Record a borrower contact |
| `report.run` | All | Own | Run and export reports |
| `template.manage` * | All | – | Draft and activate templates |
| `generated_document.create` | All | Own | Generate and print documents |
| `notification.read` | Own | Own | Personal notifications |
| `audit.read` * | All | – | Audit log |
| `settings.manage` * | All | – | System settings |
| `grievance.write` | All | Own | Log a complaint |
| `grievance.manage` | All | – | Assign and resolve complaints |

Three agent limits follow directly from this matrix: agents see a credit check as *clear, needs review or failed* but never the report; agents cannot mark a disbursement successful; agents cannot undo their own payments.

## 4.3 How agent scope works

An agent can reach a customer when any of these holds:

1. the customer is assigned to the agent directly;
2. the customer is an active member of a group assigned to the agent;
3. the customer belongs to a center assigned to the agent;
4. the agent created the customer, and nobody else has been assigned yet;
5. the agent is the active collection agent for one of the customer's loans. This gives the profile summary and that loan only.

Implementation **[T]**:

- One `ScopeService` builds the filter. Every repository query for agent-visible data must use it.
- A record outside scope returns **404**, not 403, so an agent cannot test which IDs exist.
- Reassignment takes effect on the next request. Past records stay linked to the agent who did the work.
- A CI test calls every endpoint as Agent B using Agent A's IDs and fails the build if any data comes back.

## 4.4 Authentication

| Item | Design | Label |
|---|---|---|
| Login | Phone number or email with password | [T] |
| Password storage | Argon2id, at least 19 MiB memory and 2 iterations, tuned on the server | [T] |
| Admin MFA | TOTP authenticator app, mandatory, with one-time recovery codes | [C] |
| Agent MFA | Optional; can be switched on per user | [R] |
| Sessions | Opaque random token in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie; only its hash is stored | [T] |
| Expiry | Configurable. Suggested start: admin 30 minutes idle and 8 hours total; agent 12 hours total | [R] |
| Failed logins | Progressive delay, then a temporary lock and an admin alert | [T] |
| Deactivation | Revokes every session in the same transaction | [C] |
| Re-check | Password or TOTP again before releasing money, revealing identifiers, approving a policy or changing roles | [R] |

## 4.5 Acceptance criteria

- [ ] An agent calling an admin endpoint directly gets 403, even though the menu item is hidden.
- [ ] An agent requesting another agent's customer gets 404.
- [ ] A deactivated agent's open session fails on its next request.
- [ ] An admin without MFA cannot reach any page except MFA setup.
- [ ] Every `*` action creates an audit row with actor, time, record and reason.

---

# 5. Navigation Structure

## 5.1 Sidebars

| # | Module | Admin | Field agent |
|---|---|---|---|
| 1 | Dashboard | Organization dashboard | My dashboard |
| 2 | Verification | Queue · Manual review · Credit bureau · History | My verifications |
| 3 | Customers | All customers · Groups · Duplicates | My customers · My groups |
| 4 | Sales | All applications · New application | New sale (Group, Individual, Business) · My applications |
| 5 | Loan Approval | Review queue · Decisions · History | Hidden |
| 6 | Disbursement | To prepare · To authorise · Results · Failed | Hidden; status shows on the loan |
| 7 | Collection | Today · Groups · Individual · Business · Confirm payments · Reversals · Cash handover | Today's route · Record payment · My receipts · Cash handover |
| 8 | Overdue Management | All overdue · Ageing · Follow-ups | My overdue · My follow-ups |
| 9 | Field Agents | Agents · Assignments · Performance | Hidden |
| 10 | Reports | All 15 reports | My sales · My collections · My overdue |
| 11 | Settings | Organization · Branches and centers · Products · Policies · Templates · Users · Holidays · Audit log · Integrations | Hidden |
| 12 | Profile | Details · Password · MFA · Sessions | Details · Password · Sessions · My performance |
| 13 | Logout | Ends the session | Warns first if offline payments are unsynced |

On a phone the agent sees a bottom bar: **Home · Customers · Sales · Collect · More**.

## 5.2 Module specifications

Features are summarised here and specified in the section shown. Endpoints are in Section 27 and tables in Section 24.

### 1. Dashboard (§6)

| Item | Specification |
|---|---|
| Purpose | Show today's position and what needs action |
| Screens | Admin dashboard; Agent dashboard |
| Submodules | KPIs, charts, work queues, rankings |
| Features | Six filters; each KPI opens the list behind it |
| Entities | Read-only over `loans`, `loan_ledger`, `payments`, `repayment_instalments`, `loan_applications` |
| Permissions | `dashboard.view` |
| API | `/dashboard/*` |
| Business rules | Figures come from posted transactions only; agents get their own scope |
| Validation | Date range up to 366 days; branch and agent must be in scope |

### 2. Verification (§8)

| Item | Specification |
|---|---|
| Purpose | Check identity and credit with consent and evidence |
| Screens | Queue, verification detail, manual review, credit report viewer |
| Submodules | Aadhaar, PAN, credit bureau, identity documents, manual review |
| Features | Consent capture, provider attempts, retry, expiry |
| Entities | `verifications`, `verification_attempts`, `credit_reports`, `consent_records`, `customer_documents` |
| Permissions | `verification.read`, `verification.initiate`, `verification.review`, `credit_report.view` |
| API | `/verifications`, `/consents` |
| Business rules | No consent, no call; each attempt is its own row; mock results never count as verified in production |
| Validation | PAN format, Aadhaar last four digits only, consent not withdrawn |

### 3. Customers (§9)

| Item | Specification |
|---|---|
| Purpose | One permanent profile per person |
| Screens | List, registration, profile with tabs, duplicate review, groups |
| Submodules | Personal, contact, address, documents, family, housing, assets, nominee, guarantor, financial, history |
| Features | Search, duplicate warning, masked identifiers, history |
| Entities | `customers` and its child tables, `groups`, `group_members`, `group_leaders` |
| Permissions | `customer.*`, `group.*`, `document.*` |
| API | `/customers`, `/groups` |
| Business rules | Customer ID never changes or gets reused; merges keep both IDs traceable |
| Validation | §9.4 |

### 4. Sales (§10 to §13, §15)

| Item | Specification |
|---|---|
| Purpose | Create complete loan applications |
| Screens | Product choice, three wizards, application list, application detail |
| Submodules | Group loan, individual loan, business loan |
| Features | Autosave, resume, allocation checks, PDF generation |
| Entities | `loan_applications`, `application_members`, `application_documents`, `businesses`, `generated_documents` |
| Permissions | `application.*`, `business.*`, `generated_document.create` |
| API | `/applications`, `/businesses`, `/products` |
| Business rules | Three separate workflows; the customer profile is reused; submitted data is frozen |
| Validation | Product options, allocation total, one leader, required documents |

### 5. Loan Approval (§16)

| Item | Specification |
|---|---|
| Purpose | Review and decide |
| Screens | Queue, review workspace, decision history |
| Submodules | Review, sanction, correction, rejection |
| Features | Side-by-side documents, member-level decisions, remarks |
| Entities | `approvals`, `approval_history`, `application_members`, `loans`, `loan_terms` |
| Permissions | `approval.decide` |
| API | `/applications/{id}/review` and decision endpoints |
| Business rules | Sanctioning creates loan accounts but moves no money |
| Validation | Reason required for reject or correction; approved policy required |

### 6. Disbursement (§17)

| Item | Specification |
|---|---|
| Purpose | Release money and prove it |
| Screens | Prepare, authorise, record result, failed and reversed |
| Submodules | Instructions, transactions, reconciliation |
| Features | Batch by group, evidence upload, retry |
| Entities | `disbursements`, `disbursement_transactions`, `loan_ledger` |
| Permissions | `disbursement.*` |
| API | `/disbursements` |
| Business rules | Success requires a reference, evidence and an authoriser |
| Validation | Net amount plus deductions equals approved amount; unique reference |

### 7. Collection (§19)

| Item | Specification |
|---|---|
| Purpose | Record repayments and issue receipts |
| Screens | Today, group sheet, single payment, confirmations, reversals, handover |
| Submodules | Group, individual, business |
| Features | Member-wise entry, partial payment, Tamil receipt |
| Entities | `payments`, `payment_allocations`, `loan_ledger`, `collection_receipts`, `payment_reversals`, `cash_handovers` |
| Permissions | `collection.*`, `reversal.*`, `handover.*` |
| API | `/collections`, `/receipts`, `/cash-handovers` |
| Business rules | Only posted payments reach the ledger; no deletes |
| Validation | Amount above zero, loan active, reference for non-cash, idempotency key |

### 8. Overdue Management (§20)

| Item | Specification |
|---|---|
| Purpose | Find missed dues early and follow up fairly |
| Screens | Overdue list, ageing, follow-up timeline |
| Submodules | Agent, branch, center and location views |
| Features | Ageing, reminders, promise to pay, hardship flag |
| Entities | `v_overdue_loans`, `followups`, `repayment_instalments` |
| Permissions | `overdue.read`, `followup.write` |
| API | `/overdue`, `/followups` |
| Business rules | Overdue is calculated, never typed in; contact-hour limits are enforced |
| Validation | Promise needs a date; contact time inside permitted hours |

### 9. Field Agents (§21)

| Item | Specification |
|---|---|
| Purpose | Manage agents and their territory |
| Screens | List, profile, assignments, performance |
| Submodules | Profiles, assignments, performance |
| Features | Bulk reassign, assignment history, deactivate |
| Entities | `users`, `agent_profiles`, `agent_assignments`, `collection_assignments` |
| Permissions | `agent.*`, `assignment.manage` |
| API | `/agents`, `/assignments` |
| Business rules | Deactivation needs all accounts reassigned and cash handed over |
| Validation | Unique agent code and phone |

### 10. Reports (§22)

| Item | Specification |
|---|---|
| Purpose | Give accurate, exportable reports |
| Screens | Report library, report viewer, export history |
| Submodules | Customer, sales, finance, performance |
| Features | Ten filters, PDF, Excel |
| Entities | Reporting queries over live tables |
| Permissions | `report.run` |
| API | `/reports` |
| Business rules | Financial totals must equal the ledger or the report shows an error |
| Validation | Date range; filters within scope |

### 11. Settings

| Item | Specification |
|---|---|
| Purpose | Control configuration |
| Screens | One page per submodule in §5.1 |
| Submodules | Organization, products, policies, templates, users, holidays, audit, integrations |
| Features | Versioning, approval, a "not confirmed" badge linked to the open question |
| Entities | `settings`, `organizations`, `branches`, `centers`, `loan_products`, `loan_product_options`, `interest_policies`, `document_templates`, `holidays`, `audit_logs` |
| Permissions | `settings.manage`, `product.manage`, `policy.manage`, `template.manage`, `user.manage`, `audit.read` |
| API | `/settings`, `/products`, `/policies`, `/templates`, `/users` |
| Business rules | Unconfirmed settings block the features that depend on them |
| Validation | Typed values; a signed document is needed to approve a policy |

### 12. Profile and 13. Logout

| Item | Specification |
|---|---|
| Purpose | Manage own account and end the session safely |
| Screens | Profile; logout confirmation only when unsynced work exists |
| Submodules | Details, password, MFA, sessions |
| Features | Change password, manage MFA, sign out other devices |
| Entities | `users`, `user_sessions` |
| Permissions | Any signed-in user, own account only |
| API | `/auth/*`, `/users/me` |
| Business rules | A password change revokes other sessions |
| Validation | Minimum 12 characters; checked against a breached-password list |

---

# 6. Dashboard Design

## 6.1 Admin KPI definitions

Two developers must get the same number, so each KPI has one definition. "Scope" means the selected filters.

| KPI | Definition |
|---|---|
| Total customers | `customers` with status active or inactive; merged records excluded |
| Total active customers | Distinct customers with at least one `active` loan |
| Total active groups | `groups` with status `active` |
| Total active loans | `loans` with status `active` |
| Total loan applications | Applications created in the period, drafts excluded |
| Pending verification | Verifications in `pending`, `processing` or `manual_review` |
| Pending approvals | Applications in `verification_completed` or `under_review` |
| Approved loans | Loans sanctioned in the period |
| Total disbursed amount | Ledger `disbursement` debits minus `disbursement_reversal` credits in the period |
| Today's collection target | All dues scheduled for today on active loans, paid or not. Arrears are shown separately, not mixed in |
| Today's collection received | Ledger `payment` credits minus `payment_reversal` debits with value date today |
| Total principal outstanding | Sum of principal debits minus credits |
| Total interest outstanding | Scheduled interest on active loans not yet paid, whether due or not. The tooltip shows the part already due |
| Total overdue amount | Unpaid part of instalments due before today |
| Total active field agents | Agents whose user status is `active` |

Money KPIs show the exact figure on hover, and every KPI opens the list behind it.

## 6.2 Admin charts

| Chart | Type | Note |
|---|---|---|
| Daily collection | Columns with a target line | Last 30 days |
| Weekly collection | Columns | Weeks start Monday |
| Monthly collection | Columns | Financial year |
| Loan distribution by product | Horizontal bars | Count and amount toggle |
| Group versus individual versus business | Single stacked bar | Three categories |
| Application status | Horizontal bars in workflow order | Eight statuses |
| Disbursement status | Horizontal bars | Five statuses |
| Agent performance | Sorted table with bars | Collected against target |
| Branch performance | Sorted table with bars | Same measures |

## 6.3 Admin widgets

Today's due collections · Today's successful collections · Overdue accounts · Pending verifications · Pending loan approvals · Recent applications · Recent disbursements · Recent transactions · Agent performance ranking. Each shows ten rows and a "View all" link.

**Filters:** date range, branch, center, field agent, loan type and loan status. They apply to everything on the page and are kept in the URL, so a view can be shared with another admin.

## 6.4 Field agent dashboard

| Item | Definition |
|---|---|
| Assigned customers, assigned groups | Active assignments |
| Today's sales | Applications submitted by me today: count and requested amount |
| Total applications submitted | All time, with this month beside it |
| Pending applications | Mine, not yet approved or rejected |
| Approved loans | Sanctioned from my applications this month |
| Today's collection target | Today's scheduled dues on loans I collect |
| Today's collected amount | My posted payments today, net of reversals |
| Remaining target | Today's dues still unpaid, never below zero |
| Today's due customers | List with a Collect button |
| Overdue customers | List sorted by days overdue |
| Monthly performance | Collected against due, and applications submitted |

A large arrears payment can make "collected" exceed "target". The remaining target is therefore calculated from unpaid dues, not by subtracting collected from target.

## 6.5 Wireframes

```text
ADMIN DASHBOARD (desktop)
+------------+---------------------------------------------------------------+
| NEW WIN    | Dashboard                    [Search]   [Bell]   [Admin v]     |
|            +---------------------------------------------------------------+
| Dashboard  | [Date v][Branch v][Center v][Agent v][Loan type v][Status v]   |
| Verificat. | +-----------+ +-----------+ +-----------+ +-----------+        |
| Customers  | | Due today | | Collected | | Overdue   | | Principal |        |
| Sales      | +-----------+ +-----------+ +-----------+ +-----------+        |
| Approval   | Customers  Groups  Loans  Applications  Agents   (small KPIs)  |
| Disburse   | +----------------------------------+ +-----------------------+ |
| Collection | | Daily collection vs target       | | Needs action          | |
| Overdue    | |  | | |_| | | |_| |               | | Manual reviews     n  | |
| Agents     | |  | | | | | | | | |               | | Pending approvals  n  | |
| Reports    | +----------------------------------+ | To authorise       n  | |
| Settings   | | Applications by status           | +-----------------------+ |
| Profile    | +----------------------------------+ | Agent ranking         | |
| Logout     | | Recent transactions              | |                       | |
+------------+---------------------------------------------------------------+

FIELD AGENT (phone)
+-----------------------------+
| Good morning, Agent   [Bell]|
| Today: collected / target   |
| [==============      ]      |
| Remaining  n people  amount |
+-----------------------------+
| [+ New sale]    [Collect]   |
+-----------------------------+
| Due today                   |
| Group A    5 members     >  |
| Customer B  instalment 4 >  |
+-----------------------------+
| Overdue (n)              >  |
| Pending applications (n) >  |
| This month               >  |
+-----------------------------+
| Home Customers Sales Collect|
+-----------------------------+
```

## 6.6 Acceptance criteria

- [ ] Each money KPI equals the matching report total for the same filters, to the paisa.
- [ ] A reversed payment leaves "Today's collected" as soon as the page refreshes.
- [ ] An agent's dashboard never includes another agent's data.
- [ ] With no data, cards show 0 or ₹0.00 and a helpful next step, not a blank space.

---

# 7. Organizational Hierarchy

## 7.1 Proposed model **[T]**, to be confirmed **[Q-06, Q-07]**

```mermaid
flowchart TD
  O["Organization"] --> B["Branch"]
  B --> C["Center"]
  C --> G["JLG / Group"]
  C --> I["Individual customer"]
  G --> M["Group member"]
  M --> CU["Customer with one permanent ID"]
  I --> CU
  CU --> A["Loan application"]
  A --> L["Loan account"]
  L --> S["Schedule, payments, ledger"]
```

A group member and an individual borrower are the same kind of record: a **customer**. Membership is a separate, dated link. So one person can take an individual loan today and join a group next year with the same Customer ID.

## 7.2 What each level means

| Level | Meaning in this system | Example (dummy) |
|---|---|---|
| Organization | Legal entity. More than one can be recorded | – |
| Branch | Office that employs agents and holds accounts | Branch A |
| Center | Local meeting or collection point under a branch | Center A-01 |
| JLG / Group | Borrowers who apply together and have a leader | Group DUMMY-01 |
| Group member | A customer's dated membership in one group | Joined 01-01-2027 |
| Customer | A person with one permanent Customer ID | NWC-000001 |
| Loan application | A request for credit, which may be refused | NWA-2026-000001 |
| Loan account | One borrower's sanctioned debt and its ledger | NWL-2026-000001 |

## 7.3 RC No. and VC No.

The official form has both fields. **Their meaning is unknown and must not be guessed [Q-08, Q-09].** They are stored as optional text on the group and printed on the form exactly as entered. Labels stay "RC No." and "VC No.". No format check, uniqueness rule or report uses them until the company explains them.

## 7.4 First Cycle and Repeat Cycle

- `loan_cycles` numbers each customer's loans. Cycle 1 is First Cycle; 2 and above are Repeat Cycle. **[T]**
- The checkbox on the form is filled in from this history, and an admin can override it with a reason for customers who borrowed before this system existed.
- Whether a cycle belongs to the person, the group or the product is **[Q-34]**.

## 7.5 Identifier formats **[T]**

| Entity | Proposed format | Rule |
|---|---|---|
| Customer | `NWC-000001` | Permanent, never reused |
| Group | `NWG-000001` | Permanent |
| Application | `NWA-2026-000001` | Financial year start |
| Member application | `NWA-2026-000001-03` | Group application plus member number |
| Loan | `NWL-2026-000001` | Created at sanction |
| Disbursement | `NWD-2026-000001` | Created when prepared |
| Payment | `NWP-2026-000001` | Created when recorded |
| Receipt | `NWR-<BRANCH>-2026-000001` | Issued at posting, sequential by branch and year |

Prefixes are settings. If the company already has numbering, keep it.

---

# 8. Verification Workflows

## 8.1 Common workflow

```mermaid
stateDiagram-v2
  [*] --> NotSubmitted
  NotSubmitted --> Pending: document or details captured
  Pending --> Processing: consent valid, check started
  Processing --> Verified: provider confirms
  Processing --> Failed: mismatch or provider error
  Processing --> ManualReview: unclear result
  Failed --> Processing: retry with a new attempt
  Failed --> ManualReview: sent to admin
  ManualReview --> Verified: admin accepts with remarks
  ManualReview --> Rejected: admin refuses with reason
  Verified --> Expired: validity ended
  Expired --> Pending: new check
```

| Status | Meaning | Who sets it |
|---|---|---|
| Not Submitted | Nothing captured yet | System |
| Pending | Ready, not started | System |
| Processing | Check running | System |
| Verified | Confirmed by a provider or an admin | Provider result or admin |
| Failed | No match, or a technical error. The two are shown differently | System |
| Manual Review | A person must decide | System or admin |
| Rejected | Admin refused the evidence | Admin |
| Expired | Was verified; validity has ended **[Q-54]** | Daily job |

**Rules for every check**

1. A valid consent row for that exact purpose must exist first. The database enforces this.
2. Each provider call or manual decision is a new `verification_attempts` row. Attempts are never edited.
3. Each document has its own verification record, so Aadhaar can be verified while Voter ID is in review.
4. A timeout is `Failed` with outcome `timeout`. It never becomes `Verified` or "no match".
5. Replacing a document after verification sets that check back to `Pending`.
6. Which checks are compulsory before approval is set per product **[Q-55]**.

## 8.2 Consent

| Captured | Detail |
|---|---|
| Purpose | One of: loan processing, Aadhaar, PAN, credit bureau, location, demographics, communications, third-party sharing |
| Notice | Version and language of the text shown, Tamil first |
| Method | Signature, thumb impression, OTP or in-app confirmation |
| Evidence | Signed image where used |
| Who and when | Agent and timestamp |
| Withdrawal | Date and reason. Stops future processing but does not erase lawful past records |

The wording must come from the company's legal adviser **[Q-53]**.

## 8.3 Aadhaar

### What the rules allow

| Route | What it is | What the company needs |
|---|---|---|
| Offline verification | Checking a UIDAI-signed QR code, paperless offline e-KYC file or Aadhaar app credential without contacting UIDAI's database | Registration as an **Offline Verification Seeking Entity (OVSE)** |
| OTP, biometric or e-KYC authentication | Live check against UIDAI | Authorization as an AUA or KUA, or an arrangement as a Sub-AUA or Sub-KUA, where the law permits that entity and purpose |
| Looking at a card or photocopy | Manual inspection | Proves little; treat as a document check, not Aadhaar verification |

Points that shape the design:

- UIDAI publishes an OVSE application process and has amended its offline verification regulations (December 2025). Reports say registration is being made mandatory for offline users. **Plan on registering [Q-19].**
- UIDAI's FAQ says offline verification cannot be done **on behalf of another entity**. So neither a software vendor nor DigitalVetri can register and verify for New Win. The responsible entity must register itself **[Q-18]**.
- The person must be told what information is shared, how it will be used and what alternatives exist. Consent can be revoked, and the offline data must then be deleted.
- **There is no unrestricted free Aadhaar verification API.** Websites offering one must not be used.

### Workflow

1. The agent shows the Tamil notice, including alternatives to Aadhaar, and records consent.
2. The agent uses an approved offline route. Suggested order: Aadhaar app credential, then secure QR code, then offline e-KYC file.
3. The **server** checks UIDAI's digital signature. An unsigned or altered QR code fails.
4. The system compares name and date of birth with the profile and stores the result, reference, time, method and last four digits.
5. A partial mismatch goes to Manual Review.
6. If images are collected, the first eight digits are masked on the device, and the server checks again before storing. Unmasked uploads are refused.

### Data kept

| Kept | Never kept |
|---|---|
| Last four digits, shown as `XXXXXXXX1234` | Full Aadhaar number, in any form |
| Verification reference, method, time, provider, result | A hash or ciphertext of the number |
| Masked front and back images, if the company needs them | Unmasked images, biometrics, OTPs |
| Signature-check outcome | Raw QR or XML contents after the check |

The official form has an "Aadhaar Card No." box. It prints masked. If the company believes the full number is legally required, that is a legal decision and a design change, because secure storage of Aadhaar numbers brings extra obligations **[Q-18]**.

## 8.4 PAN

| Step | Detail |
|---|---|
| Capture | PAN number and document image. Format `^[A-Z]{5}[0-9]{4}[A-Z]$` |
| Consent | Purpose `pan_verification` |
| Call | Through a provider the company contracts with and confirms is authorized **[Q-49]** |
| Result | PAN status, name match, provider reference, time |
| Name match | Score 0 to 100. The threshold is a setting; results below it go to Manual Review |
| No PAN | Allowed if policy permits. Record the reason and any substitute the law requires |

| Error | Behaviour |
|---|---|
| Invalid format | Blocked before any call |
| Not found or inactive | `Failed`; the agent is asked to recheck |
| Name mismatch | `Manual Review`, showing both names |
| Timeout or provider down | `Failed` with outcome `timeout`. Automatic retry after 1, 5 and 15 minutes, then manual |
| Same PAN on another customer | Stops and opens duplicate review |

## 8.5 Credit bureau (CIBIL and others)

### Eligibility comes first

- Four credit information companies operate under RBI, including TransUnion CIBIL. Credit institutions such as NBFCs are required to be members. Others need to qualify as *specified users*.
- RBI's conditions for the specified-user category used by service companies include being a company, a minimum net worth of ₹2 crore and a certified information-security audit.
- RBI's credit reporting directions do not say how an NBFC exempt from registration, such as a Section 8 microfinance company, is treated. **The company must ask the bureaus directly [Q-17].**
- Using another member's login or an unofficial reseller is not an acceptable workaround.

### Onboarding steps

1. Confirm the lending entity and its eligibility.
2. Apply to one or more bureaus for membership and agree the permitted purpose.
3. Get written quotes for joining, annual and per-report fees. **Pricing is TBD [Q-52];** no price is assumed here.
4. Complete security and integration checks, then test in the bureau's sandbox.
5. Agree how the company will **report** its own loans. Members must supply data as well as read it, currently fortnightly, and there is a dedicated format for microfinance.
6. Switch to production.

### Workflow

| Step | Detail |
|---|---|
| Input | Full name, date of birth, PAN, address, phone, consent |
| Call | Server to server, once per consent unless the report has expired |
| Stored | Score if given, number of existing loans, outstanding balances, monthly obligation, worst days past due, report reference |
| Report file | Encrypted on the office disk, never copied readable to Drive, admin only, each view logged |
| No history | Stored as "No score available". Never shown as zero or as a bad score |
| Decision | Information for the admin. The system does not auto-reject |
| Expiry | Summary and file are removed when the permitted period ends **[Q-54]** |

## 8.6 Voter ID and other documents

Capture front and back, record the number, compare name and date of birth, then an admin accepts or rejects it with remarks. An automated provider can be added later through the same interface.

## 8.7 Provider interface and mock services **[T]**

Each check type has one interface, for example `PanVerifier.verify(input) → result`. The provider is chosen by server configuration.

| Safeguard | How it works |
|---|---|
| Mocks cannot run in production | The server refuses to start if `APP_ENV=production` and any provider is `mock` |
| Mock rows are marked | `is_mock = true` on the attempt and any credit report |
| Mock results are visible | Red "MOCK – NOT A REAL CHECK" label on screens and PDFs |
| Mocks do not invent scores | A mock bureau returns a fixed test reference and `score = null`, with a separate scenario name |
| Scenarios | `match`, `name_mismatch`, `not_found`, `timeout`, `provider_error`, `no_history` |

## 8.8 Acceptance criteria

- [ ] Starting any check without valid consent fails, in the API and in the database.
- [ ] A full 12-digit Aadhaar number entered in any field, filename or remark is rejected or masked.
- [ ] Two attempts on one check leave two attempt rows.
- [ ] Production refuses to start with a mock provider.
- [ ] An agent's API response contains no bureau data beyond the check status.

---

# 9. Customer Management

## 9.1 Principles

- One person, one permanent Customer ID, for life. **[C]**
- Loans, groups and cycles link to the customer; they never copy the profile.
- When an application is submitted, a snapshot of the profile is frozen with it, so later edits do not rewrite history. **[T]**

## 9.2 Profile tabs

| Tab | Contents |
|---|---|
| Overview | Photo, ID, age, phone, branch, center, agent, active loans, outstanding, overdue flag |
| Personal and contact | All personal and contact fields |
| Address | Current and past addresses, map if GPS consent exists |
| Documents | Each document with version and verification status |
| Family and household | Family table, housing, assets |
| Nominee and guarantor | Current and past |
| Financial | Income assessments, existing loans, obligations, masked bank details |
| History | Applications, loans, cycles, verification, disbursements, collections, overdue, documents, audit |

## 9.3 Field list

`Req.` shows when the system needs the field: **D** to save a draft customer, **S** to submit an application, **O** optional. These are proposed defaults and can be changed per product **[Q-55]**.

| Group | Field | Req. | Rule |
|---|---|---|---|
| Personal | Customer ID | auto | §7.5 |
| | Full name | D | 2 to 100 characters; Tamil name in a second field |
| | Photograph | S | JPEG or PNG, camera or upload |
| | Date of birth | D | In the past. Minimum and maximum age per policy **[Q-28]** |
| | Calculated age | auto | Computed at display, frozen in snapshots |
| | Gender | S | Female, male, other, prefer not to say |
| | Marital status | S | Married, divorced, widow, single |
| | Father's name and date of birth | O | From the official form |
| | Husband's name and date of birth | O | Shown when married or widowed |
| | Occupation | S | |
| | Education | O | |
| | First or Repeat Cycle | auto | From loan history |
| Contact | Primary mobile | D | Indian mobile, `^[6-9][0-9]{9}$` |
| | Alternate mobile | O | Different from the primary |
| | Email | O | Valid format |
| Address | Door number, street, area, village | S | Street or area is required |
| | City, district, state | S | |
| | PIN code | S | Six digits, not starting with 0 |
| | Landmark | O | |
| | Residence stability | S | Years, 0 to 99.9 |
| | Ownership | S | Self-owned, rented, parental |
| | GPS coordinates | O | Only with consent; stores accuracy |
| Documents | Aadhaar front and back | S | Masked images only |
| | PAN document | S | If available |
| | Voter ID front and back | O | |
| Nominee | Name, relationship, age, phone | S | Address when needed. If a minor, a guardian note |
| Guarantor | Name, date of birth, relationship, phone, address, documents | per product | Relationship: husband, son, daughter, other |
| Financial | Household income | S | Annual, with area type |
| | Monthly income | S | Borrower's own |
| | Existing loans | S | Lender, outstanding, instalment. "None" must be chosen explicitly |
| | Existing monthly obligations | S | Sum of instalments |
| | Other income sources | O | |

## 9.4 Duplicate prevention

| Signal | Strength | Action |
|---|---|---|
| Same PAN or Voter ID (keyed hash match) | Strong | Blocks a new record and opens the existing one |
| Same mobile and same date of birth | Medium | Warning; admin review before submission |
| Similar name, same date of birth, same PIN code | Medium | Warning; admin review |
| Same mobile only | Weak | Note. Families often share a phone |
| Aadhaar last four, name and date of birth all match | Medium | Warning. Last four digits alone prove nothing |

**What an agent sees:** only "A customer with these details may already exist. Request a review." The agent does not see the other person's name, branch or ID, unless that customer is in their scope.

**Merging** (admin only): choose the record to keep. Child records repoint to it, the other becomes `merged` with a link, and both IDs stay searchable. A merge is refused while both records have active loans, until an admin has checked them.

## 9.5 Edge cases

| Case | Handling |
|---|---|
| Name differs across documents | Keep the profile name, record each document's name, send to Manual Review |
| Date of birth unknown | Use the document date. Estimates are not accepted |
| Customer moves to another center | New address and assignment; old ones closed with dates |
| Customer dies | Status `deceased`. Automatic reminders stop and the case goes to an admin. Settlement policy **[Q-47]** |
| Customer withdraws consent | Processing for that purpose stops. Records needed by law remain (§30.5) |
| Mobile number reused by someone else | Change it on the old profile; history is kept |

## 9.6 Acceptance criteria

- [ ] Registering the same PAN twice is refused and points to the existing customer.
- [ ] A customer with three loans has one profile and three loans in history.
- [ ] Editing an address after approval does not change the approved application's PDF.
- [ ] The agent's duplicate warning contains no personal data about the matched person.

---

# 10. Group Loan Management

A group application has five steps. It saves after every field change, and an agent can leave and come back. **[T]**

```mermaid
flowchart LR
  S1["1 Group information"] --> S2["2 Loan configuration"] --> S3["3 Members"] --> S4["4 Summary"] --> S5["5 Generate and submit"]
```

The brief puts the group leader in Step 1, but the leader must be a registered member and members are added in Step 3. **Resolution:** Step 1 shows the leader as "Choose after adding members". The choice is made in Step 3 and checked in Step 4.

## 10.1 Step 1: Group information

| Field | Rule |
|---|---|
| Group ID | Automatic |
| Group name | Required, unique within the center |
| Group photograph | Required to submit |
| Branch, center | Required. Agents see their own only |
| RC number, VC number | Optional text **[Q-08, Q-09]** |
| Main location | Required |
| Formation date | Not in the future |
| Assigned field agent | Defaults to the signed-in agent; admin can change it |
| Group leader | Set in Step 3 |

An existing group can be chosen for a repeat cycle. Its members are copied in and can be adjusted.

## 10.2 Step 2: Loan configuration

**Amount options. The two sets are separate and must not be merged without company confirmation [Q-22].**

| Option set | Amounts |
|---|---|
| `crm_requested` (new CRM request) | ₹10,000 · ₹15,000 · ₹20,000 · ₹25,000 · ₹30,000 · ₹35,000 · ₹40,000 · ₹50,000 · ₹60,000 · ₹80,000 · ₹1,00,000 |
| `legacy_form` (official paper form) | ₹5,000 · ₹7,000 · ₹10,000 · ₹12,000 · ₹15,000 · ₹20,000 |

**Duration options:** 10, 15, 20, 25, 30, 35, 40 and 50 weeks.

It is also not clear whether an amount like ₹1,00,000 is for the whole group or one member **[Q-22]**.

| Field | Rule |
|---|---|
| Number of members | Planned count. Must equal the registered members at submission. Minimum and maximum **[Q-33]** |
| Total requested group amount | Sum expected across members |
| Member-wise allocation | Entered per member in Step 3; amounts can differ |
| Proposed repayment frequency | Weekly. Others only if confirmed **[Q-27]** |
| Loan purpose | Required; list plus free text |
| Interest policy | Chosen from **approved** policies. If none exists, the application can be saved and submitted, but not approved |
| First repayment date | Proposed here, fixed at disbursement |

### The four amounts

| Amount | Where stored | Set by | When |
|---|---|---|---|
| Group requested total | `loan_applications.requested_total` | Agent | Step 2 |
| Member requested | `application_members.requested_amount` | Agent | Step 3 |
| Member sanctioned | `application_members.sanctioned_amount` | Admin | Approval |
| Member disbursed | `loans.disbursed_amount` | System | Successful disbursement |

**Allocation check.** When `loan_products.allocation_must_match_total` is on, member amounts must add up to the group total before submission.

Example with dummy data: the group requests ₹1,00,000.

| Member | Requested | Sanctioned | Disbursed |
|---|---|---|---|
| Member 01 | ₹25,000 | ₹25,000 | ₹25,000 |
| Member 02 | ₹25,000 | ₹20,000 | ₹20,000 |
| Member 03 | ₹20,000 | ₹20,000 | ₹20,000 |
| Member 04 | ₹15,000 | Rejected | – |
| Member 05 | ₹15,000 | ₹15,000 | Transfer failed, pending |
| **Total** | **₹1,00,000** | **₹80,000** | **₹65,000** |

## 10.3 Step 3: Member registration

For each member, the agent searches for an existing customer first, then registers a new one if there is no match. The form collects:

photograph, full name, contact number, alternate number, date of birth, age (calculated), address, Aadhaar front and back with status, PAN document with status, Voter ID front and back with status, nominee name, relationship and phone, guarantor information, occupation, household income, existing loan details and customer consent, plus the member's requested amount.

| Rule | Detail |
|---|---|
| Adding and editing | Members can be added, edited or removed until submission |
| Completeness | Each member card shows Complete or lists what is missing |
| Leader | Exactly one active leader, chosen from the members. The database allows only one |
| Active elsewhere | A warning shows if the customer is in another active group. Whether it is allowed is **[Q-33]** |
| Same household | A warning shows if two members share an address. Policy **[Q-33]** |

## 10.4 Step 4: Summary

Shows group ID, name, photograph, branch, center, main location, leader, member count, member details, allocations, total requested, verification summary and application status. Problems are listed at the top, each with a link to the field.

## 10.5 Step 5: Generate and submit

Creates a unique Application ID and these documents, as printable HTML and PDF:

1. Group summary with loan details, verification summary, agent information and signature sections.
2. One Income Generation Loan application **per member**, carrying the group reference (§13).
3. One Tamil undertaking per member (§14), once the template is active.

Suggested order: generate, print, sign, upload signed copies, submit. Whether signed copies are required at submission or before disbursement is **[Q-60]**.

## 10.6 Group changes after approval

| Event | Handling |
|---|---|
| Member leaves with an active loan | Membership closes; the loan stays with the member and keeps its group reference |
| New member joins mid-cycle | Added to the group and can apply in the next cycle |
| Leader changes | Old leader row closed, new one opened, both dated |
| Leader leaves | A new leader must be chosen in the same action |
| One member defaults | Effect on others depends on the liability model **[Q-30]**. The system never moves one member's debt to another automatically |
| Group dissolves | Allowed only when no member has an active group loan |

## 10.7 Acceptance criteria

- [ ] A draft with three of five members can be closed on the phone and resumed.
- [ ] Submission fails when allocations do not match the total, showing the difference.
- [ ] Submission fails with no leader; the database refuses two.
- [ ] Rejecting one member does not block approving the others.
- [ ] Five members produce five individual applications with the same group reference.

---

# 11. Individual Loan Management

Individual loans use the same customer profile but a separate workflow, because there is no group, leader or allocation. **[C]**

## 11.1 Steps

| Step | Content |
|---|---|
| 1. Borrower | Search or register. Shows past loans, cycle type and any overdue amount |
| 2. Household and income | Occupation, household income, liabilities, family, housing, assets |
| 3. Nominee and guarantor | Nominee required. Guarantor where the product needs it |
| 4. Loan request | Purpose, amount, duration, interest policy, supporting documents |
| 5. Verification | Consent and start checks; statuses update live |
| 6. Review and generate | Summary, PDF application and undertaking, submit |

## 11.2 Differences from a group loan

| Topic | Group | Individual |
|---|---|---|
| Borrowers per application | Several | One |
| Allocation | Per member | Not applicable |
| Leader signature on undertaking | Yes, per the official document | Company to confirm what replaces it **[Q-60]** |
| Guarantor | **[Q-30]** | Product setting **[Q-30]** |
| Collection | Group sheet, member by member | Single payment |
| Amount options | §10.2 | **TBD [Q-22]** |
| Official form | Income Generation Loan form | Same form as a draft, until confirmed **[Q-56]** |

## 11.3 First and repeat cycles

- **First cycle:** full data capture.
- **Repeat cycle:** the profile is prefilled. The agent must confirm or update address, phone, income, existing loans, nominee and expired verifications.
- An open loan shows a warning. Whether a second loan can run at the same time is **[Q-29]**.

## 11.4 Acceptance criteria

- [ ] A repeat application reuses documents that are still valid and asks only for expired ones.
- [ ] Income and liabilities must be re-confirmed every time.
- [ ] The application form contains no group fields for individual loans.

---

# 12. Business Loan Management

## 12.1 Steps

| Step | Content |
|---|---|
| 1. Borrower | As in §11 |
| 2. Business profile | New or existing business |
| 3. Business finances | Revenue, expenses, profit, evidence |
| 4. Documents | Photographs, registration, licences |
| 5. Loan request | Purpose, amount, duration |
| 6. Verification and submit | Identity and document checks, PDF, submit |

## 12.2 Business profile

| Field | Rule |
|---|---|
| Business name | Required |
| Business type | Grocery shop, retail shop, tailoring, manufacturing, food business, service business, other (describe) |
| Owner name | Required. If different from the borrower, explain the relationship |
| Ownership type | Company to confirm the list **[Q-21]** |
| Business address | Required |
| GPS location | Optional, with consent |
| Business activity | Required description |
| Years in operation | Calculated from the start date |
| Monthly revenue, monthly expenses | Required, zero or more |
| Estimated profit | Calculated by the database; can be negative |
| Bank details | Where required; encrypted |
| Business photographs | At least one |
| Registration documents, licences | Where applicable, with expiry dates |
| Loan purpose, requested amount, duration | Required; options TBD **[Q-22, Q-26]** |

## 12.3 Assessment

The admin sees, with no automatic pass or fail:

- monthly profit, calculated as revenue minus expenses;
- total obligations, which is existing instalments plus the proposed instalment converted to a month;
- proposed instalment as a share of profit;
- evidence quality: documents seen, photographs, expired licences;
- household income, because regulation of microfinance looks at the household (§30.2).

Dummy example: revenue ₹60,000, expenses ₹42,000, profit ₹18,000. Existing obligations are ₹2,000 a month. A proposed weekly instalment of ₹1,023 is ₹1,023 × 52 ÷ 12 = ₹4,433 a month. Total obligations are ₹6,433, or 35.7% of profit. The system shows this figure; **what counts as acceptable is company policy [Q-28]**.

> **Legal check.** If the lender relies on the Section 8 exemption described in §30.2, it may provide *only* microfinance loans: collateral-free and to households within the income limit. A business loan outside that definition could put the exemption at risk. Confirm before activating this product **[Q-13, Q-21]**.

## 12.4 Acceptance criteria

- [ ] One borrower can have several businesses, and each loan names one.
- [ ] Licences that have expired are flagged on the approval screen.
- [ ] Business photographs and documents follow the same access rules as identity documents.

---

# 13. Official Application Form Mapping

The paper form headed **NEWWIN WOMEN FOUNDATION – APPLICATION FOR INCOME GENERATION LOAN** is the reference for the first template. **[C]** Every field is captured, stored and printed. Section letters follow the brief.

Before activating the template, someone must compare the generated PDF with the original form side by side and sign it off **[Q-56]**.

## A. Application identification

| Form field | Stored in | Printed as |
|---|---|---|
| City | `branches.city` | Text |
| Branch | `branches.name` | Text |
| Center Name | `centers.name` | Text |
| RC No. | `groups.rc_no` | Text as entered **[Q-08]** |
| VC No. | `groups.vc_no` | Text as entered **[Q-09]** |
| Aadhaar Card No. | `customer_identifiers.masked_value` | Masked, last four digits |
| PAN Card No. | `customer_identifiers`, type `pan` | Masked on agent copies. Full value only if the company requires it and the user has `customer.sensitive` |
| Customer ID | `customers.customer_code` | Text |
| First Cycle / Repeat Cycle | `application_members.cycle_type` | Checkboxes |
| Borrower Photograph | `customers.photo_file_id` | Photo box |

RC No. and VC No. sit on the group. For an individual loan they print blank until their meaning is known.

## B. Personal details

| Form field | Stored in |
|---|---|
| Borrower's Name | `customers.full_name` |
| Date of Birth | `customers.date_of_birth` |
| Age | Calculated on the application date |
| Marital Status: Married, Divorced, Widow, Single | `customers.marital_status` |
| Religion, options as on the form | `customer_demographics.religion`, restricted |
| Caste: SC, ST, OBC, General | `customer_demographics.caste_category`, restricted |
| Father's Name, Father's Date of Birth | `customers.father_name`, `father_dob` |
| Husband's Name, Husband's Date of Birth | `customers.spouse_name`, `spouse_dob` |
| Guarantor Name, Guarantor Date of Birth | `guarantors.full_name`, `date_of_birth` |
| Guarantor Relationship: Husband, Son, Daughter, Other | `guarantors.relationship`, `relationship_other` |
| Nominee Name, Nominee Relationship, Nominee Age | `nominees` |

**Religion and caste.** The brief does not list the religion options, so they must be read from the original form **[Q-56]**. Collection is **off by default**. It can be switched on only with a documented legal reason **[Q-61]** and separate consent. While off, the boxes print empty. The data sits in its own table, only admins with `customer.sensitive` can read it, and a CI test fails if approval, eligibility or reporting code refers to that table.

## C. Present address

| Form field | Stored in |
|---|---|
| Present Address | `customer_addresses`: door number, street, area |
| Landmark, City, Village, State, PIN Code | Same names |
| Residence Stability in Years | `residence_years` |
| Ownership Status: Self-Owned, Rented, Parental | `ownership_status` |
| Mobile Number | `customers.primary_mobile` |
| GPS (added, optional) | `latitude`, `longitude`, `gps_consent_id`. Not printed |

## D. Housing conditions

| Checkbox | Stored in `housing_assessments` |
|---|---|
| Pucca House with Tile Flooring | `pucca_tile_flooring` |
| Pucca House with Cement Flooring | `pucca_cement_flooring` |
| Patra Roof / Wall House | `patra_roof_wall` |
| Pucca House with Slab | `pucca_with_slab` |
| Toilet Availability | `toilet_available` |

## E. Assets available in house

| Checkbox or field | `customer_assets.asset_type` |
|---|---|
| Fridge | `fridge` |
| Washing Machine | `washing_machine` |
| Air Cooler | `air_cooler` |
| Television | `television` |
| Gas Cylinder | `gas_cylinder` |
| Two-Wheeler | `two_wheeler` |
| Auto / Tempo | `auto_tempo` |
| Other Four-Wheeler | `other_four_wheeler` |
| Land Ownership | `land` |
| Shop Ownership | `shop` |
| Other Property | `other_property` |
| Property Size in Square Feet | `size_sqft` |

Asset data is descriptive. It must not be presented or used as security for the loan. How the company uses housing and asset answers is **[Q-62]**.

## F. Loan required

Checkboxes: ₹5,000 · ₹7,000 · ₹10,000 · ₹12,000 · ₹15,000 · ₹20,000, from the `legacy_form` option set.

If a CRM application uses an amount that is not on the form, such as ₹25,000, no box is ticked and the amount prints on an added line, "Amount applied for". The form is never altered silently.

## G. Family details

| Form field | Stored in |
|---|---|
| Number of Members in Family | `income_assessments.family_size` |
| Number of Earning Members | `earning_members` |
| Number of Dependent Members | `dependent_members` |
| Family table: Serial Number, Name, Age, Relationship, Education, Occupation | `family_members`, rows added as needed |

Earning plus dependent members must equal family size. If the printed table runs out of rows, the rest continues on an extra page.

## H. Family income criteria (legacy)

| Area | Bands on the original form |
|---|---|
| Rural | Up to ₹30,000 · ₹30,001–₹60,000 · ₹60,001–₹1,00,000 |
| Urban | Up to ₹70,000 · ₹70,001–₹1,20,000 · ₹1,20,001–₹1,60,000 |

> **These are historic form values. They are not current RBI limits and not current company policy.** They are stored as editable configuration in `settings` under `legacy_income_bands`, printed for continuity, and never used to decide anything. The actual household income amount is always recorded too.

If income is above the highest band, no box is ticked and the actual amount prints.

## I. Bank details

| Form field | Stored in `customer_bank_accounts` |
|---|---|
| Account Holder Name | `account_holder_name` |
| Account Number | `account_number_enc`, encrypted; last four shown |
| Bank Name | `bank_name` |
| Branch Address | `branch_address` |
| IFSC Code | `ifsc`, format-checked |

The full account number prints only on the official copy, when generated by an admin with `customer.sensitive`. Agent copies are masked.

## 13.1 Fields on the form but not in the new CRM list, and the reverse

| Only on the paper form | Only in the new CRM |
|---|---|
| Religion, caste, father's and husband's birth dates, housing, assets, income bands, RC and VC numbers | GPS, Voter ID, alternate mobile, existing loans, credit check, consent records, group photograph, loan purpose, duration |

Both sets are kept. CRM-only data appears in the group summary and verification summary, not squeezed into the official form.

---

# 14. Tamil Undertaking

## 14.1 What it is

The second official document holds eleven numbered loan terms and conditions in Tamil, the borrower's undertaking, and signature places for the **borrower**, the **group leader** and the **contact officer**. It refers to JLG or group arrangements. **[C]**

It is a separate legal template. It is not merged into the application form.

## 14.2 The original wording is not in this document

The image was not available, and legal wording must not be rebuilt from memory, translated or paraphrased. The template ships with eleven empty blocks:

```html
<section class="undertaking" lang="ta">
  <h1>{{official_heading_ta}}</h1>
  <ol class="terms">
    <li data-term="1">{{TERM_01_TA – PENDING VERIFIED TRANSCRIPTION}}</li>
    <!-- TERM_02_TA to TERM_10_TA -->
    <li data-term="11">{{TERM_11_TA – PENDING VERIFIED TRANSCRIPTION}}</li>
  </ol>
  <div class="undertaking-body">{{BORROWER_UNDERTAKING_TA – PENDING VERIFIED TRANSCRIPTION}}</div>
  <!-- references and signature blocks -->
</section>
```

## 14.3 Transcription process

1. The company provides a clear scan and, if it exists, the original typed file **[Q-57]**.
2. Someone fluent in Tamil types it in Unicode, character for character, keeping the numbering and spelling.
3. A second person compares it with the scan.
4. The company's authorised signatory confirms the text in writing. A lawyer should review whether the terms still fit current law, especially joint liability and recovery.
5. An admin uploads the scan and the confirmation, then activates the template.

The database refuses to activate this template without the confirmer's name and the source scan. OCR may help with a first draft, but never counts as verification.

## 14.4 Fields filled in by the system

Borrower name, Customer ID, Application ID, Loan ID once it exists, group name and ID, center, branch, date, amount in figures, and amount in Tamil words only if the company approves the wording. The positions of these fields depend on the original document.

## 14.5 Signatures and versions

| Topic | Design |
|---|---|
| Signature places | Borrower, group leader, contact officer. Thumb impression space beside the borrower's |
| Paper route | Print, sign, scan or photograph, upload. One `signed_documents` row per signer |
| Digital route | Off until the company approves a method and takes legal advice **[Q-60]** |
| Version | Each generated document stores its template version. Signed copies keep the version they were signed on |
| Changed terms | Apply to new loans only |
| Links | Application, member and loan |

## 14.6 Acceptance criteria

- [ ] Activation fails while any `PENDING VERIFIED TRANSCRIPTION` text remains.
- [ ] Tamil conjuncts and vowel signs match the scan when printed (§33.6).
- [ ] A signed copy opens with the version that was current when it was signed.

---

# 15. Sales Workflow

## 15.1 Flow

```mermaid
flowchart TD
  A["Agent opens Sales"] --> B{"Choose product"}
  B --> G["Group loan, 5 steps"]
  B --> I["Individual loan, 6 steps"]
  B --> U["Business loan, 6 steps"]
  G --> D["Draft, autosaved"]
  I --> D
  U --> D
  D --> K{"Complete?"}
  K -- No --> D
  K -- Yes --> P["Generate PDFs and collect signatures"]
  P --> S["Submitted"]
  S --> V["Verification pending"]
  V --> C["Verification completed"]
  C --> R["Under review by admin"]
  R -- Correction --> X["Correction required"]
  X --> S
  R -- Approve --> Y["Approved, loan accounts created"]
  R -- Reject --> Z["Rejected"]
```

## 15.2 Application statuses

| From | To | Trigger | Who |
|---|---|---|---|
| – | Draft | Application created | Agent or admin |
| Draft | Submitted | All submission checks pass | Agent or admin |
| Submitted | Verification Pending | Automatic; required checks not finished | System |
| Submitted | Verification Completed | Automatic; all required checks already valid | System |
| Verification Pending | Verification Completed | Every required check is final: Verified, Rejected or Expired, with Failed sent to review | System |
| Verification Completed | Under Review | Admin opens the case | Admin |
| Under Review | Correction Required | Reason given | Admin |
| Correction Required | Submitted | Agent resubmits | Agent |
| Under Review | Approved | Sanction saved | Admin |
| Under Review | Rejected | Reason given | Admin |

Any other change is refused. "Verification Completed" means the checks finished, not that they all passed; the admin sees each result.

**Cancelled applications.** The brief has no "withdrawn" status. A borrower who changes their mind is recorded as Rejected with the reason "Withdrawn by applicant". Add a separate status if the company wants one. **[R]**

## 15.3 Submission checks

| # | Check | Products |
|---|---|---|
| 1 | Product is active, and amount and duration are valid options | All |
| 2 | Required customer fields complete | All |
| 3 | Loan processing consent exists | All |
| 4 | Required documents present and virus-scanned | All |
| 5 | Nominee present | All |
| 6 | Income assessment recorded for this application | All |
| 7 | Guarantor present if the product needs one | All |
| 8 | Member count matches and allocations add up | Group |
| 9 | Exactly one leader | Group |
| 10 | Business profile, finances and a photograph | Business |
| 11 | No unresolved strong duplicate | All |

All failures are returned together, each with the field and the member it belongs to.

## 15.4 After submission

Agents cannot edit a submitted application. If it is returned, only the items the admin flagged open for editing, plus anything that depends on them. Resubmitting regenerates the PDFs as new versions, and the old ones stay.

---

# 16. Loan Approval

Approval is admin-only. **[C]** It creates a sanctioned loan account. **It does not move money.**

## 16.1 Review workspace

| Panel | Shows |
|---|---|
| Header | Application ID, product, requested amount, agent, age of the case |
| Borrower or members | Profile, photo, documents, cycle and past repayment record |
| Income | Household income, obligations, family, housing, assets |
| Business | Profile, finances and licences, for business loans |
| Verification | Each check with result, method, time and mock label |
| Liabilities | Declared loans beside bureau-reported loans, with differences highlighted |
| Obligation ratio | (Existing monthly obligations + proposed instalment per month) ÷ monthly household income |
| Proposed terms | Instalment, total interest, total payable, effective annual rate, schedule preview |
| History | Every action so far |

## 16.2 Actions

| Action | Required | Result |
|---|---|---|
| Request correction | Reason, and the items to fix | Returns to the agent |
| Approve a member | Sanctioned amount, above zero and not above the amount requested | Member approved |
| Reject a member | Reason | Member rejected; others continue |
| Approve the application | At least one approved member, approved interest policy, duration | Loan accounts created with status `sanctioned` |
| Reject the application | Reason | Closed |
| Add a remark | Text | Saved to history |

**Sanctioning above the requested amount is blocked**; the agent must submit a corrected application. **[T]**

When an application is approved, one transaction: saves the decision, sets each member's sanctioned amount, creates one loan per approved member, freezes the terms, creates the cycle record, writes history and audit rows, and queues the sanction letter. If any part fails, nothing is saved.

## 16.3 Warnings shown to the admin

Warnings inform; they do not decide. Any that should **block** approval need company policy **[Q-28, Q-55]**.

- A required check is Failed, Rejected or Expired.
- Obligation ratio above the configured limit. RBI's microfinance framework caps this at 50% of monthly household income for lenders it covers.
- Household income above the configured microfinance limit.
- Active loan or overdue amount with this company.
- Bureau shows loans the borrower did not declare.
- Two members at one address.
- The application was created by the same admin who is approving it.

## 16.4 Approval limits **[Q-64]**

Whether one admin can approve any amount, and whether the same person may approve and disburse, is a company decision. The system supports an amount limit and a "different person required" switch. Recommended: switch it on for disbursement. **[R]**

## 16.5 Acceptance criteria

- [ ] Approving without an approved interest policy is refused.
- [ ] Approving a group of five with one rejection creates exactly four loans.
- [ ] Every decision in history has user, date, time and, where required, a reason.
- [ ] After approval, principal outstanding is still ₹0.00.

---

# 17. Disbursement

## 17.1 What disbursement means

Disbursement is the actual transfer or release of the approved loan amount to the borrower, or to another authorized recipient under the lending arrangement. Approval says "we agree to lend". Disbursement says "the money has gone". Only disbursement creates debt, starts the schedule and appears in the ledger.

## 17.2 Workflow

```mermaid
sequenceDiagram
  participant P as Admin, prepares
  participant A as Admin, authorises
  participant S as System
  participant B as Bank or cash desk
  P->>S: Prepare instruction for a sanctioned loan
  S->>S: Check signed documents, beneficiary, amount
  P->>A: Send for authorisation, status Pending
  A->>S: Authorise with password or TOTP
  S->>S: Status Processing
  A->>B: Make the transfer
  B-->>P: UTR or signed cash acknowledgement
  P->>S: Record result with reference and evidence
  alt Successful
    S->>S: Ledger entry, loan active, schedule created
  else Failed
    S->>S: Reason saved, retry allowed, no ledger entry
  end
```

Version 1 records transfers made outside the CRM. Sending money through a payout API is a later option that needs a banking agreement **[Q-72]**.

## 17.3 Fields

Loan ID, Customer ID, Group ID where applicable, approved amount, actual disbursed amount, disbursement date, payment method, beneficiary details, bank account reference, transaction reference or UTR, payment status, authorized approver and supporting documents.

## 17.4 Statuses

| Status | Meaning | Ledger |
|---|---|---|
| Pending | Prepared, waiting for authorisation | None |
| Processing | Authorised, transfer under way | None |
| Successful | Money confirmed with reference and evidence | Principal posted |
| Failed | Did not go through. Prepare again | None |
| Reversed | Was successful, then returned | Opposite entry posted |

## 17.5 Rules

1. Agents can never set a disbursement to successful. The permission does not exist for them, and the database also refuses success without a matching transaction that has a reference and an evidence file. **[C]**
2. Each group member has their own loan and disbursement. A group batch is only a convenience for preparing several together. **[C]**
3. One live disbursement per loan. Payment in parts is not supported unless the company asks **[Q-65]**.
4. **Deductions.** If policy deducts a fee, `net_amount + deductions = approved_amount`, and the ledger shows the full principal, the fee charged and the fee collected separately. Whether fees may be deducted is **[Q-25, Q-65]**.
5. "Disbursed amount" in this system is the full principal the borrower owes. "Net amount" is what they received.
6. Before disbursing: signed application, signed undertaking, terms statement acknowledged, beneficiary matches the borrower.
7. Cash needs a signed acknowledgement and any limits the law or the company sets **[Q-65]**.
8. Reversal is allowed only before any repayment is posted. After that, an admin resolves it case by case.

## 17.6 Reconciliation

A daily job compares successful transactions, ledger disbursement entries and loan activations. For each loan all three must exist once and agree. Differences appear on the admin dashboard and block the day's financial report from being marked final.

## 17.7 Acceptance criteria

- [ ] An approved loan with no disbursement has no ledger entries, no due dates and no place in collections.
- [ ] Recording success without evidence fails.
- [ ] A failed transfer can be retried, and both attempts remain visible.
- [ ] Three successes and one failure in a group of four leave three active loans and one sanctioned loan.

---

# 18. Repayment Schedule Engine

## 18.1 Design

A pure calculation module: the same inputs always give the same schedule. It does no database work, which makes it easy to test. **[T]**

| Input | Source |
|---|---|
| Principal | Disbursed amount |
| Number of weeks | Sanctioned duration |
| First due date | Set at disbursement **[Q-27]** |
| Method, rate, periods per year | Frozen loan terms |
| Rounding unit and mode | Frozen loan terms |
| Holiday rule and calendar | Frozen loan terms and `holidays` |

**Output:** for each instalment, the number, due date, principal, interest and total. The totals always equal the principal and the total interest exactly.

## 18.2 Settings that are never hardcoded

| Policy | Options supported | Value |
|---|---|---|
| Interest rate | Any annual percentage | **TBD [Q-23]** |
| Method | Flat or reducing balance | **TBD [Q-24]** |
| Processing fee | None, fixed or percentage; deducted or paid separately | **TBD [Q-25]** |
| Periods per year | For example 52 | **TBD [Q-24]** |
| Rounding | Unit and mode; the last instalment takes the difference | **TBD [Q-32]** |
| Payment allocation order | Any order of penalty, fee, interest, principal | **TBD [Q-40]** |
| Late payment | None, fixed or percentage of the overdue amount | **TBD [Q-41]** |
| Early repayment | Treatment of future interest | **TBD [Q-35]** |
| Excess payment | Hold as advance or pay next instalments | **TBD [Q-45]** |
| Holidays | No shift, next or previous working day | **TBD [Q-27]** |

A policy is a draft until an admin uploads the signed company decision. Approved policies cannot be edited; a change makes a new version. Existing loans keep the terms they were sanctioned with.

## 18.3 Formulas

Let `P` = principal, `r` = annual rate, `n` = number of weeks, `m` = periods per year.

**Flat**

- Total interest = `P × r × n ÷ m`
- Regular instalment = `(P + total interest) ÷ n`, rounded by policy
- Interest part = `total interest ÷ n`, rounded to the paisa
- Last instalment = whatever principal and interest remain

**Reducing balance**

- Weekly rate `i = r ÷ m`
- Instalment `E = P × i ÷ (1 − (1 + i)^−n)`, rounded by policy
- Interest part each week = `opening balance × i`
- Last instalment = closing balance plus that week's interest

**Effective annual rate.** Find the weekly rate that makes the discounted instalments equal the amount the borrower actually received, then multiply by `m`. This is what allows a flat loan to be compared fairly with a reducing one. The exact legal method must be confirmed, since Tamil Nadu requires the effective rate to be shown and RBI defines APR for lenders it covers.

## 18.4 Worked examples

> **DUMMY ASSUMPTIONS, not company policy:** ₹10,000 principal, 12% a year, 52 periods a year, instalments rounded to the nearest ₹1, interest to the nearest paisa, no fees, disbursed 04-01-2027, first due 11-01-2027.

### Example 1: Flat, 10 weeks

Total interest = 10,000 × 0.12 × 10 ÷ 52 = **₹230.77**. Regular instalment = 10,230.77 ÷ 10 = 1,023.08, rounded to **₹1,023**.

| Week | Due date | Principal | Interest | Instalment | Principal left |
|---|---|---|---|---|---|
| 1 | 11-01-2027 | 999.92 | 23.08 | 1,023.00 | 9,000.08 |
| 2 | 18-01-2027 | 999.92 | 23.08 | 1,023.00 | 8,000.16 |
| 3 | 25-01-2027 | 999.92 | 23.08 | 1,023.00 | 7,000.24 |
| 4 | 01-02-2027 | 999.92 | 23.08 | 1,023.00 | 6,000.32 |
| 5 | 08-02-2027 | 999.92 | 23.08 | 1,023.00 | 5,000.40 |
| 6 | 15-02-2027 | 999.92 | 23.08 | 1,023.00 | 4,000.48 |
| 7 | 22-02-2027 | 999.92 | 23.08 | 1,023.00 | 3,000.56 |
| 8 | 01-03-2027 | 999.92 | 23.08 | 1,023.00 | 2,000.64 |
| 9 | 08-03-2027 | 999.92 | 23.08 | 1,023.00 | 1,000.72 |
| 10 | 15-03-2027 | 1,000.72 | 23.05 | 1,023.77 | 0.00 |
| **Total** | | **10,000.00** | **230.77** | **10,230.77** | |

### Example 2: Reducing balance, 10 weeks

Regular instalment = **₹1,013**.

| Week | Principal | Interest | Instalment | Principal left |
|---|---|---|---|---|
| 1 | 989.92 | 23.08 | 1,013.00 | 9,010.08 |
| 2 | 992.21 | 20.79 | 1,013.00 | 8,017.87 |
| 3 | 994.50 | 18.50 | 1,013.00 | 7,023.37 |
| 4 | 996.79 | 16.21 | 1,013.00 | 6,026.58 |
| 5 | 999.09 | 13.91 | 1,013.00 | 5,027.49 |
| 6 | 1,001.40 | 11.60 | 1,013.00 | 4,026.09 |
| 7 | 1,003.71 | 9.29 | 1,013.00 | 3,022.38 |
| 8 | 1,006.03 | 6.97 | 1,013.00 | 2,016.35 |
| 9 | 1,008.35 | 4.65 | 1,013.00 | 1,008.00 |
| 10 | 1,008.00 | 2.33 | 1,010.33 | 0.00 |
| **Total** | **10,000.00** | **127.33** | **10,127.33** | |

### Example 3: Why the method matters

| Dummy loan of ₹10,000 at "12%" | Regular instalment | Total interest | Effective annual rate |
|---|---|---|---|
| Flat, 10 weeks | ₹1,023 | ₹230.77 | **21.68%** |
| Reducing, 10 weeks | ₹1,013 | ₹127.33 | **12.00%** |
| Flat, 50 weeks | ₹223 | ₹1,153.85 | **22.71%** |
| Reducing, 50 weeks | ₹212 | ₹599.52 | **12.00%** |
| Flat, 10 weeks, with a ₹100 fee deducted | ₹1,023 | ₹230.77 | **31.30%** |

The same advertised rate costs the borrower nearly twice as much on a flat basis. The company must choose the method knowingly, and the borrower must see the effective rate.

### Example 4: Partial and missed payments

Using Example 1, with weeks 1 and 2 paid in full and a **dummy** allocation order of interest, then principal:

| Date | Event | Interest paid | Principal paid | Overdue afterwards |
|---|---|---|---|---|
| 25-01-2027 (week 3) | Pays ₹600 of ₹1,023 | 23.08 | 576.92 | ₹423.00 from the next day |
| 01-02-2027 (week 4) | Pays nothing | – | – | ₹1,446.00 from the next day |
| 08-02-2027 (week 5) | Pays ₹2,469 | 46.16 | 2,422.84 | ₹0.00 |

On 08-02-2027 the borrower owes 423.00 + 1,023.00 + 1,023.00 = ₹2,469.00. After payment, principal left is ₹5,000.40, the same as the original schedule.

### Example 5: Early closure

Using Example 1, paid in full through week 4, borrower wants to close. Principal left is ₹6,000.32 and interest not yet due is 230.77 − 92.32 = ₹138.45.

| Policy choice | Borrower pays |
|---|---|
| Future interest dropped | ₹6,000.32 |
| Future interest charged in full | ₹6,138.77 |

**The company must choose [Q-35].** RBI's conduct rules for the NBFCs they cover bar prepayment charges on microfinance loans, and charging interest for weeks that never happen may be treated as one. Take legal advice before choosing the second option.

## 18.5 Calculated states

Instalment status is worked out when it is read, not stored, so it can never go stale.

| Status | Condition |
|---|---|
| Upcoming | Due later, nothing paid |
| Due today | Due today, not fully paid |
| Partially paid | Some paid, not yet overdue |
| Overdue | Due date passed, not fully paid |
| Paid | Fully paid |

**Days overdue** = today minus the oldest unpaid due date. The day after the due date is day 1. Any grace period is **[Q-41]**.

## 18.6 Interest in the ledger

Interest is added to the ledger when each instalment falls due (`interest_demand`), not all at once on day one. So "interest due" means due now, early closure does not require cancelling future interest, and the remaining scheduled interest comes from the schedule. A job posts demands at 00:05 IST. A unique index stops any instalment being charged twice if the job reruns.

If a borrower pays next week's instalment early, the engine follows the excess-payment policy **[Q-45]**. Until that is set, the screen refuses any amount above what is due to date.

## 18.7 Rescheduling and closure

- **Rescheduling** creates a new schedule version with a reason. Paid instalments stay as they were. Whether the company reschedules at all is **[Q-41]**.
- **Closure** happens when principal, due interest, fees and penalties are all zero. The loan becomes `closed` as scheduled, early or settled, and a closure certificate is queued.
- **Waiver and write-off** are separate ledger entries needing admin approval **[Q-47]**.

---

# 19. Collection Management

## 19.1 From collection entry to ledger

```mermaid
flowchart LR
  E["Collection entry: payments"] --> Q{"Cash?"}
  Q -- Yes --> P["Posted"]
  Q -- "UPI or bank" --> W["Pending confirmation"]
  W -- "Admin confirms" --> P
  W -- "Not received" --> J["Rejected, no effect"]
  P --> A["Allocated: payment_allocations"]
  A --> L["Ledger: loan_ledger"]
  L --> R["Receipt, schedule, dashboard"]
```

| Record | Answers |
|---|---|
| `payments` | Who handed over what, when, to whom |
| `payment_allocations` | Which instalment and component it paid |
| `loan_ledger` | How the debt changed |

They are different things. A payment waiting for confirmation exists as an entry and has no ledger effect. **[C]**

## 19.2 Posting sequence

For every successful payment, in one database transaction:

1. Check the idempotency key. If the request was already processed, return the first result.
2. Lock the loan row, so two payments cannot post at once.
3. Save the payment.
4. Allocate it in policy order, oldest instalment first.
5. Write ledger entries.
6. Update the instalments' paid amounts.
7. Issue the receipt number.
8. Commit. The database checks that payment = allocations = ledger, or cancels everything.

Then, outside the transaction: create the PDF receipt, refresh dashboards, send the borrower's message. If the PDF fails, the payment still stands and the job retries.

## 19.3 Group collection

**Sheet header:** group name, group ID, loan IDs, photograph, branch, center, leader, total members, main location, assigned agent, total sanctioned, total disbursed, duration, current week, due date, principal due, interest due, total due, collected and outstanding.

**Member table, dummy data:**

| Member | Due | Paid | Status |
|---|---|---|---|
| Member 01 | ₹500 | ₹500 | Fully Paid |
| Member 02 | ₹500 | ₹500 | Fully Paid |
| Member 03 | ₹500 | ₹300 | Partially Paid |
| Member 04 | ₹500 | ₹0 | Unpaid |
| Member 05 | ₹500 | ₹500 | Fully Paid |
| **Group** | **₹2,500** | **₹1,800** | **₹700 short** |

Rules:

- The sheet saves **one payment per paying member**, joined by a `collection_batch_id`. There is never one lump-sum group payment. **[C]**
- Member 04 gets no payment record. The agent records a follow-up reason.
- Each member gets their own receipt. The group gets a summary statement.
- If the leader brings everyone's money, each payment is marked `paid_through_leader`, still split by member. Whether this is allowed is **[Q-38]**.
- "Mark all as paid" fills in the due amounts, but the agent must confirm the counted total before saving.
- If one member's line fails, the others still save, and the failed line is shown clearly.

## 19.4 Individual and business collection

**Fields:** customer ID, name, loan ID, principal, interest, instalment number, due date, due amount, paid amount, outstanding, current collection, collection date, payment mode, transaction reference, agent, receipt number and status.

Business collection uses the same engine and adds the business name, type and address. **[C]**

## 19.5 Payment methods

| Method | Proof | Posts |
|---|---|---|
| Cash | Receipt, then end-of-day handover | Immediately |
| UPI | UTR or reference, optional screenshot | After admin confirms against the bank statement |
| Bank transfer | UTR | After admin confirms |
| Other approved | Set by the company **[Q-42]** | Configurable |

A screenshot alone is not proof; screenshots can be edited. A duplicate UPI reference for the same loan is refused. One UPI transfer may cover several group members, so the same reference on *different* loans is allowed, but the total is checked when confirming.

## 19.6 Corrections

1. Someone requests a reversal with a reason. The original stays.
2. A **different** admin approves or rejects it. The database blocks self-approval.
3. On approval, equal and opposite allocation and ledger entries are written, the payment becomes `reversed` and the receipt is voided with its number kept.
4. The correct payment is entered as a new one.

If the company has only one admin, an agent must raise the request, or a second approver must be named **[Q-64]**.

## 19.7 Offline collection, only if approved **[Q-44]**

Off by default. If switched on:

| Topic | Design |
|---|---|
| What works offline | Today's assigned list and recording **cash** payments |
| What does not | New customers' identity documents, verification, approvals, UPI confirmation |
| Storage on the phone | Minimum data, encrypted, cleared at logout and after a set number of hours |
| Receipt | Says "Provisional – not yet posted" with a device reference. The official number comes after syncing |
| Duplicates | Each entry has a `client_uuid` created on the phone; the server accepts it once |
| Conflict | If the loan changed meanwhile, the payment is accepted as real cash but goes to admin review, never dropped |
| Warning | Unsynced items are always visible and block logout |

Tamil Nadu's rules require a receipt for every payment, so a lawyer should confirm that a provisional receipt is enough before enabling this.

## 19.8 End-of-day cash handover **[R]**

1. The system totals the agent's posted cash for the day.
2. The agent enters the cash they are holding.
3. An admin counts it and accepts or disputes.
4. Any difference is recorded with a reason. Nobody can edit it away.

## 19.9 Acceptance criteria

- [ ] The example sheet above creates four payments, four receipts and no row for Member 04's payment.
- [ ] Pressing Save twice, or retrying after a lost connection, creates one payment.
- [ ] A rejected UPI payment leaves the balance unchanged.
- [ ] After a reversal, the loan balance equals its value before the payment.
- [ ] No API exists to edit or delete a payment or ledger entry.

---

# 20. Overdue Management

## 20.1 Overdue list

Customer name, customer ID, group name, loan ID, assigned agent, due date, due amount, paid amount, outstanding amount, days overdue, follow-up history and current status.

**Overdue amount** is the unpaid part of instalments already past due. **Outstanding** is everything still owed. The screen shows both, clearly labelled.

## 20.2 Views and ageing

- Views: by agent, branch, center and location (village, area or PIN code).
- Ageing: 1–7, 8–14, 15–30, 31–60, 61–90 and over 90 days. These bands are configurable and are for internal monitoring. They are not a regulatory asset classification. **[T]**
- Only the oldest unpaid due date decides a loan's band, so a loan is never counted twice.

## 20.3 Follow-ups

| Field | Detail |
|---|---|
| Channel | Meeting, visit, phone, SMS, WhatsApp |
| Outcome | Promise to pay, paid, not available, hardship, dispute, other |
| Promise | Amount and date; the system reminds the agent |
| Hardship | Goes to an admin, and automatic reminders pause |
| Notes | Facts only |

## 20.4 Fair recovery controls

The Tamil Nadu Act makes coercive recovery a criminal offence, and those provisions also reach banks and NBFCs. RBI sets conduct rules for NBFC microfinance lending. Whatever the company's status, build to the stricter standard. **[R]**

| Control | How the system helps |
|---|---|
| Contact hours | Calls, messages and follow-up logs only between 9:00 a.m. and 6:00 p.m. A saved entry outside those hours needs a reason and alerts an admin |
| Place | Collect at the agreed meeting place. A home or workplace visit is suggested only after two successive missed meetings |
| Privacy | No overdue details to relatives, neighbours or other group members by message. Group sheets are for the agent's screen, not for display or sharing |
| Language | Message templates are approved, polite and in Tamil. Agents cannot send free-text reminders |
| Seizing items | Agents must never take documents, ration cards or household goods. The system has no field for recording such items |
| Identity | The agent profile carries an ID card and authorisation letter to show the borrower |
| Complaints | Every receipt and loan card shows the grievance contact |
| Frequency | Limit on contacts per borrower per week, set by the company **[Q-41]** |

## 20.5 Acceptance criteria

- [ ] A loan due yesterday and unpaid appears with 1 day overdue.
- [ ] Paying the overdue amount removes the loan from the list at once.
- [ ] No reminder is sent outside permitted hours, even if a job runs late.
- [ ] Every overdue total matches the Overdue Report.

---

# 21. Field Agent Management

## 21.1 Admin functions

Create, edit and deactivate agents; assign branches, centers, groups and customers; reassign accounts; view performance, sales, collections and overdue accounts. **[C]**

## 21.2 Assignment rules

| Rule | Detail |
|---|---|
| Order of precedence | Customer, then group, then center. The most specific assignment wins |
| One active agent | A group or customer has one active agent at a time |
| Center | May be shared by several agents |
| Reassignment | Old row closed with an end time, new row opened, reason saved |
| Loans | Reassigning a customer or group offers to move its collection assignments too |
| History | Past collections stay credited to the agent who made them |

## 21.3 Deactivating an agent

A checklist must be complete: no active assignments, no unsynced payments, cash handover accepted, drafts transferred. Then access ends immediately. The record is kept forever. An emergency "block access now" option skips the checklist and alerts all admins.

## 21.4 Performance measures

| Measure | Definition |
|---|---|
| Sales | Applications submitted, approved and disbursed |
| Collection efficiency | Collected against dues scheduled in the period |
| Overdue | Amount and number of loans past due |
| Follow-up discipline | Promises followed up on time |
| Quality | Applications returned for correction; reversals caused by entry errors |

Rankings show collection efficiency **with** complaint and quality figures beside it. Rewarding collection alone can push agents towards harsh recovery. **[R]**

## 21.5 Mobile-first design

Most agent work happens on a phone, outdoors, often with weak signal:

- installable web app (PWA), no app store needed;
- camera capture with on-device compression;
- large touch targets, one main action per screen;
- number keypad for amounts, with the amount repeated in words before saving;
- Tamil and English interface;
- drafts saved continuously.

Agent phones should have a screen lock. Who owns the phones is **[Q-74]**.

---

# 22. Reports

## 22.1 Report list

| # | Report | One row per | Key columns |
|---|---|---|---|
| 1 | Customer | Customer | ID, name, center, agent, active loans, outstanding |
| 2 | Group | Group | ID, leader, members, disbursed, outstanding, overdue |
| 3 | Center | Center | Groups, customers, due, collected, overdue |
| 4 | Sales | Application | Product, agent, requested, status, days to decision |
| 5 | Verification | Check | Type, method, result, attempts, reviewer |
| 6 | Approval | Decision | Requested, sanctioned, decision, reason, admin |
| 7 | Active Loan | Loan | Disbursed, paid, outstanding, week, next due |
| 8 | Disbursement | Disbursement | Amount, method, reference, status, authoriser |
| 9 | Daily Collection | Payment | Receipt, borrower, principal, interest, mode, agent |
| 10 | Weekly Collection | Week and agent | Due, collected, efficiency |
| 11 | Monthly Collection | Month and branch | Due, collected, principal, interest |
| 12 | Overdue | Loan | Days, band, overdue, last follow-up |
| 13 | Agent Performance | Agent | Measures in §21.4 |
| 14 | Branch Performance | Branch | Same measures, plus portfolio |
| 15 | Financial Summary | Component | Opening, additions, reductions, closing |

**Statutory reports [R], if the Tamil Nadu Act applies:** Cash Book, Ledger and Loan Register (Forms X, XI and XII), and the Annual Statement (Form XIII). Their exact columns must be taken from the official forms.

## 22.2 Filters

Date range, branch, center, field agent, loan type, group, customer, loan status, payment status and location. Filters that do not apply to a report are hidden.

## 22.3 Reconciliation

Every financial report ends with a check:

```text
Opening principal
+ Disbursed − Disbursement reversals
− Principal collected + Principal reversed
− Waived − Written off
= Closing principal      must equal the ledger balance at the end date
```

If the two differ by even one paisa, the report shows a red "Does not reconcile" banner with the difference and cannot be exported as final.

## 22.4 Exports

- **PDF:** letterhead, filters, page numbers, generated-by and time.
- **Excel:** numbers as real numbers, dates as dates, one sheet of data and one of filters. Cells that begin with `=`, `+`, `-` or `@` are escaped to stop formula injection.
- Large reports run in the background and notify when ready. Export links expire.
- Aadhaar, full PAN, full bank numbers, religion and caste are never in any report.
- Each export is logged with filters and row count.

---

# 23. Document Generation

This section covers both the list of documents and the template engine.

## 23.1 Templates

| Code | Document | Label | Created when |
|---|---|---|---|
| `INCOME_GEN_APPLICATION` | Income Generation Loan Application | [C] | Application complete |
| `TAMIL_UNDERTAKING` | Tamil Terms and Loan Undertaking | [C] | With the application |
| `SANCTION_LETTER` | Loan Sanction Letter | [C] | Approval **[Q-58]** |
| `DISBURSEMENT_ACK` | Disbursement Acknowledgement | [C] | Successful disbursement **[Q-59]** |
| `WEEKLY_RECEIPT` | Weekly Collection Receipt, for group members | [C] | Payment posted **[Q-43]** |
| `GROUP_STATEMENT` | Group Collection Statement | [C] | Group sheet saved |
| `INDIVIDUAL_RECEIPT` | Individual Loan Collection Receipt | [C] | Payment posted |
| `BUSINESS_RECEIPT` | Business Loan Collection Receipt | [C] | Payment posted |
| `GROUP_SUMMARY` | Group application summary | [C] | Group application generated |
| `TERMS_STATEMENT` | Loan terms and key facts | [R] | Before disbursement |
| `LOAN_CARD` | Borrower's loan card | [R] | Disbursement |
| `CLOSURE_CERTIFICATE` | No-dues certificate | [R] | Loan closed |

The last three are recommended because Tamil Nadu law and RBI rules call for a terms statement and a loan card, and the state's Ombudsperson hears complaints about closure certificates that were not issued.

## 23.2 How it works

```mermaid
flowchart LR
  T["Active template version"] --> M["Merge and escape values"]
  D["Data snapshot"] --> M
  M --> H["HTML preview and print"]
  H --> P["Chromium renders PDF"]
  P --> S["Office disk, hash saved"]
  S --> L["Short-lived download link"]
  S -.-> G["Copy to Google Drive, only if allowed"]
```

| Part | Decision |
|---|---|
| Template language | Handlebars with logic limited to loops, conditions and approved helpers. No custom code |
| Rendering | Playwright with Chromium, in a separate worker with no internet access |
| Storage | Template HTML and CSS in `document_templates`; changing a form needs no database change or release |
| Snapshot | The exact data used is stored, so a document can be reproduced years later |
| Frontend | Contains no form layouts; it shows server-made HTML in a sandboxed frame |

## 23.3 Features

Automatic field population, borrower photograph, customer, application and group IDs, branch and center, checkboxes drawn as boxes rather than font symbols, signature and thumb-impression places, Tamil fonts, PDF download, printing and version management.

| Helper | Example | Output |
|---|---|---|
| `checkbox` | `{{checkbox marital_status "widow"}}` | Ticked or empty box |
| `inr` | `{{inr amount}}` | ₹1,00,000.00 |
| `date` | `{{date dob}}` | 15-08-1990 |
| `masked` | `{{masked aadhaar}}` | XXXXXXXX1234 |
| `photo` | `{{photo borrower}}` | Embedded image |
| `signature` | `{{signature "borrower"}}` | Labelled signature box |

### Where documents are kept

| Document | Office disk | Readable copy in Google Drive |
|---|---|---|
| Collection receipts, group statements | Original | Yes, R2 |
| Approved report exports | Original | Yes, R2 |
| Blank form templates | Original | Yes, R2 |
| Application, undertaking, sanction letter, loan card, disbursement acknowledgement | Original | No |
| Identity documents, photos, bank details, credit reports, signed copies | Original | **Never** |

`files.drive_allowed` is set by the server from this list, never by a user. The database refuses a Drive copy of anything else. Changing or deleting a Drive copy has no effect on the CRM, and a Drive failure never blocks a payment. Everything, including files marked "No", is still protected in the **encrypted** backup (§34.4).

## 23.4 Template lifecycle

Draft → previewed with dummy data → approved by an admin → active. Activating a version retires the previous one. An active version cannot be edited. A template cannot go active if it uses an unknown field or still contains "PENDING" text.

## 23.5 Tamil text

- Unicode only. Old non-Unicode Tamil fonts must be converted and checked by a reader.
- Noto Sans Tamil and Noto Serif Tamil are embedded in the PDF, so it looks the same on every device.
- Borrower-facing documents are Tamil first, with English below if wanted.
- **All Tamil wording is supplied or approved by the company.** Developers do not translate legal or financial text.

## 23.6 Receipt contents

Lender name and registration number, receipt number, date and time, borrower, Customer ID, Loan ID, group, instalment, amount in figures and words, principal and interest split, mode and reference, balance, agent name and code, signature place and grievance contact. A reprint says "DUPLICATE". A reversed receipt says "VOID".

## 23.7 Download permissions

| Document | Admin | Agent |
|---|---|---|
| Receipts and group statements | All | Own collections |
| Application and undertaking | All | Own, masked copy |
| Sanction letter, disbursement acknowledgement, loan card | All | Own |
| Credit report | `credit_report.view` | Never |
| Identity documents | All, logged | Own customers, logged |

---

# 24. Database Schema

PostgreSQL 16 or later. **[C]** for PostgreSQL, **[T]** for the design.

> **Tested.** The full schema behind this section, 71 tables with their constraints, triggers and views, was loaded into PostgreSQL 16. A sample loan was disbursed, charged interest, part-paid and reversed, and the balances were correct at each step. The results of 22 attempts to break the rules are in §24.6.

## 24.1 Design rules

| Rule | Detail |
|---|---|
| Keys | UUID primary keys, plus a readable number such as `customer_code` for people |
| Money | `numeric(14,2)`, never float |
| Time | `timestamptz`; `date` for due dates and business dates |
| Status values | `text` with a CHECK, which is easier to change safely than a PostgreSQL enum |
| Deleting | Business rows are closed or deactivated, not deleted |
| Financial rows | Append-only, enforced by triggers |
| Concurrency | `version` columns for edited records; row locks for money |
| Personal data | Identity numbers, bank details, bureau data and demographics sit in separate tables with separate permissions |

## 24.2 How the suggested tables were used

Every table named in the brief exists. Some choices need explaining:

| Table | Decision |
|---|---|
| `loans` | One per borrower for all products |
| `loan_members` | Parties to a loan: borrower, co-borrower, jointly liable member, guarantor. It does **not** hold member allocations; those are in `application_members` and `loans`, to avoid duplicates |
| `group_leaders` | Dated history; only one active leader |
| `repayment_schedules` | Header with version; the weekly rows are in `repayment_instalments` |
| `approvals`, `approval_history` | Current decision, and the permanent trail |
| `disbursements`, `disbursement_transactions` | The instruction, and each attempt |
| `customers` | Father's and husband's details sit here, as the form has one of each |

**Added tables:** `files`, `file_replicas`, `role_permissions`, `user_sessions`, `auth_tokens`, `customer_identifiers`, `customer_demographics`, `income_assessments`, `customer_bank_accounts`, `agent_assignments`, `interest_policies`, `loan_product_options`, `repayment_instalments`, `payment_reversals`, `cash_handovers`, `grievances`, `holidays`, `number_sequences` and `idempotency_keys`.

Background jobs use pg-boss, which manages its own separate schema.

## 24.3 Complete SQL

This is the full tested schema in load order. It runs as it stands on an empty PostgreSQL 16 database. It is also the data dictionary: every column's type, NOT NULL, default, primary key, foreign key, unique rule, check and index is declared here, and a `COMMENT` states each table's purpose. **Use it directly as migration 0001.**

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ===== FILES =====
CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_key text NOT NULL UNIQUE,
  original_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 char(64) NOT NULL,
  classification text NOT NULL CHECK (classification IN ('identity','credit','financial','photo','signed_document','generated_document','general')),
  scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending','clean','infected','failed')),
  uploaded_by uuid,
  drive_allowed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK (NOT drive_allowed OR classification IN ('generated_document','general'))
);
COMMENT ON TABLE files IS 'Metadata for every file on the office server disk. Bytes never live in the database or the frontend bundle.';
CREATE TABLE file_replicas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES files(id),
  provider text NOT NULL DEFAULT 'google_drive' CHECK (provider IN ('google_drive')),
  external_file_id text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','synced','failed')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_id, provider),
  CHECK (status <> 'synced' OR (external_file_id IS NOT NULL AND synced_at IS NOT NULL))
);
COMMENT ON TABLE file_replicas IS 'Readable copies in Google Drive. Only files marked drive_allowed may have one. The office copy is the original.';

-- ===== ORGANIZATION =====
CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name text NOT NULL,
  display_name text NOT NULL,
  entity_type text NOT NULL DEFAULT 'unconfirmed' CHECK (entity_type IN ('unconfirmed','nbfc_mfi','nbfc_other','section_8','trust','society','partnership','other')),
  is_lender boolean NOT NULL DEFAULT false,
  rbi_registration_no text,
  tn_mle_registration_no text,
  tn_mle_valid_until date,
  logo_file_id uuid REFERENCES files(id),
  grievance_contact jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE organizations IS 'Legal entities. More than one row is allowed so a foundation and a separate lender can be recorded correctly.';
CREATE TABLE branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code text NOT NULL,
  name text NOT NULL,
  city text NOT NULL,
  district text,
  address text,
  phone text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);
COMMENT ON TABLE branches IS 'Physical or administrative offices.';
CREATE TABLE centers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  code text NOT NULL,
  name text NOT NULL,
  meeting_place text,
  meeting_weekday smallint CHECK (meeting_weekday BETWEEN 1 AND 7),
  meeting_time time,
  latitude numeric(9,6),
  longitude numeric(9,6),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, code)
);
COMMENT ON TABLE centers IS 'Local meeting or collection points under a branch.';

-- ===== USERS =====
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  full_name text NOT NULL,
  email citext UNIQUE,
  phone text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  mfa_secret_enc bytea,
  mfa_enabled boolean NOT NULL DEFAULT false,
  mfa_recovery_hashes text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited','active','locked','deactivated')),
  failed_login_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE users IS 'Login accounts for admins and field agents. Never hard-deleted.';
ALTER TABLE files ADD CONSTRAINT files_uploaded_by_fk FOREIGN KEY (uploaded_by) REFERENCES users(id);
CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  base_role text NOT NULL CHECK (base_role IN ('ADMIN','FIELD_AGENT')),
  is_system boolean NOT NULL DEFAULT false
);
COMMENT ON TABLE roles IS 'ADMIN and FIELD_AGENT are seeded. Extra roles are named permission bundles built on one of the two.';
CREATE TABLE permissions (
  code text PRIMARY KEY,
  description text NOT NULL,
  is_sensitive boolean NOT NULL DEFAULT false
);
COMMENT ON TABLE permissions IS 'Permission catalogue, seeded from code.';
CREATE TABLE role_permissions (
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code text NOT NULL REFERENCES permissions(code),
  PRIMARY KEY (role_id, permission_code)
);
COMMENT ON TABLE role_permissions IS 'Which permissions each role grants.';
CREATE TABLE user_roles (
  user_id uuid NOT NULL REFERENCES users(id),
  role_id uuid NOT NULL REFERENCES roles(id),
  granted_by uuid REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_id)
);
COMMENT ON TABLE user_roles IS 'Role grants per user.';
CREATE TABLE user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash char(64) NOT NULL UNIQUE,
  device_label text,
  ip_address inet,
  mfa_passed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
COMMENT ON TABLE user_sessions IS 'Server-side sessions, so access can be revoked immediately.';
CREATE INDEX ix_sessions_user_active ON user_sessions(user_id) WHERE revoked_at IS NULL;
CREATE TABLE auth_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  purpose text NOT NULL CHECK (purpose IN ('invite','password_reset','mfa_challenge')),
  token_hash char(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE auth_tokens IS 'Single-use tokens for invitations, password resets and MFA challenges. Only hashes are stored.';
CREATE TABLE agent_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  agent_code text NOT NULL UNIQUE,
  branch_id uuid NOT NULL REFERENCES branches(id),
  joined_on date,
  id_card_file_id uuid REFERENCES files(id),
  authorisation_letter_file_id uuid REFERENCES files(id),
  cash_limit numeric(14,2) CHECK (cash_limit >= 0),
  deactivated_at timestamptz,
  deactivation_reason text
);
COMMENT ON TABLE agent_profiles IS 'Field-agent details. cash_limit stays NULL until the company sets a policy.';
CREATE INDEX ix_agent_profiles_branch ON agent_profiles(branch_id);

-- ===== CUSTOMERS =====
CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_code text NOT NULL UNIQUE,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  center_id uuid REFERENCES centers(id),
  full_name text NOT NULL,
  full_name_ta text,
  photo_file_id uuid REFERENCES files(id),
  date_of_birth date NOT NULL,
  gender text CHECK (gender IN ('female','male','other','undisclosed')),
  marital_status text CHECK (marital_status IN ('married','divorced','widow','single')),
  father_name text,
  father_dob date,
  spouse_name text,
  spouse_dob date,
  occupation text,
  education text,
  primary_mobile text NOT NULL,
  alternate_mobile text,
  email citext,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','deceased','merged')),
  merged_into_id uuid REFERENCES customers(id),
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'merged') = (merged_into_id IS NOT NULL)),
  CHECK (merged_into_id IS DISTINCT FROM id)
);
COMMENT ON TABLE customers IS 'One permanent row per person, whatever number of loans, groups or cycles they have. Age is calculated, never stored.';
CREATE INDEX ix_customers_branch_center ON customers(branch_id, center_id);
CREATE INDEX ix_customers_mobile ON customers(primary_mobile);
CREATE INDEX ix_customers_name_trgm ON customers USING gin (full_name gin_trgm_ops);
CREATE INDEX ix_customers_dob ON customers(date_of_birth);
CREATE TABLE customer_identifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  id_type text NOT NULL CHECK (id_type IN ('aadhaar','pan','voter_id','other')),
  masked_value text NOT NULL,
  value_enc bytea,
  blind_index bytea,
  key_version smallint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  superseded_at timestamptz,
  CHECK (id_type <> 'aadhaar' OR (value_enc IS NULL AND blind_index IS NULL AND masked_value ~ '^X{8}[0-9]{4}$'))
);
COMMENT ON TABLE customer_identifiers IS 'Identity numbers kept away from the profile. The CHECK physically blocks a full Aadhaar number, its ciphertext or its hash.';
CREATE UNIQUE INDEX ux_identifier_blind ON customer_identifiers(id_type, blind_index) WHERE blind_index IS NOT NULL AND superseded_at IS NULL;
CREATE INDEX ix_identifier_customer ON customer_identifiers(customer_id);
CREATE TABLE customer_demographics (
  customer_id uuid PRIMARY KEY REFERENCES customers(id),
  religion text,
  caste_category text CHECK (caste_category IN ('SC','ST','OBC','General')),
  legal_basis text NOT NULL,
  consent_id uuid NOT NULL,
  collected_by uuid NOT NULL REFERENCES users(id),
  collected_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE customer_demographics IS 'Religion and caste from the legacy form. Feature-flagged off; isolated so that no eligibility query can read it.';
CREATE TABLE customer_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  address_type text NOT NULL DEFAULT 'present' CHECK (address_type IN ('present','permanent')),
  door_number text,
  street text,
  area text,
  village text,
  city text NOT NULL,
  district text,
  state text NOT NULL DEFAULT 'Tamil Nadu',
  pin_code char(6) NOT NULL CHECK (pin_code ~ '^[1-9][0-9]{5}$'),
  landmark text,
  residence_years numeric(4,1) CHECK (residence_years >= 0),
  ownership_status text CHECK (ownership_status IN ('self_owned','rented','parental')),
  latitude numeric(9,6) CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) CHECK (longitude BETWEEN -180 AND 180),
  gps_accuracy_m numeric(7,1),
  gps_consent_id uuid,
  is_current boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (latitude IS NULL OR gps_consent_id IS NOT NULL)
);
COMMENT ON TABLE customer_addresses IS 'Address history. GPS cannot be stored without a linked consent.';
CREATE UNIQUE INDEX ux_address_current ON customer_addresses(customer_id, address_type) WHERE is_current;
CREATE INDEX ix_address_pin ON customer_addresses(pin_code);
CREATE TABLE nominees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  full_name text NOT NULL,
  relationship text NOT NULL,
  age_at_capture smallint CHECK (age_at_capture BETWEEN 0 AND 120),
  phone text,
  address text,
  is_current boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE nominees IS 'Nominee history per customer.';
CREATE INDEX ix_nominees_customer ON nominees(customer_id);
CREATE TABLE guarantors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  guarantor_customer_id uuid REFERENCES customers(id),
  full_name text NOT NULL,
  date_of_birth date,
  relationship text NOT NULL CHECK (relationship IN ('husband','son','daughter','other')),
  relationship_other text,
  phone text,
  address text,
  document_file_id uuid REFERENCES files(id),
  is_current boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (relationship <> 'other' OR relationship_other IS NOT NULL),
  CHECK (guarantor_customer_id IS DISTINCT FROM customer_id)
);
COMMENT ON TABLE guarantors IS 'Guarantors with the relationship options on the official form.';
CREATE INDEX ix_guarantors_customer ON guarantors(customer_id);
CREATE TABLE family_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  serial_no smallint NOT NULL CHECK (serial_no > 0),
  full_name text NOT NULL,
  age smallint CHECK (age BETWEEN 0 AND 120),
  relationship text NOT NULL,
  education text,
  occupation text,
  is_earning boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, serial_no)
);
COMMENT ON TABLE family_members IS 'Family table from the official form.';
CREATE TABLE customer_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  asset_type text NOT NULL CHECK (asset_type IN ('fridge','washing_machine','air_cooler','television','gas_cylinder','two_wheeler','auto_tempo','other_four_wheeler','land','shop','other_property')),
  size_sqft numeric(12,2) CHECK (size_sqft > 0),
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, asset_type)
);
COMMENT ON TABLE customer_assets IS 'Household assets and property from the official form.';
CREATE TABLE housing_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  pucca_tile_flooring boolean NOT NULL DEFAULT false,
  pucca_cement_flooring boolean NOT NULL DEFAULT false,
  patra_roof_wall boolean NOT NULL DEFAULT false,
  pucca_with_slab boolean NOT NULL DEFAULT false,
  toilet_available boolean,
  assessed_by uuid NOT NULL REFERENCES users(id),
  assessed_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE housing_assessments IS 'Housing checkboxes, one row per assessment date.';
CREATE INDEX ix_housing_customer ON housing_assessments(customer_id, assessed_at DESC);
CREATE TABLE income_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  area_type text NOT NULL CHECK (area_type IN ('rural','urban')),
  family_size smallint NOT NULL CHECK (family_size > 0),
  earning_members smallint NOT NULL CHECK (earning_members >= 0),
  dependent_members smallint NOT NULL CHECK (dependent_members >= 0),
  customer_monthly_income numeric(14,2) CHECK (customer_monthly_income >= 0),
  household_annual_income numeric(14,2) NOT NULL CHECK (household_annual_income >= 0),
  other_income_sources text,
  existing_loans jsonb NOT NULL DEFAULT '[]',
  existing_monthly_obligations numeric(14,2) NOT NULL DEFAULT 0 CHECK (existing_monthly_obligations >= 0),
  legacy_income_band text,
  evidence_notes text,
  assessed_by uuid NOT NULL REFERENCES users(id),
  assessed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (earning_members + dependent_members = family_size)
);
COMMENT ON TABLE income_assessments IS 'Household income and obligations at a point in time. legacy_income_band is informational only.';
CREATE INDEX ix_income_customer ON income_assessments(customer_id, assessed_at DESC);
CREATE TABLE customer_bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  account_holder_name text NOT NULL,
  account_number_enc bytea NOT NULL,
  account_last4 char(4) NOT NULL,
  bank_name text NOT NULL,
  branch_address text,
  ifsc char(11) NOT NULL CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  verification_status text NOT NULL DEFAULT 'not_submitted' CHECK (verification_status IN ('not_submitted','pending','processing','verified','failed','manual_review','rejected','expired')),
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz
);
COMMENT ON TABLE customer_bank_accounts IS 'Encrypted bank details. Lists show only the last four digits.';
CREATE UNIQUE INDEX ux_bank_primary ON customer_bank_accounts(customer_id) WHERE is_primary AND retired_at IS NULL;
CREATE TABLE consent_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  purpose text NOT NULL CHECK (purpose IN ('loan_processing','aadhaar_verification','pan_verification','credit_bureau','location_capture','demographics','communications','third_party_sharing')),
  notice_version text NOT NULL,
  language text NOT NULL CHECK (language IN ('ta','en')),
  method text NOT NULL CHECK (method IN ('signature','thumb_impression','otp','in_app')),
  evidence_file_id uuid REFERENCES files(id),
  captured_by uuid NOT NULL REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  withdrawn_at timestamptz,
  withdrawal_reason text
);
COMMENT ON TABLE consent_records IS 'One row per purpose, so consent for one use never covers another.';
CREATE INDEX ix_consent_lookup ON consent_records(customer_id, purpose, granted_at DESC);
ALTER TABLE customer_demographics ADD CONSTRAINT demographics_consent_fk FOREIGN KEY (consent_id) REFERENCES consent_records(id);
ALTER TABLE customer_addresses ADD CONSTRAINT address_gps_consent_fk FOREIGN KEY (gps_consent_id) REFERENCES consent_records(id);
CREATE TABLE customer_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  document_type text NOT NULL CHECK (document_type IN ('aadhaar_front','aadhaar_back','pan','voter_id_front','voter_id_back','other')),
  file_id uuid NOT NULL REFERENCES files(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  is_current boolean NOT NULL DEFAULT true,
  is_masked boolean NOT NULL DEFAULT false,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, document_type, version),
  CHECK (document_type NOT IN ('aadhaar_front','aadhaar_back') OR is_masked)
);
COMMENT ON TABLE customer_documents IS 'Identity document images by version. Aadhaar images must be masked before the row can exist.';
CREATE UNIQUE INDEX ux_customer_document_current ON customer_documents(customer_id, document_type) WHERE is_current AND document_type <> 'other';

-- ===== GROUPS =====
CREATE TABLE groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_code text NOT NULL UNIQUE,
  name text NOT NULL,
  branch_id uuid NOT NULL REFERENCES branches(id),
  center_id uuid NOT NULL REFERENCES centers(id),
  photo_file_id uuid REFERENCES files(id),
  rc_no text,
  vc_no text,
  main_location text NOT NULL,
  formed_on date NOT NULL,
  status text NOT NULL DEFAULT 'forming' CHECK (status IN ('forming','active','inactive','dissolved')),
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE groups IS 'JLG or group. rc_no and vc_no are free text until the company defines them.';
CREATE INDEX ix_groups_center ON groups(center_id);
CREATE TABLE group_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES groups(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  joined_on date NOT NULL,
  left_on date,
  leave_reason text,
  UNIQUE (id, group_id),
  CHECK (left_on IS NULL OR left_on >= joined_on)
);
COMMENT ON TABLE group_members IS 'Membership periods. Leaving closes the row; it is never deleted.';
CREATE UNIQUE INDEX ux_group_member_active ON group_members(group_id, customer_id) WHERE left_on IS NULL;
CREATE INDEX ix_group_member_customer ON group_members(customer_id);
CREATE TABLE group_leaders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES groups(id),
  group_member_id uuid NOT NULL,
  effective_from date NOT NULL,
  effective_to date,
  appointed_by uuid NOT NULL REFERENCES users(id),
  FOREIGN KEY (group_member_id, group_id) REFERENCES group_members(id, group_id),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
COMMENT ON TABLE group_leaders IS 'Leader history. The composite FK forces the leader to be a member of the same group.';
CREATE UNIQUE INDEX ux_group_leader_active ON group_leaders(group_id) WHERE effective_to IS NULL;
CREATE TABLE agent_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agent_profiles(user_id),
  center_id uuid REFERENCES centers(id),
  group_id uuid REFERENCES groups(id),
  customer_id uuid REFERENCES customers(id),
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_to timestamptz,
  assigned_by uuid NOT NULL REFERENCES users(id),
  reason text,
  CHECK (num_nonnulls(center_id, group_id, customer_id) = 1)
);
COMMENT ON TABLE agent_assignments IS 'Who serves which center, group or customer, with full history. Drives agent data scope.';
CREATE UNIQUE INDEX ux_assign_group ON agent_assignments(group_id) WHERE effective_to IS NULL AND group_id IS NOT NULL;
CREATE UNIQUE INDEX ux_assign_customer ON agent_assignments(customer_id) WHERE effective_to IS NULL AND customer_id IS NOT NULL;
CREATE INDEX ix_assign_agent_active ON agent_assignments(agent_id) WHERE effective_to IS NULL;

-- ===== BUSINESS =====
CREATE TABLE businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  name text NOT NULL,
  business_type text NOT NULL CHECK (business_type IN ('grocery_shop','retail_shop','tailoring','manufacturing','food_business','service_business','other')),
  business_type_other text,
  owner_name text NOT NULL,
  ownership_type text NOT NULL,
  activity text NOT NULL,
  address text NOT NULL,
  pin_code char(6) CHECK (pin_code ~ '^[1-9][0-9]{5}$'),
  latitude numeric(9,6),
  longitude numeric(9,6),
  started_on date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (business_type <> 'other' OR business_type_other IS NOT NULL)
);
COMMENT ON TABLE businesses IS 'Business profile linked to its borrower.';
CREATE INDEX ix_businesses_customer ON businesses(customer_id);
CREATE TABLE business_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  document_type text NOT NULL CHECK (document_type IN ('photo','registration','licence','bank_statement','other')),
  document_number text,
  valid_until date,
  file_id uuid NOT NULL REFERENCES files(id),
  review_status text NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending','accepted','rejected')),
  reviewed_by uuid REFERENCES users(id),
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE business_documents IS 'Photos, registrations and licences for a business.';
CREATE INDEX ix_business_documents_business ON business_documents(business_id);
CREATE TABLE business_financial_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  monthly_revenue numeric(14,2) NOT NULL CHECK (monthly_revenue >= 0),
  monthly_expenses numeric(14,2) NOT NULL CHECK (monthly_expenses >= 0),
  estimated_profit numeric(14,2) GENERATED ALWAYS AS (monthly_revenue - monthly_expenses) STORED,
  evidence_notes text,
  assessed_by uuid NOT NULL REFERENCES users(id),
  assessed_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE business_financial_profiles IS 'Business income assessment; profit is computed by the database.';
CREATE INDEX ix_business_fin ON business_financial_profiles(business_id, assessed_at DESC);

-- ===== PRODUCTS AND POLICIES =====
CREATE TABLE interest_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  method text NOT NULL CHECK (method IN ('flat','reducing')),
  annual_rate_pct numeric(7,4) NOT NULL CHECK (annual_rate_pct >= 0),
  periods_per_year smallint NOT NULL CHECK (periods_per_year > 0),
  processing_fee_type text NOT NULL CHECK (processing_fee_type IN ('none','fixed','percent')),
  processing_fee_value numeric(12,4) NOT NULL DEFAULT 0 CHECK (processing_fee_value >= 0),
  penal_rule jsonb,
  allocation_order text[] NOT NULL,
  rounding_unit numeric(6,2) NOT NULL CHECK (rounding_unit > 0),
  rounding_mode text NOT NULL CHECK (rounding_mode IN ('half_up','up','down')),
  prepayment_rule jsonb,
  holiday_rule text NOT NULL CHECK (holiday_rule IN ('no_shift','next_working_day','previous_working_day')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','retired')),
  approval_document_file_id uuid REFERENCES files(id),
  approved_by uuid REFERENCES users(id),
  effective_from date,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version),
  CHECK (status = 'draft' OR (approved_by IS NOT NULL AND approval_document_file_id IS NOT NULL AND effective_from IS NOT NULL))
);
COMMENT ON TABLE interest_policies IS 'Versioned calculation policy. No rates are seeded. Approval needs a signed company document.';
CREATE TABLE loan_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code text NOT NULL,
  name text NOT NULL,
  loan_type text NOT NULL CHECK (loan_type IN ('group','individual','business')),
  repayment_frequency text NOT NULL DEFAULT 'weekly' CHECK (repayment_frequency IN ('weekly')),
  guarantor_required boolean,
  allocation_must_match_total boolean NOT NULL DEFAULT true,
  required_verifications text[] NOT NULL DEFAULT '{}',
  default_interest_policy_id uuid REFERENCES interest_policies(id),
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);
COMMENT ON TABLE loan_products IS 'Group, individual and business products. Inactive until the company confirms terms.';
CREATE TABLE loan_product_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES loan_products(id),
  option_set text NOT NULL CHECK (option_set IN ('crm_requested','legacy_form')),
  option_type text NOT NULL CHECK (option_type IN ('amount','tenure_weeks')),
  value numeric(14,2) NOT NULL CHECK (value > 0),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (product_id, option_set, option_type, value)
);
COMMENT ON TABLE loan_product_options IS 'Selectable amounts and tenures. The two supplied amount lists stay separate through option_set.';

-- ===== APPLICATIONS =====
CREATE TABLE loan_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_no text NOT NULL UNIQUE,
  product_id uuid NOT NULL REFERENCES loan_products(id),
  loan_type text NOT NULL CHECK (loan_type IN ('group','individual','business')),
  branch_id uuid NOT NULL REFERENCES branches(id),
  center_id uuid REFERENCES centers(id),
  group_id uuid REFERENCES groups(id),
  business_id uuid REFERENCES businesses(id),
  agent_id uuid NOT NULL REFERENCES agent_profiles(user_id),
  requested_total numeric(14,2) NOT NULL CHECK (requested_total > 0),
  tenure_weeks smallint NOT NULL CHECK (tenure_weeks > 0),
  interest_policy_id uuid REFERENCES interest_policies(id),
  purpose text NOT NULL,
  proposed_first_due_date date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','verification_pending','verification_completed','under_review','correction_required','approved','rejected')),
  submitted_at timestamptz,
  decided_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((loan_type = 'group') = (group_id IS NOT NULL)),
  CHECK ((loan_type = 'business') = (business_id IS NOT NULL))
);
COMMENT ON TABLE loan_applications IS 'Request for credit. One row per group request or per single borrower.';
CREATE INDEX ix_app_status_branch ON loan_applications(status, branch_id, submitted_at);
CREATE INDEX ix_app_agent ON loan_applications(agent_id, created_at DESC);
CREATE INDEX ix_app_group ON loan_applications(group_id) WHERE group_id IS NOT NULL;
CREATE TABLE application_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES loan_applications(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  member_application_no text NOT NULL UNIQUE,
  requested_amount numeric(14,2) NOT NULL CHECK (requested_amount > 0),
  sanctioned_amount numeric(14,2) CHECK (sanctioned_amount > 0),
  member_status text NOT NULL DEFAULT 'pending' CHECK (member_status IN ('pending','approved','rejected','removed')),
  cycle_type text NOT NULL CHECK (cycle_type IN ('first','repeat')),
  income_assessment_id uuid REFERENCES income_assessments(id),
  nominee_id uuid REFERENCES nominees(id),
  guarantor_id uuid REFERENCES guarantors(id),
  profile_snapshot jsonb,
  UNIQUE (application_id, customer_id),
  UNIQUE (id, application_id),
  CHECK (member_status <> 'approved' OR sanctioned_amount IS NOT NULL)
);
COMMENT ON TABLE application_members IS 'Each borrower on an application with their own requested and sanctioned amounts. Single-borrower loans have one row.';
CREATE INDEX ix_appmember_customer ON application_members(customer_id);
CREATE TABLE application_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES loan_applications(id),
  application_member_id uuid REFERENCES application_members(id),
  customer_document_id uuid REFERENCES customer_documents(id),
  file_id uuid REFERENCES files(id),
  label text NOT NULL,
  attached_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(customer_document_id, file_id) = 1)
);
COMMENT ON TABLE application_documents IS 'Pins the exact document versions an application was decided on.';
CREATE INDEX ix_appdoc_application ON application_documents(application_id);

-- ===== VERIFICATION =====
CREATE TABLE verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  verification_type text NOT NULL CHECK (verification_type IN ('aadhaar','pan','voter_id','credit_bureau','bank_account','business_document')),
  subject_document_id uuid REFERENCES customer_documents(id),
  consent_id uuid REFERENCES consent_records(id),
  status text NOT NULL DEFAULT 'not_submitted' CHECK (status IN ('not_submitted','pending','processing','verified','failed','manual_review','rejected','expired')),
  method text CHECK (method IN ('offline_qr','offline_xml','aadhaar_app','otp_ekyc','provider_api','manual')),
  valid_until date,
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  review_remarks text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status IN ('not_submitted','pending') OR consent_id IS NOT NULL)
);
COMMENT ON TABLE verifications IS 'Current state of one check. It cannot go to processing without a consent row.';
CREATE INDEX ix_verif_customer ON verifications(customer_id, verification_type, created_at DESC);
CREATE INDEX ix_verif_queue ON verifications(status, created_at) WHERE status IN ('pending','processing','manual_review');
CREATE TABLE verification_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_id uuid NOT NULL REFERENCES verifications(id),
  attempt_no smallint NOT NULL CHECK (attempt_no > 0),
  provider text NOT NULL,
  is_mock boolean NOT NULL,
  provider_reference text,
  outcome text NOT NULL CHECK (outcome IN ('verified','failed','no_match','error','timeout','manual')),
  name_match_score numeric(5,2) CHECK (name_match_score BETWEEN 0 AND 100),
  result_summary jsonb NOT NULL DEFAULT '{}',
  error_code text,
  initiated_by uuid NOT NULL REFERENCES users(id),
  started_at timestamptz NOT NULL,
  completed_at timestamptz NOT NULL,
  UNIQUE (verification_id, attempt_no)
);
COMMENT ON TABLE verification_attempts IS 'Append-only record of each provider call or manual review. result_summary must be redacted.';
CREATE TABLE credit_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_attempt_id uuid NOT NULL UNIQUE REFERENCES verification_attempts(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  bureau text NOT NULL,
  report_reference text NOT NULL,
  score smallint,
  score_note text,
  active_loan_count integer CHECK (active_loan_count >= 0),
  total_outstanding numeric(14,2) CHECK (total_outstanding >= 0),
  monthly_obligation numeric(14,2) CHECK (monthly_obligation >= 0),
  max_days_past_due integer CHECK (max_days_past_due >= 0),
  report_file_id uuid REFERENCES files(id),
  is_mock boolean NOT NULL,
  pulled_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
COMMENT ON TABLE credit_reports IS 'Restricted bureau data. score is NULL when the bureau returns no score; it is never filled in.';
CREATE INDEX ix_credit_customer ON credit_reports(customer_id, pulled_at DESC);

-- ===== APPROVAL =====
CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL UNIQUE REFERENCES loan_applications(id),
  assigned_to uuid REFERENCES users(id),
  decision text CHECK (decision IN ('approved','rejected')),
  sanctioned_total numeric(14,2) CHECK (sanctioned_total > 0),
  sanctioned_tenure_weeks smallint CHECK (sanctioned_tenure_weeks > 0),
  interest_policy_id uuid REFERENCES interest_policies(id),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  remarks text,
  CHECK (decision IS NULL OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (decision IS DISTINCT FROM 'approved' OR (sanctioned_total IS NOT NULL AND sanctioned_tenure_weeks IS NOT NULL AND interest_policy_id IS NOT NULL)),
  CHECK (decision IS DISTINCT FROM 'rejected' OR remarks IS NOT NULL)
);
COMMENT ON TABLE approvals IS 'Review case and final decision for an application.';
CREATE TABLE approval_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES loan_applications(id),
  application_member_id uuid REFERENCES application_members(id),
  action text NOT NULL CHECK (action IN ('submitted','review_started','remark_added','correction_requested','resubmitted','member_approved','member_rejected','approved','rejected')),
  from_status text,
  to_status text,
  reason text,
  actor_id uuid NOT NULL REFERENCES users(id),
  acted_at timestamptz NOT NULL DEFAULT now(),
  CHECK (action NOT IN ('correction_requested','member_rejected','rejected') OR reason IS NOT NULL)
);
COMMENT ON TABLE approval_history IS 'Append-only decision trail with user, time and reason.';
CREATE INDEX ix_approval_history_app ON approval_history(application_id, id);

-- ===== LOANS =====
CREATE TABLE loans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_no text NOT NULL UNIQUE,
  application_id uuid NOT NULL REFERENCES loan_applications(id),
  application_member_id uuid NOT NULL UNIQUE,
  customer_id uuid NOT NULL REFERENCES customers(id),
  group_id uuid REFERENCES groups(id),
  business_id uuid REFERENCES businesses(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  loan_type text NOT NULL CHECK (loan_type IN ('group','individual','business')),
  sanctioned_amount numeric(14,2) NOT NULL CHECK (sanctioned_amount > 0),
  disbursed_amount numeric(14,2) CHECK (disbursed_amount > 0),
  status text NOT NULL DEFAULT 'sanctioned' CHECK (status IN ('sanctioned','active','closed','written_off','cancelled')),
  sanctioned_at timestamptz NOT NULL,
  activated_at timestamptz,
  closed_at timestamptz,
  closure_type text CHECK (closure_type IN ('scheduled','early','settlement')),
  version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (application_member_id, application_id) REFERENCES application_members(id, application_id),
  CHECK (disbursed_amount IS NULL OR disbursed_amount <= sanctioned_amount),
  CHECK (status NOT IN ('active','closed','written_off') OR (disbursed_amount IS NOT NULL AND activated_at IS NOT NULL)),
  CHECK (status <> 'closed' OR (closed_at IS NOT NULL AND closure_type IS NOT NULL))
);
COMMENT ON TABLE loans IS 'One loan account per borrower, for every product. Group loans share application_id and group_id.';
CREATE INDEX ix_loans_customer ON loans(customer_id);
CREATE INDEX ix_loans_group ON loans(group_id) WHERE group_id IS NOT NULL;
CREATE INDEX ix_loans_branch_status ON loans(branch_id, status);
CREATE TABLE loan_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id uuid NOT NULL REFERENCES loans(id),
  customer_id uuid REFERENCES customers(id),
  guarantor_id uuid REFERENCES guarantors(id),
  party_role text NOT NULL CHECK (party_role IN ('borrower','co_borrower','jointly_liable_member','guarantor')),
  liability_share_pct numeric(5,2) CHECK (liability_share_pct BETWEEN 0 AND 100),
  CHECK (num_nonnulls(customer_id, guarantor_id) = 1)
);
COMMENT ON TABLE loan_members IS 'Every party to a loan. Joint-liability rows are created only once the liability model is confirmed.';
CREATE UNIQUE INDEX ux_loan_borrower ON loan_members(loan_id) WHERE party_role = 'borrower';
CREATE INDEX ix_loan_members_customer ON loan_members(customer_id);
CREATE TABLE loan_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  group_id uuid REFERENCES groups(id),
  cycle_no smallint NOT NULL CHECK (cycle_no > 0),
  loan_id uuid NOT NULL UNIQUE REFERENCES loans(id),
  started_on date NOT NULL,
  ended_on date,
  UNIQUE (customer_id, cycle_no)
);
COMMENT ON TABLE loan_cycles IS 'Numbered cycles per customer; 1 is First Cycle, above 1 is Repeat Cycle.';
CREATE TABLE loan_terms (
  loan_id uuid PRIMARY KEY REFERENCES loans(id),
  interest_policy_id uuid NOT NULL REFERENCES interest_policies(id),
  method text NOT NULL CHECK (method IN ('flat','reducing')),
  annual_rate_pct numeric(7,4) NOT NULL CHECK (annual_rate_pct >= 0),
  periods_per_year smallint NOT NULL CHECK (periods_per_year > 0),
  tenure_weeks smallint NOT NULL CHECK (tenure_weeks > 0),
  processing_fee numeric(14,2) NOT NULL DEFAULT 0 CHECK (processing_fee >= 0),
  effective_annual_rate_pct numeric(8,4) NOT NULL,
  allocation_order text[] NOT NULL,
  rounding_unit numeric(6,2) NOT NULL,
  rounding_mode text NOT NULL,
  penal_rule jsonb,
  prepayment_rule jsonb,
  holiday_rule text NOT NULL,
  policy_snapshot jsonb NOT NULL,
  frozen_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE loan_terms IS 'Terms frozen at sanction. Later policy edits never change an existing loan.';
CREATE TABLE repayment_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id uuid NOT NULL REFERENCES loans(id),
  version_no smallint NOT NULL CHECK (version_no > 0),
  principal_total numeric(14,2) NOT NULL CHECK (principal_total > 0),
  interest_total numeric(14,2) NOT NULL CHECK (interest_total >= 0),
  instalment_count smallint NOT NULL CHECK (instalment_count > 0),
  is_current boolean NOT NULL DEFAULT true,
  reason text NOT NULL,
  engine_version text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (loan_id, version_no)
);
COMMENT ON TABLE repayment_schedules IS 'Schedule header. A change creates a new version.';
CREATE UNIQUE INDEX ux_schedule_current ON repayment_schedules(loan_id) WHERE is_current;
CREATE TABLE repayment_instalments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL REFERENCES repayment_schedules(id),
  loan_id uuid NOT NULL REFERENCES loans(id),
  instalment_no smallint NOT NULL CHECK (instalment_no > 0),
  due_date date NOT NULL,
  principal_due numeric(14,2) NOT NULL CHECK (principal_due >= 0),
  interest_due numeric(14,2) NOT NULL CHECK (interest_due >= 0),
  total_due numeric(14,2) GENERATED ALWAYS AS (principal_due + interest_due) STORED,
  principal_paid numeric(14,2) NOT NULL DEFAULT 0 CHECK (principal_paid >= 0),
  interest_paid numeric(14,2) NOT NULL DEFAULT 0 CHECK (interest_paid >= 0),
  UNIQUE (schedule_id, instalment_no),
  UNIQUE (schedule_id, due_date),
  CHECK (principal_paid <= principal_due),
  CHECK (interest_paid <= interest_due)
);
COMMENT ON TABLE repayment_instalments IS 'One row per instalment. Paid columns are a cache rebuilt from allocations; status is derived.';
CREATE INDEX ix_instalment_due ON repayment_instalments(due_date, loan_id) WHERE principal_paid + interest_paid < principal_due + interest_due;
CREATE INDEX ix_instalment_loan ON repayment_instalments(loan_id, instalment_no);

-- ===== DISBURSEMENT =====
CREATE TABLE disbursements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  disbursement_no text NOT NULL UNIQUE,
  loan_id uuid NOT NULL REFERENCES loans(id),
  approved_amount numeric(14,2) NOT NULL CHECK (approved_amount > 0),
  net_amount numeric(14,2) NOT NULL CHECK (net_amount > 0),
  deductions jsonb NOT NULL DEFAULT '[]',
  payment_method text NOT NULL CHECK (payment_method IN ('bank_transfer','upi','cash','other')),
  beneficiary_name text NOT NULL,
  bank_account_id uuid REFERENCES customer_bank_accounts(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','successful','failed','reversed')),
  prepared_by uuid NOT NULL REFERENCES users(id),
  authorised_by uuid REFERENCES users(id),
  disbursed_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (net_amount <= approved_amount),
  CHECK (payment_method <> 'bank_transfer' OR bank_account_id IS NOT NULL),
  CHECK (status NOT IN ('successful','reversed') OR (authorised_by IS NOT NULL AND disbursed_on IS NOT NULL))
);
COMMENT ON TABLE disbursements IS 'Payment instruction for one loan. Separate from approval.';
CREATE UNIQUE INDEX ux_disbursement_live ON disbursements(loan_id) WHERE status IN ('pending','processing','successful');
CREATE INDEX ix_disbursement_status ON disbursements(status, created_at);
CREATE TABLE disbursement_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  disbursement_id uuid NOT NULL REFERENCES disbursements(id),
  attempt_no smallint NOT NULL CHECK (attempt_no > 0),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  result text NOT NULL CHECK (result IN ('successful','failed','reversed')),
  transaction_reference text,
  evidence_file_id uuid REFERENCES files(id),
  failure_reason text,
  occurred_at timestamptz NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (disbursement_id, attempt_no),
  CHECK (result <> 'successful' OR (transaction_reference IS NOT NULL AND evidence_file_id IS NOT NULL)),
  CHECK (result <> 'failed' OR failure_reason IS NOT NULL)
);
COMMENT ON TABLE disbursement_transactions IS 'Append-only transfer attempts. Success needs both a reference and an evidence file.';
CREATE UNIQUE INDEX ux_disb_txn_ref ON disbursement_transactions(transaction_reference) WHERE result = 'successful';

-- ===== COLLECTION =====
CREATE TABLE collection_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id uuid NOT NULL REFERENCES loans(id),
  agent_id uuid NOT NULL REFERENCES agent_profiles(user_id),
  effective_from date NOT NULL,
  effective_to date,
  assigned_by uuid NOT NULL REFERENCES users(id),
  reason text,
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
COMMENT ON TABLE collection_assignments IS 'Agent responsible for collecting each loan, with history.';
CREATE UNIQUE INDEX ux_collection_assign_active ON collection_assignments(loan_id) WHERE effective_to IS NULL;
CREATE INDEX ix_collection_assign_agent ON collection_assignments(agent_id) WHERE effective_to IS NULL;
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_no text NOT NULL UNIQUE,
  client_uuid uuid NOT NULL UNIQUE,
  loan_id uuid NOT NULL REFERENCES loans(id),
  collection_batch_id uuid,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  payment_mode text NOT NULL CHECK (payment_mode IN ('cash','upi','bank_transfer','other')),
  transaction_reference text,
  paid_by_name text,
  paid_through_leader boolean NOT NULL DEFAULT false,
  collected_by uuid NOT NULL REFERENCES users(id),
  collected_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  captured_offline boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('pending_confirmation','posted','rejected','reversed')),
  remarks text,
  CHECK (payment_mode = 'cash' OR transaction_reference IS NOT NULL)
);
COMMENT ON TABLE payments IS 'A collection entry. Only posted payments reach the ledger. Amount, loan and time are immutable.';
CREATE UNIQUE INDEX ux_payment_txn_ref ON payments(payment_mode, transaction_reference, loan_id) WHERE transaction_reference IS NOT NULL AND status <> 'rejected';
CREATE INDEX ix_payments_loan ON payments(loan_id, collected_at);
CREATE INDEX ix_payments_agent_day ON payments(collected_by, collected_at);
CREATE INDEX ix_payments_batch ON payments(collection_batch_id) WHERE collection_batch_id IS NOT NULL;
CREATE TABLE payment_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments(id),
  instalment_id uuid REFERENCES repayment_instalments(id),
  component text NOT NULL CHECK (component IN ('principal','interest','fee','penalty','advance')),
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  reverses_allocation_id uuid UNIQUE REFERENCES payment_allocations(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (component NOT IN ('principal','interest') OR instalment_id IS NOT NULL),
  CHECK ((amount < 0) = (reverses_allocation_id IS NOT NULL))
);
COMMENT ON TABLE payment_allocations IS 'Append-only split of a payment over instalments and components. Reversals add negative mirror rows.';
CREATE INDEX ix_alloc_payment ON payment_allocations(payment_id);
CREATE INDEX ix_alloc_instalment ON payment_allocations(instalment_id);
CREATE TABLE payment_reversals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments(id),
  reason text NOT NULL,
  evidence_file_id uuid REFERENCES files(id),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected')),
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_remarks text,
  CHECK (status = 'requested' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (decided_by IS DISTINCT FROM requested_by)
);
COMMENT ON TABLE payment_reversals IS 'Correction workflow. The requester can never approve their own reversal.';
CREATE UNIQUE INDEX ux_reversal_open ON payment_reversals(payment_id) WHERE status IN ('requested','approved');
CREATE TABLE loan_ledger (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  loan_id uuid NOT NULL REFERENCES loans(id),
  posting_id uuid NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('disbursement','disbursement_reversal','interest_demand','fee_demand','penalty_demand','payment','payment_reversal','advance_applied','fee_netted','waiver','write_off')),
  component text NOT NULL CHECK (component IN ('principal','interest','fee','penalty','advance')),
  debit numeric(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  value_date date NOT NULL,
  payment_id uuid REFERENCES payments(id),
  disbursement_id uuid REFERENCES disbursements(id),
  instalment_id uuid REFERENCES repayment_instalments(id),
  reverses_entry_id bigint UNIQUE REFERENCES loan_ledger(id),
  narration text NOT NULL,
  posted_by uuid NOT NULL REFERENCES users(id),
  posted_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((debit > 0) <> (credit > 0)),
  CHECK (entry_type NOT IN ('payment','payment_reversal') OR payment_id IS NOT NULL),
  CHECK (entry_type NOT IN ('disbursement','disbursement_reversal','fee_netted') OR disbursement_id IS NOT NULL),
  CHECK (entry_type NOT IN ('payment_reversal','disbursement_reversal') OR reverses_entry_id IS NOT NULL)
);
COMMENT ON TABLE loan_ledger IS 'Append-only financial truth per loan. Debit raises what the borrower owes; credit lowers it.';
CREATE INDEX ix_ledger_loan ON loan_ledger(loan_id, id);
CREATE INDEX ix_ledger_value_date ON loan_ledger(value_date, entry_type);
CREATE INDEX ix_ledger_payment ON loan_ledger(payment_id) WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX ux_interest_demand ON loan_ledger(instalment_id) WHERE entry_type = 'interest_demand';
CREATE TABLE collection_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_no text NOT NULL UNIQUE,
  payment_id uuid NOT NULL UNIQUE REFERENCES payments(id),
  language text NOT NULL DEFAULT 'ta' CHECK (language IN ('ta','en','ta_en')),
  generated_document_id uuid,
  outstanding_after numeric(14,2) NOT NULL CHECK (outstanding_after >= 0),
  issued_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  void_reason text
);
COMMENT ON TABLE collection_receipts IS 'One numbered receipt per posted payment. A reversed payment voids its receipt and keeps the number.';
CREATE TABLE cash_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agent_profiles(user_id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  business_date date NOT NULL,
  expected_cash numeric(14,2) NOT NULL CHECK (expected_cash >= 0),
  declared_cash numeric(14,2) NOT NULL CHECK (declared_cash >= 0),
  counted_cash numeric(14,2) CHECK (counted_cash >= 0),
  variance numeric(14,2) GENERATED ALWAYS AS (counted_cash - expected_cash) STORED,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','accepted','disputed')),
  received_by uuid REFERENCES users(id),
  remarks text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  UNIQUE (agent_id, business_date),
  CHECK (status = 'submitted' OR (counted_cash IS NOT NULL AND received_by IS NOT NULL))
);
COMMENT ON TABLE cash_handovers IS 'Recommended: end-of-day cash reconciliation between agent and branch.';
CREATE TABLE followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id uuid NOT NULL REFERENCES loans(id),
  agent_id uuid NOT NULL REFERENCES users(id),
  channel text NOT NULL CHECK (channel IN ('meeting','visit','phone','sms','whatsapp')),
  contacted_at timestamptz NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('promise_to_pay','paid','not_available','hardship','dispute','other')),
  promised_amount numeric(14,2) CHECK (promised_amount > 0),
  promised_date date,
  next_followup_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (outcome <> 'promise_to_pay' OR promised_date IS NOT NULL)
);
COMMENT ON TABLE followups IS 'Every borrower contact about dues, kept as evidence of fair conduct.';
CREATE INDEX ix_followups_loan ON followups(loan_id, contacted_at DESC);
CREATE INDEX ix_followups_next ON followups(agent_id, next_followup_at);
CREATE TABLE grievances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_no text NOT NULL UNIQUE,
  customer_id uuid NOT NULL REFERENCES customers(id),
  loan_id uuid REFERENCES loans(id),
  category text NOT NULL CHECK (category IN ('recovery_conduct','interest_or_charges','receipt','data_privacy','service','other')),
  description text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','escalated')),
  assigned_to uuid REFERENCES users(id),
  resolution text,
  opened_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  CHECK (status <> 'resolved' OR (resolution IS NOT NULL AND resolved_at IS NOT NULL))
);
COMMENT ON TABLE grievances IS 'Recommended: borrower complaints register.';
CREATE INDEX ix_grievances_status ON grievances(status, opened_at);

-- ===== DOCUMENTS =====
CREATE TABLE document_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  name text NOT NULL,
  language text NOT NULL CHECK (language IN ('ta','en','ta_en')),
  html_body text NOT NULL,
  css_body text NOT NULL DEFAULT '',
  field_schema jsonb NOT NULL,
  page_setup jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','retired')),
  source_file_id uuid REFERENCES files(id),
  legal_text_confirmed_by text,
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version),
  CHECK (status = 'draft' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK (code <> 'TAMIL_UNDERTAKING' OR status = 'draft' OR (legal_text_confirmed_by IS NOT NULL AND source_file_id IS NOT NULL))
);
COMMENT ON TABLE document_templates IS 'Versioned HTML templates. The undertaking cannot go active without a confirmed transcription and its source scan.';
CREATE UNIQUE INDEX ux_template_active ON document_templates(code) WHERE status = 'active';
CREATE TABLE generated_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_no text NOT NULL UNIQUE,
  template_id uuid NOT NULL REFERENCES document_templates(id),
  application_id uuid REFERENCES loan_applications(id),
  application_member_id uuid REFERENCES application_members(id),
  loan_id uuid REFERENCES loans(id),
  payment_id uuid REFERENCES payments(id),
  file_id uuid REFERENCES files(id),
  data_snapshot jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','ready','failed')),
  error_message text,
  generated_by uuid NOT NULL REFERENCES users(id),
  generated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(application_id, loan_id, payment_id) >= 1),
  CHECK (status <> 'ready' OR file_id IS NOT NULL)
);
COMMENT ON TABLE generated_documents IS 'Every rendered PDF with the exact data and template version used.';
CREATE INDEX ix_gendoc_application ON generated_documents(application_id);
CREATE INDEX ix_gendoc_loan ON generated_documents(loan_id);
ALTER TABLE collection_receipts ADD CONSTRAINT receipt_document_fk FOREIGN KEY (generated_document_id) REFERENCES generated_documents(id);
CREATE TABLE signed_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  generated_document_id uuid NOT NULL REFERENCES generated_documents(id),
  signer_role text NOT NULL CHECK (signer_role IN ('borrower','group_leader','contact_officer','guarantor','admin')),
  signer_name text NOT NULL,
  signature_method text NOT NULL CHECK (signature_method IN ('ink','thumb_impression','digital')),
  file_id uuid NOT NULL REFERENCES files(id),
  signed_on date NOT NULL,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE signed_documents IS 'Signed copies, one row per signer.';
CREATE INDEX ix_signed_gendoc ON signed_documents(generated_document_id);

-- ===== SYSTEM =====
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id),
  customer_id uuid REFERENCES customers(id),
  channel text NOT NULL CHECK (channel IN ('in_app','sms','whatsapp','email')),
  template_code text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','delivered','failed','read')),
  provider_reference text,
  scheduled_for timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  read_at timestamptz,
  CHECK (num_nonnulls(user_id, customer_id) = 1)
);
COMMENT ON TABLE notifications IS 'Outbound and in-app messages. Payload holds no identity numbers.';
CREATE INDEX ix_notif_user ON notifications(user_id, scheduled_for DESC);
CREATE INDEX ix_notif_queue ON notifications(scheduled_for) WHERE status = 'queued';
CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid REFERENCES users(id),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  before_data jsonb,
  after_data jsonb,
  reason text,
  ip_address inet,
  request_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE audit_logs IS 'Append-only activity log, including views of sensitive documents. Values are masked before writing.';
CREATE INDEX ix_audit_entity ON audit_logs(entity_type, entity_id, id DESC);
CREATE INDEX ix_audit_actor ON audit_logs(actor_id, occurred_at DESC);
CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb,
  value_type text NOT NULL,
  is_confirmed boolean NOT NULL DEFAULT false,
  question_ref text,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE settings IS 'System configuration. is_confirmed=false marks a value still awaiting a company answer.';
CREATE TABLE integration_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL,
  operation text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('outbound','inbound')),
  request_id uuid NOT NULL,
  http_status smallint,
  latency_ms integer CHECK (latency_ms >= 0),
  outcome text NOT NULL CHECK (outcome IN ('success','failure','timeout')),
  error_code text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE integration_logs IS 'Technical log of provider calls. No request or response bodies.';
CREATE INDEX ix_integration_provider ON integration_logs(provider, occurred_at DESC);
CREATE TABLE holidays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid REFERENCES branches(id),
  holiday_date date NOT NULL,
  name text NOT NULL,
  UNIQUE NULLS NOT DISTINCT (branch_id, holiday_date)
);
COMMENT ON TABLE holidays IS 'Non-working days. branch_id NULL applies to every branch.';
CREATE TABLE number_sequences (
  scope text PRIMARY KEY,
  prefix text NOT NULL,
  last_value bigint NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  pad_length smallint NOT NULL DEFAULT 6
);
COMMENT ON TABLE number_sequences IS 'Row-locked counters for human-readable numbers, so a rolled-back transaction leaves no gap.';
CREATE TABLE idempotency_keys (
  key uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  endpoint text NOT NULL,
  request_hash char(64) NOT NULL,
  response_status smallint,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, endpoint, key)
);
COMMENT ON TABLE idempotency_keys IS 'Stored responses for money endpoints, so a retry never posts twice.';
```

### Guards and views

```sql
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only; % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'restrict_violation';
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['loan_ledger','payment_allocations','audit_logs','approval_history','verification_attempts','disbursement_transactions'] LOOP
    EXECUTE format('CREATE TRIGGER trg_%1$s_append_only BEFORE UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t);
  END LOOP;
END $$;

CREATE FUNCTION guard_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payments are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'only payment status may change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (OLD.status, NEW.status) NOT IN (('pending_confirmation','posted'),('pending_confirmation','rejected'),('posted','reversed')) THEN
    RAISE EXCEPTION 'invalid payment transition % -> %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_payments_guard BEFORE UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION guard_payment();

-- At COMMIT: a posted payment must equal its allocations and its ledger credit; a reversed one must net to zero.
CREATE FUNCTION check_payment_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid uuid; p payments%ROWTYPE; alloc numeric; led numeric; expected numeric;
BEGIN
  pid := CASE WHEN TG_TABLE_NAME = 'payments' THEN (to_jsonb(NEW)->>'id')::uuid ELSE (to_jsonb(NEW)->>'payment_id')::uuid END;
  IF pid IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO p FROM payments WHERE id = pid;
  SELECT COALESCE(SUM(amount),0) INTO alloc FROM payment_allocations WHERE payment_id = pid;
  SELECT COALESCE(SUM(credit - debit),0) INTO led FROM loan_ledger WHERE payment_id = pid AND entry_type IN ('payment','payment_reversal');
  expected := CASE WHEN p.status = 'posted' THEN p.amount ELSE 0 END;
  IF alloc <> expected OR led <> expected THEN
    RAISE EXCEPTION 'payment % out of balance: status %, expected %, allocated %, ledger %', p.payment_no, p.status, expected, alloc, led USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_payment_balanced AFTER INSERT OR UPDATE ON payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_balanced();
CREATE CONSTRAINT TRIGGER trg_alloc_balanced AFTER INSERT ON payment_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_balanced();
CREATE CONSTRAINT TRIGGER trg_ledger_balanced AFTER INSERT ON loan_ledger DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_balanced();

-- A disbursement can only be successful when a successful transaction with evidence backs it.
CREATE FUNCTION check_disbursement_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'successful' AND NOT EXISTS (
     SELECT 1 FROM disbursement_transactions t WHERE t.disbursement_id = NEW.id AND t.result = 'successful' AND t.amount = NEW.net_amount) THEN
    RAISE EXCEPTION 'disbursement % has no matching successful transaction', NEW.disbursement_no USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_disbursement_evidence AFTER INSERT OR UPDATE ON disbursements DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_disbursement_evidence();

-- Only files explicitly cleared for Google Drive may be queued for copying.
CREATE FUNCTION guard_drive_copy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM files f WHERE f.id = NEW.file_id AND f.drive_allowed) THEN
    RAISE EXCEPTION 'file % is not cleared for Google Drive', NEW.file_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_drive_copy_guard BEFORE INSERT OR UPDATE ON file_replicas FOR EACH ROW EXECUTE FUNCTION guard_drive_copy();

CREATE VIEW v_loan_balances AS
SELECT l.id AS loan_id,
  COALESCE(SUM(g.debit - g.credit) FILTER (WHERE g.component = 'principal'),0) AS principal_outstanding,
  COALESCE(SUM(g.debit - g.credit) FILTER (WHERE g.component = 'interest'),0)  AS interest_due_unpaid,
  COALESCE(SUM(g.debit - g.credit) FILTER (WHERE g.component = 'fee'),0)       AS fees_due_unpaid,
  COALESCE(SUM(g.debit - g.credit) FILTER (WHERE g.component = 'penalty'),0)   AS penalty_due_unpaid,
  COALESCE(SUM(g.credit - g.debit) FILTER (WHERE g.component = 'advance'),0)   AS advance_held
FROM loans l LEFT JOIN loan_ledger g ON g.loan_id = l.id GROUP BY l.id;

CREATE VIEW v_overdue_loans AS
SELECT i.loan_id, MIN(i.due_date) AS oldest_unpaid_due_date,
  (now() AT TIME ZONE 'Asia/Kolkata')::date - MIN(i.due_date) AS days_overdue,
  SUM(i.total_due - i.principal_paid - i.interest_paid) AS overdue_amount,
  COUNT(*) AS unpaid_instalments
FROM repayment_instalments i
JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
JOIN loans l ON l.id = i.loan_id AND l.status = 'active'
WHERE i.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date
  AND i.principal_paid + i.interest_paid < i.total_due
GROUP BY i.loan_id;
```

Two further protections belong in deployment:

1. The application's database user gets only `SELECT` and `INSERT` on the append-only tables, and does not own any table. Triggers alone can be disabled by an owner.
2. Migrations run as a different user.

## 24.4 Posting a payment

```sql
BEGIN;
SELECT id FROM loans WHERE id = :loan_id AND status = 'active' FOR UPDATE;

INSERT INTO payments (id, payment_no, client_uuid, loan_id, amount, payment_mode,
                      collected_by, collected_at, status)
VALUES (:payment_id, :payment_no, :client_uuid, :loan_id, 1023.00, 'cash',
        :agent_id, :collected_at, 'posted');

INSERT INTO payment_allocations (payment_id, instalment_id, component, amount)
VALUES (:payment_id, :instalment_id, 'interest', 23.08),
       (:payment_id, :instalment_id, 'principal', 999.92);

INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, credit, value_date,
                         payment_id, instalment_id, narration, posted_by)
VALUES (:loan_id, :posting_id, 'payment', 'interest', 23.08, :value_date,
        :payment_id, :instalment_id, 'Instalment 1', :agent_id),
       (:loan_id, :posting_id, 'payment', 'principal', 999.92, :value_date,
        :payment_id, :instalment_id, 'Instalment 1', :agent_id);

UPDATE repayment_instalments
SET interest_paid = interest_paid + 23.08, principal_paid = principal_paid + 999.92
WHERE id = :instalment_id;

INSERT INTO collection_receipts (receipt_no, payment_id, outstanding_after)
VALUES (:receipt_no, :payment_id, 9000.08);
COMMIT;  -- fails here if payment, allocations and ledger do not agree
```

**Ledger entries by event**

| Event | Debit | Credit |
|---|---|---|
| Disbursement | Principal | – |
| Fee deducted from the disbursement | Fee (`fee_demand`) | Fee (`fee_netted`) |
| Instalment falls due | Interest | – |
| Late charge, if policy allows | Penalty | – |
| Payment | – | Each component paid |
| Payment in advance | – | Advance |
| Advance used | Advance | Interest, principal |
| Payment reversal | Each component, mirrored | – |
| Waiver or write-off | – | Component reduced |

## 24.5 Table map

The earlier column-by-column dictionary repeated §24.3 and has been removed, so there is one definition to keep correct. Build all 71 tables at the start; unused R2 tables do no harm and avoid later migrations.

| Area | Tables |
|---|---|
| Files | `files`, `file_replicas` (R2) |
| Organization | `organizations`, `branches`, `centers`, `holidays` |
| Access | `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `user_sessions`, `auth_tokens`, `agent_profiles`, `agent_assignments` |
| Customers | `customers`, `customer_identifiers`, `customer_demographics`, `customer_addresses`, `nominees`, `guarantors`, `family_members`, `customer_assets`, `housing_assessments`, `income_assessments`, `customer_bank_accounts`, `consent_records`, `customer_documents` |
| Groups | `groups`, `group_members`, `group_leaders` |
| Business (R2) | `businesses`, `business_documents`, `business_financial_profiles` |
| Products | `interest_policies`, `loan_products`, `loan_product_options` |
| Applications | `loan_applications`, `application_members`, `application_documents`, `approvals`, `approval_history` |
| Verification | `verifications`, `verification_attempts`, `credit_reports` (R2) |
| Loans | `loans`, `loan_members`, `loan_cycles`, `loan_terms`, `repayment_schedules`, `repayment_instalments` |
| Money | `disbursements`, `disbursement_transactions`, `payments`, `payment_allocations`, `payment_reversals`, `loan_ledger`, `collection_receipts`, `collection_assignments`, `cash_handovers` (R2) |
| Follow-up | `followups`, `grievances` (R2) |
| Documents | `document_templates`, `generated_documents`, `signed_documents` |
| System | `notifications`, `audit_logs`, `settings`, `integration_logs`, `number_sequences`, `idempotency_keys` |

## 24.6 Rule tests

Each attempt was run against the tested database, and the database refused it without any help from application code.

| # | Attempt | Result |
|---|---|---|
| 1 | Mark disbursement successful with no transaction evidence | Blocked |
| 2 | Posted payment with no allocation or ledger rows | Blocked |
| 3 | Same device payment sent twice (client_uuid) | Blocked |
| 4 | Edit the amount of a posted payment | Blocked |
| 5 | Delete a payment | Blocked |
| 6 | Update a ledger row | Blocked |
| 7 | Delete a ledger row | Blocked |
| 8 | Demand interest twice for one instalment | Blocked |
| 9 | Requester approves own payment reversal | Blocked |
| 10 | Mark payment reversed without reversing ledger | Blocked |
| 11 | Second live disbursement for one loan | Blocked |
| 12 | Second active group leader | Blocked |
| 13 | Leader who is not a member of that group | Blocked |
| 14 | Store a full Aadhaar number | Blocked |
| 15 | Store an unmasked Aadhaar image record | Blocked |
| 16 | Start verification without consent | Blocked |
| 17 | Store GPS without consent | Blocked |
| 18 | Approve an interest policy with no signed document | Blocked |
| 19 | Activate the Tamil undertaking without confirmed text | Blocked |
| 20 | Reject an application with no reason | Blocked |
| 21 | Copy an identity document to Google Drive | Blocked |
| 22 | Mark an identity document as allowed on Google Drive | Blocked |

## 24.7 Relationships

| Relationship | How |
|---|---|
| One customer, many applications | `application_members.customer_id` |
| One customer, many loans and cycles | `loans.customer_id`, `loan_cycles` |
| One group, many members over time | `group_members` with dates |
| A customer may join a group, or not | Optional `group_members` rows |
| Each member has their own allocation | `application_members`: requested and sanctioned amounts |
| One group, many loan cycles | `loan_applications.group_id`, `loan_cycles.group_id` |
| Every payment belongs to one loan | `payments.loan_id`, required |
| Every financial event is auditable | `loan_ledger`, `audit_logs` |
| One application, several loans | `loans.application_id`, one per approved member |

## 24.8 Indexing strategy

| Need | Index |
|---|---|
| Customer search by name | Trigram index on `full_name` |
| Today's dues and overdue | Partial index on unpaid instalments by `due_date` |
| Loan statement | `loan_ledger (loan_id, id)` |
| Period totals | `loan_ledger (value_date, entry_type)` |
| Agent's day | `payments (collected_by, collected_at)` |
| Work queues | Partial indexes on open statuses |
| "Only one active" rules | Partial unique indexes, which protect data as well as speed |

Add further indexes only after checking slow queries with `EXPLAIN (ANALYZE, BUFFERS)`. Partition `audit_logs` and `loan_ledger` by year only if volume requires it.

## 24.9 Transaction strategy

- Each money action is one transaction: approval, disbursement result, payment, reversal, closure.
- Lock order is always loan first, then number sequence, which avoids deadlocks.
- `READ COMMITTED` with explicit row locks. Retry automatically on deadlock errors, up to three times, because requests are idempotent.
- Nothing slow happens inside a transaction: no PDF, no provider call, no Drive copy, no message. Those are queued in the same transaction and run after it commits.
- Nightly checks: ledger against payments, ledger against instalment cache, sequences against issued receipts.

## 24.10 Migration strategy

1. Migrations are numbered SQL files in Git and are never edited after merging.
2. They run automatically in staging, then by manual approval in production, after a backup.
3. Change in steps: add new, copy data, switch code, remove old in a later release.
4. Every migration is tested on a copy with realistic volume.
5. Fix forward. Rolling back a financial table is a last resort.
6. Seeds contain roles, permissions, option sets and settings marked unconfirmed. **They contain no interest rates.**

---

# 25. ER Diagram

Split into three parts so it can be read. Key columns only; the full list is in §24.3.

### People and groups

```mermaid
erDiagram
  organizations ||--o{ branches : has
  branches ||--o{ centers : has
  centers ||--o{ groups : hosts
  branches ||--o{ customers : serves
  groups ||--o{ group_members : has
  customers ||--o{ group_members : joins
  group_members ||--o{ group_leaders : "may lead"
  customers ||--o{ customer_addresses : has
  customers ||--o{ customer_identifiers : has
  customers ||--o{ customer_documents : has
  customers ||--o{ family_members : has
  customers ||--o{ nominees : names
  customers ||--o{ guarantors : has
  customers ||--o{ consent_records : gives
  customers ||--o{ income_assessments : has
  customers ||--o{ customer_bank_accounts : has
  customers ||--o{ businesses : owns
  businesses ||--o{ business_financial_profiles : has
  businesses ||--o{ business_documents : has
  users ||--o| agent_profiles : "is agent"
  agent_profiles ||--o{ agent_assignments : serves
  customers {
    uuid id PK
    text customer_code UK
    text full_name
    date date_of_birth
  }
  groups {
    uuid id PK
    text group_code UK
    uuid center_id FK
  }
  group_members {
    uuid id PK
    uuid group_id FK
    uuid customer_id FK
    date joined_on
    date left_on
  }
```

### Application to loan

```mermaid
erDiagram
  loan_products ||--o{ loan_product_options : offers
  loan_products ||--o{ loan_applications : "applied under"
  interest_policies ||--o{ loan_terms : "frozen into"
  groups |o--o{ loan_applications : "applies through"
  businesses |o--o{ loan_applications : "applies for"
  loan_applications ||--|{ application_members : includes
  customers ||--o{ application_members : borrows
  loan_applications ||--o{ application_documents : pins
  customers ||--o{ verifications : "checked by"
  verifications ||--o{ verification_attempts : has
  verification_attempts ||--o| credit_reports : returns
  loan_applications ||--o| approvals : "decided by"
  loan_applications ||--o{ approval_history : logs
  application_members ||--o| loans : becomes
  loans ||--|| loan_terms : has
  loans ||--o{ loan_members : parties
  loans ||--o| loan_cycles : "counted as"
  application_members {
    uuid id PK
    uuid application_id FK
    uuid customer_id FK
    numeric requested_amount
    numeric sanctioned_amount
  }
  loans {
    uuid id PK
    text loan_no UK
    uuid application_member_id FK
    numeric sanctioned_amount
    numeric disbursed_amount
    text status
  }
```

### Money

```mermaid
erDiagram
  loans ||--o{ disbursements : "released by"
  disbursements ||--o{ disbursement_transactions : attempts
  loans ||--o{ repayment_schedules : has
  repayment_schedules ||--|{ repayment_instalments : contains
  loans ||--o{ payments : receives
  payments ||--o{ payment_allocations : "split into"
  repayment_instalments ||--o{ payment_allocations : "paid by"
  payments ||--o{ payment_reversals : "corrected by"
  payments ||--o| collection_receipts : issues
  loans ||--o{ loan_ledger : records
  payments |o--o{ loan_ledger : posts
  disbursements |o--o{ loan_ledger : posts
  loans ||--o{ followups : has
  loans ||--o{ collection_assignments : "collected by"
  agent_profiles ||--o{ cash_handovers : submits
  payments {
    uuid id PK
    uuid client_uuid UK
    uuid loan_id FK
    numeric amount
    text status
  }
  loan_ledger {
    bigint id PK
    uuid loan_id FK
    text entry_type
    text component
    numeric debit
    numeric credit
  }
```

---

# 26. System Architecture Diagram

## 26.1 Chosen architecture **[T]**

A **modular monolith**: one backend application divided into strict modules, with one PostgreSQL database and a separate worker process for background jobs. Microservices would add cost and failure points with no benefit at this size.

```mermaid
flowchart TB
  subgraph Clients
    AW["Admin web app"]
    FA["Field agent PWA"]
  end
  CF["Cloudflare: HTTPS, firewall, rate limits"]
  subgraph Office["Office computer, Docker Compose"]
    TN["tunnel"]
    PX["proxy: Caddy and web app"]
    API["api: NestJS"]
    WK["worker: jobs"]
    PDF["pdf: Chromium, no internet"]
    SC["scan: virus check"]
    PG[("db: PostgreSQL 16")]
    FS[("Files on encrypted disk")]
    BKP["backup"]
    D2[("Second disk: encrypted backups")]
  end
  subgraph Ext["Outside"]
    GD[("Google Shared Drive: encrypted backups, allowed copies")]
    PR["PAN, credit bureau, SMS providers, R2"]
    MON["Outside uptime monitor"]
  end
  AW --> CF
  FA --> CF
  TN -->|"outgoing connection only"| CF
  TN --> PX
  PX --> API
  API --> PG
  API --> FS
  API --> SC
  WK --> PG
  WK --> FS
  WK --> PDF
  WK -.-> PR
  WK -.-> GD
  BKP --> PG
  BKP --> FS
  BKP --> D2
  BKP --> GD
  BKP --> MON
```

The office computer opens an outgoing connection to Cloudflare. The office router needs **no open ports**, and the database is not reachable from the office network or the internet. Cloudflare handles the HTTPS connection, so traffic passes through it in readable form; this is named in the legal review **[Q-79]**.

## 26.2 Stack

| Layer | Choice | Why | Cost of the choice |
|---|---|---|---|
| Frontend | React, TypeScript, Vite | Large ecosystem; a login-only app does not need server rendering | No SEO benefit, which is not needed |
| Styling | Tailwind CSS, shadcn/ui | Fast, consistent; components live in our code | We maintain the components |
| Charts | Recharts | Simple, fits React | Slow above a few thousand points, so data is grouped first |
| Data and forms | TanStack Query, React Hook Form, Zod | Caching; the same validation rules on both sides | Team must learn the patterns |
| Agent app | PWA | One codebase, instant updates, no store | Less background sync than native, especially on iPhone |
| Backend | Node.js, TypeScript, **NestJS** | Modules, guards and dependency injection suit strict permissions. Express would need these built by hand | More structure to learn |
| Database | PostgreSQL | Strong constraints and transactions | Needs tuning knowledge at scale |
| Queries | Prisma for normal queries, SQL migrations, raw SQL for ledger and reports | Type safety without giving up triggers and partial indexes | Two styles; money code stays in SQL |
| Money maths | decimal.js | Exact decimals | Slower than floats, which does not matter here |
| Jobs | pg-boss | Queue inside PostgreSQL, so jobs commit with the data; no Redis to run | Lower ceiling than Redis queues, still far above this need |
| PDF | Playwright, Chromium | Correct Tamil shaping, same engine as the print preview | Memory-heavy, so it runs in the worker |
| Hosting | Docker Compose on one office computer | No server rent; sensitive files stay in the office | The office's power, internet and hardware decide availability |
| Access | Cloudflare Tunnel with the client's domain | HTTPS without opening router ports | Depends on Cloudflare; needs a domain |
| Files | Encrypted local disk behind a storage interface | Nothing extra to run | Single computer, so backups matter |
| Off-site copies | Google Shared Drive, sent by rclone | Client already works with Drive | Not a database; needs a suitable Workspace plan **[Q-76]** |
| Backup encryption | age, public-key | The office computer can create backups but cannot read them | Losing the private key loses the backups |
| Maps | OpenStreetMap with Leaflet | No per-load fee | Public tile servers have usage limits; use a paid tile host in production |

**Google Drive is never a database.** PostgreSQL on the office computer is the only live record. The browser talks only to the API, never to the database, the file disk or Drive.

## 26.3 Module boundaries

`auth · users · organization · customers · groups · businesses · products · policies · applications · verification · approvals · loans · schedules · disbursements · collections · ledger · overdue · agents · reports · documents · notifications · audit · settings`

- A module reads another module's data through its service, never its tables.
- Only the `ledger` module writes to `loan_ledger`.
- Only the `integrations` adapters talk to outside services.

A lint rule enforces all three.

## 26.4 Data flows

| # | Flow | Steps |
|---|---|---|
| 1 | Customer registration | App validates → API checks permission and scope → duplicate check → save customer, address and consent → audit → Customer ID returned |
| 2 | Group registration | Create group → search or register each member → add memberships → choose leader → draft application with allocations |
| 3 | Verification | Check consent → create verification, queue job → worker calls adapter → attempt saved → status updated → agent or admin notified |
| 4 | Application submission | Run all checks → freeze profile snapshots → pin document versions → status change → history → PDFs queued |
| 5 | Admin approval | Open review → decide each member → one transaction creates loans, frozen terms, cycles and history → sanction letter queued |
| 6 | Disbursement | Prepare → authorise → transfer happens at the bank → result with evidence → one transaction posts principal, activates the loan and creates the schedule |
| 7 | Schedule generation | Pure engine takes frozen terms and first due date → instalments saved as version 1 → loan card queued |
| 8 | Collection | Idempotency check → lock loan → payment → allocation → ledger → instalments → receipt number → commit with balance check |
| 9 | Receipt generation | Job reads snapshot and active template → HTML → PDF → office disk → link, then the Drive copy if allowed (R2) |
| 10 | Dashboard update | Committed event → app refetches the affected figures. KPIs are queried live; heavy charts are cached for up to 60 seconds |

## 26.5 Scheduled jobs (IST)

| Job | Time | Purpose |
|---|---|---|
| Interest demand | 00:05 daily | Post interest due today |
| Verification and consent expiry | 00:30 daily | Mark expired items |
| Reconciliation | 01:00 daily | Compare ledger, payments, instalments, disbursements |
| Reminders | Inside 9 a.m. to 6 p.m. only | Upcoming dues and promises |
| Full backup | 02:00 daily | Encrypt, save to the second disk and Drive |
| Change-log (WAL) backup | Every 5 minutes | Encrypt, save to the second disk and Drive |
| New files backup | Hourly | Encrypt files added since the last run |
| Drive copies (R2) | Every 10 minutes | Send allowed documents, retry failures |
| Backup age check | Every 15 minutes | Alert if a backup is late |
| Retention | Weekly | List records due for deletion for admin approval |

Every job can be run twice safely.

---

# 27. API Specifications

## 27.1 Conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1` |
| Format | JSON; money as strings such as `"1023.00"` so no precision is lost |
| Login | Session cookie. Every POST, PUT, PATCH and DELETE also needs the `X-CSRF-Token` header |
| Lists | `?limit=50&cursor=...`, limit up to 200. Lists return `data` and `meta.next_cursor` |
| Retry safety | Money endpoints need an `Idempotency-Key` (UUID) header |
| Concurrent edits | Send the `version` you read; a stale one returns 409 |
| Tracing | Every response has `X-Request-Id` |
| Success codes | 200 for reads and updates, 201 for creates, 202 for queued work, 204 for no content |

Money endpoints are disbursement result and reverse, `/collections`, `/collections/group`, confirm, and reversal decision.

**Error body**

```json
{
  "type": "https://docs.newwin.example/errors/validation_failed",
  "title": "Some details need attention",
  "status": 422,
  "code": "validation_failed",
  "request_id": "uuid",
  "errors": [{ "field": "pin_code", "message": "Enter a 6-digit PIN code" }]
}
```

**Errors any endpoint can return**

| Status | Code | When |
|---|---|---|
| 400 | `malformed_request` | Unreadable JSON |
| 401 | `unauthenticated` | No session, or expired |
| 403 | `forbidden` | Permission missing |
| 403 | `csrf_failed` | Token missing or wrong |
| 404 | `not_found` | Missing, or outside the agent's scope |
| 409 | `version_conflict` | Someone else changed it first |
| 409 | `idempotency_mismatch` | Same key with different content |
| 422 | `validation_failed` | Field errors |
| 429 | `rate_limited` | Too many requests |
| 500 | `internal_error` | Unexpected; details only in server logs |

## 27.2 Rate limits (starting values)

Login: 5 per 15 minutes per account and 20 per IP. Verification start: 30 per hour per user. Identifier reveal: 20 per hour per admin. Others: 300 per minute per user.

## 27.3 How to read the endpoint list

"Access" gives the permission from §4.2; "signed in" means any user. Agents with a permission are limited to their own scope. For GET endpoints, "Validation" lists the filters. Errors list only the specific ones, as the common errors always apply. All values are dummy data.

### 27.4 Authentication

**`POST /auth/login`**: Sign in

- Access: Public
- Validation: Both required. Same error for unknown user and wrong password
- Errors: 401 invalid_credentials · 423 account_locked · 429 rate_limited

```jsonc
// request
{"identifier": "9000000001", "password": "********"}
// response
{"data": {"mfa_required": true, "challenge_id": "uuid-1"}}
```

**`POST /auth/mfa/verify`**: Finish sign-in with TOTP

- Access: Public, with challenge
- Validation: Six digits; challenge under 5 minutes old
- Errors: 401 invalid_code · 410 challenge_expired

```jsonc
// request
{"challenge_id": "uuid-1", "code": "000000"}
// response
{"data": {"user": {"id": "uuid-1", "full_name": "Dummy Admin", "roles": ["ADMIN"]}, "csrf_token": "..."}}
```

**`POST /auth/logout`**: End this session

- Access: Signed in
- Validation: –
- Errors: 401 unauthenticated

```jsonc
// response: 204 No Content
```

**`GET /auth/session`**: Current user and permissions

- Access: Signed in
- Validation: –
- Errors: 401 unauthenticated

```jsonc
// response
{"data": {"user_id": "uuid-1", "roles": ["FIELD_AGENT"], "permissions": ["customer.read"], "expires_at": "2027-01-04T18:00:00+05:30"}}
```

**`POST /auth/password/change`**: Change own password

- Access: Signed in
- Validation: 12+ characters, not breached, different from current
- Errors: 401 invalid_credentials · 422 weak_password

```jsonc
// request
{"current_password": "********", "new_password": "************"}
// response: 204 No Content
```

**`POST /auth/password/reset-request`**: Ask for a reset

- Access: Public
- Validation: Always answers the same way, so accounts cannot be discovered
- Errors: 429 rate_limited

```jsonc
// request
{"identifier": "9000000001"}
// response
{"data": {"accepted": true}}
```

**`POST /auth/password/reset`**: Set a new password with a token

- Access: Public, with token
- Validation: Token unused and unexpired; 12+ characters. Signs out all sessions
- Errors: 410 token_expired · 422 weak_password

```jsonc
// request
{"token": "...", "new_password": "************"}
// response: 204 No Content
```

**`POST /auth/mfa/setup`**: Start or confirm MFA setup

- Access: Signed in
- Validation: Codes shown once
- Errors: 422 invalid_code

```jsonc
// request
{"code": "000000"}
// response
{"data": {"enabled": true, "recovery_codes": ["..."]}}
```

**`DELETE /auth/sessions/{id}`**: Sign out another device

- Access: Signed in
- Validation: Own sessions only
- Errors: 404 not_found

```jsonc
// response: 204 No Content
```

### 27.5 Users

**`GET /users`**: List users

- Access: `user.manage`
- Validation: Filters: role, status, branch_id, q
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "full_name": "Dummy Agent", "phone": "9000000002", "roles": ["FIELD_AGENT"], "status": "active"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /users`**: Create a user

- Access: `user.manage`
- Validation: Phone and email unique. Agents are created through /agents
- Errors: 409 phone_in_use

```jsonc
// request
{"full_name": "Dummy Admin 2", "phone": "9000000003", "email": "dummy@example.com", "role_ids": ["uuid-1"]}
// response
{"data": {"id": "uuid-1", "status": "invited"}}
```

**`PATCH /users/{id}`**: Edit a user or roles

- Access: `user.manage`
- Validation: Cannot remove the last admin or change own roles
- Errors: 409 last_admin · 403 self_role_change

```jsonc
// request
{"full_name": "Dummy Name", "role_ids": ["uuid-1"]}
// response
{"data": {"id": "uuid-1", "status": "active"}}
```

**`POST /users/{id}/deactivate`**: Block access

- Access: `user.manage`
- Validation: Reason required; revokes sessions
- Errors: 409 last_admin

```jsonc
// request
{"reason": "Left the company"}
// response
{"data": {"id": "uuid-1", "status": "deactivated"}}
```

### 27.6 Branches

**`GET /branches`**: List branches

- Access: `branch.read`
- Validation: Agents get their own branch
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "code": "BR-01", "name": "Dummy Branch", "city": "Coimbatore", "status": "active"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /branches`**: Create a branch

- Access: `branch.manage`
- Validation: Code unique in the organization
- Errors: 409 code_in_use

```jsonc
// request
{"organization_id": "uuid-1", "code": "BR-01", "name": "Dummy Branch", "city": "Coimbatore"}
// response
{"data": {"id": "uuid-1", "code": "BR-01"}}
```

**`PATCH /branches/{id}`**: Edit or deactivate

- Access: `branch.manage`
- Validation: Cannot deactivate with active loans or agents
- Errors: 409 branch_in_use

```jsonc
// request
{"name": "Dummy Branch 2", "status": "active"}
// response
{"data": {"id": "uuid-1", "status": "active"}}
```

### 27.7 Centers

**`GET /centers`**: List centers

- Access: `branch.read`
- Validation: Filter: branch_id
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "branch_id": "uuid-1", "code": "C-01", "name": "Dummy Center", "meeting_weekday": 1}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /centers`**: Create a center

- Access: `branch.manage`
- Validation: Weekday 1 to 7; code unique in the branch
- Errors: 409 code_in_use

```jsonc
// request
{"branch_id": "uuid-1", "code": "C-01", "name": "Dummy Center", "meeting_weekday": 1, "meeting_time": "10:00"}
// response
{"data": {"id": "uuid-1"}}
```

**`PATCH /centers/{id}`**: Edit or deactivate

- Access: `branch.manage`
- Validation: Cannot deactivate with active groups
- Errors: 409 center_in_use

```jsonc
// request
{"meeting_time": "11:00"}
// response
{"data": {"id": "uuid-1"}}
```

### 27.8 Agents and assignments

**`GET /agents`**: List agents

- Access: `agent.read`
- Validation: Filters: branch_id, status. Agents see only themselves
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "agent_code": "AG-001", "full_name": "Dummy Agent", "branch_id": "uuid-1", "active_customers": 0, "status": "active"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /agents`**: Create an agent

- Access: `agent.manage`
- Validation: Code and phone unique
- Errors: 409 code_in_use

```jsonc
// request
{"full_name": "Dummy Agent", "phone": "9000000002", "agent_code": "AG-001", "branch_id": "uuid-1"}
// response
{"data": {"id": "uuid-1", "status": "invited"}}
```

**`PATCH /agents/{id}`**: Edit an agent

- Access: `agent.manage`
- Validation: Branch change needs open assignments closed
- Errors: 409 open_assignments

```jsonc
// request
{"branch_id": "uuid-1"}
// response
{"data": {"id": "uuid-1"}}
```

**`GET /agents/{id}/performance`** **[R2]**: Performance figures

- Access: `agent.read`
- Validation: Period required. Efficiency is null when nothing was due
- Errors: 404 not_found

```jsonc
// response
{"data": {"period": "2027-01", "due": "0.00", "collected": "0.00", "efficiency_pct": null, "applications_submitted": 0, "overdue_amount": "0.00", "reversals": 0}}
```

**`POST /agents/{id}/deactivate`**: Deactivate with checklist

- Access: `agent.manage`
- Validation: All checklist items in §21.3, unless force_block
- Errors: 409 checklist_incomplete

```jsonc
// request
{"reason": "Left", "force_block": false}
// response
{"data": {"id": "uuid-1", "status": "deactivated"}}
```

**`GET /assignments`**: Assignment history

- Access: `assignment.manage`
- Validation: Filters: agent_id, group_id, customer_id, center_id, active
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "agent_id": "uuid-1", "group_id": "uuid-1", "effective_from": "2027-01-01T09:00:00+05:30", "effective_to": null}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /assignments`**: Assign or reassign, in bulk

- Access: `assignment.manage`
- Validation: Up to 200 targets; agent active; all or nothing
- Errors: 409 agent_inactive

```jsonc
// request
{"agent_id": "uuid-1", "targets": [{"type": "group", "id": "uuid-1"}], "move_collections": true, "reason": "Territory change"}
// response
{"data": {"moved": 1}}
```

### 27.9 Customers

**`GET /customers`**: Search customers

- Access: `customer.read`
- Validation: q (name, code or phone), branch_id, center_id, agent_id, status
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "customer_code": "NWC-000001", "full_name": "Dummy Customer", "primary_mobile": "9000000010", "center": "Dummy Center", "active_loans": 0}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /customers`**: Register a customer

- Access: `customer.write`
- Validation: §9.3 rules; duplicate check runs first
- Errors: 409 duplicate_strong · 409 duplicate_possible

```jsonc
// request
{"full_name": "Dummy Customer", "date_of_birth": "1990-01-01", "primary_mobile": "9000000010", "branch_id": "uuid-1", "center_id": "uuid-1", "duplicate_ack": false}
// response
{"data": {"id": "uuid-1", "customer_code": "NWC-000001"}, "warnings": []}
```

**`GET /customers/{id}`**: Full profile, masked

- Access: `customer.read`
- Validation: –
- Errors: 404 not_found

```jsonc
// response
{"data": {"id": "uuid-1", "customer_code": "NWC-000001", "full_name": "Dummy Customer", "age": 37, "identifiers": [{"type": "aadhaar", "masked": "XXXXXXXX0000", "status": "pending"}], "version": 1}}
```

**`PATCH /customers/{id}`**: Edit profile fields

- Access: `customer.write`
- Validation: Send the version you read
- Errors: 409 version_conflict

```jsonc
// request
{"alternate_mobile": "9000000011", "version": 1}
// response
{"data": {"id": "uuid-1", "version": 2}}
```

**`PUT /customers/{id}/address`**: Set the current address

- Access: `customer.write`
- Validation: GPS needs a valid location consent
- Errors: 422 consent_required

```jsonc
// request
{"address_type": "present", "street": "Dummy Street", "city": "Coimbatore", "pin_code": "641001", "residence_years": 5, "ownership_status": "rented", "gps": {"latitude": 11.0168, "longitude": 76.9558, "accuracy_m": 12, "consent_id": "uuid-1"}}
// response
{"data": {"id": "uuid-1"}}
```

**`PUT /customers/{id}/identifiers`**: Save an identity number

- Access: `customer.write`
- Validation: PAN format. Aadhaar accepts last four digits only
- Errors: 422 full_aadhaar_refused · 409 duplicate_strong

```jsonc
// request
{"id_type": "pan", "value": "ABCDE1234F"}
// response
{"data": {"id_type": "pan", "masked": "XXXXX1234X"}}
```

**`POST /customers/{id}/identifiers/reveal`**: Show a full PAN or bank number

- Access: `customer.sensitive`
- Validation: Reason required; password or TOTP within 5 minutes; audited
- Errors: 403 reauth_required

```jsonc
// request
{"type": "pan", "reason": "Disbursement check"}
// response
{"data": {"value": "ABCDE1234F", "hide_after_seconds": 30}}
```

**`PUT /customers/{id}/household`**: Save family, housing and assets

- Access: `customer.write`
- Validation: Serial numbers unique
- Errors: 422 validation_failed

```jsonc
// request
{"family": [{"serial_no": 1, "full_name": "Dummy Member", "age": 40, "relationship": "Husband"}], "housing": {"pucca_with_slab": true, "toilet_available": true}, "assets": [{"asset_type": "fridge"}]}
// response
{"data": {"saved": true}}
```

**`POST /customers/{id}/income-assessments`**: Add an income assessment

- Access: `customer.write`
- Validation: Earning + dependent = family size; loans listed or declared none
- Errors: 422 validation_failed

```jsonc
// request
{"area_type": "urban", "family_size": 4, "earning_members": 2, "dependent_members": 2, "household_annual_income": "180000.00", "existing_loans": [], "no_existing_loans": true, "existing_monthly_obligations": "0.00"}
// response
{"data": {"id": "uuid-1"}}
```

**`POST /customers/{id}/nominees`**: Add a nominee

- Access: `customer.write`
- Validation: Becomes current; previous kept
- Errors: 422 validation_failed

```jsonc
// request
{"full_name": "Dummy Nominee", "relationship": "Son", "age": 20, "phone": "9000000012"}
// response
{"data": {"id": "uuid-1"}}
```

**`POST /customers/{id}/guarantors`**: Add a guarantor

- Access: `customer.write`
- Validation: Describe the relationship if other; not the borrower
- Errors: 422 validation_failed

```jsonc
// request
{"full_name": "Dummy Guarantor", "relationship": "husband", "date_of_birth": "1985-01-01", "phone": "9000000013"}
// response
{"data": {"id": "uuid-1"}}
```

**`POST /customers/{id}/bank-accounts`**: Add a bank account

- Access: `customer.write`
- Validation: IFSC format; number never returned
- Errors: 422 validation_failed

```jsonc
// request
{"account_holder_name": "Dummy Customer", "account_number": "000000000000", "bank_name": "Dummy Bank", "ifsc": "ABCD0000000", "is_primary": true}
// response
{"data": {"id": "uuid-1", "account_last4": "0000"}}
```

**`GET /customers/{id}/history`**: Applications, loans, checks, payments

- Access: `customer.read`
- Validation: section, cursor
- Errors: 404 not_found

```jsonc
// response
{"data": {"applications": [], "loans": [], "cycles": [], "verifications": [], "collections": [], "overdue": []}}
```

**`POST /customers/merge`** **[R2]**: Merge duplicates

- Access: `customer.merge`
- Validation: Different records; not both with active loans
- Errors: 409 both_have_active_loans

```jsonc
// request
{"keep_id": "uuid-1", "merge_id": "uuid-2", "reason": "Same person, same PAN"}
// response
{"data": {"kept": "uuid-1"}}
```

### 27.10 Consents

**`POST /consents`**: Record consent

- Access: `customer.write`
- Validation: One purpose per call; current notice version
- Errors: 422 notice_outdated

```jsonc
// request
{"customer_id": "uuid-1", "purpose": "pan_verification", "notice_version": "v1", "language": "ta", "method": "signature", "evidence_file_id": "uuid-1"}
// response
{"data": {"id": "uuid-1", "granted_at": "2027-01-04T10:00:00+05:30"}}
```

**`POST /consents/{id}/withdraw`**: Withdraw consent

- Access: `customer.write`
- Validation: Stops pending checks for that purpose
- Errors: 409 already_withdrawn

```jsonc
// request
{"reason": "Customer request"}
// response
{"data": {"id": "uuid-1", "withdrawn_at": "2027-01-05T10:00:00+05:30"}}
```

### 27.11 Customer documents

**`POST /files/upload-url`**: Get a short-lived upload link

- Access: `document.upload`
- Validation: JPEG, PNG or PDF; up to 10 MB
- Errors: 413 file_too_large · 415 unsupported_type

```jsonc
// request
{"file_name": "pan.jpg", "mime_type": "image/jpeg", "size_bytes": 200000, "classification": "identity"}
// response
{"data": {"file_id": "uuid-1", "upload_url": "/api/v1/files/upload/<token>", "expires_in": 300}}
```

**`PUT /files/upload/{token}`**: Send the file bytes

- Access: `document.upload`
- Validation: Same user as the token; size and real type checked while streaming
- Errors: 410 link_expired · 413 file_too_large · 415 unsupported_type

```jsonc
// request
"<binary>"
// response
{"data": {"file_id": "uuid-1", "scan_status": "pending"}}
```

**`POST /customers/{id}/documents`**: Attach an uploaded file

- Access: `document.upload`
- Validation: Aadhaar images must pass the masking check
- Errors: 422 unmasked_aadhaar

```jsonc
// request
{"document_type": "pan", "file_id": "uuid-1"}
// response
{"data": {"id": "uuid-1", "version": 1, "scan_status": "pending"}}
```

**`GET /customers/{id}/documents`**: List documents

- Access: `document.view`
- Validation: include_old=true for history
- Errors: 404 not_found

```jsonc
// response
{"data": [{"id": "uuid-1", "document_type": "pan", "version": 1, "verification_status": "pending"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /files/{id}/view-link`**: Open a private file

- Access: `document.view`
- Validation: File scanned clean; every request audited
- Errors: 409 file_not_ready

```jsonc
// request
{"purpose": "Review application"}
// response
{"data": {"url": "/api/v1/files/content/<token>", "expires_in": 60}}
```

**`GET /files/content/{token}`**: Stream a private file

- Access: `document.view`
- Validation: Same user as the token; not cacheable
- Errors: 410 link_expired

```jsonc
// response
"<binary>"
```

### 27.12 Groups

**`GET /groups`**: List groups

- Access: `group.read`
- Validation: branch_id, center_id, agent_id, status, q
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "group_code": "NWG-000001", "name": "Dummy Group", "members": 5, "status": "active"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /groups`**: Create a group

- Access: `group.write`
- Validation: Name unique in the center; date not in the future
- Errors: 409 name_in_use

```jsonc
// request
{"name": "Dummy Group", "branch_id": "uuid-1", "center_id": "uuid-1", "main_location": "Dummy Area", "formed_on": "2027-01-01", "rc_no": null, "vc_no": null}
// response
{"data": {"id": "uuid-1", "group_code": "NWG-000001"}}
```

**`GET /groups/{id}`**: Group with members and loans

- Access: `group.read`
- Validation: –
- Errors: 404 not_found

```jsonc
// response
{"data": {"id": "uuid-1", "group_code": "NWG-000001", "leader": null, "members": [], "outstanding": "0.00", "version": 1}}
```

**`PATCH /groups/{id}`**: Edit a group

- Access: `group.write`
- Validation: Cannot dissolve with active loans
- Errors: 409 active_loans

```jsonc
// request
{"photo_file_id": "uuid-1", "version": 1}
// response
{"data": {"id": "uuid-1", "version": 2}}
```

### 27.13 Group members

**`POST /groups/{id}/members`**: Add a member

- Access: `group.write`
- Validation: Customer active; not already a member
- Errors: 409 already_member

```jsonc
// request
{"customer_id": "uuid-1", "joined_on": "2027-01-01"}
// response
{"data": {"id": "uuid-1"}, "warnings": ["active_in_other_group"]}
```

**`POST /groups/{id}/members/{memberId}/leave`**: End a membership

- Access: `group.write`
- Validation: New leader required if the leader leaves
- Errors: 409 new_leader_required

```jsonc
// request
{"left_on": "2027-06-01", "reason": "Moved away", "new_leader_member_id": null}
// response
{"data": {"id": "uuid-1", "left_on": "2027-06-01"}}
```

**`PUT /groups/{id}/leader`**: Choose the leader

- Access: `group.write`
- Validation: Must be an active member of this group
- Errors: 422 not_a_member

```jsonc
// request
{"group_member_id": "uuid-1"}
// response
{"data": {"leader_member_id": "uuid-1"}}
```

### 27.14 Businesses

**`GET /customers/{id}/businesses`** **[R2]**: List a borrower’s businesses

- Access: `business.read`
- Validation: –
- Errors: 404 not_found

```jsonc
// response
{"data": [{"id": "uuid-1", "name": "Dummy Store", "business_type": "grocery_shop"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /businesses`** **[R2]**: Create a business

- Access: `business.write`
- Validation: Describe the type if other
- Errors: 422 validation_failed

```jsonc
// request
{"customer_id": "uuid-1", "name": "Dummy Store", "business_type": "grocery_shop", "owner_name": "Dummy Customer", "ownership_type": "TBD", "activity": "Retail groceries", "address": "Dummy Street", "pin_code": "641001", "started_on": "2020-04-01"}
// response
{"data": {"id": "uuid-1"}}
```

**`PATCH /businesses/{id}`** **[R2]**: Edit a business

- Access: `business.write`
- Validation: –
- Errors: 404 not_found

```jsonc
// request
{"activity": "Groceries and snacks"}
// response
{"data": {"id": "uuid-1"}}
```

**`POST /businesses/{id}/financials`** **[R2]**: Add a financial assessment

- Access: `business.write`
- Validation: Zero or more
- Errors: 422 validation_failed

```jsonc
// request
{"monthly_revenue": "60000.00", "monthly_expenses": "42000.00", "evidence_notes": "DUMMY"}
// response
{"data": {"id": "uuid-1", "estimated_profit": "18000.00"}}
```

**`POST /businesses/{id}/documents`** **[R2]**: Add a photo or licence

- Access: `business.write`
- Validation: File uploaded and owned by the caller
- Errors: 422 file_invalid

```jsonc
// request
{"document_type": "licence", "file_id": "uuid-1", "valid_until": "2028-03-31"}
// response
{"data": {"id": "uuid-1", "review_status": "pending"}}
```

### 27.15 Loan products and policies

**`GET /products`**: List products and options

- Access: `product.read`
- Validation: Agents see active products only
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "code": "GROUP", "loan_type": "group", "is_active": false, "options": {"crm_requested": {"amount": ["10000.00"], "tenure_weeks": [10]}, "legacy_form": {"amount": ["5000.00"]}}}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /products`**: Create a product

- Access: `product.manage`
- Validation: Created inactive
- Errors: 409 code_in_use

```jsonc
// request
{"organization_id": "uuid-1", "code": "GROUP", "name": "Group Loan", "loan_type": "group"}
// response
{"data": {"id": "uuid-1", "is_active": false}}
```

**`PATCH /products/{id}`**: Edit, activate or deactivate

- Access: `product.manage`
- Validation: Activation needs options and an approved policy
- Errors: 409 product_incomplete

```jsonc
// request
{"is_active": true}
// response
{"data": {"id": "uuid-1", "is_active": true}}
```

**`PUT /products/{id}/options`**: Set amounts or durations

- Access: `product.manage`
- Validation: One option set per call; sets never merge
- Errors: 422 validation_failed

```jsonc
// request
{"option_set": "crm_requested", "option_type": "amount", "values": ["10000.00", "15000.00"]}
// response
{"data": {"count": 2}}
```

**`GET /policies`**: List policy versions

- Access: `policy.manage`
- Validation: status, code
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "code": "DUMMY", "version": 1, "method": "flat", "status": "draft"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /policies`**: Draft a policy version

- Access: `policy.manage`
- Validation: No default values: every field must be sent
- Errors: 422 validation_failed

```jsonc
// request
{"code": "DUMMY", "method": "flat", "annual_rate_pct": "12.0000", "periods_per_year": 52, "processing_fee_type": "none", "allocation_order": ["penalty", "fee", "interest", "principal"], "rounding_unit": "1.00", "rounding_mode": "half_up", "holiday_rule": "no_shift"}
// response
{"data": {"id": "uuid-1", "version": 1, "status": "draft"}}
```

**`POST /policies/{id}/approve`**: Approve a policy

- Access: `policy.manage`
- Validation: Signed document; recent password or TOTP
- Errors: 422 document_required · 409 not_draft

```jsonc
// request
{"approval_document_file_id": "uuid-1", "effective_from": "2027-02-01"}
// response
{"data": {"id": "uuid-1", "status": "approved"}}
```

**`POST /policies/preview`**: Preview a schedule

- Access: `application.read`
- Validation: Saves nothing
- Errors: 404 not_found

```jsonc
// request
{"policy_id": "uuid-1", "principal": "10000.00", "tenure_weeks": 10, "first_due_date": "2027-01-11"}
// response
{"data": {"interest_total": "230.77", "total_payable": "10230.77", "effective_annual_rate_pct": "21.68", "instalments": [{"no": 1, "due_date": "2027-01-11", "principal": "999.92", "interest": "23.08", "total": "1023.00"}]}}
```

### 27.16 Applications

**`GET /applications`**: List applications

- Access: `application.read`
- Validation: status, loan_type, branch_id, center_id, agent_id, from, to
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "application_no": "NWA-2026-000001", "loan_type": "group", "requested_total": "100000.00", "status": "submitted"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /applications`**: Start a draft

- Access: `application.write`
- Validation: Group, business or neither, matching the product
- Errors: 422 option_not_allowed

```jsonc
// request
{"product_id": "uuid-1", "group_id": "uuid-1", "requested_total": "100000.00", "tenure_weeks": 50, "purpose": "Dummy purpose"}
// response
{"data": {"id": "uuid-1", "application_no": "NWA-2026-000001", "status": "draft"}}
```

An admin gives `agent_id`, or the agent who answers for the borrower or group is used; none found:
422 on `agent_id` (decision 0009).

**`GET /applications/responsible-agent`** (decision 0009): The agent a new application would belong to

- Access: `application.write`
- Validation: exactly one of customer_id, group_id; scope applies
- Errors: 404 not_found · 422 validation_failed

```jsonc
// response
{"data": {"id": "uuid-1", "full_name": "DUMMY Agent A"}}
```

**`GET /applications/{id}`**: Application detail

- Access: `application.read`
- Validation: –
- Errors: 404 not_found

```jsonc
// response
{"data": {"id": "uuid-1", "status": "draft", "members": [], "missing": [{"field": "nominee", "member_id": "uuid-1"}], "version": 1}}
```

**`PATCH /applications/{id}`**: Save draft changes

- Access: `application.write`
- Validation: Draft, or fields flagged for correction
- Errors: 409 not_editable · 409 version_conflict

```jsonc
// request
{"purpose": "New dummy purpose", "version": 1}
// response
{"data": {"id": "uuid-1", "version": 2}}
```

**`PUT /applications/{id}/members`**: Set borrowers and allocations

- Access: `application.write`
- Validation: Group borrowers must be active members. One row for other products
- Errors: 422 not_a_member

```jsonc
// request
{"members": [{"customer_id": "uuid-1", "requested_amount": "25000.00", "nominee_id": "uuid-1"}]}
// response
{"data": {"allocated": "25000.00", "requested_total": "100000.00", "difference": "75000.00"}}
```

**`POST /applications/{id}/submit`**: Submit

- Access: `application.write`
- Validation: All checks in §15.3
- Errors: 422 submission_incomplete

```jsonc
// request
{"version": 3}
// response
{"data": {"id": "uuid-1", "status": "verification_pending"}}
```

**`GET /applications/{id}/history`**: Status history

- Access: `application.read`
- Validation: –
- Errors: 404 not_found

```jsonc
// response
{"data": [{"action": "submitted", "actor": "Dummy Agent", "acted_at": "2027-01-04T11:00:00+05:30", "reason": null}], "meta": {"next_cursor": null, "total": 1}}
```

### 27.17 Verification

**`GET /verifications`**: Queue

- Access: `verification.read`
- Validation: status, type, branch_id, agent_id
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "customer_id": "uuid-1", "verification_type": "pan", "status": "manual_review", "is_mock": true}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /verifications`**: Start a check

- Access: `verification.initiate`
- Validation: Valid consent for this purpose. Returns 202; result arrives later
- Errors: 422 consent_required · 409 already_processing · 503 provider_not_configured

```jsonc
// request
{"customer_id": "uuid-1", "verification_type": "pan", "subject_document_id": "uuid-1", "consent_id": "uuid-1"}
// response
{"data": {"id": "uuid-1", "status": "processing"}}
```

**`POST /verifications/{id}/aadhaar-offline`** **[R2]**: Submit an offline credential

- Access: `verification.initiate`
- Validation: Signature checked on the server; payload never stored or logged
- Errors: 422 signature_invalid · 503 provider_not_configured

```jsonc
// request
{"method": "offline_qr", "payload": "<signed payload, processed in memory only>"}
// response
{"data": {"id": "uuid-1", "status": "verified", "masked": "XXXXXXXX0000"}}
```

**`POST /verifications/{id}/retry`**: Try again

- Access: `verification.initiate`
- Validation: Status failed or expired; consent still valid
- Errors: 409 not_retryable

```jsonc
// request
{}
// response
{"data": {"id": "uuid-1", "status": "processing", "attempt_no": 2}}
```

**`GET /verifications/{id}`**: Detail and attempts

- Access: `verification.read`
- Validation: Agents receive status only
- Errors: 404 not_found

```jsonc
// response
{"data": {"id": "uuid-1", "status": "failed", "attempts": [{"attempt_no": 1, "outcome": "timeout", "provider": "mock", "is_mock": true}]}}
```

**`POST /verifications/{id}/review`**: Decide a manual review

- Access: `verification.review`
- Validation: verified or rejected; remarks required
- Errors: 409 not_in_review

```jsonc
// request
{"decision": "verified", "remarks": "Original document seen"}
// response
{"data": {"id": "uuid-1", "status": "verified"}}
```

**`GET /verifications/{id}/credit-report`** **[R2]**: Open credit report

- Access: `credit_report.view`
- Validation: Audited
- Errors: 404 not_found · 410 report_expired

```jsonc
// response
{"data": {"score": null, "score_note": "MOCK – no real report", "active_loan_count": null, "is_mock": true}}
```

### 27.18 Approvals

**`GET /approvals/queue`**: Applications waiting

- Access: `approval.decide`
- Validation: branch_id, loan_type, sort
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"application_id": "uuid-1", "application_no": "NWA-2026-000001", "waiting_days": 1, "warnings": ["missing_bureau_check"]}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /applications/{id}/review`**: Open for review

- Access: `approval.decide`
- Validation: Status verification_completed
- Errors: 409 invalid_transition

```jsonc
// request
{}
// response
{"data": {"status": "under_review"}}
```

**`POST /applications/{id}/request-correction`**: Send back

- Access: `approval.decide`
- Validation: Reason and at least one item
- Errors: 422 reason_required

```jsonc
// request
{"reason": "Address proof unclear", "items": [{"field": "address", "member_id": "uuid-1"}]}
// response
{"data": {"status": "correction_required"}}
```

**`POST /applications/{id}/approve`**: Sanction

- Access: `approval.decide`
- Validation: Every member decided; amount not above requested; policy approved; within the approver’s limit
- Errors: 409 policy_not_approved · 409 approval_limit · 422 amount_too_high

```jsonc
// request
{"interest_policy_id": "uuid-1", "tenure_weeks": 50, "members": [{"application_member_id": "uuid-1", "decision": "approved", "sanctioned_amount": "20000.00"}, {"application_member_id": "uuid-2", "decision": "rejected", "reason": "Dummy reason"}], "remarks": "DUMMY", "version": 4}
// response
{"data": {"status": "approved", "sanctioned_total": "20000.00", "loans": [{"id": "uuid-1", "loan_no": "NWL-2026-000001", "status": "sanctioned"}]}}
```

**`POST /applications/{id}/remarks`**: Add a remark

- Access: `approval.decide`
- Validation: 1 to 2,000 characters; changes no status
- Errors: 422 validation_failed

```jsonc
// request
{"text": "DUMMY"}
// response
{"data": {"saved": true}}
```

**`POST /applications/{id}/reject`**: Reject

- Access: `approval.decide`
- Validation: Reason required
- Errors: 409 invalid_transition

```jsonc
// request
{"reason": "Dummy reason", "version": 4}
// response
{"data": {"status": "rejected"}}
```

### 27.19 Loans

**`GET /loans`**: List loans

- Access: `loan.read`
- Validation: status, loan_type, group_id, customer_id, branch_id, agent_id
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "loan_no": "NWL-2026-000001", "customer": "Dummy Customer", "status": "active", "principal_outstanding": "9000.08", "days_overdue": 0}], "meta": {"next_cursor": null, "total": 1}}
```

**`GET /loans/{id}`**: Loan with balances

- Access: `loan.read`
- Validation: –
- Errors: 404 not_found

```jsonc
// response
{"data": {"id": "uuid-1", "sanctioned_amount": "10000.00", "disbursed_amount": "10000.00", "balances": {"principal": "9000.08", "interest_due": "0.00", "fees_due": "0.00", "penalty_due": "0.00", "advance": "0.00"}, "next_due": {"date": "2027-01-18", "amount": "1023.00"}}}
```

**`GET /loans/{id}/ledger`**: Ledger entries

- Access: `loan.read`
- Validation: from, to, cursor
- Errors: 404 not_found

```jsonc
// response
{"data": [{"id": 1, "value_date": "2027-01-04", "entry_type": "disbursement", "component": "principal", "debit": "10000.00", "credit": "0.00"}], "meta": {"next_cursor": null, "total": 1}}
```

**`GET /loans/{id}/closure-quote`**: Amount to close today

- Access: `loan.read`
- Validation: Needs a prepayment policy
- Errors: 409 policy_tbd

```jsonc
// response
{"data": {"as_of": "2027-02-01", "total": "6000.32", "policy_version": 1}}
```

### 27.20 Disbursements

**`GET /disbursements`**: List

- Access: `disbursement.read`
- Validation: status, branch_id, group_id, from, to. Agents see status only
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "disbursement_no": "NWD-2026-000001", "loan_id": "uuid-1", "net_amount": "10000.00", "status": "pending"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /disbursements`**: Prepare

- Access: `disbursement.prepare`
- Validation: Loan sanctioned; documents signed; net + deductions = approved
- Errors: 409 live_disbursement_exists · 422 documents_unsigned

```jsonc
// request
{"loan_id": "uuid-1", "net_amount": "10000.00", "deductions": [], "payment_method": "bank_transfer", "bank_account_id": "uuid-1", "beneficiary_name": "Dummy Customer"}
// response
{"data": {"id": "uuid-1", "disbursement_no": "NWD-2026-000001", "status": "pending"}}
```

**`POST /disbursements/{id}/authorise`**: Authorise

- Access: `disbursement.authorise`
- Validation: Recent password or TOTP; a different person if that setting is on
- Errors: 403 same_person · 403 reauth_required

```jsonc
// request
{"confirm_amount": "10000.00"}
// response
{"data": {"id": "uuid-1", "status": "processing"}}
```

**`POST /disbursements/{id}/result`**: Record the result

- Access: `disbursement.prepare`
- Validation: Success needs a unique reference and evidence; failure needs a reason. Idempotency-Key required
- Errors: 422 evidence_required · 409 reference_in_use

```jsonc
// request
{"result": "successful", "transaction_reference": "DUMMY-UTR-0001", "evidence_file_id": "uuid-1", "occurred_at": "2027-01-04T12:00:00+05:30", "first_due_date": "2027-01-11"}
// response
{"data": {"id": "uuid-1", "status": "successful", "loan_status": "active", "schedule_id": "uuid-1"}}
```

**`POST /disbursements/{id}/reverse`**: Reverse

- Access: `disbursement.authorise`
- Validation: Only before any repayment
- Errors: 409 repayments_exist

```jsonc
// request
{"reason": "Returned by bank", "evidence_file_id": "uuid-1"}
// response
{"data": {"id": "uuid-1", "status": "reversed", "loan_status": "cancelled"}}
```

### 27.21 Repayment schedules

**`GET /loans/{id}/schedule`**: Current or past schedule

- Access: `loan.read`
- Validation: version
- Errors: 404 not_found

```jsonc
// response
{"data": {"version_no": 1, "instalments": [{"no": 1, "due_date": "2027-01-11", "principal_due": "999.92", "interest_due": "23.08", "paid": "1023.00", "status": "paid"}]}}
```

**`POST /loans/{id}/schedule/revise`** **[R2]**: Create a new version

- Access: `schedule.revise`
- Validation: Rescheduling must be allowed by policy
- Errors: 409 policy_tbd

```jsonc
// request
{"reason": "Dummy reason", "first_due_date": "2027-02-08", "remaining_weeks": 8}
// response
{"data": {"version_no": 2}}
```

### 27.22 Collections

**`GET /collections/due`**: Who is due

- Access: `collection.read`
- Validation: date (default today), group_id, agent_id, loan_type
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"loan_id": "uuid-1", "customer": "Dummy Customer", "group": "Dummy Group", "due_today": "1023.00", "arrears": "0.00", "instalment_no": 2}], "meta": {"next_cursor": null, "total": 1}}
```

**`GET /collections/groups/{groupId}/sheet`**: Group sheet

- Access: `collection.read`
- Validation: date
- Errors: 404 not_found

```jsonc
// response
{"data": {"group_code": "NWG-000001", "week": 2, "total_due": "2500.00", "members": [{"loan_id": "uuid-1", "name": "Member 01", "due": "500.00", "paid": "0.00", "status": "due_today"}]}}
```

**`POST /collections`**: Record one payment

- Access: `collection.record`
- Validation: Idempotency-Key required; loan active; reference for non-cash; excess follows policy
- Errors: 409 loan_not_active · 422 amount_exceeds_due · 422 reference_required

```jsonc
// request
{"client_uuid": "uuid-1", "loan_id": "uuid-1", "amount": "1023.00", "payment_mode": "cash", "collected_at": "2027-01-11T10:30:00+05:30"}
// response
{"data": {"payment_id": "uuid-1", "payment_no": "NWP-2026-000001", "status": "posted", "receipt_no": "NWR-BR01-2026-000001", "allocations": [{"component": "interest", "amount": "23.08"}, {"component": "principal", "amount": "999.92"}], "principal_outstanding": "9000.08"}}
```

**`POST /collections/group`**: Record a group sheet

- Access: `collection.record`
- Validation: Line total must equal confirmed_total; each line posts separately. Returns 207 if some fail
- Errors: 422 total_mismatch

```jsonc
// request
{"batch_id": "uuid-1", "group_id": "uuid-1", "collected_at": "2027-01-11T10:30:00+05:30", "confirmed_total": "1800.00", "lines": [{"client_uuid": "uuid-1", "loan_id": "uuid-1", "amount": "500.00", "payment_mode": "cash", "paid_through_leader": false}]}
// response
{"data": {"posted": 4, "failed": 0, "results": [{"loan_id": "uuid-1", "status": "posted", "receipt_no": "NWR-BR01-2026-000002"}]}}
```

**`GET /collections`**: List payments

- Access: `collection.read`
- Validation: from, to, agent_id, loan_id, mode, status
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"payment_no": "NWP-2026-000001", "amount": "1023.00", "payment_mode": "cash", "status": "posted"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /collections/{id}/confirm`**: Confirm or reject UPI or bank

- Access: `collection.confirm`
- Validation: posted or rejected; status pending_confirmation
- Errors: 409 not_pending

```jsonc
// request
{"decision": "posted", "remarks": "Seen on statement"}
// response
{"data": {"id": "uuid-1", "status": "posted", "receipt_no": "NWR-BR01-2026-000003"}}
```

**`POST /collections/{id}/reversal-requests`**: Ask for a reversal

- Access: `reversal.request`
- Validation: Payment posted; no open request
- Errors: 409 reversal_open

```jsonc
// request
{"reason": "Entered on the wrong loan", "evidence_file_id": null}
// response
{"data": {"id": "uuid-1", "status": "requested"}}
```

**`POST /reversal-requests/{id}/decide`**: Decide a reversal

- Access: `reversal.decide`
- Validation: Not the requester
- Errors: 403 same_person

```jsonc
// request
{"decision": "approved", "remarks": "Checked"}
// response
{"data": {"id": "uuid-1", "status": "approved", "payment_status": "reversed"}}
```

**`POST /cash-handovers`** **[R2]**: Submit the day’s cash

- Access: `handover.submit`
- Validation: One per agent per day; nothing unsynced
- Errors: 409 already_submitted

```jsonc
// request
{"business_date": "2027-01-11", "declared_cash": "1800.00"}
// response
{"data": {"id": "uuid-1", "expected_cash": "1800.00", "status": "submitted"}}
```

**`POST /cash-handovers/{id}/close`** **[R2]**: Accept or dispute

- Access: `handover.accept`
- Validation: Remarks required if there is a difference
- Errors: 422 remarks_required

```jsonc
// request
{"counted_cash": "1800.00", "decision": "accepted"}
// response
{"data": {"id": "uuid-1", "variance": "0.00", "status": "accepted"}}
```

### 27.23 Receipts

**`GET /receipts/{receiptNo}`**: Receipt detail

- Access: `collection.read`
- Validation: –
- Errors: 404 not_found

```jsonc
// response
{"data": {"receipt_no": "NWR-BR01-2026-000001", "amount": "1023.00", "outstanding_after": "9000.08", "voided_at": null}}
```

**`POST /receipts/{receiptNo}/print-link`**: PDF link

- Access: `collection.read`
- Validation: Reprints are marked DUPLICATE
- Errors: 409 document_not_ready

```jsonc
// request
{"duplicate": true}
// response
{"data": {"url": "/api/v1/files/content/<token>", "expires_in": 60}}
```

### 27.24 Overdue and follow-ups

**`GET /overdue`**: Overdue loans

- Access: `overdue.read`
- Validation: band, agent_id, branch_id, center_id, pin_code
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"loan_id": "uuid-1", "customer": "Dummy Customer", "days_overdue": 7, "overdue_amount": "1023.00", "outstanding": "9000.08", "band": "1-7"}], "meta": {"next_cursor": null, "total": 1}}
```

**`GET /overdue/summary`**: Ageing totals

- Access: `overdue.read`
- Validation: group_by: agent, branch, center or location
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"band": "1-7", "loans": 1, "amount": "1023.00"}]}
```

**`GET /loans/{id}/followups`**: Contact history

- Access: `overdue.read`
- Validation: –
- Errors: 404 not_found

```jsonc
// response
{"data": [{"channel": "meeting", "outcome": "promise_to_pay", "promised_date": "2027-01-25"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /followups`**: Record a contact

- Access: `followup.write`
- Validation: Promise needs a date; outside contact hours needs a reason
- Errors: 422 outside_contact_hours

```jsonc
// request
{"loan_id": "uuid-1", "channel": "meeting", "contacted_at": "2027-01-18T11:00:00+05:30", "outcome": "promise_to_pay", "promised_amount": "1023.00", "promised_date": "2027-01-25"}
// response
{"data": {"id": "uuid-1"}}
```

**`POST /grievances`** **[R2]**: Log a complaint

- Access: `grievance.write`
- Validation: Description required
- Errors: 422 validation_failed

```jsonc
// request
{"customer_id": "uuid-1", "loan_id": "uuid-1", "category": "service", "description": "DUMMY"}
// response
{"data": {"id": "uuid-1", "grievance_no": "NWC-G-000001"}}
```

**`GET /grievances`** **[R2]**: List complaints

- Access: `grievance.manage`
- Validation: status, category, branch_id
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "grievance_no": "NWC-G-000001", "category": "service", "status": "open"}], "meta": {"next_cursor": null, "total": 1}}
```

**`PATCH /grievances/{id}`** **[R2]**: Update a complaint

- Access: `grievance.manage`
- Validation: Resolution required to resolve
- Errors: 422 resolution_required

```jsonc
// request
{"status": "resolved", "resolution": "DUMMY"}
// response
{"data": {"id": "uuid-1", "status": "resolved"}}
```

### 27.25 Dashboard and reports

**`GET /dashboard/summary`**: KPI values

- Access: `dashboard.view`
- Validation: The six filters in §6.3
- Errors: 422 range_too_long

```jsonc
// response
{"data": {"as_of": "2027-01-11T11:00:00+05:30", "collection_target_today": "0.00", "collected_today": "0.00", "principal_outstanding": "0.00"}}
```

**`GET /dashboard/charts/{chart}`** **[R2]**: Chart series

- Access: `dashboard.view`
- Validation: chart from the list in §6.2
- Errors: 404 unknown_chart

```jsonc
// response
{"data": {"labels": ["2027-01-11"], "series": [{"name": "Collected", "values": ["0.00"]}]}}
```

**`GET /reports/{code}`**: Run a report on screen

- Access: `report.run`
- Validation: Filters in §22.2
- Errors: 404 unknown_report

```jsonc
// response
{"data": {"rows": [], "totals": {}, "reconciliation": {"matches": true, "difference": "0.00"}}}
```

**`POST /reports/{code}/export`**: Export PDF or Excel

- Access: `report.run`
- Validation: format pdf or xlsx. Returns 202
- Errors: 409 does_not_reconcile

```jsonc
// request
{"format": "xlsx", "filters": {"from": "2027-01-01", "to": "2027-01-31"}}
// response
{"data": {"job_id": "uuid-1", "status": "queued"}}
```

**`GET /jobs/{id}`**: Check a background job

- Access: Signed in
- Validation: Own jobs only
- Errors: 404 not_found

```jsonc
// response
{"data": {"id": "uuid-1", "status": "ready", "download_url": "/api/v1/files/content/<token>"}}
```

### 27.26 Documents and templates

**`GET /templates`** **[R2]**: List template versions

- Access: `template.manage`
- Validation: code, status
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": "uuid-1", "code": "TAMIL_UNDERTAKING", "version": 1, "status": "draft"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /templates`** **[R2]**: Create a draft version

- Access: `template.manage`
- Validation: HTML cleaned; scripts and external links refused
- Errors: 422 unsafe_html

```jsonc
// request
{"code": "SANCTION_LETTER", "name": "Dummy", "language": "ta_en", "html_body": "<p>{{customer.full_name}}</p>", "css_body": "", "field_schema": {}, "page_setup": {"size": "A4"}}
// response
{"data": {"id": "uuid-1", "version": 1, "status": "draft"}}
```

**`POST /templates/{id}/preview`** **[R2]**: Preview with dummy data

- Access: `template.manage`
- Validation: Watermarked
- Errors: 422 unknown_field

```jsonc
// request
{}
// response
{"data": {"html": "<p>Dummy Customer</p>"}}
```

**`POST /templates/{id}/activate`**: Activate

- Access: `template.manage`
- Validation: No PENDING text; undertaking needs confirmation and source scan
- Errors: 422 pending_text · 422 confirmation_required

```jsonc
// request
{"source_file_id": "uuid-1", "legal_text_confirmed_by": "TBD"}
// response
{"data": {"id": "uuid-1", "status": "active"}}
```

**`POST /documents/generate`**: Generate documents

- Access: `generated_document.create`
- Validation: Template active; record complete. Returns 202
- Errors: 409 template_not_active

```jsonc
// request
{"template_code": "INCOME_GEN_APPLICATION", "application_id": "uuid-1", "application_member_id": "uuid-1"}
// response
{"data": {"document_id": "uuid-1", "status": "queued"}}
```

**`GET /documents/{id}`**: Document status and link

- Access: `generated_document.create`
- Validation: Scope of the linked record applies
- Errors: 404 not_found

```jsonc
// response
{"data": {"id": "uuid-1", "status": "ready", "url": "/api/v1/files/content/<token>", "expires_in": 60}}
```

**`POST /documents/{id}/signed-copies`**: Upload a signed copy

- Access: `document.upload`
- Validation: digital refused until enabled
- Errors: 422 method_not_enabled

```jsonc
// request
{"signer_role": "borrower", "signer_name": "Dummy Customer", "signature_method": "ink", "file_id": "uuid-1", "signed_on": "2027-01-04"}
// response
{"data": {"id": "uuid-1"}}
```

### 27.27 Notifications

**`GET /notifications`**: My notifications

- Access: `notification.read`
- Validation: unread
- Errors: 401 unauthenticated

```jsonc
// response
{"data": [{"id": "uuid-1", "template_code": "CORRECTION_REQUIRED", "read_at": null}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /notifications/{id}/read`**: Mark as read

- Access: `notification.read`
- Validation: Own only
- Errors: 404 not_found

```jsonc
// request
{}
// response
{"data": {"id": "uuid-1", "read_at": "2027-01-04T10:00:00+05:30"}}
```

### 27.28 Settings and audit logs

**`GET /settings`**: List settings

- Access: `settings.manage`
- Validation: –
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"key": "offline_collection_enabled", "value": false, "is_confirmed": false, "question_ref": "Q-44"}], "meta": {"next_cursor": null, "total": 1}}
```

**`PUT /settings/{key}`**: Change a setting

- Access: `settings.manage`
- Validation: Known key; right type; reason required
- Errors: 422 wrong_type

```jsonc
// request
{"value": false, "is_confirmed": true, "reason": "Company decision dated DUMMY"}
// response
{"data": {"key": "offline_collection_enabled", "is_confirmed": true}}
```

**`PATCH /organizations/{id}`**: Edit legal entity details

- Access: `settings.manage`
- Validation: Setting is_lender needs a confirmed entity type
- Errors: 422 entity_unconfirmed

```jsonc
// request
{"legal_name": "TBD", "entity_type": "unconfirmed", "is_lender": false}
// response
{"data": {"id": "uuid-1"}}
```

**`PUT /holidays/{year}`**: Set the holiday calendar

- Access: `settings.manage`
- Validation: Applies to new schedules only
- Errors: 422 validation_failed

```jsonc
// request
{"branch_id": null, "dates": [{"date": "2027-01-15", "name": "DUMMY"}]}
// response
{"data": {"count": 1}}
```

**`GET /drive-copies`** **[R2]**: Google Drive copy status

- Access: `settings.manage`
- Validation: status
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"file_id": "uuid-1", "status": "failed", "attempts": 3, "last_error": "quota"}], "meta": {"next_cursor": null, "total": 1}}
```

**`POST /drive-copies/{id}/retry`** **[R2]**: Retry a failed copy

- Access: `settings.manage`
- Validation: Status failed
- Errors: 409 not_failed

```jsonc
// request
{}
// response
{"data": {"status": "queued"}}
```

**`GET /system/health`**: Backup age, disks, queue and Drive

- Access: `settings.manage`
- Validation: –
- Errors: 403 forbidden

```jsonc
// response
{"data": {"last_full_backup_at": "2027-01-11T02:10:00+05:30", "last_wal_copy_at": "2027-01-11T10:55:00+05:30", "second_disk": "ok", "failed_jobs": 0}}
```

**`GET /audit-logs`**: Search the audit log

- Access: `audit.read`
- Validation: actor_id, entity_type, entity_id, action, from, to. Read-only
- Errors: 403 forbidden

```jsonc
// response
{"data": [{"id": 1, "actor": "Dummy Admin", "action": "policy.approve", "entity_type": "interest_policy", "occurred_at": "2027-01-04T10:00:00+05:30"}], "meta": {"next_cursor": null, "total": 1}}
```

---

# 28. UI/UX Specifications

## 28.1 Direction

Modern, clean, trustworthy, premium but practical. Light neutral background, one restrained teal, clear type, consistent spacing. No heavy gradients, glass effects, decorative animation, crowded tables or rainbow dashboards. **[C]**

| Token | Value | Use |
|---|---|---|
| Background | `#F7F8F8` | Page |
| Surface | `#FFFFFF` | Cards, tables, forms |
| Border | `#DDE2E2` | Dividers and card edges |
| Text | `#17201F` | Main text |
| Muted text | `#586664` | Labels |
| Primary | `#0F6B66` | Main button, active menu, links |
| Primary soft | `#E5F1F0` | Selected rows |
| Success | `#1E7A46` | Paid, verified |
| Warning | `#8F5B00` | Partial, manual review |
| Danger | `#B3261E` | Overdue, failed, rejected |
| Info | `#2A5FA5` | Processing |
| Font | Inter with Noto Sans Tamil | Tabular numbers for money |
| Text sizes | 13, 15, 17, 22, 32 px | Body 15 desktop, 17 phone (decision 0008; was 12–28, body 14/16) |
| Spacing | 4, 8, 12, 16, 24, 32 px | |
| Corners | 16 px cards, 12 px inputs, pill buttons and badges | Cards also carry a soft shadow (decision 0008; was 8 px) |

Only one main button per screen. Amounts are right-aligned. Status is always text plus color, never color alone.

## 28.2 Status badges

| Color | Statuses |
|---|---|
| Grey | Draft, Not Submitted, Upcoming, Expired |
| Blue | Submitted, Pending, Processing, Under Review, Sanctioned |
| Green | Verified, Approved, Successful, Paid, Active, Closed |
| Amber | Verification Pending, Manual Review, Correction Required, Partially Paid, Due Today |
| Red | Failed, Rejected, Overdue, Reversed |

## 28.3 Shared page behaviour

Every page follows this unless §28.5 says otherwise.

| Part | Standard |
|---|---|
| Sidebar | 240 px, collapses to icons below 1200 px, becomes a drawer below 768 px. Agents on phones use the bottom bar |
| Header | Page title, breadcrumb, search, notifications, user menu |
| Filters | One row above the content; on phones, a "Filters" sheet with a count of active ones |
| Tables | Sticky header, 50 rows, sortable, column picker on desktop. On phones each row becomes a card |
| Forms | Labels above fields, required marked, errors beside the field and summarised at the top |
| Empty | Says why it is empty and gives the next step |
| Loading | Skeleton shapes matching the layout; buttons show progress and cannot be pressed twice |
| Error | Plain message, Retry button, request ID. Typed data is never lost |
| Modals | Short confirmations only. Long work gets its own page |
| Confirmation | Money and irreversible actions restate the amount, person and effect |
| Accessibility | WCAG 2.1 AA: keyboard use, visible focus, 4.5:1 contrast, 44 px touch targets |

## 28.4 Reusable components

`AppShell` · `PageHeader` · `FilterBar` · `KpiCard` · `DataTable` · `RecordCard` · `StatusBadge` · `MoneyText` · `MoneyInput` (Indian grouping) · `DateField` · `Stepper` · `CustomerPicker` · `MemberCard` · `DocumentUploader` (camera, compression, Aadhaar masking) · `ConsentPanel` · `VerificationRow` · `AllocationTable` · `ScheduleTable` · `LedgerTable` · `CollectionSheet` · `ConfirmAmountDialog` · `ReasonDialog` · `ReauthDialog` · `Timeline` · `DocumentPreview` · `EmptyState` · `ErrorState` · `OfflineBanner` · `DummyDataBanner` · `MockBadge` · `UnconfirmedBadge`

## 28.5 Page specifications

The sidebar and header are standard on every page and not repeated.

| Page | Layout and cards | Table or form | Filters | Actions and modals | Empty, loading, error | Phone |
|---|---|---|---|---|---|---|
| Login | Centered card, company name | Identifier, password, then TOTP | – | Sign in, reset password | Same message for any wrong detail; lock message shows the wait | Full width |
| Admin dashboard | 4 money KPIs, smaller KPIs, charts, work list | 9 widget tables | All six | KPI opens its list | A failed widget shows its own retry; others stay | KPIs in 2 columns, charts stacked |
| Agent dashboard | Progress bar, two main buttons | Due and overdue lists | Date | New sale, Collect | "No dues today" with upcoming dues | Designed for phone first |
| Verification queue | Counts by status | Customer, type, status, age, attempts | Type, status, branch, agent | Start, retry, open | "Nothing waiting" | Cards |
| Verification detail | Document left, data right | Attempts timeline | – | Verify or reject with remarks | Provider errors explained simply | Document on top |
| Customer list | Count and new button | ID, name, phone, center, agent, active loans, overdue | Branch, center, agent, status | Register, export | "No match. Register new customer?" | Cards with call button |
| Customer registration | Sectioned form, progress at the side | §9.3 | – | Save draft, continue; duplicate warning | Autosave state always shown | One section per screen |
| Customer profile | Summary header, 8 tabs | Tab tables | Per tab | Edit, new loan, reveal with reason | Missing items listed | Tabs scroll sideways |
| Duplicate review | Two records side by side | Field comparison | Match strength | Merge, not a duplicate | "No duplicates to review" | Desktop recommended |
| Group list and detail | Group header, member cards | Members, loans, collections | Center, status, agent | Add member, change leader | "Add the first member" | Cards |
| Product choice | Three large cards | – | – | Select one | Inactive product explains why | Stacked |
| Group wizard | 5-step stepper | §10 | – | Back, save, next; remove-member confirm | Resumes where left | Wireframe below |
| Individual and business wizards | 6-step stepper | §11, §12 | – | Same | Same | Same |
| Application list | Tabs by status | Number, product, borrower or group, amount, status, age | Status, type, branch, agent, date | Open, continue draft | "Start a sale" | Cards |
| Approval workspace | Three columns: list, evidence, decision | Members with sanction inputs | Queue filters | Approve, correct, reject with reason | Warnings at the top, not hidden | Stacked; decision bar fixed |
| Disbursement | Tabs: prepare, authorise, results, failed | Loan, borrower, amount, method, status | Branch, status, date, group | Prepare, authorise with amount re-entry, record result | "Nothing to disburse" | Read-only on phone |
| Today's collections | Due, collected and remaining | Groups and individuals | Date, agent, center | Open sheet, record payment | "No dues" | Agent home flow |
| Group collection sheet | Group header, running total | Member table | Date | Fill dues, save with total check | Failed lines stay, marked in red | Wireframe below |
| Single payment | Loan summary, amount, mode | §19.4 | – | Save, view receipt | If the result is unknown, checks before allowing a retry | Number keypad |
| Confirm payments | Pending UPI and bank | Reference, amount, agent, age | Mode, agent | Confirm, reject | "All confirmed" | Cards |
| Reversals | Requests | Payment, reason, requester | Status | Approve, reject | "No requests" | Cards |
| Cash handover | Expected, declared, counted | Payment list | Date, agent | Submit, accept, dispute | Shows unsynced items first | Form |
| Overdue | Ageing bar, totals | §20.1 | Band, agent, branch, center, location | Record follow-up, call | "No overdue accounts" | Cards by days overdue |
| Agents | Summary | Name, code, branch, accounts, efficiency, overdue | Branch, status | Create, assign, deactivate checklist | "Add the first agent" | Cards |
| Assignments | Agents left, accounts right | Select and move | Branch, center | Reassign with reason | Shows unassigned accounts | Desktop recommended |
| Reports | Grouped library | Viewer with totals and check | §22.2 | PDF, Excel | "No data for these filters"; reconciliation banner | View and download only |
| Settings | Left sub-menu | One form or table per section | – | Save with reason, approve policy | `UnconfirmedBadge` links to the question | Desktop recommended |
| Templates | List and live preview | HTML, fields, versions | Code, status | Preview, activate | Lists unknown fields | Desktop only |
| Audit log | Timeline | Who, what, when, before and after | Actor, record, date | Export | "No matching activity" | Cards |
| Profile | Details, security | Sessions list | – | Change password, MFA, sign out device | – | Standard |

## 28.6 Wireframes

```text
GROUP WIZARD, STEP 3 (phone)            GROUP COLLECTION SHEET (phone)
+------------------------------+        +------------------------------+
| <  New group loan    Saved   |        | <  Dummy Group    Week 4     |
| (1)--(2)--(3)--( )--( )      |        | Due 2,500    11-01-2027      |
| Members 3 of 5               |        +------------------------------+
| Allocated 70,000 / 1,00,000  |        | Member 01   Due 500          |
+------------------------------+        |   [ 500 ]  Cash v    Paid    |
| [photo] Member 01   (Leader) |        | Member 02   Due 500          |
| 25,000        Complete     > |        |   [ 500 ]  Cash v    Paid    |
+------------------------------+        | Member 03   Due 500          |
| [photo] Member 02            |        |   [ 300 ]  Cash v    Partial |
| 25,000   Missing: nominee  > |        | Member 04   Due 500          |
+------------------------------+        |   [   0 ]  Reason v  Unpaid  |
| [photo] Member 03            |        | Member 05   Due 500          |
| 20,000        Complete     > |        |   [ 500 ]  Cash v    Paid    |
+------------------------------+        +------------------------------+
| [+ Add member]               |        | Counted total      1,800     |
| [Back]              [Next]   |        | [      Save 4 payments     ] |
+------------------------------+        +------------------------------+

APPROVAL WORKSPACE (desktop)
+---------------+--------------------------------------+---------------------+
| Queue     (n) | NWA-2026-000001  Group  1,00,000     | Decision            |
| > NWA-...001  | ! Member 03: credit check expired    | Policy   [v]        |
|   NWA-...002  | [Members][Income][Checks][Docs][Log] | Weeks    [v]        |
|   NWA-...003  | Member 01  25,000  Verified          | Member 01 [25,000]  |
|               | Member 02  25,000  Verified          | Member 02 [20,000]  |
|               | Member 03  20,000  Expired           | Sanction total      |
|               | [ document viewer ]                  | [Approve]           |
|               |                                      | Correct  |  Reject  |
+---------------+--------------------------------------+---------------------+
```

## 28.7 Words on screen

- Buttons say what happens: "Approve and create 4 loans", not "Submit".
- Errors say what to do: "Allocations are ₹5,000 short of the group total."
- Tamil screen text is written by a Tamil speaker and checked by the company, not machine-translated.

---

# 29. Security

## 29.1 Data classes

| Class | Examples | Protection |
|---|---|---|
| Restricted | PAN, bank account, credit reports, identity images, religion, caste | Field encryption or separate storage, special permission, every view logged |
| Confidential | Name, phone, address, income, loans | Permission and scope |
| Internal | Products, templates, branch data | Login |
| Prohibited | Full Aadhaar number, biometrics, OTPs, UPI PINs, card data | Never stored |

## 29.2 Controls

| Area | Control |
|---|---|
| Passwords | Argon2id, breached-password check, no forced periodic change |
| MFA | TOTP required for admins |
| Sessions | Server-side, revocable, hashed tokens, secure cookies |
| Authorization | Guard on every endpoint; endpoints without a declared permission fail the build |
| Scope | Central filter; 404 outside scope |
| Encryption in transit | TLS 1.2 or later, HSTS; TLS to the database |
| Encryption at rest | Full-disk encryption on both disks, and encrypted backups. PAN and bank numbers also use AES-256-GCM in the application, with keys in Docker secrets readable only by root, and a `key_version` for rotation |
| Search on encrypted values | HMAC-SHA-256 blind index with a separate key. Never used for Aadhaar |
| Files | Stored outside any web folder, random names, type checked by content, size limit, virus scan, re-encoded images, location data removed from photos |
| Signed links | Made and checked by our own API: 60 seconds to view, 5 minutes to upload. Links are never saved in logs or messages |
| Input | Zod validation, length limits, unknown fields refused |
| SQL injection | Parameterised queries only; lint rule against string-built SQL |
| XSS | React escaping, strict Content Security Policy, cleaned template HTML, sandboxed previews |
| CSRF | `SameSite=Strict` plus token |
| Secrets | Docker secret files, root only, with an offline copy. Never in Git or the frontend; scanned in CI |
| Rate limits | §27.2, plus firewall rules |
| Logging | Structured, with automatic masking of 12-digit numbers, PAN, account numbers and phones |
| Audit | Append-only, covering logins, views of restricted data, changes, exports, approvals and money |
| Dependencies | Lockfile, automated scanning, monthly updates |
| Admin access | Named accounts with SSH keys, through the tunnel with an access policy. No shared password, logged |
| Agent phones | Screen lock required; minimum cached data; remote sign-out |

## 29.3 Threats to plan for

| Threat | Response |
|---|---|
| Agent pockets cash and records nothing | Borrower receives a receipt and message for every payment, loan card, daily handover, random borrower checks |
| Agent creates fake borrowers | Verification, photo, bank name match, agent-created and admin-approved split |
| One admin approves and pays a friend | Separate-person setting, alerts, audit review **[Q-64]** |
| Stolen phone | Short sessions, remote sign-out, little stored data |
| Data sold by staff | Scope, export logging, alerts for unusual volumes |
| Edited UPI screenshot | Confirm against the bank statement only |
| Office computer stolen | Full-disk encryption, locked room, sign out all sessions, change keys, restore elsewhere |
| Fire, flood or ransomware in the office | Encrypted copies in Drive that the office computer cannot read, with Drive version history and a quarterly offline copy |
| Someone shares the Drive folder | Backups there are unreadable; readable copies hold no identity documents; monthly sharing review |
| Database administrator changes a balance | Separate owner account, append-only tables, nightly reconciliation, off-site backups |

## 29.4 Retention and deletion

| Data | Proposed period | Reason |
|---|---|---|
| Loans, ledger, receipts, books | At least 8 years after the last transaction, longer during a dispute | Tamil Nadu rules, if they apply. Other laws may need longer **[Q-63]** |
| Audit logs | Same as financial records | Evidence |
| Identity documents | While a lawful need exists **[Q-63]** | KYC rules depend on the lender |
| Credit reports | As the bureau agreement allows | Contract |
| Offline Aadhaar data | Deleted when consent is withdrawn or the purpose ends | UIDAI |
| Rejected applications | TBD **[Q-63]** | Privacy |
| Session and technical logs | 180 days to 1 year, to be confirmed | Security rules |

Deletion needs admin approval, and leaves a record of what was deleted and why, without the data itself. A borrower's deletion request does not remove records the law requires.

## 29.5 Incident response

1. **Detect:** alerts, staff report, or provider notice.
2. **Contain:** revoke sessions and keys, block access, keep evidence.
3. **Assess:** whose data, what kind, how many people.
4. **Notify:** the named incident lead decides with a lawyer. CERT-In's 2022 directions require reporting certain incidents within six hours. The DPDP Rules require telling affected people and the Data Protection Board without delay, with details to the Board within 72 hours, once those rules are in force (§30.5). Also check RBI, bureau and UIDAI terms.
5. **Recover:** fix, restore, reset credentials.
6. **Learn:** write-up within two weeks.

Named people for each role are needed before launch **[Q-04]**.

---

# 30. Regulatory Compliance

> Research as of 18 December 2026. **Not legal advice.** Sources are in Appendix B. Nothing here states that New Win holds any licence.

## 30.1 Everything depends on who the lender is

| If the lender is... | Main consequences |
|---|---|
| **NBFC-MFI**, registered with RBI | RBI's full NBFC directions apply: microfinance, conduct, KYC, credit reporting, outsourcing. At least 60% of assets in microfinance loans. Registration under the Tamil Nadu Act is not required, but its coercive-recovery provisions apply |
| **Another NBFC** | RBI directions apply. The same point on Tamil Nadu |
| **Section 8 company** using the RBI exemption | May be exempt from RBI registration only if it meets *all* the conditions in §30.2. Because it would not be RBI-registered, **the Tamil Nadu registration duty probably applies** |
| **Trust, society, partnership or individual** | No RBI exemption has been found that fits. Needs legal advice before any lending. Tamil Nadu law probably applies, and possibly the Tamil Nadu Money-Lenders Act, 1957 |
| **Agent for another lender** (lending service provider) | The partner bank or NBFC is the lender. It carries RBI duties and passes them on by contract. Documents must name that lender. Outsourcing, agent conduct and possibly digital lending rules apply |

**Do not assume New Win is an NBFC-MFI. [Q-11 to Q-15]**

## 30.2 RBI rules: the references in the brief have changed

On 28 November 2025 RBI reissued most of its rules as consolidated directions by type of lender. The two directions named in the brief must be read through their replacements:

| Named in the brief | Where the NBFC rules now sit |
|---|---|
| Microfinance Loans Directions, 2022 | NBFC Credit Facilities Directions, 2025 (Chapter V), NBFC Microfinance Institution Directions, 2025, and NBFC Responsible Business Conduct Directions, 2025 |
| Digital Lending Directions, 2025 | NBFC Credit Facilities Directions, 2025 (Chapter III) |

These have already been amended in 2026. Check the current versions before launch.

**Main microfinance rules for NBFCs that are covered**

| Rule | CRM support |
|---|---|
| A microfinance loan is collateral-free, to a household with annual income up to ₹3,00,000 | `income_assessments`; warning above the limit |
| Household means husband, wife and unmarried children | Definition shown beside the family form |
| Monthly repayments on all loans may not exceed 50% of monthly household income | Obligation ratio at approval |
| Income must be assessed by a board-approved method | Assessment with evidence notes |
| Household income is reported to credit bureaus | Export, if a member |
| No prepayment charge; late charges only on the overdue amount | Policy checks |
| Loan card with pricing, terms, repayments and grievance contact, in a language the borrower understands | `LOAN_CARD` template |
| Recovery at an agreed place. Home or workplace visits only after two missed appointments in a row | §20.4 |
| No recovery calls before 9 a.m. or after 6 p.m. | Enforced |

**Section 8 exemption.** RBI's Registration, Exemptions and Scale Based Regulation Directions, 2025 (paragraph 51) exempt an NBFC from registration if it meets all four conditions:

1. it gives **only** microfinance loans, and the household's monthly loan obligations stay within 50% of monthly income;
2. it is licensed under Section 8 of the Companies Act, 2013 (or Section 25 of the 1956 Act);
3. it takes no public deposits;
4. its assets are below ₹100 crore.

Consequences if New Win relies on this: a business loan outside the microfinance definition, or a deposit product, could break the exemption **[Q-13, Q-20, Q-21]**.

**Digital lending.** These rules concern lending that is largely remote and automated through apps. An agent-led, paper-and-cash process may be outside them, but that changes if onboarding, approval or repayment moves online, or if New Win works as a service provider for a regulated lender. Get an opinion before adding digital repayment or a borrower app **[Q-14]**.

## 30.3 Tamil Nadu Money Lending Entities (Prevention of Coercive Actions) Act, 2025

**This law was not in the brief. It may be the most urgent item in this document.**

| Topic | What the Act and Rules say | CRM support |
|---|---|---|
| In force | 19 November 2025, with its Rules | – |
| Who | Money lending entities in Tamil Nadu, including microfinance institutions and digital platforms. Banks, RBI-registered NBFCs and co-operatives are outside most of it, but the coercive-action provisions still reach them | Entity type in settings |
| Registration | No lending **or recovery** without a certificate from the Registering Authority (District Collector), through the state portal. ₹10,000 fee, valid three years | `organizations.tn_mle_registration_no` and expiry alert |
| Deadline for existing lenders | Extended from 90 to 270 days from commencement by an order of 4 August 2026, about **16 August 2026**. No later extension was found, which does not prove there is none | **[Q-16]** |
| Other districts | A declaration for each further district | Branch district field |
| Interest display | Effective rate shown at offices, on the website and in advertisements | Calculated rate (§18.3) |
| Charges allowed | Only interest, processing charge, insurance premium and delayed-payment penalty | Policy has no other charge types |
| Terms statement | Given to the borrower within one day before the loan is paid | `TERMS_STATEMENT`; pre-disbursement check |
| Loan card | Effective rate, charges, terms, identification, acknowledged repayments | `LOAN_CARD` |
| Language | All communication with the borrower, including the loan card, in **Tamil** | Tamil-first templates and messages |
| Receipts | A signed receipt for every repayment | §19, §23.6 |
| Security | None on household loans up to ₹4 lakh, or self-help group loans up to ₹10 lakh | No collateral field |
| Books | Cash Book, Ledger and Loan Register, updated within three working days. Digital books need an audit trail, date stamps, backups and secure storage | Append-only ledger and Form X to XII reports |
| Annual Statement | Form XIII by 30 September each year | Report |
| Retention | At least eight years | §29.4 |
| Coercive action | Violence, intimidation, following, visiting home or work to coerce, using outside agencies to pressure, taking documents or belongings | §20.4 |
| Penalties | Lending unregistered: up to 3 years and ₹1 lakh. Coercion: up to 5 years, or a fine up to ₹5 lakh, or both. If a borrower dies by suicide after coercion, the lender and its agents are treated as having abetted it | Agent training and conduct controls |

Lenders have challenged the Act in the Madras High Court. No final ruling was found. Treat it as in force unless a lawyer advises otherwise.

Also ask the lawyer whether the **Tamil Nadu Money-Lenders Act, 1957** and the **Tamil Nadu Prohibition of Charging Exorbitant Interest Act, 2003** limit the rate the company may charge. This decides whether the proposed interest policy is lawful at all **[Q-23]**.

## 30.4 Identity and credit information

| Area | Position | Action |
|---|---|---|
| Aadhaar Act and UIDAI regulations | Offline verification through registered OVSEs; live authentication only for authorized entities. Verification on behalf of another entity is not allowed | The lender decides its route and registers itself **[Q-18, Q-19]** |
| Credit Information Companies (Regulation) Act, 2005 | Credit institutions join all bureaus and report every fortnight. Other users must qualify | Confirm eligibility **[Q-17]** |
| KYC and anti-money-laundering | RBI's KYC directions bind regulated lenders. Others need advice on the Prevention of Money Laundering Act | Document rules per lender type **[Q-11]** |

## 30.5 Digital Personal Data Protection Act, 2023 and Rules, 2025

| Item | Position |
|---|---|
| Rules notified | 13–14 November 2025 |
| Already in force | Definitions and Data Protection Board provisions |
| After one year, November 2026 | Consent Manager registration |
| After eighteen months, **about 13 May 2027** | Main duties: notice, security, breach reporting, retention, people's rights |

The CRM will probably be live after May 2027, so build for the full rules now. The company is the data fiduciary and the software vendor is a processor, which needs a written contract. Google Workspace lets a customer choose the United States or Europe as a storage region, not India, so Drive storage needs the lawyer's approval. Required support: clear notice in Tamil, purpose-wise consent, withdrawal as easy as giving it, correction and access requests, nomination, breach handling and a named contact. Family members, nominees and guarantors are also people with rights, so collect only what is needed about them.

## 30.6 Fair practice and grievances

- Display the Fair Practices Code and rates, in Tamil.
- Print a named grievance contact on receipts and loan cards.
- Keep a complaints register (`grievances`) with owner and dates.
- The Tamil Nadu Ombudsperson can hear complaints on overcharging, unfair terms and closure certificates.
- Train agents and keep records of the training.

## 30.7 Launch gate

No real loan may be entered in production until a named company officer confirms in writing:

- [ ] Legal name and type of the lender
- [ ] RBI registration, or a legal opinion that none is needed
- [ ] Tamil Nadu registration number, or a legal opinion that none is needed
- [ ] Interest policy reviewed by a lawyer
- [ ] Undertaking, agreement, terms statement and loan card reviewed
- [ ] Privacy notice and consent wording approved
- [ ] Aadhaar and credit bureau route confirmed, or those checks switched off
- [ ] Lawyer has approved Cloudflare access and keeping encrypted backups, and later receipts and reports, in Google Drive, possibly outside India **[Q-79]**
- [ ] A full restore on a second computer has succeeded

---

# 31. Directory Structure

```text
new-win-crm/
├── apps/
│   ├── web/                        # Frontend: admin web app and agent PWA
│   │   ├── src/
│   │   │   ├── app/                # Routes, layouts, role-based navigation
│   │   │   ├── features/           # One folder per module
│   │   │   │   ├── dashboard/      ├── verification/   ├── customers/
│   │   │   │   ├── groups/         ├── sales/          ├── approvals/
│   │   │   │   ├── disbursements/  ├── collections/    ├── overdue/
│   │   │   │   ├── agents/         ├── reports/        ├── settings/
│   │   │   │   └── profile/
│   │   │   ├── components/         # Shared components in §28.4
│   │   │   ├── lib/                # API client, money, dates, permissions
│   │   │   ├── i18n/               # ta.json, en.json
│   │   │   └── offline/            # Sync queue, behind a feature flag
│   │   └── tests/
│   ├── api/                        # Backend API
│   │   └── src/
│   │       ├── modules/            # Modules in §26.3; each has controller,
│   │       │                       # service, repository, dto and tests
│   │       ├── common/             # Guards, scope, errors, idempotency, audit
│   │       ├── config/             # Typed config, checked at start-up
│   │       └── main.ts
│   └── worker/                     # Background jobs and PDF rendering
│       └── src/jobs/
├── packages/
│   ├── finance-engine/             # Pure schedule, allocation and rate maths
│   ├── contracts/                  # Shared Zod schemas, types, status values
│   ├── integrations/               # Adapters: aadhaar, pan, credit-bureau, messaging
│   │   └── src/<provider>/         # interface, mock, real provider, tests
│   └── storage/                    # File storage interface, local disk, Drive copy
├── database/
│   ├── migrations/                 # Numbered SQL files
│   ├── seeds/                      # Roles, permissions, option sets; no rates
│   ├── demo/                       # Dummy data; refuses to run in production
│   └── tests/                      # Constraint and trigger tests from §24.6
├── templates/                      # Starting HTML and CSS for documents
│   ├── income-gen-application/
│   ├── tamil-undertaking/          # Blocks stay PENDING until transcribed
│   ├── receipts/
│   └── fonts/                      # Noto Sans Tamil, Noto Serif Tamil, Inter
├── reports/                        # Report SQL, one file each, with tests
├── tests/
│   ├── e2e/                        # Playwright loan lifecycle scenarios
│   ├── security/                   # Scope and permission tests
│   └── fixtures/                   # Dummy documents and finance test cases
├── infra/
│   ├── docker/                     # compose.yml and image files
│   ├── backup/                     # Backup, restore and age-check scripts
│   └── office-server/              # Set-up steps for the office computer
├── docs/
│   ├── NEW_WIN_MICROFINANCE_CRM.md # This file
│   ├── decisions/                  # One page per decision
│   ├── runbooks/                   # Restore, incident, day-end problems
│   └── company-answers/            # Signed answers to Section 35
├── CLAUDE.md                       # Working rules for AI-assisted development
└── package.json                    # pnpm workspace
```

| Directory | Why it is separate |
|---|---|
| `finance-engine` | Money maths has no database or network access, so it can be tested fully |
| `contracts` | Frontend and backend cannot disagree on field names or statuses |
| `integrations` | A provider can be changed without touching business code |
| `templates` | Starting copies only; live versions are in the database |
| `infra` | One command starts the same system in development, staging and the office |
| `database/demo` | Dummy data cannot be mistaken for seeds |
| `company-answers` | Every policy in the system traces back to a signed decision |

---

# 32. Development Roadmap

No calendar dates are given, because team size and answer dates are unknown. The plan shortens the project by cutting the first release, working in parallel and not waiting for policy answers.

## 32.1 How this plan saves time

| Change | Effect |
|---|---|
| Two releases | The company starts using the system before every feature exists |
| Parallel slices | Up to three developers or pairs work at once without blocking each other |
| Dummy policies in staging | Building never waits for an interest rate. Only production refuses unconfirmed values |
| Tested SQL supplied | §24.3 is migration 0001, so database design is finished |
| Finance engine first | Its expected answers are already in §33.2 |
| Manual checks first | Launch does not wait for PAN or bureau contracts |
| New loans only, if the company agrees | No data migration before launch **[Q-73]** |

**Not shortened:** ledger rules, permission tests, backup restore, Tamil document checks and the launch gate in §30.7. A mistake in these costs more time than it saves.

## 32.2 Release scope

This split is a proposal. All of it is in scope; only the order changes. **The company must accept the R2 list, above all the later business loan [Q-21].**

| Area | Release 1: lend and collect safely | Release 2 |
|---|---|---|
| Access | Both roles, MFA, scope, audit | – |
| Customers | Full profile, documents, consent, duplicate blocking | Duplicate merge screen |
| Sales | Group and individual loans | Business loan |
| Verification | Document upload and admin review for all types | PAN and bureau providers, Aadhaar offline route, credit report viewer |
| Documents | Application form, undertaking, terms statement, sanction letter, disbursement acknowledgement, loan card, group and individual receipts, group statement, closure certificate | Business receipt, template editor screen |
| Approval, disbursement | Complete | – |
| Collection | Group, individual, partial, UPI confirmation, reversal | Business, cash handover, offline mode if approved |
| Overdue | List, ageing, follow-ups | Automatic reminders, grievance screens |
| Dashboard | All KPIs, work lists | Charts, rankings |
| Reports | Daily Collection, Active Loan, Disbursement, Overdue, Sales, Financial Summary, plus Tamil Nadu books if the Act applies | Other nine, and the Tamil Nadu Annual Statement before its due date |
| Google Drive | Encrypted backups | Readable copies of receipts and reports |
| Migration | New loans only, if accepted | Old loans, if wanted |

Until R2: templates are loaded by a developer script, complaints are kept in a paper register, and the admin counts agents' cash against the Daily Collection report.

**If the company cannot manually accept an Aadhaar document, or a lawyer requires a bureau check before lending, that item moves into Release 1 [Q-55].**

## 32.3 The six phases

The brief's phases still define the full scope and acceptance. Slices in §32.4 set the build order.

| | 1 Foundation | 2 Customer and sales | 3 Verification | 4 Loan processing | 5 Collection | 6 Reports and production |
|---|---|---|---|---|---|---|
| Objectives | Safe base | Complete applications | Checks with consent and evidence | Correct sanction and payout | Correct field collection | Reliable figures, safe launch |
| Features | Login, roles, branches, centers, agents, dashboard | Customers, groups, three loan types, household data, uploads, forms | Aadhaar, PAN, bureau, Voter ID, review, consent | Approval, sanction, disbursement, ledger, schedule | Group, member, individual, business, receipts, partial, overdue | 15 reports, performance, security, reconciliation, backup |
| Slices | 1 | 3, 4, 5, 10 | 5, 11 | 2, 6 | 7, 10, 13 | 8, 9, 12 |
| Dependencies | None | Phase 1, original forms | Phase 2, providers | Phase 2, policies | Phase 4, collection rules | All |
| Database work | All 71 tables, guards | Seeds for products | None | Policy data | None | Report indexes |
| APIs (§27) | Authentication to assignments, settings, audit | Customers to applications, documents | Verification | Policies, approvals, loans, disbursements, schedules | Collections, receipts, overdue | Dashboard, reports |
| Frontend screens | Login, shell, settings, agents | Customers, groups, wizards | Queue, review | Approval, disbursement | Collection, overdue | Reports, charts |
| Deliverables | Running staging system | Signed-off form PDF | Review workflow, adapters | Finance engine, loan documents | Field pilot | Live system, runbooks |
| Testing | Permissions, scope | Validation, Tamil PDF | Mock scenarios | T-01 to T-08, T-16 to T-18 | T-09 to T-15, T-19, T-20 | E1 to E12, restore |
| Acceptance criteria | §4.5 | §9.6, §10.7, §11.4, §12.4 | §8.8 | §16.5, §17.7 | §19.9, §20.5 | §6.6, §22.3, §30.7 |

## 32.4 Build slices

Each slice is one working feature from database to screen, ending with evidence. Its prompt is in Appendix C.

| # | Slice | Needs | Track | Main sections (prompt has the full list) |
|---|---|---|---|---|
| 1 | Foundation, login, permissions, Docker | – | A | §4, §5.1, §26, §27.1 to §27.8, §29.2 |
| 2 | Finance engine | – | B | §18, §33.2 |
| 3 | Customers, files and consent | 1 | A | §8.2, §9, §13, §27.9 to §27.11 |
| 4 | Document engine and official forms | 1 | C | §13, §14, §23, §33.6 |
| 5 | Groups, applications, manual verification | 3 | A | §8.1, §8.6, §10, §11, §15 |
| 6 | Approval, loans, disbursement, ledger | 2, 5 | B | §16, §17, §18.6, §24.4 |
| 7 | Collection, receipts, reversals, overdue | 4, 6 | B | §19, §20, §23.6 |
| 8 | Dashboards and six reports | 7 | C | §6, §22 |
| 9 | Office server, backup, pilot and launch | 1 to start; 8 to finish | C | §29, §30.7, §34 |
| – | **Release 1 live** | | | |
| 10 | Business loan | 7 | A | §12, §19.4 |
| 11 | Verification providers | 5 and contracts | B | §8.3 to §8.7 |
| 12 | Remaining reports, charts, performance | 8 | C | §6.2, §21.4, §22 |
| 13 | Drive copies, handover, complaints, reminders, template editor, merge | 7 | A | §9.4, §19.8, §20, §23 |

```mermaid
flowchart LR
  S1["1 Foundation"] --> S3["3 Customers"] --> S5["5 Applications"]
  S1 --> S4["4 Documents"]
  S2["2 Finance engine"] --> S6["6 Approval and payout"]
  S5 --> S6 --> S7["7 Collection"] --> S8["8 Reports"] --> S9["9 Pilot and launch"]
  S4 --> S7
  S1 -.-> S9
```

**Start today:** slices 1 and 2 together. Set up the office computer (slice 9) as soon as slice 1 runs, so backups are tested for weeks before launch, not the night before.

With one developer, work in number order. The critical path is 1 → 3 → 5 → 6 → 7 → 8 → 9; put the strongest people there. Adding people beyond three tracks will probably not make Release 1 faster.

## 32.5 Working rules

1. Agree API shapes in `packages/contracts` first, so screens and server can be built at the same time.
2. One slice is one branch and small pull requests, merged at least every two days.
3. Company demo at the end of every slice, with dummy data.
4. A missing answer gets a setting marked unconfirmed, never a pause and never a guess.
5. New ideas go to the Release 2 list unless they remove something of equal size.
6. A slice is finished when its gate evidence is pasted, not when the screen looks ready.

## 32.6 Answers that can still delay launch

| Ask now | Because it blocks |
|---|---|
| Lender identity, Tamil Nadu registration, lawful interest rate: Q-01, Q-03, Q-16, Q-23, Q-24 | Going live at all |
| Original form and Tamil undertaking: Q-56, Q-57 | Slice 4 sign-off |
| Liability and collection method: Q-30, Q-38 | Slices 6 and 7 sign-off |
| Computer, Google plan, domain, legal approval: Q-76 to Q-79 | Slice 9 |

---

# 33. Testing Strategy

## 33.1 Test types

| Type | Covers | Tool |
|---|---|---|
| Unit | Finance engine, allocation, validation, masking | Vitest |
| Integration | Services with a real PostgreSQL | Vitest, Testcontainers |
| Database | Constraints, triggers, migrations | SQL tests from §24.6 |
| API | Every endpoint: success, validation, permission | Supertest, contract checks |
| Authentication | Lockout, MFA, expiry, revocation, reset | API tests |
| Role permission | Every endpoint × every role; every record × another agent | Generated from §4.2 |
| Financial calculation | §33.2 | Unit and property tests |
| Reconciliation | Ledger = payments = schedule = reports | Nightly on staging |
| Document generation | Field mapping, snapshot, versions | PDF text and image comparison |
| Tamil rendering | §33.6 | Image comparison and a human reader |
| Upload security | Fake types, oversized, infected test file, scripts in SVG or PDF | API tests |
| Responsive UI | 360, 768, 1280 and 1920 px; Android Chrome and iPhone Safari | Playwright and real phones |
| End to end | §33.4 | Playwright |
| Backup and recovery | Restore to a new database, check balances | Runbook, every quarter |
| Load | Morning peak: all agents posting at once | k6, size from **[Q-67]** |

## 33.2 Financial test cases

Inputs are dummy. T-01 to T-05 were calculated with exact decimals while writing this document.

| ID | Case | Expected |
|---|---|---|
| T-01 | Flat, 10,000, 12%, 10 weeks, ₹1 rounding | Interest 230.77; nine of 1,023.00, last 1,023.77 |
| T-02 | Flat, 10,000, 12%, 50 weeks | Interest 1,153.85; 49 of 223.00, last 226.85 |
| T-03 | Reducing, 10,000, 12%, 10 weeks | Interest 127.33; nine of 1,013.00, last 1,010.33 |
| T-04 | Reducing, 10,000, 12%, 50 weeks | Interest 599.52; 49 of 212.00, last 211.52 |
| T-05 | Effective rate of T-01 | 21.68%; with ₹100 fee deducted, 31.30% |
| T-06 | Zero interest | Principal only; no division error |
| T-07 | One instalment | Full principal plus interest |
| T-08 | Any valid input (property test, thousands of cases) | Principal parts add up exactly to the loan; interest parts to total interest; no negative part |
| T-09 | Partial payment, Example 4 | Overdue 423.00, then 1,446.00, then 0.00 |
| T-10 | Payment of exactly the overdue amount | Overdue 0.00, days overdue 0 |
| T-11 | Payment above dues with no policy | Refused |
| T-12 | Early closure, Example 5 | 6,000.32 or 6,138.77, by policy |
| T-13 | Reversal of the latest payment | Balances identical to before |
| T-14 | Reversal of an older payment after newer ones | Ledger correct; instalment cache rebuilt; loan may become overdue |
| T-15 | Interest job run twice | One demand per instalment |
| T-16 | Due date on a holiday, each rule | Shifted by policy; no two instalments on one date |
| T-17 | Group with five different allocations | Five schedules; group totals are the sum |
| T-18 | Policy changed after sanction | Old loan unchanged |
| T-19 | Two payments at the same moment | Both post in turn; balance correct |
| T-20 | Payment at 23:59 and at 00:01 IST | Correct business dates |

For T-16, if a shift lands on another instalment's date, the engine moves to the next free working day.

## 33.3 Reconciliation checks

1. For each loan: ledger principal = disbursed − principal paid − waived − written off.
2. For each instalment: paid columns = sum of allocations.
3. For each agent and day: posted cash = expected cash in the handover.
4. For each posted payment: exactly one receipt.
5. For each active loan: exactly one successful disbursement and one current schedule.

Any failure alerts the admin and the developer.

## 33.4 End-to-end scenarios

| # | Scenario | Must prove |
|---|---|---|
| E1 | Group of five: register, submit, verify, approve four and reject one, disburse three with one transfer failing, collect three weeks | Amounts stay separate per member at every stage |
| E2 | Individual first-cycle loan to closure | Closure certificate; balance zero |
| E3 | Same customer takes a repeat loan | Same Customer ID; cycle 2; expired checks requested again |
| E4 | Business loan with an expired licence | Warning shown; decision recorded |
| E5 | Application returned and resubmitted | Only flagged fields open; both PDF versions kept |
| E6 | Agent enters a payment on the wrong loan | Reversal by another person; both loans correct |
| E7 | Signal lost while saving | One payment after retry |
| E8 | Agent leaves the company | Accounts moved, access ended, history kept |
| E9 | UPI payment not found in the bank | Rejected; balance unchanged |
| E10 | Borrower reports hardship | Reminders pause; admin alerted |
| E11 | Consent withdrawn during a bureau check | Processing stops; nothing further sent |
| E12 | Duplicate customer found after two loans | Merge refused until reviewed; history kept |

## 33.5 Quality gate for each release

All tests pass · finance engine coverage 100% of branches · no high-severity security findings · migrations tested on a copy · reconciliation clean on staging · evidence attached to the release.

## 33.6 Tamil rendering checks

- Vowel signs that appear before or around the letter: கெ, கே, கை, கொ, கோ, கௌ.
- Conjunct and pulli forms: க்ஷ, ஸ்ரீ, ம், ற்ற, ன்ன.
- Mixed line: `கடன் தொகை ₹1,00,000.00 (NWL-2026-000001)`.
- No empty boxes, no broken words, no overlap with signature spaces.
- Text can be copied from the PDF as correct Unicode.
- A Tamil reader approves a printed page on the company's own printer.

These strings test rendering only. They are not wording for company documents.

---

# 34. Deployment and Maintenance

## 34.1 Environments

| Environment | Where | Data | Providers |
|---|---|---|---|
| Local | Developer laptop, Docker Compose | Dummy | Mock |
| Staging | A DigitalVetri computer, same Compose file, its own tunnel and address | Dummy only. Never a copy of real data | Mock or sandbox |
| Production | Client's office computer | Real | Live only, or switched off |

## 34.2 Release process

1. Pull request, review, automatic tests.
2. CI builds versioned images and puts them in a private registry.
3. Staging updates; the company tester signs off.
4. On the office computer, outside collection hours: check the backup is fresh, pull images, run the migration, restart.
5. Smoke test: login, one page per module, reconciliation.
6. On failure, start the previous image version. Migrations are written so the older version still works.

Nobody edits code or data by hand on the office computer.

## 34.3 Office computer

| Requirement | Detail |
|---|---|
| Machine | Dedicated. Not used for browsing, email or Tally. Model and size **TBD [Q-77]** |
| System | Ubuntu Server LTS, Docker Engine, automatic security updates |
| Disks | SSD for the system and files; separate second disk for backups. Both encrypted |
| Power | UPS that shuts the computer down safely; set to start by itself when power returns |
| Internet | Wired, plus mobile data that takes over automatically |
| Place | Locked, ventilated, away from water |
| Access | Named administrators with SSH keys |
| Clock | Synchronised automatically; receipts depend on it |

**Unlocking after a restart.** Encrypted disks need a key at start-up.

| Choice | Result |
|---|---|
| Key held in the computer's security chip (TPM) | Starts by itself after a power cut. Protects a stolen disk, but less so a stolen computer |
| Passphrase typed by a person | Stronger, but the CRM stays down until someone types it |

Recommended: the security chip, with a locked room. **[R]**

**When the office is offline, agents cannot use the CRM.** The fallback procedure:

1. The outside monitor alerts the named person.
2. Agents collect using numbered, company-approved paper receipt books **[Q-43]**.
3. When the system returns, each paper receipt is entered the same day with its number in the remarks, and an admin checks the list against the book.
4. If the computer is dead, follow §34.4 on the spare machine.

Offline mode (§19.7) would reduce this problem, and stays optional **[Q-44]**.

### Docker Compose

Starting file for `infra/docker/compose.yml`. Its syntax has been checked; the application images do not exist yet. No service publishes a port.

```yaml
name: newwin
x-common: &common
  restart: unless-stopped
  logging: { driver: json-file, options: { max-size: "10m", max-file: "5" } }
services:
  db:
    <<: *common
    image: postgres:16.${PG_MINOR:?set}
    environment: { POSTGRES_DB: newwin, POSTGRES_PASSWORD_FILE: /run/secrets/db_owner_password }
    command: ["postgres", "-c", "archive_mode=on", "-c", "archive_timeout=300", "-c", "archive_command=test ! -f /wal/%f && cp %p /wal/%f"]
    volumes: ["db_data:/var/lib/postgresql/data", "${SECOND_DISK:?set}/wal:/wal"]
    secrets: [db_owner_password]
    networks: [data]
    healthcheck: { test: ["CMD-SHELL", "pg_isready -U postgres -d newwin"], interval: 10s, retries: 6 }
  api:
    <<: *common
    image: ${REGISTRY:?set}/api:${TAG:?set}
    env_file: [.env.app]
    volumes: ["${FILES_DISK:?set}/files:/files"]
    secrets: [app_db_password, field_key, index_key, session_key]
    networks: [data, web, outbound]
    depends_on: { db: { condition: service_healthy } }
  worker:
    <<: *common
    image: ${REGISTRY}/worker:${TAG}
    env_file: [.env.app]
    volumes: ["${FILES_DISK}/files:/files"]
    secrets: [app_db_password, field_key, index_key, drive_service_account]
    networks: [data, outbound]
    depends_on: { db: { condition: service_healthy } }
  pdf:
    <<: *common
    image: ${REGISTRY}/pdf:${TAG}
    networks: [data]
  scan:
    <<: *common
    image: clamav/clamav:${CLAMAV_TAG:?set}
    networks: [data, outbound]
  proxy:
    <<: *common
    image: ${REGISTRY}/web:${TAG}
    networks: [web]
    depends_on: [api]
  tunnel:
    <<: *common
    image: cloudflare/cloudflared:${CLOUDFLARED_TAG:?set}
    command: ["tunnel", "--no-autoupdate", "run", "--token-file", "/run/secrets/tunnel_token"]
    secrets: [tunnel_token]
    networks: [web, outbound]
  backup:
    <<: *common
    image: ${REGISTRY}/backup:${TAG}
    environment: { AGE_PUBLIC_KEYS: "${AGE_PUBLIC_KEYS:?set}", HEARTBEAT_URL: "${HEARTBEAT_URL:?set}" }
    volumes: ["${SECOND_DISK}:/backup", "${FILES_DISK}/files:/files:ro"]
    secrets: [backup_db_password, drive_service_account]
    networks: [data, outbound]
networks:
  data: { internal: true }
  web: { internal: true }
  outbound: {}
volumes:
  db_data: {}
secrets:
  db_owner_password: { file: ./secrets/db_owner_password }
  app_db_password: { file: ./secrets/app_db_password }
  backup_db_password: { file: ./secrets/backup_db_password }
  field_key: { file: ./secrets/field_key }
  index_key: { file: ./secrets/index_key }
  session_key: { file: ./secrets/session_key }
  drive_service_account: { file: ./secrets/drive_service_account }
  tunnel_token: { file: ./secrets/tunnel_token }
```

| Rule | Reason |
|---|---|
| `data` and `web` are internal networks | The database and PDF renderer have no internet |
| Fixed image versions; never `latest` | Updates happen when chosen, not by surprise |
| Second disk must be mounted before start | Otherwise backups would silently go to the first disk. The backup service checks for a marker file and alerts if it is missing |
| API uses a limited database user | It cannot change append-only tables |

PDF downloads, uploads and the app all use one address, such as `https://crm.<client-domain>` **[Q-78]**.

## 34.4 Backup and recovery

| Item | Target, to be agreed **[Q-69]** |
|---|---|
| Data loss, computer dead but second disk usable | About 5 minutes |
| Data loss, whole office lost | About 10 minutes if the internet was working; otherwise back to the last upload |
| Time to recover | One working day with a spare computer ready |

| What | When | Second disk | Google Drive |
|---|---|---|---|
| Full database | Nightly | Yes, encrypted | Yes, encrypted |
| Database change log (WAL) | Every 5 minutes | Yes | Yes, encrypted |
| New uploaded files | Hourly | Yes, encrypted | Yes, encrypted |
| Settings and Compose files | On each release | Yes, encrypted | Yes, encrypted |

A file uploaded within the last hour may be missing after a total loss even though its record exists. The nightly job lists records with missing files.

**Encryption.** `age` with public keys. The office computer holds only the public keys, so it can write backups and cannot read them. A thief or ransomware on that computer cannot open the Drive copies. Two named people each keep a private key, off this computer and off Drive. **If every private key is lost, the backups are useless.** Application keys and passwords are in the encrypted settings backup too.

**Google Drive set-up**

1. The client's Google Workspace creates one Shared Drive for backups, and later a separate one for copies **[Q-76]**. Service accounts have no storage of their own, so a normal My Drive folder will not work.
2. Add the CRM's service account to that Shared Drive only.
3. Give it permission to add files, not to delete them. An administrator removes old backups from another account.
4. Turn off link sharing and sharing outside the organisation.
5. Upload with rclone `copy`, never `sync`, so a deletion in the office cannot delete the backup.

If the client has only a free Gmail account, choose another off-site storage for backups.

**How long backups are kept:** all change logs for 14 days, nightly for 35 days, monthly for 12 months. These are proposals. The 8-year legal period applies to the records in the live database, not to every backup.

**Alerts:** change-log copy older than 15 minutes, full backup older than 26 hours, second disk missing, Drive nearly full.

### Restore runbook

1. Prepare the spare computer as in §34.3. Copy the Compose file and install Docker.
2. Stop the old tunnel in Cloudflare, so two systems never run at once.
3. Get the latest full backup and all later change logs from the second disk or Drive.
4. Decrypt them with a private key.
5. Unpack the full backup into an empty database folder, add `recovery.signal`, and set `restore_command` to the change-log folder.
6. Start PostgreSQL. It replays the logs and opens.
7. Decrypt the files into the files folder.
8. Run reconciliation (§33.3) and compare the last receipts with agents' phones and receipt books.
9. Start the other services and the tunnel. Record what happened.

This method was rehearsed while writing this document: a full backup was encrypted, 500 rows were added afterwards, the database was destroyed, and everything was recovered from encrypted copies. It must be repeated on the real computers, through Drive, before launch and every quarter.

## 34.5 Monitoring

Alerts for: API errors, slow responses, failed jobs, failed PDF, reconciliation differences, backup age, disk space and disk health, UPS on battery, Drive failures, login attacks, provider failures, expiring certificates, and expiring company registrations. An uptime monitor **outside the office** must watch the public address and the backup heartbeat, because a computer that is off cannot send its own alert. Error tracking must remove personal data before sending.

## 34.6 Maintenance

| When | Task |
|---|---|
| Daily | Check the outside monitor; review reconciliation, failed jobs and unconfirmed payments |
| Weekly | Review slow queries, alerts and deletion list |
| Monthly | Security updates, access review, Drive sharing review, duplicate review |
| Quarterly | Full restore on another computer, UPS test, offline backup copy, permission review, regulation check |
| Yearly | Penetration test, key rotation, retention review, statutory returns, privacy review |

## 34.7 Handover items

Source code, office computer, Cloudflare, domain and Google accounts in the client's name, backup keys with two named people, admin guide, agent guide in Tamil, runbooks, training sessions, and a support agreement covering hours and response times **[Q-68]**.

---

# 35. Company Clarification Checklist

**Status of every item: TBD.** "Needed before" is the latest point at which an answer is required. Answers should be in writing and stored in `docs/company-answers/`.

### Organization and legal

| ID | Question | Who answers | Needed before |
|---|---|---|---|
| Q-01 | Legal name and registration of the organization. Is New Win Women Foundation the legal entity? | Owner | **Now** |
| Q-02 | Is New Win Microfinance its business or operating name, or a separate entity? | Owner | Slice 4 or 5 |
| Q-03 | Which entity actually provides the loan? | Owner, lawyer | **Now** |
| Q-04 | Who is responsible for lending and regulatory compliance? Name a person, and an incident lead | Owner | Launch |
| Q-05 | Official brand name and logo for applications, receipts, agreements and disclosures | Owner | Slice 4 or 5 |
| Q-06 | Branch structure | Operations | Slice 1 |
| Q-07 | Center structure, and how centers, groups and agents relate | Operations | Slice 1 |
| Q-08 | Meaning of RC No. | Operations | Slice 4 or 5 |
| Q-09 | Meaning of VC No. | Operations | Slice 4 or 5 |
| Q-10 | Who owns the customer relationship? | Owner, lawyer | Slice 6 sign-off |
| Q-11 | Is the organization an RBI-regulated lender? | Owner, lawyer | Slice 6 sign-off |
| Q-12 | Is it an NBFC-MFI? If so, registration number | Owner, lawyer | Slice 6 sign-off |
| Q-13 | Is it an NGO, foundation, trust, society or Section 8 company? Does it rely on the RBI exemption? | Owner, lawyer | Slice 6 sign-off |
| Q-14 | Does it operate as a lending service provider? | Owner, lawyer | Slice 6 sign-off |
| Q-15 | Does another regulated institution provide the loans? Which one? | Owner, lawyer | Slice 6 sign-off |
| Q-16 | Is it registered under the Tamil Nadu Money Lending Entities Act, 2025? Number and validity | Owner, lawyer | **Now** |
| Q-17 | Who is authorized to access credit reports? Is there bureau membership or eligibility? | Owner, bureau | Slice 11 |
| Q-18 | Who is responsible for Aadhaar verification, and is the full number legally required anywhere? | Owner, lawyer | Slice 11 |
| Q-19 | Is the entity registered, or willing to register, with UIDAI as an OVSE? | Owner | Slice 11 |
| Q-20 | What do Deposit and Withdrawal in Signal Loans hold? Whose money is it? | Owner, lawyer | **Now** |

### Loan products

| ID | Question | Who answers | Needed before |
|---|---|---|---|
| Q-21 | Exact loan types, ownership types for businesses, and which are active today. May business loans wait for Release 2? | Operations | Slice 4 or 5 |
| Q-22 | Amount options for each product. Are larger amounts per group or per member? Which list is current? | Operations | Slice 4 or 5 |
| Q-23 | Interest rate for each product, confirmed as lawful | Owner, lawyer | Slice 6 sign-off |
| Q-24 | Flat or reducing calculation, and periods per year | Owner, accounts | Slice 6 sign-off |
| Q-25 | Processing charges: amount, and whether deducted from the loan | Owner, accounts | Slice 6 sign-off |
| Q-26 | Repayment durations for each product | Operations | Slice 4 or 5 |
| Q-27 | Repayment frequency, first due date rule and holiday rule | Operations | Slice 6 sign-off |
| Q-28 | Eligibility: age limits, income limits, obligation limit, and which are hard stops | Owner | Slice 6 sign-off |
| Q-29 | Repeat loan conditions, and whether two loans can run together | Owner | Slice 6 sign-off |
| Q-30 | Group liability model and guarantor rules: who owes what if a member defaults? | Owner, lawyer | Slice 6 sign-off |
| Q-31 | Can member amounts differ, and must they match the group total? | Operations | Slice 4 or 5 |
| Q-32 | Rounding rule for instalments | Accounts | Slice 6 sign-off |
| Q-33 | Minimum and maximum group size; rules on two groups or two members from one household | Operations | Slice 4 or 5 |
| Q-34 | Is a cycle counted per person, per group or per product? | Operations | Slice 4 or 5 |
| Q-35 | Early repayment: is future interest dropped? | Owner, lawyer | Slice 6 sign-off |
| Q-36 | Are insurance or any other charges collected? | Owner, accounts | Slice 6 sign-off |
| Q-37 | Confirm that no security, document or blank cheque is ever taken | Owner | Slice 6 sign-off |

### Collection

| ID | Question | Who answers | Needed before |
|---|---|---|---|
| Q-38 | Are collections taken from each member, or through the group leader? | Operations | Slice 7 sign-off |
| Q-39 | Partial payment policy | Operations | Slice 7 sign-off |
| Q-40 | Order for applying a payment: penalty, fee, interest, principal | Accounts | Slice 6 sign-off |
| Q-41 | Late payment charge, grace period, rescheduling, and contact frequency limit | Owner, lawyer | Slice 6 sign-off |
| Q-42 | Cash and UPI policies: limits, company UPI ID, other methods | Accounts | Slice 7 sign-off |
| Q-43 | Collection receipt format, with a sample | Operations | Slice 7 sign-off |
| Q-44 | Is offline collection allowed, and is a provisional receipt acceptable? | Owner, lawyer | Slice 7 sign-off |
| Q-45 | Excess payment: hold as advance, or apply to future weeks? | Accounts | Slice 7 sign-off |
| Q-46 | End-of-day cash handover process and agent cash limit | Accounts | Slice 7 sign-off |
| Q-47 | Who can waive or write off, and what happens when a borrower dies? | Owner | Slice 7 sign-off |

### Verification

| ID | Question | Who answers | Needed before |
|---|---|---|---|
| Q-48 | Aadhaar verification provider or route | Owner | Slice 11 |
| Q-49 | PAN verification provider | Owner | Slice 11 |
| Q-50 | Credit bureau: CIBIL or another | Owner | Slice 11 |
| Q-51 | Existing agreements with any provider | Owner | Slice 5 |
| Q-52 | API onboarding status and written price quotes | Owner, vendors | Slice 11 |
| Q-53 | Consent wording in Tamil, approved by a lawyer | Lawyer | Slice 5 |
| Q-54 | How long each verification and credit report stays valid | Owner | Slice 5 |
| Q-55 | Which checks and fields are compulsory, and which block approval | Owner | Slice 5 |

### Documents

| ID | Question | Who answers | Needed before |
|---|---|---|---|
| Q-56 | Original application form: clean scan or source file, and confirmation that it is current | Operations | Slice 4 or 5 |
| Q-57 | Original Tamil undertaking: scan, typed text and a confirming signatory | Operations, lawyer | Slice 4 or 5 |
| Q-58 | Loan sanction letter format | Operations | Slice 6 sign-off |
| Q-59 | Disbursement acknowledgement format | Operations | Slice 6 sign-off |
| Q-60 | Signature policy: ink, thumb or digital; when signed copies are needed; who signs for individual loans | Owner, lawyer | Slice 4 or 5 |
| Q-61 | Legal reason for collecting religion and caste, or agreement to stop | Lawyer | Slice 4 or 5 |
| Q-62 | How housing and asset answers are used | Operations | Slice 4 or 5 |
| Q-63 | Retention periods for each kind of record | Lawyer | Launch |

### Approval and disbursement

| ID | Question | Who answers | Needed before |
|---|---|---|---|
| Q-64 | Approval limits. Must approval and payment be done by different people? How many admins are there? | Owner | Slice 6 sign-off |
| Q-65 | Disbursement methods, cash limits, parts or single payment, net or gross | Accounts | Slice 6 sign-off |

### Technical

| ID | Question | Who answers | Needed before |
|---|---|---|---|
| Q-66 | Number of branches, now and in two years | Operations | Slice 1 |
| Q-67 | Number of field agents and customers, now and in two years | Operations | Slice 1 |
| Q-68 | Who approves releases, what support terms apply, and the budget for the computer, UPS, domain and Google plan | Owner | Slice 9 |
| Q-69 | Acceptable data loss and downtime (proposals in §34.4) | Owner | Slice 9 |
| Q-70 | Notification channels: SMS, WhatsApp, in-app. Sender registrations held | Operations | Slice 7 sign-off |
| Q-71 | Existing accounting software and export format | Accounts | Launch |
| Q-72 | Existing payment gateway, UPI or bank integrations | Accounts | Slice 7 sign-off |
| Q-73 | Can data be exported from Signal Loans? Can it stay open while old loans finish? Contract terms and end date | Owner | Launch |
| Q-74 | Phones used by agents: models, ownership, languages | Operations | Slice 4 or 5 |
| Q-75 | Is an Expenses module still needed? | Accounts | Release 2 |
| Q-76 | Does the client have a paid Google Workspace plan with Shared Drives? Who administers it? | Owner | Slice 9 |
| Q-77 | Which office computer, location, UPS and backup internet? Who is responsible, and is there a spare? | Owner | Slice 9 |
| Q-78 | Which domain name, and who owns it and the Cloudflare account? | Owner | Slice 9 |
| Q-79 | Has a lawyer approved Cloudflare access and storing encrypted backups, receipts and reports in Google Drive, possibly outside India? | Owner, lawyer | Slice 9 |

## 35.1 Ask these first

If only one meeting is possible, ask: **Q-01, Q-03, Q-16, Q-20, Q-23, Q-24, Q-30, Q-38, Q-56 and Q-57.** They block the most work or carry the most legal risk.

---

# 36. Final Technical Recommendations

1. **Settle the lender's identity and Tamil Nadu registration before anything else.** Software cannot fix a licensing problem.
2. **Start the first wave in §32.4 today.** It needs no policy answers.
3. **Use one stack:** React and TypeScript, NestJS, PostgreSQL 16, pg-boss and Playwright for PDFs, as a modular monolith in Docker Compose on one office computer.
4. **Give every borrower their own loan account,** including in groups.
5. **Keep the four steps separate:** approved, disbursed, collected, posted to the ledger.
6. **Protect money in the database,** not only in code. §24.6 shows this working.
7. **Never store full Aadhaar numbers.**
8. **Have the company check sample schedules by hand** before slice 6 is accepted. Choose flat or reducing knowing that the same rate can cost the borrower nearly double.
9. **Get the Tamil undertaking transcribed early.** It needs two readers, a signatory and probably a lawyer.
10. **Pilot with one branch, two agents and a short parallel run,** then expand.
11. **Require two people for approval and payment,** even in a small team.
12. **Leave out** deposits, automatic credit decisions, payout APIs and offline mode until each has a clear yes.
13. **Treat the office computer as a server:** UPS, backup internet, locked room, nothing else installed. If downtime becomes a problem, the same Docker setup can move to a rented server without changing the code.

**Suggested next step:** a 90-minute meeting using §35.1, with the original forms on the table.

---

# Appendix A. Consistency Review

The document was checked across requirements, workflows, database, APIs and security.

## A.1 Contradictions found and resolved

| # | Issue | Resolution |
|---|---|---|
| 1 | Leader chosen in Step 1, but members are added in Step 3 | Leader selected in Step 3 (§10) |
| 2 | Two different loan amount lists | Two separate option sets (§10.2) |
| 3 | `loan_members` could duplicate member allocations | It now holds loan parties only (§24.2) |
| 4 | Applications in Phase 2, verification in Phase 3 | Basic verification now ships in the same release (§32) |
| 5 | The form asks for the Aadhaar number, but the CRM must mask it | Prints the last four digits (§8.3) |
| 6 | Religion and caste are on the form, but must be legally justified | Off by default, isolated, separate consent (§13B) |
| 7 | Agents "view verification results", but credit reports are restricted | Agents see status only (§4.2) |
| 8 | "Never overwrite financial data", but schedules must show paid amounts | Paid columns are a cache rebuilt from permanent allocations (§24) |
| 9 | Document templates described twice in the brief | Combined in §23 |
| 10 | Microfinance and digital lending directions named in the brief were reissued | Mapped to the current ones (§30.2) |
| 11 | Collection target would shrink as people paid | Target is all dues scheduled today; remaining is shown separately (§6) |
| 12 | Only two roles, but money needs a second person | Permission bundles within Admin (§4.1) |
| 13 | Supabase and rented hosting were proposed in version 1 | Replaced by Docker on an office computer, with Google Drive for copies and encrypted backups (§34) |
| 14 | The data dictionary repeated the SQL | Removed; §24.3 is the only definition |
| 15 | Six phases ran one after another | Two releases and parallel slices, covering the same scope (§32) |
| 16 | The brief's statuses have no "withdrawn" | Rejected with a fixed reason (§15.2) |

## A.2 Automatic checks performed

| Check | Result |
|---|---|
| SQL copied out of §24.3 loads in an empty PostgreSQL 16 database | Passed, 71 tables |
| Loan lifecycle: disburse, charge, part-pay, reverse | Balances correct |
| Rule-breaking attempts | 22 of 22 refused |
| Every table named in the brief exists | Passed, 52 of 52 |
| Every API permission exists in §4.2, and the reverse | Passed, 140 endpoints |
| Every `[Q-nn]` reference exists in Section 35 | Passed |
| Encrypted backup and restore rehearsal: 500 rows written after the full backup, then the database lost | All 500 rows and all ledger totals recovered |
| Docker Compose file accepted by `docker compose config` | Passed |
| Mermaid diagrams render | Passed, 12 diagrams |
| JSON examples are valid | Passed |
| Schedule examples add up to the paisa | Passed |

Not tested: application code and container images (none exist yet), Cloudflare Tunnel, uploads to Google Drive, PDF output, provider integrations, and the layout of the official forms.

## A.3 Uncertainties that remain

1. The two form images have not been compared with Sections 13 and 14.
2. The legal status of the lender is unknown, so Section 30 is conditional.
3. Regulatory points come from reading the published texts online and from secondary reports, and need a lawyer's confirmation. This applies most to the Tamil Nadu registration deadline, mandatory OVSE registration and bureau eligibility.
4. No financial policy has been provided.
5. The purpose of Deposit, Withdrawal and Expenses in Signal Loans is unknown.

---

# Appendix B. Regulatory Sources

Read on 17 and 18 December 2026.

| Topic | Source |
|---|---|
| NBFC microfinance institutions | [RBI NBFC – Microfinance Institution Directions, 2025](https://rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12933) |
| Microfinance loans and digital lending | [RBI NBFC – Credit Facilities Directions, 2025](https://rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12957) |
| Conduct, loan card, recovery hours, KFS | [RBI NBFC – Responsible Business Conduct Directions, 2025](https://www.rbi.org.in/scripts/NotificationUser.aspx?Id=12942) |
| Section 8 exemption | [RBI NBFC – Registration, Exemptions and Scale Based Regulation Directions, 2025](https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=12965) |
| Credit reporting | [RBI Credit Information Reporting Directions, 2025](https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=12764) |
| Credit information companies | [RBI Credit Information Companies Directions, 2025](https://rbi.org.in/Scripts/NotificationUser.aspx?Id=12926&Mode=0) |
| Specified user conditions | [RBI eligibility criteria](https://website.rbi.org.in/documents/87730/39016390/Eligibility05012022.pdf) |
| Tamil Nadu Act | [Act 40 of 2025](https://prsindia.org/files/bills_acts/acts_states/tamil-nadu/2025/Act40of2025TN.pdf) |
| Tamil Nadu Rules | [Rules, 19 November 2025](https://tnmoneylending.tn.gov.in/sites/default/files/2026-03/Money-Lending-Rules-761_Ex_III_1a_2025.pdf) |
| Registration deadline | [Removal of Difficulties Order, 4 August 2026](https://www.stationeryprinting.tn.gov.in/extraordinary/2026/339_Ex_II_2_2026.pdf) |
| Registration portal | [tnmoneylending.tn.gov.in](https://tnmoneylending.tn.gov.in/) |
| Court challenge | [Bar & Bench, 21 May 2026](https://www.barandbench.com/news/litigation/nbfcs-hire-purchase-firms-move-madras-high-court-challenging-tn-law-curbing-coercive-loan-recovery) |
| Aadhaar offline verification | [UIDAI OVSE](https://uidai.gov.in/en/ovse), [OVSE FAQ](https://uidai.gov.in/en/ovse-faq) |
| OVSE registration plans | [Business Standard, December 2025](https://www.business-standard.com/india-news/uidai-to-mandate-registration-for-entities-using-aadhaar-verification-125120700522_1.html) |
| Google Drive limits for service accounts | [Google Workspace storage limits](https://knowledge.workspace.google.com/admin/drive/storage-and-upload-limits-for-google-workspace) |
| Google Workspace storage regions | [Data regions](https://knowledge.workspace.google.com/admin/compliance/data-covered-by-data-regions) |
| DPDP Rules | [PIB note, 17 November 2025](https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf), [commencement dates](https://www.mondaq.com/india/data-protection/1708164/digital-personal-data-protection-rules-2025-notified) |

From general knowledge, not checked for this document: the CERT-In six-hour reporting direction, the AUA/KUA framework, the Tamil Nadu Money-Lenders Act, 1957, the Tamil Nadu Prohibition of Charging Exorbitant Interest Act, 2003, and the Prevention of Money Laundering Act.

---

# Appendix C. Build Prompts for Claude Code

Save this file as `docs/NEW_WIN_MICROFINANCE_CRM.md`. Use **one new Claude Code session per slice**, so it stays fast and focused. Slices in different tracks (§32.4) can run at the same time in separate branches or worktrees.

### Standing rules (save as `CLAUDE.md`)

```text
Source of truth: docs/NEW_WIN_MICROFINANCE_CRM.md. It is long: grep the heading and read only the
sections the task names.

1. Never invent a policy, rate, fee, legal text or API. TBD values become settings marked
   unconfirmed. Staging may use DUMMY policies. Production must refuse unconfirmed ones.
2. Money: NUMERIC(14,2) and decimal.js. No floating point.
3. Never update or delete rows in append-only tables.
4. Every endpoint declares a permission and applies agent scope. Outside scope returns 404.
5. Never store, log or display a full Aadhaar number.
6. Mocks and dummy data are labelled and cannot run in production.
7. Do not write or translate Tamil legal text.
8. No silent failures.
9. Everything runs in Docker Compose. PostgreSQL is the only database. Google Drive holds only
   encrypted backups and files with drive_allowed = true.
10. Build only the current slice. Put other ideas in docs/later.md.
11. Show a short plan, with an ASCII wireframe for screens, and wait for approval before code.
12. Finish by pasting real command output for every gate item. "Should work" is not evidence.
```

### Slice 1: Foundation (track A)

```text
Read sections 4, 5.1, 24.1 to 24.3, 26, 27.1 to 27.8, 27.28, 29.2 and 31. Build slice 1 of section 32.4.
Create the pnpm monorepo, Docker Compose from section 34.3 with a development override, and section
24.3 exactly as migration 0001. Seed roles, permissions and unconfirmed settings. Build login, admin
TOTP, sessions, permission guard, ScopeService, audit, branches, centers, agents, assignments,
settings, and the app shell for both roles. Set up CI.

Gate:
- docker compose up from a clean clone, all services healthy
- 71 tables, and the 22 rule tests in section 24.6 automated and passing
- every endpoint tested against both roles; Agent B asking for Agent A's record gets 404
- production refuses to start with a mock provider
- screenshots of the shell at 360 px and 1280 px
```

### Slice 2: Finance engine (track B, start at the same time as slice 1)

```text
Read sections 18 and 33.2 only. Build packages/finance-engine: pure TypeScript, decimal.js, no
database or network. Include flat and reducing schedules, rounding, holidays, allocation, overdue,
closure quote and effective annual rate. Every policy value is a required input with no default.

Gate:
- T-01 to T-12 and T-16 to T-18, printing actual against expected
- both 10-week tables in section 18.4 printed by the engine
- property test of 10,000 random loans: principal and interest always add up exactly
- 100% branch coverage report
```

### Slice 3: Customers, files and consent (track A)

```text
Read sections 8.2, 9, 13 (A to I), 27.9 to 27.11, 28.3 and 29.2. Build customer registration and
profile, household, income, nominee, guarantor, bank details, consents, duplicate blocking, and file
upload to the encrypted local disk with virus scan, Aadhaar masking and short-lived links.
Leave out the merge screen.

Gate:
- duplicate PAN refused, and the agent's message contains no personal data
- unmasked Aadhaar image refused by the server
- expired or altered file link refused; each view appears in the audit log
- registration completed on a 360 px screen, draft closed and resumed
- search of database and logs shows no 12-digit Aadhaar or plain PAN
```

### Slice 4: Document engine and official forms (track C)

```text
Read sections 13, 14, 23, 27.26, 28.7 and 33.6. Build the template engine, the pdf service and these
templates: application form, undertaking, terms statement, sanction letter, disbursement
acknowledgement, loan card, group and individual receipts, group statement, closure certificate.
Load templates by script; leave out the editor screen. Keep all undertaking blocks PENDING.

Gate:
- application PDF beside a checklist of every field in section 13
- Tamil rendering sample from section 33.6 as an image
- undertaking activation refused while text is pending
- same data and template version produce the same text twice
- pdf container shown to have no internet access
```

### Slice 5: Groups, applications and manual verification (track A)

```text
Read sections 8.1, 8.6, 8.8, 10, 11, 15, 27.12, 27.13, 27.16, 27.17 and 28.6. Build groups, members, leader, the group and
individual wizards with autosave, submission checks, the verification queue and admin document
review. Keep the two amount option sets separate. Show Business Loan as "coming later".

Gate:
- group of five with different amounts: saved, resumed, submitted
- refused for an allocation mismatch, and for a missing leader
- a check without consent refused by API and database
- returned application: only flagged fields open
- agent's API response for a verification contains status only
```

### Slice 6: Approval, disbursement and ledger (track B)

```text
Read sections 16, 17, 18.6, 18.7, 24.4, 24.9, 27.15, 27.18 to 27.21 and 33.3. Build policies, approval workspace, loan
creation, disbursement, ledger posting, schedules, interest demand job and reconciliation, using
packages/finance-engine.

Gate:
- approval refused without an approved policy
- group of five with one rejection: four loans, zero ledger rows
- success without evidence refused; failed then successful transfer shows both attempts
- interest job run twice: one demand per instalment
- reconciliation clean
```

### Slice 7: Collection, receipts and overdue (track B)

```text
Read sections 19, 20, 23.6, 27.22 to 27.24, 28.6 and 33.3. Build the group sheet, individual payment, UPI and bank
confirmation, reversal, receipts, overdue list, ageing and follow-ups. Leave out offline mode, cash
handover and automatic reminders.

Gate:
- T-13 to T-15, T-19 and T-20
- the five-member example: four payments, four receipts
- same request sent twice creates one payment; 20 parallel payments leave a correct balance
- reversal by the requester refused; by another admin restores the balance
- payment still succeeds while the pdf service is stopped, and the receipt appears later
```

### Slice 8: Dashboards and reports (track C)

```text
Read sections 6.1, 6.3 to 6.6, 22 and 27.25. Build both dashboards with all KPIs and work lists, and the
reports Daily Collection, Active Loan, Disbursement, Overdue, Sales and Financial Summary in PDF and
Excel. Add Cash Book, Ledger and Loan Register if docs/company-answers says the Tamil Nadu Act
applies. Leave out charts.

Gate:
- every money KPI equals its report, difference 0.00
- a deliberately broken total shows "Does not reconcile" and blocks the final export
- agent reports contain only the agent's data
```

### Slice 9: Office server, backup, pilot and launch (track C)

```text
Read sections 29, 30.7, 33.4, 33.5 and 34. Write infra/office-server set-up steps, the backup
service, age checks, the outside monitor, restore scripts and runbooks. Do not touch Google,
Cloudflare or the office computer yourself: give me the steps and wait for my output.

Gate:
- encrypted full backup, change log and files visible in the Shared Drive
- full restore on a second computer, using Drive only, with reconciliation clean afterwards
- alerts received for: internet unplugged, backup stopped, second disk missing
- computer restarted from a power cut and the CRM returned by itself
- port scan of the office address showing nothing open
- scenarios E1, E2, E3, E5, E6, E7, E8, E9 passing
- launch checklist in section 30.7, each item signed or marked blocked
```

### Release 2 slices

```text
Slice 10, business loan: read 12, 19.4, 27.14. Gate: section 12.4, scenario E4, business receipt.

Slice 11, providers: read 8.3 to 8.8 and 30.4. Build adapters and labelled mocks, then one real
provider only after its contract is in docs/company-answers. Gate: all mock scenarios, E11, no bureau
data in any agent response.

Slice 12, reports: read 6.2, 21.4 and 22. Build the other nine reports, charts and performance, and
the Annual Statement if it applies. Gate: every total matches the ledger.

Slice 13, operations: read 9.4, 19.8, 20, 23.3 and 23.4. Build Drive copies, cash handover,
complaints, reminders, template editor and customer merge. Gate: identity file refused for Drive;
payment unaffected while Drive is down; no reminder outside 9 a.m. to 6 p.m.; E10 and E12.
```

---

*End of document.*
