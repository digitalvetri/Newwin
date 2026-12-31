# NEWWIN log

The work order is [NEWWIN_FINAL.md](NEWWIN_FINAL.md). Branch `newwin-final`, started from `fix/new-win-dec31`.

**Current phase:** 5 Sales
**Next step:** C-18 to C-24 and the forms of C-26

## Items

| ID | What | Status | Files | Commit | Test | Screenshot |
|---|---|---|---|---|---|---|
| C-01 | Dashboard: new boxes at the top | not started | | | | |
| C-02 | Weekly savings collected with the loan | not started | | | | |
| C-03 | Dashboard: work and lists below the three rows | not started | | | | |
| C-04 | Verification: scan the Aadhaar and everything fills in | done | walk-ins.tsx, qr-scan.tsx, aadhaar-card.tsx, walk-ins module | `b3e6d41` | screens-people, aadhaar-qr | phase-3/C-04-* |
| C-05 | Verification step 2: ID card, credit score and bank statement | done | checks.tsx, people module, integrations.tsx, approval.tsx | `b3e6d41` | people, people-rules, screens-people | phase-3/C-05-* |
| C-06 | Customers: a neat customer ID | done | 0020_people.sql, customers module | `b3e6d41` | people (50 at once), screens-people | phase-3/C-06-* |
| C-07 | Customers: full mobile number and choosing the branch | done | customers.tsx, scope | `b3e6d41` | people, screens-people | phase-3/C-07-* |
| C-08 | Customer details: the registration form | done | customer-parts.tsx, customers.tsx, customer-map.tsx | `b3e6d41` | screens-people, screens-money, screens-customers | phase-3/C-08-* (printed form follows in Phase 5 with C-26) |
| C-09 | Settings: branches only. Centers are created in Sales | done | organization, center-box | `4e4173f` | `screens-base.test.ts`, `base.test.ts`: branch made in Settings can be chosen at once; center made mid-sale keeps what was typed | [phase-2](proof/phase-2) C-09, C-18 |
| C-10 | Settings: company details can be edited and saved | done | organization, company.ts, 0019 | `4e4173f` | `screens-base.test.ts`: refused with plain words, saved, reloaded; licence reminder 20 days left | [phase-2](proof/phase-2) C-10 |
| C-11 | "Field Executive" instead of "Agent" | done | all screens, messages, reports | `4e4173f` | `pages.test.ts` fails on the word agent on any page | [phase-2](proof/phase-2) |
| C-12 | Settings: one "Users" page, and roles made by the Admin | done | users, roles, 0018 | `4e4173f` | `screens-base.test.ts`, `users-roles.test.ts`: own role with only Collection sees only Collection, API refuses the rest | [phase-2](proof/phase-2) C-12 |
| C-13 | Staff code, attendance, check in and check out | done | attendance, check-in-bar, 0019 | `4e4173f` | `screens-base.test.ts`, `base.test.ts`, `attendance.test.ts` | [phase-2](proof/phase-2) C-13, C-31 |
| C-14 | Settings: loan products, made simple | done | 0021_products.sql, products module and page, terms.ts, finance-engine dates | `33c0eff` | products, screens-products, pay-ways, money-check | phase-4/C-14-* |
| C-15 | Settings: what stays and what goes | part: page layout done, starting values with the items they belong to | settings | `4e4173f` | `pages.test.ts` |  |
| C-16 | Profile: each person keeps their own details up to date | done | profile, photo-crop | `4e4173f` | `screens-base.test.ts`: photo with move and zoom, own details, reload | [phase-2](proof/phase-2) C-16 |
| C-17 | The app's name | done | index.html, logo files | `4e4173f` | `pages.test.ts` | [phase-2](proof/phase-2) |
| C-18 | Sales: group loan, first the group and the center | not started | | | | |
| C-19 | Sales: group photo and members | not started | | | | |
| C-20 | Branch, center, group, and their leaders | not started | | | | |
| C-21 | Sales: amount, weeks and purpose for each member | not started | | | | |
| C-22 | Sales: the whole group loan in one form | not started | | | | |
| C-23 | GRT: a separate page before Loan Approval | not started | | | | |
| C-24 | Sales: every form of the customer inside the application | not started | | | | |
| C-25 | Loan Approval and Disbursement must really work from end to end | not started | | | | |
| C-26 | New Win's own forms | not started | | | | |
| C-27 | Disbursement: simple and complete | not started | | | | |
| C-28 | Collection: everything on the first page | not started | | | | |
| C-29 | Expenses: from A to Z | not started | | | | |
| C-30 | Reports: complete and good to look at | not started | | | | |
| C-31 | Staff: check in at the top, attendance, salary and pay slip | part: check in bar and attendance done, salary in phase 8 | check-in-bar | `4e4173f` | `screens-base.test.ts` | [phase-2](proof/phase-2) C-31 |
| C-32 | New look: dark cherry and gold | part: colours, logo, menu done, login tree in phase 9 | styles, AppShell | `4e4173f` | `pages.test.ts` at 375, 768, 1440 | [phase-2](proof/phase-2) |
| F-01 | The loan opens and says "This loan has no approved terms". Payment page, payment, closure quote and documents answer with the same reason (c | done before this run | see NEW_WIN_FIX_LOG.md | `87791e4` | `fix-list-money.test.ts`: 3 failed before, 3 pass after. loans 6, collections 13, templates 14 pass | |
| F-02 | "Fix" on the income line opens "Confirm the income for this loan" with the last saved amounts and other loans, and one "Confirm" button, the | done before this run | see NEW_WIN_FIX_LOG.md | `429a584` | `screens-money.test.ts`: agent starts a repeat loan, Fix, Confirm, back at the loan with the line gone. Passes | |
| F-03 | A payment, a receipt and the payment record now show the same three lines: "Principal outstanding", "Interest due, unpaid", "Total balance a | done before this run | see NEW_WIN_FIX_LOG.md | `54f8477` | `screens-money.test.ts` failed before (words missing), passes after; `fix-list-money.test.ts` parts add up to the stored | |
| F-04 | The card on the payment page asks the server again after every payment. It reads its own loan only, not the first 100 loans due, and says so | done before this run | see NEW_WIN_FIX_LOG.md | `0c41c5c` | `screens-money.test.ts` (real browser): failed before, card still showed ₹1,023.00; passes after, card shows ₹523.00 | |
| F-05 | One reader for typed amounts, used by the server and by every amount box: `9000`, `9,000`, `1,00,000` and `9000.00` are the same amount. Tex | done before this run | see NEW_WIN_FIX_LOG.md | `a43b0c9` | `packages/contracts/test/money.test.ts` 28 pass (none could pass before: only `9000.00` was accepted by the server field | |
| F-06 | The product was "On" with no policy, so there was no rate to work from. The DUMMY products now have an approved DUMMY policy. A product that | done before this run | see NEW_WIN_FIX_LOG.md | `5fc9c42` | `fix-list-money.test.ts` and `screens-money.test.ts` (browser shows ₹1,023.00 a week). All 24 suites, 396 tests, pass | |
| F-07 | The application page has the same "Download" for each borrower as the customer page, for that loan. Below it, "Copies saved at submission" l | done before this run | see NEW_WIN_FIX_LOG.md | `5840ec4` | `screens-customers.test.ts`: failed before, passes after; same button found on both pages | |
| F-08 | New flat loans: total interest is rounded down to a whole rupee before the schedule is built (one rule, `FLAT_TOTAL_INTEREST` in `apps/api/s | done before this run | see NEW_WIN_FIX_LOG.md | `25955f1` | Engine: hand-worked ₹10,000 and ₹15,000 loans, and 520 size/length pairs (63 pass, 100% coverage). API: a new loan is 10 | |
| F-09 | The CRM sets the first due date: 7 days after the day (India time) the money was given, then every 7 days (one rule, `firstDueOn` in `apps/a | done before this run | see NEW_WIN_FIX_LOG.md | `2fa6484` | `fix-list-money.test.ts`: money given 01:30 on 15 Dec gives 22 Dec, 29 Dec, 5 Jan … 23 Feb, worked out by hand; another  | |
| F-10 | "Continue" uploads a photo that was chosen but not uploaded. An Aadhaar picture without its black box is not sent; the page says what to do. | done before this run | see NEW_WIN_FIX_LOG.md | `a343541` | `screens-customers.test.ts`: failed before, passes after; the unmasked Aadhaar picture is not in the database | |
| F-11 | The income form starts from the newest saved record: area, both incomes, family size, other income and other loans. "No existing loans" is n | done before this run | see NEW_WIN_FIX_LOG.md | `429a584` | `screens-money.test.ts`: failed before (boxes empty, box ticked), passes after | |
| F-12 | The card now names the three steps there are: "3 steps: borrower, loan, check and submit". The group card (5 steps) was right | done before this run | see NEW_WIN_FIX_LOG.md | `2597f1c` | `screens-customers.test.ts` (real browser, desktop and 375 px): failed before, passes after | |
| F-13 | Verification opens on "All" for everybody. Each tab still shows how many people it holds | done before this run | see NEW_WIN_FIX_LOG.md | `4289626` | `screens-customers.test.ts`: failed before, passes after | |
| F-14 | With nothing due the card says "Nothing due today, ₹523.00 collected" instead of a percentage. The count is now called "Customers with a loa | done before this run | see NEW_WIN_FIX_LOG.md | `3cd69c6` | `screens-customers.test.ts`: failed before, passes after; the week table holds ₹523.00 on the day it was paid | |
| F-15 | With nothing due the card says "Nothing due today, ₹523.00 collected" instead of a percentage. The count is now called "Customers with a loa | done before this run | see NEW_WIN_FIX_LOG.md | `3cd69c6` | `screens-customers.test.ts`: failed before, passes after; the week table holds ₹523.00 on the day it was paid | |
| F-16 | The list shows the agent who answers for the loan: who collects it, else the agent of the group or borrower, else who registered them, else | done before this run | see NEW_WIN_FIX_LOG.md | `5a4bc37` | `screens-customers.test.ts`: failed before ("—"), passes after ("DUMMY Agent A"). reports 7, collections 13, scope 9, en | |
| F-17 | One helper, `counted`, writes "1 loan" and "2 loans" everywhere a count stands before a word: overdue, collection, sales, dashboard, reports | done before this run | see NEW_WIN_FIX_LOG.md | `eb1063c` | `screens-customers.test.ts`: overdue, due and report pages failed before, pass after. sales 14, reports 7 pass | |
| F-18 | In every table the Status column stays in view at the right edge while the other columns scroll | done before this run | see NEW_WIN_FIX_LOG.md | `845fedb` | `screens-customers.test.ts` at 820 px on payments, applications, customers and loans: failed before, passes after | |
| F-19 | One rule in `apps/api/src/common/age.ts`: at least 18 completed years on the day of the check, birthday today counts, no upper limit. The se | done before this run | see NEW_WIN_FIX_LOG.md | `68709ea` | `minimum-age.test.ts` 6 pass: born 2020, one day short of 18, 18 today, 90, changed date, old record. walk-ins 26, custo | |
| F-20 | The button is gone from the list. At the bottom of the customer page, "Deactivate customer" asks first and says what it means; "Activate aga | done before this run | see NEW_WIN_FIX_LOG.md | `ff4b09b` | `screens-customers.test.ts`: failed before, passes after; server refusal 409 `customer_has_loan`. customers 18 pass | |
| R-01 | Only the Admin can accept an Aadhaar whose QR was not read, and must type the last four digits if none were read. Every screen then says "Ch | done before this run | see NEW_WIN_FIX_LOG.md | `b952f50` | `aadhaar-first.test.ts` 4 pass; `screens-lending.test.ts` 2 pass at desktop and 375 px; walk-ins 26, aadhaar-qr 25, sale | |
| R-02 | The server refuses to approve or reject an application for the person who created it or submitted it, also while they hold the Admin role fo | done before this run | see NEW_WIN_FIX_LOG.md | `07d37e3` | `lending-controls.test.ts` 2 pass (created it; submitted it). loans 6, sales 14 pass | |
| R-03 | The approval page and the list of applications warn with the days late and the unpaid amount of each loan the borrower has here, the same fi | done before this run | see NEW_WIN_FIX_LOG.md | `e29cc03` | `lending-controls.test.ts` 4 pass (11 days late, ₹1,546.00 unpaid, ₹4,433.00 a month, all worked out by hand); `screens- | |
| R-04 | A result from a MOCK, or from a card signed with the DUMMY test key, says "Not checked" on the walk-in, customer, application, approval and | done before this run | see NEW_WIN_FIX_LOG.md | `a170047` | `aadhaar-first.test.ts` 14 pass, 3 of them for R-04, 2 with the app switched to production; scenarios 9, sales 14, loans | |
| R-05 | 37 settings New Win still has to confirm; replaced in this run by C-15 | not started | | | | |
| R-06 | One rule in `apps/api/src/modules/collections/confirmer.ts`: a field agent's UPI or bank payment is confirmed by the Credit Manager, a Credi | done before this run | see NEW_WIN_FIX_LOG.md | `22502ba` | `collections.test.ts` 14 pass (one new, one now confirms as the Credit Manager), scenarios 9, money check 4, `roles.test | |

## Gates

| Phase | Result |
|---|---|
| 0 Prepare | 497 tests pass, 0 failed, 0 skipped; types, lint and build clean; backup restored with the same counts, money and tables; 105 pictures of the pages as they were (docs/proof/before). The new page test found two old faults on System settings (too wide on a phone, shows "null"); C-15 removes that page |
| 1 Faults | All 20 F items and R-01 to R-04, R-06 were finished before this run. K1 was run again: 120 figures the same, 18 wrong-role attempts refused. R-05 is replaced by C-15 |
| 2, Base | All 34 API and screen suites, database 62, contracts 43 pass; type check, lint and build clean; 4 roles x every page x 3 widths without a console error |
| 3 People | 42 suites, 595 tests passed; rehearsal of 0020 kept counts, payments, ledger, schedules and balances |
| 4 Loan rules | 43 suites, 614 tests passed; finance engine coverage 100%; 0021 kept counts, payments, ledger, schedules and balances, and products keep their rate, amounts and counts |

## Choices I made

| Where | Choice |
|---|---|
| Form pictures | The three pictures were not in docs/forms. They are the ones New Win sent in the chat on 19 Dec 2026, so they were taken from there. The payment QR, group and customer number on the loan card are hidden in the copy kept in git, because the repository is public. The full picture stays on this computer only (docs/forms/loan-card-original.jpg) |
| Test clock | The tests move the clock from outside: they set the date inside the test program and replace one database function (business_today). The app itself has no switch for the date, so production cannot have one either |
| C-12 | Admin keeps the K3 rights and cannot be edited. Settings and Users are never in the tick list |
| C-12 | Field Executive choices are active people whose role makes sales or collects |
| C-12 | A login code starts a stopped login again. Removed roles stay in the history |
| C-12 | Reports follow the pages a role may open |
| C-13 | Check in is for every role except Admin, also when the role has no Attendance page |
| C-09 | Centers shared by several people stay shared until someone chooses one Field Executive. Nobody lost a customer |
| C-10 | Company PAN and GST are stored as plain text because they are printed for the public. The licence reminder is worked out when the page opens |
| C-10 | The old lender settings and the System settings page are gone. The old address leads to Company details |
| C-13 | The first office times ever count from the 1st of the month, later ones from today, so finished days never change |
| C-32 | Whole rupees are shown without .00, everywhere on the screens. Paise show when there are any |
| C-32 | The logo is traced from the 512 px picture |
| C-12 | MOCK messages reach nobody, so the one-time code is shown to the Admin once |
| Other loan now, when an earlier answer was No | Asked again, never ticked in advance (F-11) |
| Maps and area search | Drawn locally and marked MOCK MAP; no outside map service is called |
| Who may read a full credit report | Admin and Credit Manager; a Field Executive sees the result only |
| Unsaved form text | Kept in the browser tab, cleared on save and on sign-out |
| A photo of an Aadhaar without a readable QR | The Admin compares the card by hand; no last four digits asked from staff |
| C-14 | Existing product IDs (such as GROUP) stay. New ones are LP-001, LP-002 |
| C-14 | Saving a product asks no password again. It is written to the audit log with the old and new terms |
| C-14 | A product on reducing interest, a percentage fee or a fee cut from the loan shows Open and save it, and cannot be used until the Admin saves it in the new form |
| C-14, C-26 term 4 | Due dates move only for the holiday list. Weekly offs do not move them. Each date is counted from the payout, so one holiday never pushes the later ones |
| C-14 | A sent application keeps its own terms, also when the product is changed or turned off afterwards |
| C-05 | A loan can be tried out in Can they repay, before anybody applies. Nothing is saved |

## Needed from New Win

| What | Why |
|---|---|
| Logo | The original logo drawing (SVG, AI or PDF). The app uses a copy traced from a picture |
| Text messages | A messaging provider for login codes. Until then the Admin hands the code over |
| Credit provider | Account, price and written confirmation; CRIF High Mark is prepared but cannot be switched on |
| Map provider | Choice and key, if real streets are wanted on the customer map |
| Extra days before the first payment (term 9 of the Tamil page) | The paper says extra interest is taken for extra days. The first payment is always 7, 14 or 30 days after the money, so the app charges nothing extra. New Win should confirm |
