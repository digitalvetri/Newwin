# New Win: final report

Work order: [NEWWIN_FINAL.md](NEWWIN_FINAL.md). Day-by-day log: [NEWWIN_LOG.md](NEWWIN_LOG.md). Branch `newwin-final`, on this computer only. Nothing was pushed and nothing was put on the test site. All people, loans and payments in the tests are made up and marked DUMMY.

## 1. What is not finished, or not certain

No item of the work order was left out. These things could not be tried here, or wait for New Win:

| What | Why it is not certain |
|---|---|
| Credit score check | It works only with a stand-in marked MOCK. CRIF High Mark is prepared but was never called. It needs New Win's own account, price and written confirmation |
| Login codes by SMS | No message provider. The Admin sees the code once and passes it on. Production refuses the stand-in |
| Map | Drawn by the app itself and marked MOCK MAP. Streets need a map provider |
| Real phones | The screens were tested in Chrome at phone, tablet and computer width. The camera was tested with a made-up picture of a QR code. No real phone and no real Aadhaar card was used |
| Speed on the test site | Measured on this computer only, with nothing else running. When other programs filled the computer at the same time, a Field Executive's dashboard once took 2.09 seconds; the limit is 2 |
| Numbers that only look like an Aadhaar number | The app refuses them in boxes for words, such as notes. About one in ten of all 12-digit numbers that start with 2 to 9 looks like one. The message says to use the box for references or account numbers |
| A very large UPI or bank payment | No upper limit was made up. It counts only after it is checked |
| Production | It still refuses approvals, payments and consent until New Win confirms the values and the wording in part 7. That is on purpose |
| Tamil page | Printed as on New Win's paper, for weekly group loans only. All other loans print it marked SAMPLE. A Tamil reader should check the number words |
| Extra days before the first payment | Term 9 of the Tamil page takes interest for extra days. The app charges nothing extra, because the first payment is always 7, 14 or 30 days after the money is given |
| An individual borrower who already has a running loan | Allowed, as before. The list, the form and the approver now say so |
| Customers given to one person instead of a center | On the sample data these are two: DUMMY Customer Of Executive B (Executive B) and DUMMY Customer Direct (Executive A). For the test site, run the command in part 9, step 5 |
| Going back after the update | New records (savings, salaries, second IDs) cannot be kept in the older version. That is why part 9 starts with a backup |
| Old API addresses without a screen | Customer assignments, draft templates, system health and the old due lists are still there, each with its own permission. The tests use them to compare figures |

## 2. Every item

### The changes (C)

| No. | What | Result | Tests that prove it | Pictures |
|---|---|---|---|---|
| C-01 | Dashboard: new boxes at the top | done | dashboard, screens-roles, screens-customers | phase-7/A7-dashboard-* |
| C-02 | Weekly savings collected with the loan | done | savings, money-check, screens-collection | phase-6/C-02-* |
| C-03 | Dashboard: work and lists below the three rows | done | dashboard, screens-roles | phase-7/A7-dashboard-* |
| C-04 | Verification: scan the Aadhaar and everything fills in | done | screens-people, aadhaar-qr | phase-3/C-04-* |
| C-05 | Verification step 2: ID card, credit score and bank statement | done | people, people-rules, screens-people | phase-3/C-05-* |
| C-06 | Customers: a neat customer ID | done | people (50 at once), screens-people | phase-3/C-06-* |
| C-07 | Customers: full mobile number and choosing the branch | done | people, screens-people | phase-3/C-07-* |
| C-08 | Customer details: the registration form | done | screens-people, screens-money, screens-customers | phase-3/C-08-* (printed form follows in Phase 5 with C-26) |
| C-09 | Settings: branches only. Centers are created in Sales | done | `screens-base.test.ts`, `base.test.ts`: branch made in Settings can be chosen at once; center made mid-sale keeps what was typed | [phase-2](proof/phase-2) C-09, C-18 |
| C-10 | Settings: company details can be edited and saved | done | `screens-base.test.ts`: refused with plain words, saved, reloaded; licence reminder 20 days left | [phase-2](proof/phase-2) C-10 |
| C-11 | "Field Executive" instead of "Agent" | done | `pages.test.ts` fails on the word agent on any page | [phase-2](proof/phase-2) |
| C-12 | Settings: one "Users" page, and roles made by the Admin | done | `screens-base.test.ts`, `users-roles.test.ts`: own role with only Collection sees only Collection, API refuses the rest | [phase-2](proof/phase-2) C-12 |
| C-13 | Staff code, attendance, check in and check out | done | `screens-base.test.ts`, `base.test.ts`, `attendance.test.ts` | [phase-2](proof/phase-2) C-13, C-31 |
| C-14 | Settings: loan products, made simple | done | products, screens-products, pay-ways, money-check | phase-4/C-14-* |
| C-15 | Settings: what stays and what goes | done | pages, endpoints, database settings tests |  |
| C-16 | Profile: each person keeps their own details up to date | done | `screens-base.test.ts`: photo with move and zoom, own details, reload | [phase-2](proof/phase-2) C-16 |
| C-17 | The app's name | done | `pages.test.ts` | [phase-2](proof/phase-2) |
| C-18 | Sales: group loan, first the group and the center | done | sales, screens-sales | phase-5/C18-* |
| C-19 | Sales: group photo and members | done | sales, screens-sales | phase-5/C19-* |
| C-20 | Branch, center, group, and their leaders | done | sales, screens-sales | phase-5/C20-* |
| C-21 | Sales: amount, weeks and purpose for each member | done | sales, screens-sales | phase-5/C21-* |
| C-22 | Sales: the whole group loan in one form | done | sales, screens-sales | phase-5/C22-* |
| C-23 | GRT: a separate page before Loan Approval | done | sales, screens-sales | phase-5/C23-* |
| C-24 | Sales: every form of the customer inside the application | done | forms, screens-forms | phase-5/forms-* |
| C-25 | Loan Approval and Disbursement must really work from end to end | done | lending-controls, screens-lending, screens-collection | phase-5/C25-* |
| C-26 | New Win's own forms | done | forms, screens-forms | phase-5 |
| C-27 | Disbursement: simple and complete | done | loans, screens-collection, screens-roles | phase-6/C-27-* |
| C-28 | Collection: everything on the first page | done | collections, savings, screens-collection | phase-6/C-28-* |
| C-29 | Expenses: from A to Z | done | expenses, screens-expenses | phase-8/C-29-* |
| C-30 | Reports: complete and good to look at | done | reports-all, reports, screens-reports, pages, break-speed | docs/proof/phase-7 |
| C-31 | Staff: check in at the top, attendance, salary and pay slip | done | salary, screens-salary | phase-8/C-31-* |
| C-32 | The look: colours, type, logo, login page, movement | done | screens-login, pages (contrast, widths, errors) | docs/proof/phase-9 |

### The faults (F)

These 20 were fixed before this run. Their tests run again in every full run. The text says what was done.

| No. | What | Result | Tests that prove it | Pictures |
|---|---|---|---|---|
| F-01 | The loan opens and says "This loan has no approved terms". Payment page, payment, closure quote and documents answer with the same reason (c | done | `fix-list-money.test.ts`: 3 failed before, 3 pass after. loans 6, collections 13, templates 14 pass |  |
| F-02 | "Fix" on the income line opens "Confirm the income for this loan" with the last saved amounts and other loans, and one "Confirm" button, the | done | `screens-money.test.ts`: agent starts a repeat loan, Fix, Confirm, back at the loan with the line gone. Passes |  |
| F-03 | A payment, a receipt and the payment record now show the same three lines: "Principal outstanding", "Interest due, unpaid", "Total balance a | done | `screens-money.test.ts` failed before (words missing), passes after; `fix-list-money.test.ts` parts add up to the stored |  |
| F-04 | The card on the payment page asks the server again after every payment. It reads its own loan only, not the first 100 loans due, and says so | done | `screens-money.test.ts` (real browser): failed before, card still showed ₹1,023.00; passes after, card shows ₹523.00 |  |
| F-05 | One reader for typed amounts, used by the server and by every amount box: `9000`, `9,000`, `1,00,000` and `9000.00` are the same amount. Tex | done | `packages/contracts/test/money.test.ts` 28 pass (none could pass before: only `9000.00` was accepted by the server field |  |
| F-06 | The product was "On" with no policy, so there was no rate to work from. The DUMMY products now have an approved DUMMY policy. A product that | done | `fix-list-money.test.ts` and `screens-money.test.ts` (browser shows ₹1,023.00 a week). All 24 suites, 396 tests, pass |  |
| F-07 | The application page has the same "Download" for each borrower as the customer page, for that loan. Below it, "Copies saved at submission" l | done | `screens-customers.test.ts`: failed before, passes after; same button found on both pages |  |
| F-08 | New flat loans: total interest is rounded down to a whole rupee before the schedule is built (one rule, `FLAT_TOTAL_INTEREST` in `apps/api/s | done | Engine: hand-worked ₹10,000 and ₹15,000 loans, and 520 size/length pairs (63 pass, 100% coverage). API: a new loan is 10 |  |
| F-09 | The CRM sets the first due date: 7 days after the day (India time) the money was given, then every 7 days (one rule, `firstDueOn` in `apps/a | done | `fix-list-money.test.ts`: money given 01:30 on 15 Dec gives 22 Dec, 29 Dec, 5 Jan … 23 Feb, worked out by hand; another |  |
| F-10 | "Continue" uploads a photo that was chosen but not uploaded. An Aadhaar picture without its black box is not sent; the page says what to do. | done | `screens-customers.test.ts`: failed before, passes after; the unmasked Aadhaar picture is not in the database |  |
| F-11 | The income form starts from the newest saved record: area, both incomes, family size, other income and other loans. "No existing loans" is n | done | `screens-money.test.ts`: failed before (boxes empty, box ticked), passes after |  |
| F-12 | The card now names the three steps there are: "3 steps: borrower, loan, check and submit". The group card (5 steps) was right | done | `screens-customers.test.ts` (real browser, desktop and 375 px): failed before, passes after |  |
| F-13 | Verification opens on "All" for everybody. Each tab still shows how many people it holds | done | `screens-customers.test.ts`: failed before, passes after |  |
| F-14 | With nothing due the card says "Nothing due today, ₹523.00 collected" instead of a percentage. The count is now called "Customers with a loa | done | `screens-customers.test.ts`: failed before, passes after; the week table holds ₹523.00 on the day it was paid |  |
| F-15 | With nothing due the card says "Nothing due today, ₹523.00 collected" instead of a percentage. The count is now called "Customers with a loa | done | `screens-customers.test.ts`: failed before, passes after; the week table holds ₹523.00 on the day it was paid |  |
| F-16 | The list shows the agent who answers for the loan: who collects it, else the agent of the group or borrower, else who registered them, else | done | `screens-customers.test.ts`: failed before ("—"), passes after ("DUMMY Agent A"). reports 7, collections 13, scope 9, en |  |
| F-17 | One helper, `counted`, writes "1 loan" and "2 loans" everywhere a count stands before a word: overdue, collection, sales, dashboard, reports | done | `screens-customers.test.ts`: overdue, due and report pages failed before, pass after. sales 14, reports 7 pass |  |
| F-18 | In every table the Status column stays in view at the right edge while the other columns scroll | done | `screens-customers.test.ts` at 820 px on payments, applications, customers and loans: failed before, passes after |  |
| F-19 | One rule in `apps/api/src/common/age.ts`: at least 18 completed years on the day of the check, birthday today counts, no upper limit. The se | done | `minimum-age.test.ts` 6 pass: born 2020, one day short of 18, 18 today, 90, changed date, old record. walk-ins 26, custo |  |
| F-20 | The button is gone from the list. At the bottom of the customer page, "Deactivate customer" asks first and says what it means; "Activate aga | done | `screens-customers.test.ts`: failed before, passes after; server refusal 409 `customer_has_loan`. customers 18 pass |  |

### The list of the earlier report (R)

| No. | What | Result | Tests that prove it | Pictures |
|---|---|---|---|---|
| R-01 | Only the Admin can accept an Aadhaar whose QR was not read, and must type the last four digits if none were read. Every screen then says "Ch | done | `aadhaar-first.test.ts` 4 pass; `screens-lending.test.ts` 2 pass at desktop and 375 px; walk-ins 26, aadhaar-qr 25, sale |  |
| R-02 | The server refuses to approve or reject an application for the person who created it or submitted it, also while they hold the Admin role fo | done | `lending-controls.test.ts` 2 pass (created it; submitted it). loans 6, sales 14 pass |  |
| R-03 | The approval page and the list of applications warn with the days late and the unpaid amount of each loan the borrower has here, the same fi | done | `lending-controls.test.ts` 4 pass (11 days late, ₹1,546.00 unpaid, ₹4,433.00 a month, all worked out by hand); `screens- |  |
| R-04 | A result from a MOCK, or from a card signed with the DUMMY test key, says "Not checked" on the walk-in, customer, application, approval and | done | `aadhaar-first.test.ts` 14 pass, 3 of them for R-04, 2 with the app switched to production; scenarios 9, sales 14, loans |  |
| R-05 | 37 settings New Win still has to confirm; replaced in this run by C-15 | done | see C-15 | see C-15 |
| R-06 | One rule in `apps/api/src/modules/collections/confirmer.ts`: a field agent's UPI or bank payment is confirmed by the Credit Manager, a Credi | done | `collections.test.ts` 14 pass (one new, one now confirms as the Credit Manager), scenarios 9, money check 4, `roles.test |  |

## 3. The final run

Each round runs every test again, on a fresh database: the working month, every server address as each role, pressing twice, wrong input, every link and button, speed, phone to computer width, and the keyboard. Beside rounds 2 to 5 a small script also used the app as Branch Manager, Credit Manager, Admin and Field Executive, and every picture of it was looked at. In rounds 2 and 3 it mostly opened pages. In rounds 4 and 5 it did real work: an expense dated ahead (refused) and a right one (approved by the Admin), a payment taken, reported as wrong and cancelled, a phone number already in use, a wrong interest rate, and a page that is not allowed.

| Round | Result |
|---|---|
| 1 | 58 of 63 suites passed. What it found was fixed, together with nine points from a separate review |
| 2 | 62 of 63 suites passed. Only the speed suite failed, by 0.09 seconds, because other tests and a forgotten test program of ours ran beside it. Run alone it passed. Nothing new found in the app |
| 3 | Does not count. One test typed a moment too early, into the page before; the test was put right. Then the computer was closed from 12:00 to 15:13, and every other failure came after that. Nothing found in the app |
| 4 | 63 of 63 suites passed, 1,007 tests, none skipped. Nothing new found |
| 5 | 63 of 63 suites passed, 1,007 tests, none skipped. Nothing new found |

The app itself did not change between round 2 and round 5; only the tests did.

### Round 4

63 test suites, 0 failed. 1007 tests passed.

```text
api-a7-table: 15 passed (15)
api-aadhaar-details: 3 passed (3)
api-aadhaar-first: 14 passed (14)
api-aadhaar-qr: 27 passed (27)
api-audit-words: 2 passed (2)
api-auth: 11 passed (11)
api-base: 9 passed (9)
api-break-double: 15 passed (15)
api-break-input: 134 passed (134)
api-break-speed: 8 passed (8)
api-collections: 15 passed (15)
api-customers: 18 passed (18)
api-dashboard: 9 passed (9)
api-endpoints: 13 passed (13)
api-expenses: 16 passed (16)
api-fix-list-money: 8 passed (8)
api-forms: 9 passed (9)
api-lending-controls: 4 passed (4)
api-links: 4 passed (4)
api-loans: 7 passed (7)
api-minimum-age: 6 passed (6)
api-money-check: 5 passed (5)
api-month: 13 passed (13)
api-pages: 9 passed (9)
api-people-rules: 20 passed (20)
api-people: 24 passed (24)
api-products: 17 passed (17)
api-reports-all: 43 passed (43)
api-reports: 7 passed (7)
api-review-access: 7 passed (7)
api-review-final: 13 passed (13)
api-review-money: 5 passed (5)
api-roles: 6 passed (6)
api-salary: 13 passed (13)
api-sales: 23 passed (23)
api-savings: 10 passed (10)
api-scenarios: 9 passed (9)
api-scope-startup: 9 passed (9)
api-screens-base: 8 passed (8)
api-screens-collection: 11 passed (11)
api-screens-customers: 11 passed (11)
api-screens-expenses: 6 passed (6)
api-screens-forms: 1 passed (1)
api-screens-lending: 3 passed (3)
api-screens-login: 5 passed (5)
api-screens-money: 7 passed (7)
api-screens-people: 11 passed (11)
api-screens-products: 3 passed (3)
api-screens-reports: 35 passed (35)
api-screens-review: 6 passed (6)
api-screens-roles: 7 passed (7)
api-screens-salary: 2 passed (2)
api-screens-sales: 8 passed (8)
api-templates: 14 passed (14)
api-users-roles: 10 passed (10)
api-walk-ins: 26 passed (26)
pkg-contracts: 43 passed (43)
pkg-database: 67 passed (67)
pkg-documents: 47 passed (47)
pkg-finance-engine: 73 passed (73)
pkg-integrations: 7 passed (7)
pkg-pdf: 4 passed (4)
pkg-worker: 12 passed (12)
```

### Round 5

63 test suites, 0 failed. 1007 tests passed.

```text
api-a7-table: 15 passed (15)
api-aadhaar-details: 3 passed (3)
api-aadhaar-first: 14 passed (14)
api-aadhaar-qr: 27 passed (27)
api-audit-words: 2 passed (2)
api-auth: 11 passed (11)
api-base: 9 passed (9)
api-break-double: 15 passed (15)
api-break-input: 134 passed (134)
api-break-speed: 8 passed (8)
api-collections: 15 passed (15)
api-customers: 18 passed (18)
api-dashboard: 9 passed (9)
api-endpoints: 13 passed (13)
api-expenses: 16 passed (16)
api-fix-list-money: 8 passed (8)
api-forms: 9 passed (9)
api-lending-controls: 4 passed (4)
api-links: 4 passed (4)
api-loans: 7 passed (7)
api-minimum-age: 6 passed (6)
api-money-check: 5 passed (5)
api-month: 13 passed (13)
api-pages: 9 passed (9)
api-people-rules: 20 passed (20)
api-people: 24 passed (24)
api-products: 17 passed (17)
api-reports-all: 43 passed (43)
api-reports: 7 passed (7)
api-review-access: 7 passed (7)
api-review-final: 13 passed (13)
api-review-money: 5 passed (5)
api-roles: 6 passed (6)
api-salary: 13 passed (13)
api-sales: 23 passed (23)
api-savings: 10 passed (10)
api-scenarios: 9 passed (9)
api-scope-startup: 9 passed (9)
api-screens-base: 8 passed (8)
api-screens-collection: 11 passed (11)
api-screens-customers: 11 passed (11)
api-screens-expenses: 6 passed (6)
api-screens-forms: 1 passed (1)
api-screens-lending: 3 passed (3)
api-screens-login: 5 passed (5)
api-screens-money: 7 passed (7)
api-screens-people: 11 passed (11)
api-screens-products: 3 passed (3)
api-screens-reports: 35 passed (35)
api-screens-review: 6 passed (6)
api-screens-roles: 7 passed (7)
api-screens-salary: 2 passed (2)
api-screens-sales: 8 passed (8)
api-templates: 14 passed (14)
api-users-roles: 10 passed (10)
api-walk-ins: 26 passed (26)
pkg-contracts: 43 passed (43)
pkg-database: 67 passed (67)
pkg-documents: 47 passed (47)
pkg-finance-engine: 73 passed (73)
pkg-integrations: 7 passed (7)
pkg-pdf: 4 passed (4)
pkg-worker: 12 passed (12)
```

### Speed with 5,000 customers and 2,000 loans

Lists, the dashboard and search must open in under 2 seconds, reports in under 3.

```text
rows: 5014 customers, 2006 active loans, 20060 instalments, 8024 payments, 1501 walk-ins
Admin, dashboard: 652 ms
Admin, customers: 229 ms
Admin, verification: 212 ms
Admin, sales: 213 ms
Admin, groups: 270 ms
Admin, centers: 221 ms
Admin, grt: 209 ms
Admin, loans: 212 ms
Admin, disbursement, paid: 852 ms
Admin, collection: 354 ms
Admin, collection, collected: 449 ms
Admin, collection, overdue: 357 ms
Admin, collection, part paid: 329 ms
Admin, collection, promises: 360 ms
Admin, customer search by name: 237 ms
Admin, collection search: 248 ms
Branch Manager, dashboard: 314 ms
Branch Manager, customers: 235 ms
Branch Manager, verification: 219 ms
Branch Manager, sales: 215 ms
Branch Manager, groups: 265 ms
Branch Manager, centers: 214 ms
Branch Manager, grt: 111 ms
Branch Manager, loans: 213 ms
Branch Manager, collection: 392 ms
Branch Manager, collection, collected: 450 ms
Branch Manager, collection, overdue: 354 ms
Branch Manager, collection, part paid: 330 ms
Branch Manager, collection, promises: 359 ms
Branch Manager, customer search by name: 219 ms
Branch Manager, collection search: 264 ms
Field Executive, dashboard: 854 ms
Field Executive, customers: 836 ms
Field Executive, verification: 186 ms
Field Executive, sales: 196 ms
Field Executive, groups: 230 ms
Field Executive, centers: 119 ms
Field Executive, grt: 53 ms
Field Executive, loans: 829 ms
Field Executive, collection: 861 ms
Field Executive, collection, collected: 578 ms
Field Executive, collection, overdue: 838 ms
Field Executive, collection, part paid: 412 ms
Field Executive, collection, promises: 835 ms
Field Executive, customer search by name: 828 ms
Field Executive, collection search: 325 ms
Admin, customer search by full_name: 104 ms
Admin, customer search by customer_code: 86 ms
Admin, customer search by primary_mobile: 80 ms
Admin, report daily_collection: 847 ms, 100 rows on the page
Admin, report weekly_collection: 148 ms, 9 rows on the page
Admin, report collection_by_agent: 246 ms, 2 rows on the page
Admin, report collection_by_center: 188 ms, 41 rows on the page
Admin, report part_paid: 283 ms, 100 rows on the page
Admin, report promise_to_pay: 317 ms, 100 rows on the page
Admin, report advance: 257 ms, 0 rows on the page
Admin, report sales: 392 ms, 100 rows on the page
Admin, report disbursement: 298 ms, 100 rows on the page
Admin, report active_loan: 840 ms, 100 rows on the page
Admin, report closed_loan: 108 ms, 0 rows on the page
Admin, report loans_by_product: 143 ms, 2 rows on the page
Admin, report group_report: 265 ms, 100 rows on the page
Admin, report overdue: 398 ms, 100 rows on the page
Admin, report followup: 222 ms, 100 rows on the page
Admin, report savings: 231 ms, 100 rows on the page
Admin, report financial_summary: 238 ms, 4 rows on the page
Admin, report income_expenses: 124 ms, 4 rows on the page
Admin, report expenses_by_category: 115 ms, 0 rows on the page
Admin, report charges: 116 ms, 0 rows on the page
Admin, report expenses: 114 ms, 0 rows on the page
Admin, report customers: 831 ms, 100 rows on the page
Admin, report enrolment: 213 ms, 100 rows on the page
Admin, report attendance: 107 ms, 4 rows on the page
Admin, report salary: 109 ms, 0 rows on the page
Field Executive, report daily_collection: 860 ms, 100 rows on the page
Field Executive, report weekly_collection: 341 ms, 9 rows on the page
Field Executive, report collection_by_agent: 337 ms, 1 rows on the page
Field Executive, report collection_by_center: 315 ms, 21 rows on the page
Field Executive, report part_paid: 394 ms, 100 rows on the page
Field Executive, report promise_to_pay: 438 ms, 100 rows on the page
Field Executive, report advance: 344 ms, 0 rows on the page
Field Executive, report sales: 367 ms, 100 rows on the page
Field Executive, report active_loan: 828 ms, 100 rows on the page
Field Executive, report closed_loan: 55 ms, 0 rows on the page
Field Executive, report loans_by_product: 310 ms, 2 rows on the page
Field Executive, report group_report: 222 ms, 100 rows on the page
Field Executive, report overdue: 431 ms, 100 rows on the page
Field Executive, report followup: 346 ms, 100 rows on the page
Field Executive, report savings: 327 ms, 100 rows on the page
Field Executive, report customers: 833 ms, 100 rows on the page
Field Executive, report enrolment: 321 ms, 100 rows on the page
Field Executive, report attendance: 74 ms, 1 rows on the page
```

## 4. The money of the working month

One test does the whole business on the real screens, from company details to the profit: two groups, one individual and one business loan, 12 borrowers, until every loan is closed. Beside the app, the test keeps its own sums. Dates are moved only inside the test.

**After 55 payments, 2027-03-15**

| | The app | By hand | Difference |
|---|---:|---:|---:|
| Still owed, principal | ₹73,097.20 | ₹73,097.20 | ₹0.00 |
| Savings held | ₹500 | ₹500 | ₹0.00 |
| Overdue | ₹1,027 | ₹1,027 | ₹0.00 |

**The whole period**

| | The app | By hand | Difference |
|---|---:|---:|---:|
| Given | ₹1,38,000 | ₹1,38,000 | ₹0.00 |
| Collected for loans | ₹1,41,487 | ₹1,41,487 | ₹0.00 |
| Savings collected | ₹1,200 | ₹1,200 | ₹0.00 |
| Savings given back | ₹1,200 | ₹1,200 | ₹0.00 |
| Income | ₹3,637 | ₹3,637 | ₹0.00 |
| Expenses | ₹97,476.50 | ₹97,476.50 | ₹0.00 |
| Profit | -₹93,839.50 | -₹93,839.50 | ₹0.00 |
| Still owed, principal | ₹0 | ₹0 | ₹0.00 |

## 5. Pictures

- Before and after, side by side: [proof/phase-10/before-after](proof/phase-10/before-after)
- Every page before the work: [proof/before](proof/before)
- The filled forms beside New Win's own paper: [application](proof/phase-5/forms/1-application-beside-paper.png), [Tamil page](proof/phase-5/forms/2-tamil-page-beside-paper.png), [loan card](proof/phase-5/forms/3-loan-card-beside-paper.png)
- The login page moving: [C-32-login-tree.mp4](proof/phase-9/C-32-login-tree.mp4)
- The working month: [proof/phase-10/month](proof/phase-10/month)
- Each item: the folders `proof/phase-2` to `proof/phase-9`

## 6. All system values (C-15)

The System settings page is gone, and no app user can read or change these. DigitalVetri changes them on the server; each change is written to the audit log:

```bash
node_modules/.bin/tsx src/cli.ts setting list
```

"Empty" means New Win has not decided. The part that needs the value stays off, or production refuses it.

| Setting | Before | Used now | What it is |
|---|---|---|---|
| session_admin_idle_minutes | 30 | 30 | Admin session ends after this many idle minutes. |
| session_admin_absolute_hours | 8 | 8 | Admin session ends this many hours after sign-in, whatever the activity. |
| session_agent_absolute_hours | 12 | 12 | Field Executive session ends this many hours after sign-in. |
| hierarchy_model | "organization > branch > center > group" | "organization > branch > center > group" | How branches, centers, groups and Field Executives relate (§7.1, proposed). |
| expected_branch_count | empty | empty | Number of branches now and in two years; sizes the office computer. |
| expected_agent_count | empty | empty | Number of Field Executives now and in two years. |
| offline_collection_enabled | false | false | Allow Field Executives to record payments while offline (§19.7). |
| agent_cash_limit | empty | empty | Most cash a Field Executive may hold before handover. |
| notification_channels | empty | empty | Which of SMS, WhatsApp and in-app messages are used. |
| retention_policy | empty | empty | Retention period for each kind of record (§29.4). |
| consent_notice_versions | {"loan_processing":"DUMMY-v1","aadhaar_verification":"DUMMY-v1","pan_verification":"DUMMY-v1","credit_bureau":"DUMMY-v1","location_capture":"DUMMY-v1","demographics":"DUMMY-v1","communications":"DUMMY-v1","third_party_sharing":"DU | {"loan_processing":"DUMMY-v1","aadhaar_verification":"DUMMY-v1","pan_verification":"DUMMY-v1","credit_bureau":"DUMMY-v1","location_capture":"DUMMY-v1","demographics":"DUMMY-v1","communications":"DUMMY-v1","third_party_sharing":"DU | Current consent notice version for each purpose (§8.2) |
| duplicate_name_similarity | 60 | 60 | How alike two names must be, from 0 to 100 (trigram similarity), to count as "similar name" in the duplicate check with the same date of birth and PIN |
| group_minimum_members | (did not exist) | 5 | Smallest number of members of a group loan |
| aadhaar_ovse_registration | "DUMMY-NOT-REGISTERED" | empty | UIDAI OVSE registration number, if New Win has one |
| second_id_types | (did not exist) | ["pan","voter_id","driving_licence","ration_card","passport"] | Which cards count as the second ID |
| repayment_rules | (did not exist) | {"high_ratio_pct":50,"check_ratio_pct":40,"high_bounces":3,"bounce_months":3,"large_cash_deposit":"50000.00","household_yearly_warning":"300000.00"} | When the result says High risk or Check carefully: share of income that all loan payments take, bounced payments in the last months, the cash deposit  |
| verification_consent_purposes | {"aadhaar":"aadhaar_verification","pan":"pan_verification","credit_bureau":"credit_bureau","voter_id":"loan_processing","bank_account":"loan_processing","business_document":"loan_processing"} | {"aadhaar":"aadhaar_verification","pan":"pan_verification","credit_bureau":"credit_bureau","voter_id":"loan_processing","bank_account":"loan_processing","business_document":"loan_processing"} | Which consent purpose each check needs |
| verification_validity_days | {} | {} | How many days a verified check stays valid, per check type, e.g |
| disbursement_required_signed_documents | ["INCOME_GEN_APPLICATION"] | ["INCOME_GEN_APPLICATION","TAMIL_LOAN_FORM"] | Forms whose signed copy must be uploaded for a member before the money can be given: the loan application and the Tamil terms and loan form (C-24). |
| minimum_customer_age_years | 18 | 18 | Youngest age, in completed years, for a walk-in, a customer and a loan |
| approval_amount_limit | empty | empty | Largest sanctioned total one admin may approve |
| obligation_ratio_limit_pct | empty | empty | Obligation ratio above which the approval screen warns |
| savings_enabled | (did not exist) | true | Whether money above the loan amount due is kept as the borrower’s savings |
| partial_payment_allowed | true | true | Whether a payment smaller than the amount due is accepted (§18.4 Example 4) |
| paid_through_leader_allowed | false | false | Whether the group sheet may mark a member's payment as brought by the group leader (§19.3) |
| contact_hours | {"from":"09:00","to":"18:00"} | {"from":"09:00","to":"18:00"} | IST hours in which borrowers may be contacted about dues |
| contacts_per_week_limit | empty | empty | Most dues contacts per borrower per week |
| overdue_ageing_bands | [[1,7],[8,14],[15,30],[31,60],[61,90],[91,null]] | [[1,7],[8,14],[15,30],[31,60],[61,90],[91,null]] | Days-overdue bands for internal monitoring; not a regulatory asset classification |
| weekly_off_days | empty | empty | Weekly days off for due dates, 0 = Sunday to 6 = Saturday, as a list |
| legacy_income_bands | {"rural":[{"label":"Up to ₹30,000","max":"30000.00"},{"label":"₹30,001–₹60,000","max":"60000.00"},{"label":"₹60,001–₹1,00,000","max":"100000.00"}],"urban":[{"label":"Up to ₹70,000","max":"70000.00"},{"label":"₹70,001–₹1,20,000","m | {"rural":[{"label":"Up to ₹30,000","max":"30000.00"},{"label":"₹30,001–₹60,000","max":"60000.00"},{"label":"₹60,001–₹1,00,000","max":"100000.00"}],"urban":[{"label":"Up to ₹70,000","max":"70000.00"},{"label":"₹70,001–₹1,20,000","m | Historic income bands printed on the application form for continuity |

Removed: legal name, registration number and complaints contact (now under Company details), the group size limits (now "smallest number of members", 5), and two old payout settings that no longer have a use.

## 7. Needed from New Win before going live

| What | Why |
|---|---|
| Legal name, entity type, registration and licence numbers with their dates, addresses, complaints officer | Typed under Settings, Company details. The app invents none of them |
| Approved consent notices, in Tamil and English | The app shows DUMMY notices. Production refuses them |
| UIDAI's answer on saving Aadhaar details read from the QR, and the registration number if there is one | Needed in writing before real cards are read |
| The payment QR picture of New Win | The loan card leaves that place empty |
| The most one Admin may approve, and whether part payments are accepted | Production refuses approvals and payments until these are confirmed |
| How long records are kept | Nothing is deleted until this is decided |
| Domain name, and the signed launch checklist | For the live site |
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

## 8. Test users

The phone numbers and the password for a copy on this computer are in `TEST_USERS.local.md`, in the main folder of the project. Git leaves that file out. On the test site the password is the one Coolify made (`SERVICE_PASSWORD_LOGIN`), not this one.

## 9. How to put this on the test site, and how to go back

Not done in this run. The test site holds DUMMY data only.

1. In Coolify, open the New Win application, then the terminal of the `db` container, and take a backup:

   ```bash
   pg_dump -U postgres -d newwin -Fc -f /var/lib/postgresql/data/before-newwin-final.dump
   ```

2. Write down the commit that runs now. Coolify shows it under Deployments.
3. Push `newwin-final`, open a pull request, and wait until the checks are green. Merge it into the branch the test site is built from.
4. Press Deploy. The `migrate` service changes the database by itself (0017 to 0027), then the app starts.
5. Sign in as the Admin and open each page of the menu once. To see which customers still belong to one person instead of a center, run this in the `db` container:

   ```bash
   psql -U postgres -d newwin -c "SELECT c.customer_code, c.full_name, u.full_name AS field_executive FROM agent_assignments a JOIN customers c ON c.id = a.customer_id JOIN users u ON u.id = a.agent_id WHERE a.effective_to IS NULL"
   ```

**To go back:** stop the app in Coolify but keep the `db` container running, restore the backup, then deploy the commit from step 2. Everything entered after the backup is lost.

```bash
pg_restore -U postgres -d newwin --clean --if-exists /var/lib/postgresql/data/before-newwin-final.dump
```

Each database change also has an undo file in `database/migrations/undo`. Use the backup first: the undo files of 0020 and 0024 lose second IDs, statements and salaries, and the one of 0025 stops if savings exist.
