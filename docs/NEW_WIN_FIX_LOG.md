# New Win CRM: fix log for the 31 December list

Work list: [NEW_WIN_FIX_ALL.md](NEW_WIN_FIX_ALL.md). Branch: `fix/new-win-dec31`. Local and test databases only; nothing was deployed or pushed.

If a session ends early: read the tables below, take the first row that is not finished, carry on.

## Phase 0: starting point

| What | Result |
|---|---|
| Starting code | commit `e77707d` (same code as `f3f5ef4`, which runs on the test site) |
| Tests | 362 passed, 0 failed: API 183, contracts 6, database 62, documents 31, finance engine 58, integrations 7, PDF 4, worker 11 |
| Type check, build | both exit 0 |
| Backup | test database dumped with `pg_dump -Fc`, restored with `pg_restore` into an empty database, exit 0. Row counts of every table are the same in both |
| Server log for F-01 | The two request IDs are in the log of the live test site, which this run may not touch. The fault was traced in the code and repeated locally with the same seeded loan instead: `GET /loans/:id 500 internal_error`, `GET /disbursements/readiness 500 internal_error`, and a third nobody had reported, `GET /loans/:id/closure-quote 500 internal_error` |

## Causes (every ID from F-01 to F-20)

Line numbers are those of the starting code, `e77707d`.

| ID | Cause | File and line |
|---|---|---|
| F-01 | The seeded loan DUMMY-LN-0001 has no `loan_terms` row and no approval. The loan page and the payment page both read the terms with "must exist" and fail with a server error | `apps/api/src/modules/loans/loans.service.ts:90-91,137`; `:262` (closure quote); `apps/api/src/modules/disbursements/disbursements.service.ts:162`; the loan is made in `database/demo/demo.ts` |
| F-02 | Every "Fix" link for a borrower goes to the same "complete" page. For a repeat borrower the income part is already done there, so nothing opens; the rule that income must be newer than the application is only known to the submission check | `apps/web/src/pages/sales.tsx:685,790`; rule in `apps/api/src/modules/applications/checks.ts` (check 6) |
| F-03 | The receipt keeps `owed` (principal + interest, fees and penalties due so far). The payment screen shows the principal alone. Neither says what is in the number | `apps/api/src/modules/collections/collections.service.ts:394,457-458,498`; `apps/web/src/pages/collection.tsx:751` |
| F-04 | After saving, the page shows the result but does not load the loan and the dues again | `apps/web/src/pages/collection.tsx:481` |
| F-05 | The server accepts only `9000.00`. Three screens each have their own helper that adds `.00`; the household part has none | `packages/contracts/src/customers.ts:17`; `apps/web/src/pages/customers.tsx:679` |
| F-06 | The seeded product DUMMY-IND is "On" with no interest policy, and nothing checks for one. The screen can only show the weekly amount from the product's policy | `apps/web/src/pages/sales.tsx:906`; `apps/api/src/modules/products/products.service.ts`; `database/demo/demo.ts` |
| F-07 | Two texts were written for different versions of the app: one says no form is made at submission, the other says one is, and it names a "Templates" menu that is not in the menu | `apps/web/src/pages/sales.tsx:780,1029` |
| F-08 | Total interest is rounded to a paisa, not to a rupee, so the last instalment takes the paise | `apps/api/src/modules/loans/terms.ts:42`; `packages/finance-engine/src/schedule.ts:80` |
| F-09 | The first due date is typed on the payment screen. The server only checks that it is after the payment date | `apps/api/src/modules/disbursements/disbursements.service.ts:327` |
| F-10 | "Continue" saves only the typed Aadhaar and PAN digits. A photo that was chosen but not uploaded is ignored without a message | `apps/web/src/pages/customers.tsx:604`; `apps/web/src/components/DocumentUploader.tsx` |
| F-11 | The income form starts from fixed values, not from the saved ones, and starts with "No existing loans" ticked | `apps/web/src/pages/customers.tsx:664` |
| F-12 | Text left over from the earlier 6-step version | `apps/web/src/pages/sales.tsx:88` |
| F-13 | An admin's list opens on "Manual review" whether or not anyone is in it | `apps/web/src/pages/walk-ins.tsx:75` |
| F-14 | The gauge always writes "x% , collected of target" | `apps/web/src/pages/dashboard.tsx:264` |
| F-15 | The number counts customers with an active loan; the label says "Active customers" | `apps/web/src/pages/dashboard.tsx:357`; `apps/api/src/modules/reports/dashboard.service.ts` |
| F-16 | The list looks only at the collection assignment of the loan. An agent who serves the customer, group or center is not looked up | `apps/api/src/modules/collections/overdue.service.ts:54` |
| F-17 | Counts are followed by a fixed plural word | `apps/web/src/pages/collection.tsx`, `sales.tsx`, `dashboard.tsx`, `overdue.tsx` and others |
| F-18 | The table scrolls inside its box between 768 and about 1200 px, and the status column is one of the last | `apps/web/src/components/ui.tsx:190` |
| F-19 | The date of birth is only checked to be in the past | `packages/contracts/src/walk-ins.ts:12,51`; `packages/contracts/src/customers.ts:38,51` |
| F-20 | A "Deactivate" button is drawn in every row of the list | `apps/web/src/pages/customers.tsx:84-90` |

## Fixes

| ID | Fix | Commit | Test and result | Status |
|---|---|---|---|---|
| F-01 | The loan opens and says "This loan has no approved terms". Payment page, payment, closure quote and documents answer with the same reason (code `terms_missing`) instead of a server error. No terms are invented | `87791e4` | `fix-list-money.test.ts`: 3 failed before, 3 pass after. loans 6, collections 13, templates 14 pass | fixed |
| F-04 | The card on the payment page asks the server again after every payment. It reads its own loan only, not the first 100 loans due, and says so if it cannot refresh | `0c41c5c` | `screens-money.test.ts` (real browser): failed before, card still showed ₹1,023.00; passes after, card shows ₹523.00 | fixed |
| F-03 | A payment, a receipt and the payment record now show the same three lines: "Principal outstanding", "Interest due, unpaid", "Total balance after this payment", and say that interest of later weeks is not in the total. The parts come from the ledger as it stood after that payment. The column "Outstanding" on the overdue list and group sheet, which is a third number, is now "Left to pay, all weeks". The archived receipt print templates carry the same words | `54f8477` | `screens-money.test.ts` failed before (words missing), passes after; `fix-list-money.test.ts` parts add up to the stored total and do not change after a later payment; collections 13 pass; documents 31 pass | fixed |
| F-05 | One reader for typed amounts, used by the server and by every amount box: `9000`, `9,000`, `1,00,000` and `9000.00` are the same amount. Text that could mean two things (`9,00`) is refused with a message, never guessed. The screens no longer pass amounts through floating point on the way to the server | `a43b0c9` | `packages/contracts/test/money.test.ts` 28 pass (none could pass before: only `9000.00` was accepted by the server field); `screens-money.test.ts` types `0,523`, `9000` and `1,80,000` in a real browser; products 11, collections 13, customers 18 pass | fixed |
| F-02 | "Fix" on the income line opens "Confirm the income for this loan" with the last saved amounts and other loans, and one "Confirm" button, then returns to the loan. Confirming adds a new dated record; nothing saved is changed. "Something changed" opens the form instead | `429a584` | `screens-money.test.ts`: agent starts a repeat loan, Fix, Confirm, back at the loan with the line gone. Passes | fixed |
| F-11 | The income form starts from the newest saved record: area, both incomes, family size, other income and other loans. "No existing loans" is now a question with no answer chosen, and other loans can be listed on this form (before, they were always saved as none) | `429a584` | `screens-money.test.ts`: failed before (boxes empty, box ticked), passes after | fixed |
| F-06 | The product was "On" with no policy, so there was no rate to work from. The DUMMY products now have an approved DUMMY policy. A product that is on without a usable policy shows "On, but not ready" with what is missing, and no new loan can start on it. When a new version of a policy is approved, products on the old version move to it; before, they were left pointing at a retired rate | `5fc9c42` | `fix-list-money.test.ts` and `screens-money.test.ts` (browser shows ₹1,023.00 a week). All 24 suites, 396 tests, pass | fixed |
| F-08 | New flat loans: total interest is rounded down to a whole rupee before the schedule is built (one rule, `FLAT_TOTAL_INTEREST` in `apps/api/src/modules/loans/terms.ts`). A flat policy must round instalments to whole rupees, and the amount must be whole. Saved schedules are never rebuilt. Schedules now record `finance-engine@0.2.0` | `25955f1` | Engine: hand-worked ₹10,000 and ₹15,000 loans, and 520 size/length pairs (63 pass, 100% coverage). API: a new loan is 10 x ₹1,023.00; an old loan with ₹1,023.77 in week 10 is paid against and every scheduled figure stays the same | fixed |
| F-09 | The CRM sets the first due date: 7 days after the day (India time) the money was given, then every 7 days (one rule, `firstDueOn` in `apps/api/src/modules/loans/terms.ts`). The date box is gone from the payment screen; the date is shown instead. A different date sent to the server is refused. Also fixed: a payment without a bank reference wrote "UTR undefined" in the ledger text of new entries | `2fa6484` | `fix-list-money.test.ts`: money given 01:30 on 15 Dec gives 22 Dec, 29 Dec, 5 Jan … 23 Feb, worked out by hand; another date is refused and nothing is saved. loans 6, collections 13, scenarios 9, reports 7, endpoints 10, screens 7 pass | fixed |
| F-12 | The card now names the three steps there are: "3 steps: borrower, loan, check and submit". The group card (5 steps) was right | `2597f1c` | `screens-customers.test.ts` (real browser, desktop and 375 px): failed before, passes after | fixed |
| F-07 | The application page has the same "Download" for each borrower as the customer page, for that loan. Below it, "Copies saved at submission" lists the copies, or says why there is none. The text before submitting now matches: a copy is saved at submission when the form is switched on. The "Templates" menu name is gone | `5840ec4` | `screens-customers.test.ts`: failed before, passes after; same button found on both pages | fixed |
| F-13 | Verification opens on "All" for everybody. Each tab still shows how many people it holds | `4289626` | `screens-customers.test.ts`: failed before, passes after | fixed |
| F-10 | "Continue" uploads a photo that was chosen but not uploaded. An Aadhaar picture without its black box is not sent; the page says what to do. If something is still missing, the part stays open and lists it by name | `a343541` | `screens-customers.test.ts`: failed before, passes after; the unmasked Aadhaar picture is not in the database | fixed |
| F-14, F-15 | With nothing due the card says "Nothing due today, ₹523.00 collected" instead of a percentage. The count is now called "Customers with a loan". Also corrected on the same page: the weekly chart was built from the last few payments only, by day of the week, and drew an invented curve when it had none. It now shows this week, day by day, from the ledger. The arrow with "5.5%" on the Overdue card looked like a trend but was a share of the principal, so it is gone | `3cd69c6` | `screens-customers.test.ts`: failed before, passes after; the week table holds ₹523.00 on the day it was paid | fixed |
| F-16 | The list shows the agent who answers for the loan: who collects it, else the agent of the group or borrower, else who registered them, else the only agent of the center. The same rule is used by the overdue report, the agent filter and the due list, so they agree | `5a4bc37` | `screens-customers.test.ts`: failed before ("—"), passes after ("DUMMY Agent A"). reports 7, collections 13, scope 9, endpoints 10 pass | fixed |
| F-17 | One helper, `counted`, writes "1 loan" and "2 loans" everywhere a count stands before a word: overdue, collection, sales, dashboard, reports, approval, disbursement, walk-ins, customers, the submission messages and the PDF export | `eb1063c` | `screens-customers.test.ts`: overdue, due and report pages failed before, pass after. sales 14, reports 7 pass | fixed |
| F-18 | In every table the Status column stays in view at the right edge while the other columns scroll | `845fedb` | `screens-customers.test.ts` at 820 px on payments, applications, customers and loans: failed before, passes after | fixed |
| F-20 | The button is gone from the list. At the bottom of the customer page, "Deactivate customer" asks first and says what it means; "Activate again" undoes it. The old button never worked: the server did not know the field it sent. The server now accepts it, refuses it while the customer has a loan or one being decided, and writes it to the audit log | `ff4b09b` | `screens-customers.test.ts`: failed before, passes after; server refusal 409 `customer_has_loan`. customers 18 pass | fixed |
| F-19 | One rule in `apps/api/src/common/age.ts`: at least 18 completed years on the day of the check, birthday today counts, no upper limit. The server checks it at the walk-in form, at registration, when a date of birth is changed, and at loan submission (which also stops a child registered earlier). The number is the setting `minimum_customer_age_years`; it can be raised but not set below 18 | `68709ea` | `minimum-age.test.ts` 6 pass: born 2020, one day short of 18, 18 today, 90, changed date, old record. walk-ins 26, customers 18, sales 14 pass | fixed |
| A7-roles | The three roles, checked on the server for every route (table in `packages/contracts/src/permissions.ts`, migration `0017_branch_roles.sql`). A Branch Manager and a Credit Manager belong to one branch and see only that branch. The second-admin payout approval is gone: the Admin's approval is the permission to pay, and who applied or approved cannot pay. Before paying, the Credit Manager sees the photo, the approved amount and who approved. Temporary roles between two dates. Each dashboard starts with the work waiting for that role. Refused attempts and role changes are in the audit log. DUMMY Branch Manager and DUMMY Credit Manager are added | `a44e9a7` | `endpoints.test.ts` 13 pass: every route for each role, from a hand-written copy of the A7 table. `roles.test.ts` 6 pass: another branch gets 404 on real records, lists, dashboard and reports. `screens-roles.test.ts` 6 pass. All tests, type check and web build pass | fixed |
| R-06 | One rule in `apps/api/src/modules/collections/confirmer.ts`: a field agent's UPI or bank payment is confirmed by the Credit Manager, a Credit Manager's by the Admin, and never by the person who recorded it, not even while they hold a temporary role. The same goes for rejecting one. The Confirm button appears only for the right person; others read who confirms it. The dashboard counts only what that person can confirm | `22502ba` | `collections.test.ts` 14 pass (one new, one now confirms as the Credit Manager), scenarios 9, money check 4, `roles.test.ts` 6, `screens-roles.test.ts` 7 pass | fixed |
| R-02 | The server refuses to approve or reject an application for the person who created it or submitted it, also while they hold the Admin role for some days. The refusal is in the audit log. The approval page says why and shows no decision buttons | `07d37e3` | `lending-controls.test.ts` 2 pass (created it; submitted it). loans 6, sales 14 pass | fixed |
| R-03 | The approval page and the list of applications warn with the days late and the unpaid amount of each loan the borrower has here, the same figures as the overdue list. "Existing obligations" now adds the borrower's active loans in this CRM (weekly instalment × periods a year ÷ 12) to what the borrower told us, and shows both parts. One place: `apps/api/src/modules/loans/obligations.ts` | `e29cc03` | `lending-controls.test.ts` 4 pass (11 days late, ₹1,546.00 unpaid, ₹4,433.00 a month, all worked out by hand); `screens-lending.test.ts` 1 pass at desktop and 375 px | fixed |
| R-01 | Only the Admin can accept an Aadhaar whose QR was not read, and must type the last four digits if none were read. Every screen then says "Checked by hand". The Branch Manager still finishes alone when the QR is read. One place for the wording: `apps/api/src/modules/verifications/shown.ts` | `b952f50` | `aadhaar-first.test.ts` 4 pass; `screens-lending.test.ts` 2 pass at desktop and 375 px; walk-ins 26, aadhaar-qr 25, sales 14, endpoints 13 pass | fixed |
| Aadhaar first | A loan cannot be submitted until the borrower's Aadhaar was read from its QR, or the Admin accepted the card and the last four digits are saved. Pictures alone are refused, for one borrower and for every group member. The date of birth signed in the QR replaces the typed one and is used for the age. If the card's picture, the digits or the date of birth change later, the check starts again. One place: `apps/api/src/modules/verifications/aadhaar-rule.ts` | `fd40447` | `aadhaar-first.test.ts` 11 pass; `screens-lending.test.ts` 3 pass; every test in the project run, 3 failed because they listed the checks exactly, now list the Aadhaar check too: sales 14, scenarios 9 pass | fixed |
| R-04 | A result from a MOCK, or from a card signed with the DUMMY test key, says "Not checked" on the walk-in, customer, application, approval and check pages, and on a MOCK credit score. Production does not count one that is already stored: it does not complete an application, register a walk-in or allow an approval. One place: `apps/api/src/modules/verifications/shown.ts` | `a170047` | `aadhaar-first.test.ts` 14 pass, 3 of them for R-04, 2 with the app switched to production; scenarios 9, sales 14, loans 6, aadhaar-qr 25, screens-lending 3 pass | fixed |
| A7 | Found by the gate test: any role that may read collections could also print a receipt. The table gives printing to the Credit Manager and viewing to the others, so the server now asks for the right to record collections (field agents keep theirs), and the buttons are hidden for the others. `apps/api/src/modules/collections/collections.controller.ts`, `apps/web/src/pages/collection.tsx` | `ce17ba1` | `a7-table.test.ts` 15 pass, `endpoints.test.ts` 13, `collections.test.ts` 14, `screens-roles.test.ts` 7 pass | fixed |
| Phase 4 | Found in the review: the totals on the Collection pages, the week chart and the agent's own list added rupees as floating point numbers in the browser (so before this branch too). They now add paise exactly with the same helper as the other totals. `apps/web/src/pages/collection.tsx`, `apps/web/src/pages/dashboard.tsx` | `188940d` | `screens-money.test.ts` 7 pass; type check exit 0 | fixed |
| Phase 4 money | Found by the money review. (a) "Due today" on both dashboards, the daily report and the group sheet dropped when a loan closed that day; closed loans now stay in. (b) A payout given days ago and entered today showed ₹0 interest due until the night job; the interest is now posted with the payout, by the one helper payments use (`loans/interest-demand.ts`). (c) An older approval whose weekly plan cannot be made in whole rupees was refused only when recording money already handed over; it is now refused before paying. (d) Collection pages add up the rows they list; a longer list now says so | `249b5ae` | `review-money.test.ts` 3 pass; reports 7, collections 14, loans 6, scenarios 9, money-check 5 pass. (d) type check only | fixed |
| Phase 4 access | Found by the permissions review. (a) A loan could be approved after the borrower's Aadhaar picture, digits or birth date was changed during the review: approval now checks the Aadhaar, the age and the required checks again, with the borrower's record locked, and the page says why it cannot be approved (`applications/checks.ts` `reopened`). (b) A Branch or Credit Manager could still open files they had uploaded in a branch they no longer cover, and reports made under a temporary role: a file on a record now follows the record's branch, and a report closes when that role or branch ends (`files.service.ts`). (c) The first Aadhaar picture added after the check did not open the check again; now it does. (d) The dashboard sent the payout list to the Branch Manager; it no longer does. (e) Two counts in the agent table included other branches. (f) Deleting a draft wrote its audit row outside the transaction. (g) A branch's managers now open that branch's group photo, and a borrower's signed form, whoever uploaded it | `269d12a` | `review-access.test.ts` 7 pass (also the way back: the Admin accepts the card again and the loan is approved), `review-money.test.ts` 5 pass. (e) and (f) have no test of their own | fixed |
| Phase 4 test | A test looked for the credit score "712" in a whole reply and once found it inside a random ID. The score was not in the reply. The test now leaves the random IDs out and also checks that there is no score field | `77915f6` | `aadhaar-qr.test.ts` 25 pass | fixed |

## Gates

| Phase | Result |
|---|---|
| 1 | 414 tests pass, 0 fail (API 202, contracts 34, database 62, documents 31, finance engine 63, integrations 7, PDF 4, worker 11). Type check and web build exit 0. Money check: 101 figures compared, all the same, principal difference ₹0.00 after every step: [phase-1-money-check.txt](evidence/fix-dec31/phase-1-money-check.txt). Step 6 (the wrong role is refused) needs the three roles, so it runs at the Phase 3 gate |
| 2 | 431 tests: 430 passed at the first run. One failed because the new age setting did not cite a section of the document; the reference was corrected and the file passes (34 of 34). Type check and web build exit 0. Every changed screen opened at desktop size and 375 px: [phase-2-screens](evidence/fix-dec31/phase-2-screens/) |
| 3 | 485 tests pass, 0 fail (API 273, contracts 34, database 62, documents 31, finance engine 63, integrations 7, PDF 4, worker 11). Type check and web build exit 0. One test for every row of the A7 table, on one loan from walk-in to closed with one person in each role: [phase-3-roles-table.txt](evidence/fix-dec31/phase-3-roles-table.txt). Money check: 120 figures compared, all the same, principal difference ₹0.00; all 18 wrong-role attempts answered 403: [phase-3-money-check.txt](evidence/fix-dec31/phase-3-money-check.txt) |
| 4 | Commit `77915f6`: 497 tests pass, 0 fail, 0 skipped (API 285, contracts 34, database 62, documents 31, finance engine 63, integrations 7, PDF 4, worker 11). Type check and web build exit 0: [phase-4-gate.txt](evidence/fix-dec31/phase-4-gate.txt). Money check: 120 figures compared, all the same, principal difference ₹0.00; all 18 wrong-role attempts answered 403: [phase-4-money-check.txt](evidence/fix-dec31/phase-4-money-check.txt). Every commit was read again by two reviewers, one for money and one for permissions; what they found is in the rows "Phase 4 money" and "Phase 4 access". The tests that use the database (358) also pass on PostgreSQL 16.14. The update from `e77707d` was rehearsed there: [phase-4-update-rehearsal.txt](evidence/fix-dec31/phase-4-update-rehearsal.txt). Commits after `77915f6` change documents only |

## Decisions I took (small choices)

| Where | Choice |
|---|---|
| F-01 | The loan without terms stays unpaid. The message tells the user to have a new application approved, because terms can only come from an approval |
| F-04 | Screen faults are tested in a real browser with the real web app, using the Vite and Playwright packages the project already has. No new package was added |
| F-05 | The product option lists keep refusing a comma on the server, because an existing test asks for that; the box on the screen removes the comma before sending |
| F-02 | If the last record has no own income (it can be missing in old records) there is nothing complete to confirm, so the income form opens with the rest filled in |
| F-02, F-11 | One commit for both, because they change the same form |
| F-06 | On an existing site the admin chooses the policy once under Settings, Loan products. The fix does not choose a rate for a real product |
| F-06 | A product follows its own policy code to the new version. The approver still chooses the policy for each loan |
| F-08 | Old expected figures in `loans.test.ts` and `collections.test.ts` changed because of the A6 rule: interest 23.08 to 23.00, principal 999.92 to 1000.00, last week 1023.77 to 1023.00, total interest 230.77 to 230.00. The engine's own §18.4 tests are untouched |
| F-08 | A loan approved before this change but not yet paid has no schedule, so it gets the new rule when paid. The borrower pays up to 99 paise less. Its printed effective yearly rate was worked out before the rounding and stays as approved |
| F-08 | Very small loans over a year or more (such as ₹1,000 for 52 weeks) are still refused at approval, because ₹1 rounding leaves nothing for the last week. This limit was there before |
| F-09 | Tests that typed 11 Jan 2027 as the first due date now expect the day of payment plus 7 |
| F-14, F-15 | One commit for both, same page and same block. The invented chart curve was not on the list; it broke the rule that dummy figures are labelled, so it was replaced at the same time |
| F-16 | The order of the rule is the one the app already used to choose the agent of a new application (decision 0009). If a center has two agents and nobody is assigned, the list still shows “—” |
| F-19 | The setting starts at 18 and "unconfirmed", like every other setting. Production refuses walk-ins until the admin confirms it once in Settings |
| A7 | The payer types their password again when giving or retrying money, as the second admin did before |
| A7 | Temporary roles are for office users only: a field agent never gets one, because field agents never approve or pay. While it runs, it replaces the person's own role |
| A7 | An application made in the office no longer needs a field agent. If one is chosen, it must be an agent of the same branch |
| A7 | A record of another branch answers "not found" and is not written to the audit log as refused; only an action the role may not do is |
| A7 | The setting `separate_approver_and_disburser` is no longer used: the rule is always on. Its saved row stays |
| A7 | The Credit Manager may upload the signed form and the payment proof. The Admin may open the payout page, without buttons. Credit score details stay with the Admin |
| A7 | Tests that did office work as the Admin now do it as the right role. No check was removed; the one-person cases use a temporary role |
| R-02 | The same rule holds for rejecting: the decision, either way, is another person's. That person may still open the application and add a remark |
| R-03 | An approved loan whose money is not given yet is named in the warnings but counts ₹0.00 a month, because it has no schedule yet |
| R-03 | If the borrower also names their New Win loan on the income form, it is counted twice. Both parts are shown, so the approver can see it |
| R-01 | If the QR is read but its details differ from the form, or the photo is not confirmed, the check still goes to the Admin, as before |
| R-01 | A field agent sees "Accepted", not how the check was settled, because agents may see the status only (§27.17) |
| Aadhaar first | Customers registered before this rule, or without a walk-in, need the Admin to look at the card once before their next loan. The customer page has a button for it |
| Aadhaar first | An application sent in before this rule cannot be approved either until the Aadhaar is checked (changed in Phase 4; at first only submission was stopped). A new check can be started and settled while the application waits. Paying a loan already approved is not stopped |
| R-04 | Outside production a MOCK result still lets a DUMMY loan go on, so the whole flow can be tested. It only says that nothing was checked |
| R-04 | A field agent's own list of checks shows the status only (§27.17), so a MOCK there says "Accepted". MOCKs cannot run in production |
| Phase 3 | `infra/scripts/prep-group-test.sh` and `run-group-test.sh` do everything as one Admin, which the three roles no longer allow. They are helpers for a developer's own copy, not part of the app or its tests. They are left as they are and will stop at the first refused step |

## R-05: settings New Win still has to confirm

All 37 are "Unconfirmed". None was confirmed in this run. The value shown is what a new database starts with. `minimum_customer_age_years` is new (F-19, 18 as decided in A6). An Admin confirms each one under Settings, after New Win answers.

| Setting | Question in the main document | Value now |
|---|---|---|
| `session_admin_idle_minutes` | §4.4 [R] | `30` |
| `session_admin_absolute_hours` | §4.4 [R] | `8` |
| `session_agent_absolute_hours` | §4.4 [R] | `12` |
| `hierarchy_model` | Q-06, Q-07 | `"organization > branch > center > group"` |
| `expected_branch_count` | Q-66 | `null` |
| `expected_agent_count` | Q-67 | `null` |
| `offline_collection_enabled` | Q-44 | `false` |
| `agent_cash_limit` | Q-46 | `null` |
| `notification_channels` | Q-70 | `null` |
| `retention_policy` | Q-63 | `null` |
| `consent_notice_versions` | Q-53 | `{"loan_processing":"DUMMY-v1","aadhaar_verification":"DUMMY-v1","pan_v` |
| `duplicate_name_similarity` | §9.4 [proposed] | `60` |
| `lender_legal_name` | Q-12 | `null` |
| `lender_registration_no` | Q-12 | `null` |
| `grievance_contact` | §30 | `null` |
| `group_size_limits` | Q-33 | `null` |
| `aadhaar_ovse_registration` | Q-19 | `"DUMMY-NOT-REGISTERED"` |
| `verification_consent_purposes` | §8.2 (new question, docs/later.md) | `{"aadhaar":"aadhaar_verification","pan":"pan_verification","credit_bur` |
| `verification_validity_days` | Q-54, §9 | `{}` |
| `disbursement_required_signed_documents` | Q-60, §17.5 rule 6 | `["INCOME_GEN_APPLICATION"]` |
| `minimum_customer_age_years` | §9.3, fix list 31 Dec 2026 F-19 | `18` |
| `disbursement_paper_signature_accepted` | Q-60, §17.5 rule 6 | `true` |
| `disbursement_proof_required` | Q-65, §17.5 rules 1 and 7 | `false` |
| `approval_amount_limit` | Q-64, §16.4 | `null` |
| `obligation_ratio_limit_pct` | Q-28, §16.3 | `null` |
| `partial_payment_allowed` | Q-39 | `true` |
| `paid_through_leader_allowed` | Q-38 | `false` |
| `contact_hours` | §20.4 [R] | `{"from":"09:00","to":"18:00"}` |
| `contacts_per_week_limit` | Q-41, §20.4 | `null` |
| `overdue_ageing_bands` | §20.2 [T] | `[[1,7],[8,14],[15,30],[31,60],[61,90],[91,null]]` |
| `weekly_off_days` | Q-27 | `null` |
| `legacy_income_bands` | §13 H, Q-56 | `{"rural":[{"label":"Up to ₹30,000","max":"30000.00"},{"label":"₹30,001` |
| `integration_credit_bureau_provider` | §8.7 | `"none"` |
| `integration_credit_bureau_base_url` | §8.7 | `"https://kyc-api.surepass.io"` |
| `integration_credit_bureau_api_key` | §8.7 | `null` |
| `integration_credit_bureau_enabled` | §8.7 | `false` |
| `integration_aadhaar_qr_enabled` | Q-19 | `true` |

## Needs a decision by Vetri or New Win

| Topic | Question |
|---|---|
| F-08 | A6 covers flat interest only. Reducing-balance interest is worked out week by week, so its last instalment can still have paise. No reducing-balance policy is in use. Should one ever be used, how should it be rounded? |
| F-09 | The payment date can still be typed as earlier than the approval date (this was so before). Should the CRM refuse that? |
| R-06 | UPI payments recorded before this change have no role saved. One by a field agent goes to the Credit Manager, any other to the Admin, but never to the person who recorded it. If a site had only one admin who recorded such a payment, a second admin must confirm it. Is that right? |
| UPI confirmed late | This was so before this branch. A UPI payment waits for confirmation. Cash comes in later and fills the week the UPI was for. The UPI then cannot be confirmed: "at most ₹0.00 can be taken", though the next week is unpaid. Today's way out is to reverse the cash, confirm the UPI and record the cash again. May the UPI fill the next week that is due by the day it is confirmed? That changes which week money goes to, so it was not decided here |
| Before going live | Look for payouts started before this version on an approval with paise: `SELECT d.disbursement_no, l.loan_no FROM disbursements d JOIN loans l ON l.id = d.loan_id WHERE d.status IN ('pending','processing') AND l.sanctioned_amount <> trunc(l.sanctioned_amount)`. If there is one, it cannot be recorded as given and needs a new approval |
| One person, two steps on an Aadhaar | Someone who starts an Aadhaar check, and is then given the Admin role for some days, can accept that same check. A7 keeps applying, approving and paying apart but does not name this. That person still cannot approve a loan they applied for. Should it be refused? |
| One person, payout and its reversal | A Credit Manager who paid out a loan, and is then given the Admin role for some days, can reverse that payout. A7 does not name this. Should another person have to do it? |
