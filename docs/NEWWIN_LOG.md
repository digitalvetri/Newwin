# NEWWIN log

The work order is [NEWWIN_FINAL.md](NEWWIN_FINAL.md). Branch `newwin-final`, started from `fix/new-win-dec31`.

**Current phase:** All phases done
**Next step:** nothing; the report is docs/NEWWIN_REPORT.md. Not pushed, not deployed

## Items

| ID | What | Status | Files | Commit | Test | Screenshot |
|---|---|---|---|---|---|---|
| C-01 | Dashboard: new boxes at the top | done | dashboard.tsx, dashboard.service.ts, figures.service.ts | `1bfae83` | dashboard, screens-roles, screens-customers | phase-7/A7-dashboard-* |
| C-02 | Weekly savings collected with the loan | done | savings.service.ts, figures.service.ts, 0025_money.sql | `1bfae83` | savings, money-check, screens-collection | phase-6/C-02-* |
| C-03 | Dashboard: work and lists below the three rows | done | work-panel.tsx, dashboard.service.ts | `1bfae83` | dashboard, screens-roles | phase-7/A7-dashboard-* |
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
| C-15 | Settings: what stays and what goes | done | modules/settings, database/src/settings.ts | `fc26c28` | pages, endpoints, database settings tests |  |
| C-16 | Profile: each person keeps their own details up to date | done | profile, photo-crop | `4e4173f` | `screens-base.test.ts`: photo with move and zoom, own details, reload | [phase-2](proof/phase-2) C-16 |
| C-17 | The app's name | done | index.html, logo files | `4e4173f` | `pages.test.ts` | [phase-2](proof/phase-2) |
| C-18 | Sales: group loan, first the group and the center | done | sales.tsx, sale-form.tsx, sales.service.ts, 0022_sales.sql | `1bfae83` | sales, screens-sales | phase-5/C18-* |
| C-19 | Sales: group photo and members | done | sale-form.tsx, sales.service.ts | `1bfae83` | sales, screens-sales | phase-5/C19-* |
| C-20 | Branch, center, group, and their leaders | done | sales.tsx, organization, groups | `1bfae83` | sales, screens-sales | phase-5/C20-* |
| C-21 | Sales: amount, weeks and purpose for each member | done | sale-form.tsx, sales.service.ts | `1bfae83` | sales, screens-sales | phase-5/C21-* |
| C-22 | Sales: the whole group loan in one form | done | sale-form.tsx, sales.service.ts | `1bfae83` | sales, screens-sales | phase-5/C22-* |
| C-23 | GRT: a separate page before Loan Approval | done | grt.tsx, grt.service.ts | `1bfae83` | sales, screens-sales | phase-5/C23-* |
| C-24 | Sales: every form of the customer inside the application | done | customer-forms.tsx, documents.service.ts | `1bfae83` | forms, screens-forms | phase-5/forms-* |
| C-25 | Loan Approval and Disbursement must really work from end to end | done | approval.tsx, payouts.tsx, approvals.service.ts | `1bfae83` | lending-controls, screens-lending, screens-collection | phase-5/C25-* |
| C-26 | New Win's own forms | done | form-data.service.ts, built-in forms, 0023_forms.sql | `1bfae83` | forms, screens-forms | phase-5 |
| C-27 | Disbursement: simple and complete | done | payouts.tsx, disbursements.service.ts, 0025_money.sql | `1bfae83` | loans, screens-collection, screens-roles | phase-6/C-27-* |
| C-28 | Collection: everything on the first page | done | collection.tsx, desk.service.ts, collections.service.ts | `1bfae83` | collections, savings, screens-collection | phase-6/C-28-* |
| C-29 | Expenses: from A to Z | done | expenses.tsx, expenses module, 0026_expenses.sql | `1bfae83` | expenses, screens-expenses | phase-8/C-29-* |
| C-30 | Reports: complete and good to look at | done | pages/reports.tsx, modules/reports | `fc26c28` | reports-all, reports, screens-reports, pages, break-speed | docs/proof/phase-7 |
| C-31 | Staff: check in at the top, attendance, salary and pay slip | done | salary.tsx, salary module, attendance, 0024_salary.sql | `1bfae83` | salary, screens-salary | phase-8/C-31-* |
| C-32 | The look: colours, type, logo, login page, movement | done | styles.css, AppShell.tsx, sway-tree.tsx, auth.tsx, ui.tsx | `234e320` | screens-login, pages (contrast, widths, errors) | docs/proof/phase-9 |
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
| R-05 | 37 settings New Win still has to confirm; replaced in this run by C-15 | done by C-15 | see C-15 | `fc26c28` | see C-15 | see C-15 |
| R-06 | One rule in `apps/api/src/modules/collections/confirmer.ts`: a field agent's UPI or bank payment is confirmed by the Credit Manager, a Credi | done before this run | see NEW_WIN_FIX_LOG.md | `22502ba` | `collections.test.ts` 14 pass (one new, one now confirms as the Credit Manager), scenarios 9, money check 4, `roles.test | |

## Gates

| Phase | Result |
|---|---|
| 0 Prepare | 497 tests pass, 0 failed, 0 skipped; types, lint and build clean; backup restored with the same counts, money and tables; 105 pictures of the pages as they were (docs/proof/before). The new page test found two old faults on System settings (too wide on a phone, shows "null"); C-15 removes that page |
| 1 Faults | All 20 F items and R-01 to R-04, R-06 were finished before this run. K1 was run again: 120 figures the same, 18 wrong-role attempts refused. R-05 is replaced by C-15 |
| 2, Base | All 34 API and screen suites, database 62, contracts 43 pass; type check, lint and build clean; 4 roles x every page x 3 widths without a console error |
| 3 People | 42 suites, 595 tests passed; rehearsal of 0020 kept counts, payments, ledger, schedules and balances |
| 4 Loan rules | 43 suites, 614 tests passed; finance engine coverage 100%; 0021 kept counts, payments, ledger, schedules and balances, and products keep their rate, amounts and counts |
| 10 Prove it, full run on 071245e | 59 of 59 suites pass (52 of the app, 7 of the packages), with the working month and every link of every role |
| 10 round 1 | 58 of 63 suites passed. Found and fixed: a paper in print lost its connection at a restart, the Field Executive's daily collection report was slow, a door number could hold a full Aadhaar number, and eight smaller points of a fresh review. Two tests had a fixed date or a race |
| 10 round 2 | 62 of 63 suites passed. The speed suite failed by 0.09 s, because three browsers and a forgotten hunt server of ours ran beside it; alone it passed 8 of 8. A script opened pages as all four roles and every picture was looked at: nothing new |
| 5 to 9 | Built one after another on the same branch. Each was checked with its own suites on the way; all of them together in the full run on 071245e and in the rounds below |
| 10 round 3 | Does not count. The month test failed once: it typed into the part before, because the address changes a moment before the page. Proved 16 of 16 times on a slowed browser; the test now waits for the heading. Then the computer was closed from 12:00 to 15:13, and every other failure came after that. Nothing found in the app |
| 10 round 4 | 63 of 63 suites passed, 1,007 tests, none skipped. Hunt: expense dated ahead refused, a right one saved, a payment taken, product, user and payout opened. Nothing found |
| 10 round 5 | 63 of 63 suites passed, 1,007 tests, none skipped. Hunt: that payment reported as wrong and cancelled by the Admin (collected, overdue and income went back), the expense approved, a used phone number, a wrong rate and a page not allowed refused. Nothing found. The second clean round in a row; the app did not change since round 2. Type check, lint and build clean |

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
| C-22 | A form saves itself while it is filled in. Submitting it makes all numbered records in one step, or none |
| C-18 | A group's name can be used again after the old group closed. The group ID (GRP-0012) is given when the form is opened; old groups keep their NWG numbers |
| C-20 | The group leader and the CGT are needed at submit; the group photo is needed when the GRT is marked done |
| C-19 | Members are fixed after submit. A person stays blocked for a new group while their old group still runs, also when their own loan is closed. An individual borrower with a running loan is not blocked in Sales, the approver sees it |
| C-23 | A member added after the GRT means the GRT is held again. The person sent to a GRT can open that group until it is done. Late GRTs stay under Today |
| C-25 | A product that was turned off can stay in a saved form but cannot be submitted. Whoever started the form counts as its maker, so they cannot approve it |
| C-25 | Sending back is done from Loan Approval |
| C-26 | The bank lines on the application stay blank. If the approved amount differs from the amount asked, a new Tamil page must be signed and the old one is kept |
| C-26 | The Tamil page is marked SAMPLE for anything that is not a weekly group loan. In production a signed sample does not count |
| C-26 | Plain spelling mistakes on the paper were corrected (Martial, natice, PRINCIPLE). The date of birth of the co-borrower and whose mobile it is print blank because the app does not ask |
| C-26 | Guarantor on the paper is the co-borrower in the app |
| C-27 | Charges are received at the payout, in cash or UPI, and never cut from the loan |
| C-27 | A wrong payout entry puts the loan back to To pay under a new number. The old entry stays with a line through it. The same bank reference may be used again |
| C-27 | The Admin can give the money only with a reason, which is kept. The payout date may be earlier, never later than now. The photo is optional, the signed papers are not |
| C-27 | 7 days after the payout wins over the meeting day for the first payment |
| C-28 | Money over what is due goes to savings, unless Next week too is chosen. Interest of a payment made ahead is counted with that payment |
| C-28 | A payment by UPI that waits for a check hides the person from the late lists if it covers what is late, and is not asked for again |
| C-28 | Kept promises stay in the list for 30 days. Someone who paid a part today is under Part paid, not under To collect |
| C-28 | Not collected holds who said they cannot pay that day, or a past day without a payment |
| C-02 | Savings are given back only after the loan is closed, the full amount. The Admin approves, another person pays. A payment whose cancelling would make the savings negative cannot be cancelled |
| C-02 | A UPI payment confirmed after the loan closed goes to savings |
| C-29 | Only an entry made by the Admin counts at once. Nobody can approve their own entry. A salary entry cannot be marked wrong under Expenses, only under Salary |
| C-29 | A repeating expense starts at most 12 months back; a month can be skipped with a reason. A limit covers all branches together, with the waiting entries |
| C-29 | The credit check expense is made only when a check was charged and a price is set, without the customer's name |
| C-29 | Everyone except the Admin sees salaries as one amount for each day and branch |
| C-31 | Leave is unpaid unless the Admin ticks Leave days are paid. New Win should confirm |
| C-31 | The expense of a salary is the net pay plus the advance taken back. An advance makes no expense. PF, ESI and professional tax are typed, not worked out |
| C-31 | A missing check-out stops the month from being paid. A paid month locks its attendance |
| C-01 | One dashboard for every role, each for the customers they may see. The branch choice applies to the whole page |
| C-03 | To disburse counts loans, not applications. Failed transfers are under Other work |
| C-03 | A cancelled payment is not in the number of Collected today; on its page it stays with a line through it |
| C-27 | The nightly check has no page. When it finds a difference the Admin sees it at the top of the dashboard |
| C-12 | Signed-in people may send 1,000 requests a minute, because a page with photos needs more than 30. The login limits did not change |
| C-32 tablet | Below 1024 px lists show as cards, two beside each other, because a fixed status column covered amounts |
| C-32 amber | Amber labels are written on white with an amber line, so the words reach 4.5 to 1 |
| C-02, C-10 | Payment and payout receipts are the app's own papers: figures and the company's details, no legal wording. They are always on |
| C-14 | New login code asks first, because it signs the person out everywhere |
| C-30 | R-05 of the report list is replaced by C-15: there is no settings page |
| A UPI payment confirmed late, or cash typed in late | Pays the instalments that are due by now, before anything goes to savings. Money given as savings on top of what was due that day stays savings. 'Next week too' is refused while a payment of the loan waits to be checked |
| Savings of a loan that opens again | Not approved and not paid out until the loan is closed again |
| Two people in 'Family and income' at once | The second save is refused with a button that loads the new details |
| Full Aadhaar number in a paper | Photos of papers are covered as cards are; a PDF is read page by page (at most 20) and refused if a full number is in it. Bank statements are not read for this, because account numbers look the same |
| Own work | Nobody corrects their own attendance, accepts the Aadhaar of a person they added, or decides a check they started |
| Expenses page and a role that sees only its own customers | Refused: the page shows the money of the whole company |
| Mobile search without the right to see mobile numbers | Finds only the whole number, so hidden digits cannot be tried out |
| API routes that no screen calls (customer assignments, draft templates, system health, old due and overdue lists) | Kept: each has its own permission, and the tests use them as a second way to compare the figures |
| An individual loan for somebody with a running loan | Allowed as before, but the list and the form now say 'Has a running loan' |
| Very large UPI or bank payment | No upper limit is made up. The box shows how the money is divided, and it counts only after the Admin has checked it. |
| Expense date | A day that has not come yet is refused by the server too, not only by the box. |
| Follow-up | A promised date and amount are saved only when the result is a promise. |
| Did not pay with an amount | A promised amount needs a promised date, whatever the reason. Before, the amount was kept and shown in one report only. |
| Long numbers in boxes for words | A 12-digit number that fits Aadhaar's check digit is refused, however it is typed. One in ten of other numbers looks the same, so the message names the right box for a reference or an account |

## Needed from New Win

| What | Why |
|---|---|
| Logo | The original logo drawing (SVG, AI or PDF). The app uses a copy traced from a picture |
| Text messages | A messaging provider for login codes. Until then the Admin hands the code over |
| Credit provider | Account, price and written confirmation; CRIF High Mark is prepared but cannot be switched on |
| Map provider | Choice and key, if real streets are wanted on the customer map |
| Extra days before the first payment (term 9 of the Tamil page) | The paper says extra interest is taken for extra days. The first payment is always 7, 14 or 30 days after the money, so the app charges nothing extra. New Win should confirm |
| Whether leave days are paid | The salary treats them as unpaid until the Admin ticks the box |
| A Tamil reader | To check the number words and the Tamil page |
| Tamil wording for loans that are not weekly group loans | The paper covers weekly group loans only; the others print as SAMPLE |
| Real product rates and charges | The products on the test site are DUMMY |
