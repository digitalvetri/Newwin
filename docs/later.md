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

## Walk-in verification (decision 0011)
- **Aadhaar secure QR signature check.** Needs UIDAI's secure QR format and the certificate that
  signs current QR codes (the listed Secure QR certificates expired in 2020 and 2021). Until then
  every walk-in Aadhaar goes to manual review. Needs a real masked e-Aadhaar / card sample to test.
- **e-Aadhaar PDF signature check.** The PDF's digital signature is not checked; only page 1 is
  rendered and masked.
- **Credit (CIBIL) check after Aadhaar.** No bureau membership or provider yet (Q-11, Q-17). The
  owner dropped Surepass as too costly.
- **OVSE registration (Q-19).** `aadhaar_ovse_registration` must be confirmed before production.
- **Lock direct registration.** `POST /customers` still accepts a person with no verified walk-in;
  refuse it once the tests and demo seed create customers through walk-ins.
- A wrong PDF password is recognised from poppler's message; not yet tested with a real
  password-protected e-Aadhaar.

## Verification checks restored (Slice 5 module, rebuilt 19 Dec 2026)
- Automatic retries after 1, 5 and 15 minutes (§8.4): a failed provider call waits for a manual retry.
- PAN name-match threshold: no setting exists yet; the mock answers match / mismatch only.
- Dashboard `pending_verification` / `pending_verifications` figures are still stubbed (show 0).
- No menu entry for `/verification/checks`; it is reached from an application's checks.
- Unconfirmed choices made while rebuilding (rule 1): 409 `already_verified` for a valid verified
  check; a not_submitted / pending / failed / expired check restarts in place; `credit_bureau`
  cannot start here (credit pulls are on the customer profile, migration 0009), so a product that
  requires it could never finish its checks; manual check types (aadhaar, voter_id, bank_account,
  business_document) go straight to manual review and are not gated on the OVSE setting, unlike
  walk-ins.
- Templates `LOAN_CARD` and `INCOME_GEN_APPLICATION`: their `template.hbs` use fields their
  `schema.json` does not declare (23 and 7), so they cannot be activated, and the loan and scenario
  tests stop at setup. `INCOME_GEN_APPLICATION` also holds 3 Tamil lines (rule 7: needs the
  company's verified text, not ours).
- Identity documents uploaded to a customer are now photos only (JPEG/PNG), and each photo passes
  the Aadhaar masking check before it is stored. An e-Aadhaar PDF goes through a walk-in instead.
- Six routes have no case in `apps/api/test/endpoints.test.ts`: `DELETE /applications/:id`,
  `GET /customers/:id/credit-report`, `POST /customers/:id/credit-report/pull`,
  `POST /customers/:id/pan-capture`, `GET /customers/:id/documents/application-form.pdf`,
  `GET /loans/:id/documents/loan-card.pdf`.

## Aadhaar autofill (decision 0012)
- Read the secure QR when it is legible (exact name, birth date, address, photo), once a real
  e-Aadhaar PDF confirms the format. The sample sent on 19 Dec 2026 was a screenshot whose QR is
  too small to decode (about 145 px for a code of roughly 140–177 modules).
- Use the card photo (from the QR) as the customer photo.
- Cards printing only the year of birth leave the date of birth for the agent to type.
- Remove the Surepass default URL in `customers.service.ts` (credit pulls), which the owner dropped.
- Worker test "stores a clean run with zero findings" fails now and then when tests run on a Mac
  against Postgres in Docker: `started_at` comes from the Node clock and `finished_at` from the
  database's `now()`, and a few milliseconds of clock difference breaks `finished_at >= started_at`.
  Take both times from the database.

## From decision 0014 (menu, expenses, two documents)
- Where each of the two documents should be printed: the owner will name the places.
- UPI "Scan here to pay" code for the loan card: waiting for the company's image.
- The Tamil page is a phone scan; a clean original (Word/PDF) from the company would print sharper.
- Holidays: if the company wants point 4 of its terms (meeting a day early on a holiday) automated,
  a holiday list must come back.
- Receipts: no receipt document is printed now; decide whether the company wants one.
- Expense receipts can be viewed but not replaced; a wrong receipt means correcting the entry.
- Templates API: the application form is viewed and switched on from the Disbursement tab (decision
  0018). Creating templates still has no screen.

## From decision 0015 (Loan products screen)
- Creating new loan products (`POST /products`): the three seeded ones cover today's work.
- Individual loan amounts are still not known [Q-22]; the company must give them before that product can be turned on.
- Real interest rate, method and processing fee [Q-23, Q-24, Q-25] are needed before real loans.

## From decision 0018 (guided Disbursement)
- The Documents tab still offers three forms that decision 0014 removed (terms statement, sanction
  letter, disbursement acknowledgement); their buttons only answer "no active template".
- A prepared payment cannot be cancelled before it is authorised.

## From decision 0022 (Aadhaar QR check, PAN and credit score)
- A paid Aadhaar API (OTP): only after New Win chooses a provider and signs with it.
- New Win must confirm its UIDAI (OVSE) registration [Q-19] before live use. Production refuses the
  Aadhaar check until `aadhaar_ovse_registration` is confirmed.
- UIDAI certificates: the newest one shipped ends on 3 Feb 2029. Add each new certificate to
  `apps/api/src/modules/walk-ins/uidai-certs` when UIDAI publishes it, or new QRs go to an admin.
- The Aadhaar upload on an existing customer is masked by hand. Use the walk-in's automatic masking there too.
- The quick form takes one existing loan; several are added up by the agent.
- Manual results record the provider as `uidai-secure-qr` even when the check was off or no QR was read.
- The System settings page is 87 px too wide on a 360 px phone (older than decision 0022).
- The approval page does not show the obligation ratio (§16.3), and `obligation_ratio_limit_pct` (Q-28) has no effect yet: the code that works it out is never called with the proposed terms. Found on 31 December 2026 while fixing R-03.
- `proposed_first_due_date` on an application is still accepted by the API, though no screen sends it. If one were sent, a sanction letter printed before the money is given could show a date other than 7 days after payment (F-09). Neither letter is in use (decision 0014). Remove the field when the letters are built.
