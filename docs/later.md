# Later

Ideas and gaps found while building, kept out of the current slice (CLAUDE.md rule 10).
Each line says where it came from.

## Security and sign-in

- Live breached-password check (k-anonymity API). Slice 1 uses an offline list of 1,257 common passwords. (§29.2)
- TOTP replay protection: refuse the same code twice within its 30-second window. (§4.5)
- Ask for the password again before sensitive actions (`ReauthDialog`, §28.4).
- Admin action to reset another user's MFA, with a reason and an audit row.
- TLS between the API and PostgreSQL (§29.2), needed when the database leaves the single host.
- Production secret file permissions: the API runs as uid 1000, so the secret files need a matching group and 0440, not root-only 0400. Decide with the installer. (§34.3)
- Rate-limit counters live in memory. Fine for one API process; move them to PostgreSQL if a second process is ever added.

## Messaging

- Invite and reset delivery by SMS or WhatsApp (Q-70). Until then, an admin hands the one-time code over in person, and that hand-over is audited.

## Screens

- Header search and notifications (§28.3): still pending after Slice 3. The customer list has its own search; the header search and the notification bell arrive with the notifications slice.
- Holidays: remove a date (the API replaces the whole year already; the screen only adds).
- Assignments screen: group and customer targets, and "move collections". Still pending after Slice 3, which built customers but not groups; they arrive with groups.
- Column picker and sorting for tables (§28.3).
- Tamil screen text, written by a Tamil speaker and checked by the company (§28.7, rule 7).

## Build and operations

- `pnpm deploy --legacy` re-reads registry metadata. Switch to `inject-workspace-packages` once its effect on local development is checked.
- CI publishes versioned images to the private registry (§34.2) once the registry is chosen.
- Healthcheck for `/api/v1/system/health` to report backups once the backup service exists (Slice 12).

## Finance engine (from Slice 2)

- Late-payment penalties and any grace period (§18.2, §18.5, Q-41). The engine reports overdue amounts and days overdue, but calculates no penalty and applies no grace yet. The penalty and fee components already have a place in the allocation order.
- Confirm how allocation spreads over several instalments (Q-40). The engine pays the oldest instalment first and, within an instalment, follows the policy's component order. Paying one component across all dues first (for example all interest, then all principal) gives the same §18.4 Example 4 figures but differs for partial payments that span instalments.
- When an advance held under `hold_as_advance` is applied to dues (Q-45). The engine records the advance and counts it in the closure quote; the ledger slice decides when it pays an instalment.
- Rescheduling: a new schedule version with a reason, paid instalments unchanged (§18.7).
- Waiver and write-off entries (§18.7, Q-47).
- T-13 to T-15, T-19 and T-20 (reversals, the interest-demand job run twice, two payments at once, payments around midnight IST): they need the ledger and the database, so they belong to the loans and collections slices.
- Effective rate by actual calendar days (XIRR) if the lawyer's answer on the legal method calls for it (§18.3). The engine uses periods and labels the result `methodConfirmed: false`.

## Customers, files and consent (from Slice 3)

- Merge screen and `POST /customers/{id}/merge` (§9.4, §27.9). Slice 3 detects duplicates and raises a review for each ADMIN; it does not merge.
- Reveal endpoint for full PAN, Voter ID or bank number (§27.9). It needs a fresh re-authentication, which §27 does not define. Until then the API returns masked values only.
- Religion and caste fields (Q-61). Not collected until the company confirms they are needed and lawful.
- PAN and Voter ID checks with a provider (Q-49). Slice 3 checks format and duplicates only.
- Age limits for borrowers (Q-28). Not enforced at registration; to be enforced when a loan application is made, once the limits are confirmed.
- Nominee guardian for a minor nominee: the §24.3 schema has no column for it. Needs a change request.
- The Aadhaar masking check reads images only. PDFs are accepted for other documents but not for identity documents. OCR for PDF pages is a later step.
- Existing loans in the wizard: the income step records "no existing loans" or the list sent by the API, but the screen has no editor for individual loan rows yet.
- Tamil screen text for the registration wizard and profile (§28.7, rule 7).
- Withdrawing a consent records the withdrawal; stopping the checks that depend on it lands with the verification slice.
- Real consent notices (Q-53). Slice 3 runs on DUMMY-v1 notice versions held in the unconfirmed setting `consent_notice_versions`; production refuses to start with them.
- Document verification (approve or reject): documents stay `pending` until the verification slice.

## Documents (from Slice 4)

- `POST /documents/generate`, `GET /documents/{id}` and signed copies (§27): they need applications, loans and payments, so they land with Slices 5 to 7.
- Side-by-side sign-off of the application PDF with the original paper form (Q-56). Until then the layout carries the "DUMMY LAYOUT" banner and production refuses to activate it. The religion options are also read from that form (Q-56, Q-61).
- A Tamil reader approves a printed page of the §33.6 rendering check on the company's own printer (§33.6). Slice 4 shows it on screen and as an image only.
- Serif copy-paste: in Noto Serif Tamil, `pdftotext` inserts spaces inside ற்ற and ன்ன (the code points are right and in order; Noto Sans Tamil extracts exactly). Check copy-paste in the viewers the company uses before choosing the serif face for borrower documents.
- The real undertaking text: 13 blocks stay `PENDING VERIFIED TRANSCRIPTION` until a verified transcription, the source scan and the confirmer are supplied (Q-57, §14). Field positions on the undertaking are also pending.
- Sanction letter, disbursement acknowledgement and receipt formats (Q-58, Q-59, Q-43, §23.5). All are DUMMY layouts now.
- Lender legal name and registration number (Q-12) and the grievance contact (§30) are unconfirmed settings; documents print DUMMY values until they are set.
- Tamil wording for borrower-facing documents (rule 7): only from verified, company-supplied text.
- Amounts in Tamil words.
- GROUP_SUMMARY and verification summary templates (§13.1: CRM-only data goes there).
- A template editor screen. Slice 4 loads versions by script (`pnpm --filter @newwin/database templates:load`) and the screen only lists, previews and activates.
- Recording that a version was previewed before it is activated.
- The family table running onto an extra page when it is long (§13 G) is handled by normal page flow; a check with a real long family is still to do.

## Sales and verification (from Slice 5)

- `POST /documents/generate` and signed copies (Q-60) for applications: Slice 6. Step 5 of the wizard shows the borrower numbers and says documents come after approval.
- Approve and reject (§27.18): Slice 6. Slice 5 has start-review and request-correction only (decision 0003).
- Credit report viewer and the `credit_reports` rows for bureau results (§8.5); Aadhaar offline XML or QR (§8.3): R2. The mock bureau records an attempt only.
- Which consent purpose Voter ID, bank and business document checks need (new question): `verification_consent_purposes` is unconfirmed and uses `loan_processing` as a DUMMY choice.
- Per-member amounts (Q-22): the group wizard offers the product's `crm_requested` amounts per member. The DUMMY individual product has its own DUMMY amount list.
- Group size and membership rules (Q-33): no limit is applied while `group_size_limits` is unset; membership in another group and members of one household are warnings only.
- Required checks per product (Q-55): the DUMMY products require PAN only; the real products require none until confirmed.
- Guarantor rule (Q-30): reported as unconfirmed, not enforced, while `guarantor_required` is unset.
- Daily expiry job for verified checks (Q-54): `expired` is handled when it is set, but nothing sets it yet.
- Verification runs in the API process. If it restarts while a check is `processing`, the check stays there; a sweep that marks such checks `failed` (outcome `timeout`) belongs with the worker jobs.
- Tamil screen text for the sales and verification screens (§28.7, rule 7).
- Leaving the group wizard's member list: a member left unticked on a draft is ticked again on reload, because every active member must be on the application (§15.3 check 8). Removing someone means they leave the group first.


## Approval and disbursement (from Slice 6)

- Products: create and edit endpoints, the product options editor and holiday screens (§27.15). Slice 6 reads products only.
- Rescheduling (new schedule versions after sanction): R2.
- Payout integration with a bank or UPI API (Q-72): the admin records the bank's answer by hand, with evidence.
- Final sanction letter and disbursement acknowledgement formats (Q-58, Q-59): both are DUMMY layouts.
- Which signed documents are required before disbursement (Q-57, Q-60): `disbursement_required_signed_documents` is unconfirmed; the Tamil undertaking joins it once Q-57 is answered.
- Approval amount limit per approver (Q-64): `approval_amount_limit` is unconfirmed and applies no limit.
- Generated PDFs render in the API process after the transaction commits (planned for the worker). ~~If the API restarts while a document is `queued`, it stays queued~~: closed in Slice 7, the API retries queued documents every 30 s (decision 0005).
- A system user for postings made by jobs: interest demands are posted in the name of the user who created the schedule (the disbursing admin), because the ledger requires a user.
- Income limit check and bureau warnings in the approval workspace (§16.2): need the confirmed income limits and real bureau results.
- Fee rounding: a percent fee is rounded to the paisa in the policy's rounding mode; confirm with the company.
- Interest rounding mode within an instalment (§18.4 uses half up): confirm with the company.
- `weekly_off_days` for due dates is not applied; only holidays are, through the policy's holiday rule.
- Reversal: interest demands already posted are waived with `waiver` credits, and the loan is cancelled. Confirm the accounting treatment with the company's accountant.
- Reconciliation checks 3 and 4 of §33.3 (payments and cash): still open after Slice 7. Check 3 needs a design for comparing payments with allocations and the ledger in the reconciliation run; check 4 needs cash handover, which is left out of Slice 7.

## Collection and overdue (from Slice 7)

- Offline collection on the phone (§19.6): the API already takes a `client_uuid` per payment, so a queued payment that is sent twice is recorded once.
- Cash handover from agent to branch and its reconciliation (§19.7).
- Automatic reminders (SMS or WhatsApp) before and after a due date (§20.3).
- Group summary statement (Q-43): the GROUP_STATEMENT template stays a draft.
- Loan closure and the closure certificate.
- Waiver and write-off (Q-47).
- Home-visit suggestion for long overdue loans.
- Grievances (R2).
- How far back a payment may be dated: a company decision. Today any past time is accepted and a future time is refused; the business date is the IST date of `collected_at`.
- Money above what is due (Q-45): refused with 422 `amount_exceeds_due` until the policy is set.
- Contact limit per week (Q-41): `contacts_per_week_limit` is not set, so the API only warns.
- Receipt language: receipts render in English. Tamil receipt text waits for approved wording (rule 7).
- Receipt templates (WEEKLY_RECEIPT, INDIVIDUAL_RECEIPT, BUSINESS_RECEIPT) are DUMMY layouts and drafts until an admin activates them. Until then a payment posts with its receipt number but no PDF, and printing answers 409 `template_not_active`.


## Dashboards and reports (from Slice 8)

- Charts (§6.2, `GET /dashboard/charts/{chart}`): R2.
- Statutory reports (Cash Book, Ledger, Loan Register, Annual Statement; Forms X to XIII): only if the company confirms the Tamil Nadu Act applies. `docs/company-answers` has no answer yet, and the columns must come from the official forms.
- The other nine reports of §22.1: Customer, Group, Center, Verification, Approval, Weekly Collection, Monthly Collection, Agent Performance, Branch Performance.
- The customer filter of §22.2 (reports filter by group, PIN code and the others, not yet by customer).
- Exports render in the API process (planned for the worker), and the page asks for the result instead of a notification (§22.4 "notify when ready").
- Waived and written-off principal in the principal check stay ₹0.00 until waiver and write-off exist (Q-47).
- Loans made through the normal flow get no `collection_assignments` row; an agent reaches them through their customers. Assigning a collector at disbursement is a company decision.
- Live refresh of dashboard figures on committed events (§26.4, data flow 10): the page loads live figures when opened or when a filter changes.


## Operations and closure (from Slice 9)

- Early closure and settlement (Q-35), waiver and write-off (Q-47): closure is automatic only when nothing is owed.
- Tamil undertaking PDF with application versions: waits for approved Tamil text (rule 7).
- Offline mode for agents (§19.7, Q-44): paper receipt books meanwhile (`runbooks/office-offline.md`).
- Live copies of receipts and reports to Drive (Slice 13).
- Scenarios E4, E10, E11, E12 (§33.4): their features come in later slices.
- Verification validity per check type (Q-54): `verification_validity_days` is `{}` (no expiry) until the company sets it.
- An admin action "end all sessions" (today a database statement in `runbooks/stolen-computer.md`).
- Re-encryption job to rotate `field_key` and `index_key`.
- Drive storage alarm: Shared Drives often report no total in `rclone about`; the check then only reports an unreachable remote. The company's Workspace storage page is checked monthly instead.
- Disk health (SMART) alert to the outside monitor; today a monthly manual check.
- Login check in the release smoke test (needs a dedicated test account in production).

## UI refresh (decision 0008)

- Sidebar count badges (approvals waiting, checks waiting): needs a light counts endpoint, because the shell reloads on every page.
- Collapsible filter bar with an active-filter count on desktop (today the bar is always open).

## Application field agent (decision 0009)
- A "Start check" button on the customer profile, next to each document, so checks can start
  right after registration without opening an application (consent still required).
