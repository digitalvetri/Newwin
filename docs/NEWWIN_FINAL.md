# NEWWIN Microfinance: finish the whole app in one run

**Vetri: how to use this**

1. If the earlier run (`NEW_WIN_FIX_ALL.md`) is still working, let it stop first. Two runs must not change the same project together.
2. In the New Win project, put this file at `docs/NEWWIN_FINAL.md` and the three pictures in `docs/forms/`.
3. Paste this into Claude Code:

```text
Read docs/NEWWIN_FINAL.md fully, all parts, and look at the three pictures in docs/forms. Then carry out Part A from start to finish. Do not stop between phases and do not ask me anything. At every gate, check your own work on the real screens, fix what is wrong, check again, and continue. Keep docs/NEWWIN_LOG.md up to date. If this session was started before, read that log and carry on from where it stopped. Finish only when the final gate has passed, and then give me the final report.
```

If the session ever ends early, open a new one and paste the same lines. It carries on by itself.

| Part | What it is |
|---|---|
| A | How to work: rules, order, gates, final test, final report |
| B | What to build: C-01 to C-32, with pictures of the screens in text |
| C | Rules, faults and test results from the first file, K1 to K4 |

---

# Part A: instructions for Claude Code

**The goal:** New Win's staff can run the whole business in this app, from a new person walking in to the last instalment, without a dead end, a wrong figure or a word they do not understand.

This app handles loan money. Correct figures come before speed and before looks.

## A1. How to work

1. Read all three parts first. Then look at the project: its own instruction files, structure, database, tests. Use what is there; do not start a second app beside it.
2. Do the phases in A4 in order. Before each phase, read its sections in Part B again in full. Do not work from memory.
3. For each section: find what exists, change it, write its tests, look at it on the screen, then compare it line by line with the section and its "Done when".
4. At the end of a phase, run its gate. Passed: commit and go on. Failed: find the cause, fix it, run the gate again.
5. After three failed tries on the same problem, try a different way. If that also fails, undo that one item, write it in the log as "not finished" with the reason, and go on. Never carry broken code forward.
6. **Do not stop and do not ask.** Everything needed is decided in this file. For a small choice, take the simplest one for New Win's staff and log it.
7. When two places disagree: Part B beats Part C, and a higher C number beats a lower one. For money, take the reading that never charges the customer more, and log it.
8. `docs/NEWWIN_LOG.md` has one row for every item: C-01 to C-32, F-01 to F-20, R-01 to R-06. Columns: status, files, commit, test, screenshot. Add the current phase and the next step at the top, so a new session can carry on.
9. Never remove, skip or weaken a test to make it pass. Never write "done" without having seen it work.
10. Remove what this file replaces: old pages, menu lines, settings, words and code that nothing uses. Old web addresses lead to the new page.

## A2. Limits that always hold

1. Work only on the local or test environment. Do not deploy, push to the live branch, or touch live data.
2. Never edit or delete a posted payment, ledger entry or existing loan schedule. A correction is a new, opposite entry.
3. Exact decimals for money, never floating point. One place in the code calculates each figure, and every screen uses it.
4. The server checks every permission and every rule. Hiding a button is not protection.
5. Never save, show or log a full Aadhaar number. Encrypt ID numbers, account numbers and reports.
6. Call no paid or outside service in this run. Use the provider's test mode or a stand-in clearly marked MOCK. Production refuses MOCK.
7. No password or key in the code, log, commits or report.
8. Invent no registration number, licence, legal name or legal wording. Leave it empty and list it.
9. Every database change is a new migration that can be undone, tried first on a copy. Nobody loses data: count customers, loans, payments and the balance before and after, and they must be equal.
10. Write this for New Win. Copy no code or design from another client's project.
11. All test people are made up and marked DUMMY.

## A3. How it all fits together

```text
VERIFICATION          CUSTOMERS              SALES                     CGT      GRT
Aadhaar scan    -->   NWC-1001         -->   one form, 5+ members -->  today -> next day
second ID             five parts             loan for each member               visit homes
(credit check         "Ready for loan"       Submit application                 pin places
 only if asked)                              forms made for everyone            GRT done
                                                                                   |
      +----------------------------------------------------------------------------+
      v
LOAN APPROVAL   -->   DISBURSEMENT    -->    COLLECTION           -->   CLOSED
Admin                 Credit Manager         Credit Manager             savings returned
approve, reject       Give money             Collect, part paid,
                                             PTP, overdue, advance
                                                  |
                                                  +--> loan card, receipt, dashboard, reports: all at once
```

- Individual and Business loans go from Sales straight to Loan Approval.
- **The final menu:** Dashboard, Verification, Customers, Sales, GRT, Loan Approval, Disbursement, Collection, Expenses, Reports, Attendance, Settings. Profile is under the photo. Each role sees only its own pages.
- **After every step the app moves the work to the next page by itself** and tells that person under "Work to do".
- The person who applies, the one who approves and the one who pays are different people, apart from the exception in C-27.

## A4. Phases

| Phase | Build | Gate |
|---|---|---|
| **0 Prepare** | Commit what is there. New branch `newwin-final`, starting from the branch that has the earlier fixes. Back up the test database and restore it once as proof. Run all tests and note the result. Read `docs/NEW_WIN_FIX_LOG.md` if it exists and list which F and R items are still open. Take a screenshot of every page as "before" | The log has a row for every item. The backup restores |
| **1 Faults** | Finish the open F and R items of Part C, unless Part B replaces that screen; then fix them there | Every F and R item is fixed, or named with the C section that replaces it. The money check K1 passes |
| **2 Base** | C-32 colours, logo, sidebar and shared parts. C-17 name. C-15, C-10, C-09, C-12, C-11, C-16. Attendance from C-13 | A new role with one tick sees one page and is refused the rest by the server. No purple is left. Old data is unchanged |
| **3 People** | C-04, C-05, C-06, C-07, C-08 | One person goes from Aadhaar scan (UIDAI sample QR) to "Ready for loan" without anything asked twice, on a phone-size screen |
| **4 Loan rules** | C-14, and the schedule rules of C-26 (holidays, no deposit, no fine) | Schedules for all three ways of paying match a separate hand calculation to the rupee. Old schedules are unchanged |
| **5 Sales** | C-18 to C-23, C-24, C-26 forms | A group of six is submitted from one form. All forms of all six match the pictures. CGT and GRT finish and it reaches Loan Approval |
| **6 Money** | C-25, C-27, C-02, C-28 | The group is approved, paid and collected from. Part paid, PTP, overdue and advance show rightly. The loan card fills itself |
| **7 Overview** | C-01, C-03, C-29, C-30 | Every figure is the same on dashboard, Collection, reports and ledger |
| **8 Staff** | C-31 | Net pay matches a hand calculation. Nobody sees another's pay slip |
| **9 Finish** | The rest of C-32: login with the moving tree, empty and error states, phone layouts. Then the leftovers of all sections | Every page checked at 375, 768 and 1440 px |
| **10 Prove it** | A5, all of it | All of A5 passes twice in a row |

Every gate also needs: all tests, type check, lint and build pass; no error in the browser console or server log on the pages touched; screenshots saved in `docs/proof/`.

## A5. The final test: a working month at New Win

Do this **on the screens, as a person would, with a real browser**, not by writing to the database. Automate it with the project's browser test tool, so it can be run again. Set the app's test clock forward to move through the weeks. The test clock must not exist in production. Start from an empty test database with one Admin.

**Set up**
1. The Admin fills in company details, makes four branches (Gandhipuram, Saravanampatti, Goundampalayam, Avinashi), one user for each role, one role of their own, three products (weekly, every 2 weeks, monthly) and a holiday that falls on a meeting day.
2. Each user signs in, sets a photo and checks in.

**People**
3. Bring in 16 made-up adults through Verification and Customers: some with a scanned QR, some by photo, two by hand check. Use each kind of second ID at least once. Complete all to "Ready for loan".
4. Try to bring in someone aged 17, the same person twice, and a changed QR. All must be refused with clear words.

**Loans**
5. Group A: 5 members in a new center. Group B: 6 members in the same center, with different amounts and weeks. One Individual loan every 2 weeks. One Business loan monthly.
6. Try a group of 4, a member with a running loan, and approval before GRT. All refused.
7. CGT, GRT with home and meeting pins, approval of most, one rejection, one sent back. Pay by cash, bank and UPI, with one failed transfer.
8. Open every form of every member and compare names, amounts and dates.

**Collection, until all loans close**
9. Each week: full payments, one part payment, one promise kept, one broken, one missed for 3 weeks, one paid a week ahead, extra money to savings, one wrong entry cancelled, one member paying for another.
10. After **every** payment compare the loan card, receipt, customer page, group, dashboard, Collection, reports and ledger. All must agree, with ₹0.00 difference.
11. Close every loan and return the savings. Principal, dues and savings must end at exactly 0.
12. Enter expenses, prepare salaries, print pay slips. Work out the month's profit separately and compare.

**Try to break it**
13. As each role, call every API route it may not use, and open other people's records by changing the address. All refused.
14. Double press every button that saves money; send the same request twice; collect from one loan on two screens at once; lose the network in the middle of a save. Money is entered exactly once, and typed work is not lost.
15. Wrong and odd input in every form: empty, very long, Tamil, emoji, `9000`, `9,000`, `-5`, `0`, 29 February, month end, wrong file types, a 25 MB photo.
16. Press every link and button on every page as every role. No dead end, no page that does not exist, no "Q-01" style label, no English computer word such as "null" or "undefined".
17. Load 5,000 customers and 2,000 loans of made-up data. Lists, dashboard and search open in under 2 seconds, reports in under 3.
18. Every page at 375, 768 and 1440 px, and by keyboard only. Nothing overlaps, is cut off or scrolls sideways. Pictures of all pages are looked at one by one.

**Then hunt for faults.** Go through the app as a new Branch Manager, then as a new Credit Manager, then as the Admin, and write down everything wrong, unclear or slow. Fix all of it. Run steps 1 to 18 again. **Repeat until two full rounds in a row find nothing new.** If five rounds are not enough, finish the report honestly with what is left.

At the end, have the changes read once more with fresh eyes, as if someone else wrote them: money, permissions, lost data, leftover old code. Use a separate review agent if one is available. Fix what it finds and run the tests again.

## A6. The final report

Write `docs/NEWWIN_REPORT.md` and show it, in simple English:

1. **First: what is not finished or not certain.** If nothing, say so.
2. A table of C-01 to C-32, F-01 to F-20 and R-01 to R-06: done or not, and the proof.
3. The real output of the final run: tests, build, the working month, both clean rounds.
4. The money table of the working month: given, collected, savings, income, expenses, profit, still owed; from the app and worked out separately, side by side.
5. Before and after pictures of the main pages, the filled forms beside the originals, and the clip of the login page.
6. All system values that were filled in (C-15).
7. **Needed from New Win before going live:** for example legal name, licence numbers, credit check account and key, code sending for login, the payment QR, the original logo file, approved wording for loans that are not weekly.
8. The test users to sign in with; put their passwords only in a local file that is not committed, and say where it is.
9. How to put this on the test site, and how to go back. Do not deploy it yourself.

---

# Part B: what to build

Vetri's own changes, screen by screen, given on 31 December 2026. The boxes drawn in text show what is on the screen and in what order; the final look is in C-32. "Done when" is the test of each section.

## C-01. Dashboard: new boxes at the top

**Today:** four boxes: Due today, Collected today, Overdue, Principal outstanding.

**Change to:** two rows of five boxes at the very top, then a third row of three, in this order.

```text
Row 1: TODAY
+------------+ +------------+ +------------+ +------------+ +============+
| Today      | | Today      | | Today      | | Today      | | Overall    |
| collection | | collected  | | savings    | | savings    | | collected  |
|            | |            | | collection | | collected  | | today      |
+------------+ +------------+ +------------+ +------------+ +============+

Row 2: THIS WEEK
+------------+ +------------+ +------------+ +------------+ +============+
| Total      | | Total      | | Total      | | Total      | | Total      |
| weekly     | | weekly     | | weekly     | | weekly     | | weekly     |
| collection | | collected  | | savings    | | savings    | | overall    |
|            | |            | | collection | | collected  | | collected  |
+------------+ +------------+ +------------+ +------------+ +============+

Row 3: WHAT IS LEFT
+-------------------+ +-------------------+ +-----------------------+
| Not collected     | | Overdue accounts  | | Principal outstanding |
| Rs, borrowers     | | Rs, borrowers     | | Rs                    |
+-------------------+ +-------------------+ +-----------------------+
```

| Box | What it counts |
|---|---|
| Collection | Loan instalments due in the period. Overdue money from earlier periods stays in the Overdue accounts box |
| Collected | Money posted to loans in the period, less reversals. It includes overdue money paid in the period |
| Savings collection | Usual savings expected in the period |
| Savings collected | Savings posted in the period, less reversals |
| Overall collected | Collected + Savings collected |
| Not collected | Loan instalments due today that are still unpaid, with the number of borrowers. Savings are not counted |
| Overdue accounts | Loans with an instalment unpaid from an earlier day: number of borrowers and total amount |
| Principal outstanding | Loan principal still to be repaid, without interest or savings |

- **Not collected is not simply collection minus collected**, because "Today collected" can include old overdue money. Example: ₹1,023 is due today and a different borrower pays ₹500 of old dues. Not collected is still ₹1,023.
- An instalment is in "Not collected" on its due day. If it is still unpaid the next day, it moves to "Overdue accounts". It is never in both.

- Row 1 is today. Row 2 is the current week, Sunday to Saturday, the same as the present weekly chart. It covers the whole week, including days still to come.
- **Row 2 fills from row 1.** Each weekly figure is the sum of the daily figures for that week. Nobody types it. Use the same calculation for both rows, so they can never disagree. When a payment is posted or reversed today, both rows change together. A new week starts at zero collected on Sunday.
- "Today collection" replaces "Due today". "Today collected" replaces "Collected today".
- UPI and bank money counts only after it is confirmed.
- Tapping a box opens the list behind its figure.
- The Admin and both managers see all branches, and can choose one branch from a list (C-12).
- On a wide screen each row stays on one line. On a phone, show two boxes per line with the overall box full width.

**Done when:** the seven daily figures of a week add up to its weekly figure in every column; in each row, the fifth box equals the second plus the fourth, and every figure matches the Daily Collection report for the same dates.

The savings and overall boxes need C-02.

## C-02. Weekly savings collected with the loan

**How it works (from Vetri):** a borrower takes ₹10,000 for 10 weeks. The weekly loan amount is ₹1,000. The borrower pays ₹1,100. ₹1,000 goes to the loan collection and ₹100 goes to that borrower's savings.

| Week | Borrower pays | To the loan | To savings | Savings total |
|---|---|---|---|---|
| 1 | ₹1,100 | ₹1,000 | ₹100 | ₹100 |
| 2 | ₹1,100 | ₹1,000 | ₹100 | ₹200 |
| 10 | ₹1,100 | ₹1,000 | ₹100 | ₹1,000 |

The ₹1,000 above leaves out interest to keep the example simple. In the app, savings are added on top of the real instalment. With ₹1,023.00 a week, the borrower pays ₹1,123.00.

**Rules to build**

1. **Everything paid above the loan amount due goes to savings.** There is no upper limit and nobody has to choose. The loan amount due means overdue instalments plus the current instalment.
2. The Credit Manager types one amount. Before saving, the screen shows the split: loan, savings and total.
3. The loan is always filled first. Savings get only what is left. With ₹1,023 due and nothing overdue:

   | Paid | To the loan | To savings |
   |---|---|---|
   | ₹1,000 | ₹1,000 (₹23 still due) | ₹0 |
   | ₹1,023 | ₹1,023 | ₹0 |
   | ₹1,123 | ₹1,023 | ₹100 |
   | ₹1,500 | ₹1,023 | ₹477 |

4. The Admin can set a usual weekly savings amount on the loan product, for example ₹100. It is used only for the "Today savings collection" box. Paying less is not overdue and never earns a penalty. Paying more is accepted.
   If nothing is due, the whole payment goes to savings. To pay loan instalments early, the Credit Manager chooses "Next week too" (C-28); it is off by default.
5. Savings belong to the borrower. Keep them in their own ledger account, never in principal, interest, income or profit.
6. The receipt and the customer page show loan, savings and savings total on separate lines.
7. When the loan closes, the full savings are returned. The Credit Manager asks, the Admin approves, the Credit Manager pays and records it. A returned amount can never be more than the balance.
8. Savings are never used to clear loan dues automatically.
9. Reversing a payment reverses its loan part and its savings part together.
10. The customer page shows the savings balance and every entry. Reports get a Savings report: opening, collected, returned, closing.

**Done when:** for one loan of 10 weeks, savings collected less savings returned equals the savings balance on the customer page, the report and the ledger; loan principal still shows ₹0.00 difference; and the monthly profit does not change because of savings.

**Permission to collect savings:** Vetri confirmed on 31 Dec 2026 that this has already been asked. Savings start switched on; the value is one of those filled in advance (C-15).

## C-03. Dashboard: work and lists below the three rows

**Change to:** no more boxes. One neat panel with tabs, so all the details are on this page without crowding it. Vetri left the layout open and asked only that it is neat.

```text
WORK TO DO
[Approvals 3] [Verification 5] [To disburse 2] [Overdue 8] [Not collected 6]
-----------------------------------------------------------------------------
 Name             Amount        Waiting        What is needed        [ Open ]
 Name             Amount        Waiting        What is needed        [ Open ]
 Name             Amount        Waiting        What is needed        [ Open ]
                                                              View all (8) >

NEW THIS WEEK                             COLLECTED TODAY
 Sales        4 loans, Rs                  Name    Loan    Savings    Mode
 Enrolment    6 customers                  Name    Loan    Savings    Mode
                         View all >                          View all >

WEEKLY CHART and OPERATIONS, as they are now
```

| Tab or list | What it shows |
|---|---|
| Approvals | Loans waiting for the Admin: name, amount, days waiting |
| Verification | Walk-ins waiting for a check: name, what is missing, days waiting |
| To disburse | Approved loans whose money is not yet given: name, amount, days waiting |
| Overdue | Who must pay: name, mobile, days late, amount |
| Not collected | Who has not paid today: name, mobile, amount |
| Sales | Loan applications submitted today and this week, with the total. Drafts are not counted |
| Enrolment | Customers registered today and this week, with names |
| Collected today | Name, loan, savings and mode |

- Each tab shows its number, so nothing is missed. The tab each role must act on opens first: Verification for the Branch Manager, Approvals for the Admin, To disburse for the Credit Manager.
- A list shows the five most urgent rows and "View all". Oldest waiting comes first; for overdue, the most days late.
- "Open" goes straight to the page where the work is done.
- Overdue and Not collected show the full mobile number with a call button (see C-07).
- Every role sees only the tabs it may use.
- An empty tab takes one line, for example "No loans waiting for approval".
- Neat means: one card style, even spacing, figures lined up on the right, one accent colour, red only for overdue.
- On a phone the tabs scroll sideways and the lists stack in one column.

**Done when:** each tab number equals its "View all" page, and the dashboard opens in under 2 seconds on the test site with 5,000 customers and 2,000 loans of DUMMY data.

## C-04. Verification: scan the Aadhaar and everything fills in

**Today:** the user ticks consent, chooses a front and a back photo, presses "Read Aadhaar", and can type the details instead. The server can already check the secure QR. There is no camera scan. This was not tested with a real card.

**Change to:** scan the QR or upload one photo, and the details fill in with no other button.

```text
New walk-in
[x] The person agreed to Aadhaar verification      Notice read in: Tamil

+---------------------------+   +---------------------------+
|      SCAN AADHAAR QR      |   |       UPLOAD PHOTO        |
|      opens the camera     |   |  photo or e-Aadhaar PDF   |
+---------------------------+   +---------------------------+
                 Type the details instead

        after a good scan, about 2 seconds later

+--------+  Name           ..............  from Aadhaar
| photo  |  Date of birth  ..............  from Aadhaar   (age)
| from   |  Gender         ..............  from Aadhaar
| the QR |  Father/husband ..............  from Aadhaar
+--------+  Address, PIN   ..............  from Aadhaar
            Aadhaar        XXXX XXXX 1234
            Mobile *       [..........]   type this one
            Branch         [..........]
                                   [ Save and continue ]
```

**What the app does**

1. **Scan:** the phone or laptop camera finds the QR by itself. No picture is taken by hand.
2. **Upload:** reading starts as soon as the photo is chosen. Turn, crop and sharpen it automatically, then look for the QR. One side is enough if it has the QR. An e-Aadhaar PDF asks for its password and never stores it.
3. **Check:** the server decodes the QR and checks UIDAI's digital signature, as it does today. A QR with a wrong signature is refused with a clear message.
4. **Fill:** name, date of birth, gender, father's or husband's name, door number, street, area, village, city, district, state, PIN code, last four digits and photo.
5. **Lock:** details from a checked QR cannot be edited. A correction needs a reason and goes to the audit log.
6. **Mobile:** the QR does not give the full mobile number, so the user types it. Compare it with the coded mobile in the QR where there is one, and show "Matches Aadhaar" or "Does not match".
7. **Carry forward:** registration, the customer profile and the loan application use the same details. Never ask again for anything the Aadhaar gave, including the last four digits.
8. **At the same moment:** refuse anyone under 18, and warn if the person may already be a customer.

**If the QR cannot be read** (old card, torn or blurred)

1. Say why, and offer "Scan again" and "Use a clearer photo".
2. Then read the printed words on the card on New Win's own server. Fill what was found and mark every field "Please check".
3. This never counts as verified. It goes to the Admin for a check by hand, as in K2.
4. Typing by hand stays as the last choice.

**Safety**

- Never save or log the full Aadhaar number, the raw QR data or the uncovered photo. Black out the first eight digits and the QR before saving a picture.
- Send no Aadhaar picture or detail to any outside service, including AI services.
- Write this for New Win. Do not copy code from another client's project.
- **UIDAI registration (OVSE):** today the app refuses walk-in Aadhaar checks in production until the setting `aadhaar_ovse_registration` is confirmed. UIDAI's Aadhaar offline verification handbook (January 2026, page 18) says registration is not mandatory for secure QR or e-Aadhaar verification that is limited to checking authenticity and displaying the details. So make this setting optional: an empty number no longer blocks the check. Show the Admin a note that New Win also saves the details, and keep a field for UIDAI's reply on that point.

**Tests:** use UIDAI's published sample QR and made-up test data only. Never put a real person's Aadhaar in the code or the tests.

**Done when:** scanning a valid sample QR fills every field in step 4 with no typing; a changed QR is refused; an uploaded photo taken at an angle still reads; an unreadable card goes to the Admin and never shows as verified; and the camera scan works on an Android phone, an iPhone and a laptop.

## C-05. Verification step 2: ID card, credit score and bank statement

**Today:** step 2 is "PAN and credit". PAN is typed. The credit score is switched off: it needs a provider, an API key and a web address under Settings > Integrations, which already lists SurePass for CIBIL, Experian and Equifax. There is no bank statement check.

**Change to:** one page that answers one question: can this person repay this loan?

```text
STEP 2: CAN THEY REPAY?                         DUMMY Name, NWW-000000

1 ID card          (o) PAN  ( ) Voter ID  ( ) Driving licence
                   ( ) Ration card  ( ) Passport
                   [ Upload photo ]   number filled  Name matches Aadhaar
2 PAN and credit   [ Check, about Rs 98 ]   742      3 loans, 0 late
3 Bank statement   [ Upload PDF ]     6 months read

+-----------------------------------------------------------------+
| RESULT: LOOKS FINE                                              |
| Average money in         Rs 18,000 a month                      |
| Other loan payments      Rs  2,000 a month                      |
| This loan                Rs  1,023 a week (about Rs 4,430)      |
| All loans take           36% of income                          |
| Watch: 1 bounced payment in October                             |
+-----------------------------------------------------------------+
                 [ Skip checks, register now ]   [ Go to Register ]
```

### Step 2 can be skipped, and paid checks run only when asked
- After step 1 the user sees two buttons: **"Register now"** goes straight to step 3, and **"Check first"** opens step 2.
- **No paid check ever starts by itself.** Opening a page, saving, uploading a photo or typing a number must not call a paid API.
- Each paid check has its own button with its price on it, for example "Check PAN and credit, about ₹98". Pressing it asks once: "This costs about ₹98. Go on?" It runs only after "Yes".
- The Admin enters the price of each check on the Integrations page, because the provider can change it. ₹98 is Vetri's estimate, not a confirmed price.
- One press makes one paid call. A double press, a refresh or a retry must not pay twice. If the call fails, show whether it was charged, if the provider says so.
- If a report less than 30 days old exists, show it free and ask before buying a new one.
- The Admin sees who ran each check, for whom, and the total cost this month.
- A skipped check shows as "Not checked" in grey on the customer, loan and approval pages. It can be run later from any of them, for example only for larger loans.
- Reading an ID photo or a bank statement on New Win's own server is free and stays open without these buttons.

### ID card: the user chooses which one
- The Aadhaar is always needed (step 1). For the second ID, offer a choice: **PAN, Voter ID, Driving licence, Ration card or Passport.** One is enough. More can be added.
- Which of these are on is one of the values filled in advance (C-15).
- Choosing a card shows only the boxes that card needs. Uploading its photo reads the details and fills them in:

| ID | Filled from the photo |
|---|---|
| PAN | Number, name, father's name, date of birth |
| Voter ID | Number, name, father's or husband's name, date of birth or age, address |
| Driving licence | Number, name, date of birth, address, valid until |
| Ration card | Number, head of family, family members, address |
| Passport | Number, name, date of birth, valid until |

- Compare the name and date of birth with the Aadhaar and show "Matches" or "Check". A ration card may be in another family member's name; accept it if this person is on the family list.
- Refuse an expired driving licence or passport.
- Read the card on New Win's own server. Reading a photo is not the same as verifying it: show "Read from card" until a real check is done.
- Ration card family members can be copied to the household part of the profile with one press.
- **Change to today's rule:** the app asks for a PAN before a loan can be submitted. From now on any one of these IDs is accepted instead. Keep a setting on each loan product, "PAN needed", off by default, so New Win can ask for it on larger loans.

### Credit score
- Use the integration the app already has. Finish it, test it with the provider's test account and leave it switched off until the Admin adds New Win's own key.
- Ask for the separate credit check consent first. Without it, the button stays off.
- Send only what the provider needs: name, mobile, date of birth and PAN. Take them from the earlier steps; nobody types them again.
- If the person gave another ID instead of a PAN, and the provider needs a PAN, show "Score needs a PAN" with an "Add PAN" button. The application can still go on, marked "Score not checked".
- Show the score, date, bureau, active loans, monthly payments and late payments. Keep the report file private and log every view.
- Add CRIF High Mark to the provider list. Vetri expects New Win to use it.
- **No credit history is not a bad score.** Show "No history yet" in grey, never in red.
- If the provider is down, say so and let the application go on without a score, marked "Score not checked".

### Bank statement
- Upload the PDF for the last 6 months. Accept 3 months at least. Ask for the PDF password when needed and never store it.
- Read text PDFs on New Win's own server. For a scanned statement, show "Could not read it, please check by hand" unless the Admin has switched on an outside reader for it.
- Work out: average money in each month, average and lowest balance, bounced payments, other loan payments, large cash deposits and the months covered.
- Check that opening balance, entries and closing balance add up on every page. If they do not, show "This statement may have been changed" and send it to the Admin.
- Check that the account holder's name matches the Aadhaar.
- Money moved between the person's own accounts, loan money received and refunds are not income.
- The statement is optional. Many borrowers are paid in cash. Without one, use the income typed in the profile and show "Income not proved".

### The result
- Show one of three: **Looks fine**, **Check carefully**, **High risk**, always with the reasons in plain words.
- Starting rules, filled in advance (C-15):

| Result | When |
|---|---|
| High risk | All loan payments, including this one, take more than 50% of household income; or a loan is late now; or 3 or more bounced payments in the last 3 months |
| Check carefully | Payments take 40% to 50%; or 1 or 2 bounced payments; or income not proved; or the name does not match; or the statement may have been changed |
| Looks fine | None of the above |

- The result is advice. **The app never rejects anyone by itself.** The Admin sees it on the approval page and decides, and a "High risk" approval needs a written reason.
- Use the fixed rules above, so every result can be explained. Do not use AI to decide.
- Count this CRM's own loans too, as in R-03.

### Step 3: Register
- Show everything from steps 1 and 2 on one page. Ask only for what is still missing, then create the customer with one button.
- The Branch Manager can register without a score or statement. The loan application then shows what was not checked.

**Safety:** store ID numbers, credit reports and statements encrypted. Only the Admin and the managers can open them, and every opening is logged. Never put a real person's ID, report or statement in the code or the tests.

**Done when:** a customer can be registered with no paid call made; a double press makes one paid call; with DUMMY data, a photo of each kind of ID fills its own boxes; a loan can be submitted with a Voter ID and no PAN; the provider's test account returns a score; a 6-month sample statement gives the right totals, worked out separately by hand; a changed statement is caught; a person with no credit history is not marked as risky; and every row of the result table has a test.

**Needed from New Win:** an account and API key in New Win's own name, and the provider's written confirmation that New Win is allowed to pull credit reports.

## C-06. Customers: a neat customer ID

**Flow:** Verification > Register > the person appears in Customers at once, with an ID. Nobody can add a customer any other way. The walk-in then leaves the waiting list and links to the customer.

**Today:** the ID looks like `NWC-000001`, and some sample customers have `DUMMY-CU-0001`.

**Change to:** a short ID that is easy to read, say and type: **`NWC-1001`**, then `NWC-1002`, `NWC-1003`.

```text
+--------+  NWC-1001                    [ Copy ]
| photo  |  DUMMY Name                  Active
|        |  90000 00098    DUMMY Branch Coimbatore, Center Ganapathy
+--------+  [ New loan ]  [ Collect ]  [ Call ]
```

- The app gives the ID by itself at registration. Nobody types or edits it.
- One ID for life. It stays the same if the person changes branch, center or mobile, and it is never given to anyone else, even after deactivation. For that reason it has no branch code in it.
- It starts at 1001 and grows past 9999 without a change. Two people registering at the same moment never get the same number.
- Show it first and largest on the customer page and list, and print it on the loan card, receipt and application form.
- Search finds the person by `NWC-1001`, `nwc1001` or just `1001`.
- Right after registering, show the new ID in large text: "Registered. Customer ID NWC-1001".
- **Existing records:** never change the ID of a real customer. If the live site has none yet, start real customers at 1001. If it has some, keep their IDs and continue from the next number in the new style.

**Done when:** 50 registrations sent together give 50 different IDs with none repeated; the three ways of searching find the same person; and no existing ID has changed.

## C-07. Customers: full mobile number and choosing the branch

**Today:** the customer list shows the mobile as `90xxxxxx98`, and there is no branch choice on the page.

```text
Customers                                              [ + New walk-in ]
Branch [ All branches  v ]  Center [ All  v ]  [ Name, ID or mobile  ]

ID         Name           Mobile         Branch       Active loans  Status
NWC-1002   DUMMY Name     90000 00098    Coimbatore   0             Active
NWC-1001   DUMMY Name     90000 00042    Coimbatore   1             Active
```

**Mobile number**
- Show the full number, written as `90000 00098`, on the list, the customer page, the dashboard lists, collection and overdue.
- Tapping it calls on a phone and copies on a laptop.
- Every role with the tick "See full mobile number" (C-12) sees it in full. The Admin, both managers and the field executive who serves the customer have it from the start. Everyone else sees it masked.
- Printed receipts, exports and the audit log keep it masked, except an export made by the Admin.
- Aadhaar and other ID numbers stay masked everywhere, as today.

**Branch**
- **At registration** the user chooses only the branch from a list. The center is not asked here; it is chosen or created in Sales (C-09).
- **On the Customers page** a branch list filters the customers. The page remembers the last choice.
- Everyone can choose any branch or "All branches". Users are not tied to a branch (C-12).
- Only the Admin can move a customer to another branch later. It needs a reason, and the customer ID, loans and savings stay the same. Past collections stay with the branch that collected them.

**Done when:** the branch list filters the customers correctly, and a customer moved to another branch keeps the same ID, loan balance and savings balance.

## C-08. Customer details: the registration form

**Today:** after registering, the page shows a short form at the top and six more parts below it, some asking the same things again. Income amounts need `.00`, and the area starts on Rural.

**Change to:** one form in five short parts, each saved on its own. What the Aadhaar gave is already there and is never asked again.

```text
NWC-1001  DUMMY Name                              3 of 5 parts done
[1 Personal]  [2 Documents]  [3 Address]  [4 Family and income]  [5 Co-borrower]
```

**When it opens**
- The moment a customer is registered, this form opens by itself at part 1 with the new customer ID on top. The user does not have to look for the customer again.
- "Save and next" goes to the next part. "Finish later" closes it, and nothing already typed is lost.
- An unfinished customer shows "3 of 5 parts done" on the Customers page. Opening it goes straight to the first unfinished part.
- After part 5 the page shows **"Ready for loan"** and a "New loan" button.

**Everything is finished here, so Sales is quick**
- All that a loan needs from the person is taken now, in one sitting: the five parts below, documents, second ID, co-borrower with ID and signature, consents, and the credit result when it was chosen. Sales never asks for any of it.
- Each customer is either **"Ready for loan"** or **"Not ready: 2 things"**, with the names of those things. It shows on the Customers page, with a filter, and on the dashboard under "Work to do".
- A person returning for a second loan is Ready already. The app only asks "Is anything changed?" about address, income and other loans.

### 1. Personal

| Field | Where it comes from |
|---|---|
| Photo, name, date of birth, gender, Aadhaar (last four digits only) | Aadhaar, filled in |
| Father's or husband's name | Aadhaar if it is there, otherwise typed |
| Mobile | From step 1 |
| Marital status, occupation, education | User fills in |
| Alternate mobile, with "Add another" | User, optional |
| Email | User, optional |

Also take a fresh photo of the person with the camera. The Aadhaar photo is often years old. Keep both.

### 2. Documents
- One checklist of everything the person has given: Aadhaar front and back, the second ID, bank statement, photo, and "Other" with a name.
- Each row shows given or not given, the date, who added it, and View. Documents already uploaded in Verification appear here by themselves.

### 3. Address
- **Aadhaar address:** filled in and locked.
- **Present address:** a tick box "Same as Aadhaar address". Without the tick, the user types where the person lives now: door number, street, area, city, district, PIN code.
- Years at this address, and own, rented or parents' house, as today.
- **Pin the location:** the user stands at the house and presses "Pin this house". The app saves the phone's location, how accurate it is, the time and who pinned it, and shows it on a small map. The pin can be dragged to correct it.
  - If the location is off by more than 50 metres, say so and offer "Try again".
  - Ask the customer first. The app already has a consent called location capture; use it. Without consent, no pin.
  - A pin can be added later from the customer page. It is not needed to register.
- **Customer map:** a new page, opened from Customers, shows the pins on one map. Filter by branch, center, field executive, and paid, not paid today or overdue, each with its own colour. Tapping a pin shows the name, ID, mobile and amount due, with "Call" and "Directions".
  - The Admin and managers see all branches, and a field executive sees only the customers they serve. Every opening of the map is logged.
  - Send the map service no names, amounts or IDs. Pins near each other are grouped into one number.

### 4. Family and income
- **Family members,** one row each: name, relationship, age, earns yes or no. If yes: **where they work** and monthly income. "Add member" adds a row. Family size and number of earners are counted by the app.
- **Remove "Toilet at home"** from the form, the profile and the printed form. Do not delete answers already saved.
- **Area: Urban comes first and is already chosen.** The user changes it to Rural when needed.
- **Customer's monthly income** and **household monthly income.** Household is asked by the month, not the year. Fill it with the customer's income plus the earning members' income; the user can correct it.
- The app multiplies by 12 to get the yearly figure wherever it is needed, and warns the Admin when it is above ₹3,00,000 a year.
- **Other source of income:** optional.
- **Existing loans: Yes or No.** Neither is chosen in advance. If Yes, one row for each loan: company, loan amount, monthly EMI. "Add loan" adds a row. The app adds up the EMIs and uses the total in the result of C-05.
- Amount boxes accept `9000`, `9,000` and `9000.00`.
- Assets and house type stay, folded away under "More details", optional.

### 5. Co-borrower
- Name, relationship, age, phone number. **Remove the account number, bank name and IFSC** from this part. If a payout goes by bank or UPI, the Credit Manager enters those details at payout.
- Label the part "Co-borrower" and add a tick box "Also the nominee", ticked at the start. They are not the same: a co-borrower shares the duty to repay, a nominee does not.
- A co-borrower must be 18 or older, agree to it, sign the loan form and give a photo ID. The app checks these before the loan is approved.
- Do not turn nominees already saved into co-borrowers.

**General**
- Marital status, occupation, present address, both monthly incomes, existing loans and the co-borrower are needed before a loan. The rest can be added later.
- The customer page shows the same five parts in the same order, so what was typed is easy to find.
- Update the printed application form to match, and keep any wording that is part of the approved legal text.

**Done when:** a customer with a scanned Aadhaar can be completed by typing only the fields marked "User"; every value typed shows on the customer page and the printed form; nothing is asked twice; and a pinned house opens at the right place on the map.

## C-09. Settings: branches only. Centers are created in Sales

**Today:** Settings > Company and branches holds the branches and also the centers.

**Change to:**

```text
Settings > Company and branches                       [ + New branch ]

Branch        Code   Centers   Customers   Status
Coimbatore    CBE    4         120         Active   [Edit]
Ganapathy     GNP    0         0           Active   [Edit]
```

**Branches, in Settings**
- Settings shows and creates branches only. Only the Admin can open this page.
- New branch: name, short code, address and phone. Name and code are required and no two branches may share them. Keep any other branch fields that are there today.
- A new branch appears at once in every branch list: registration, Customers, Sales, reports.
- A branch that has customers, loans or collections cannot be deleted. It can be closed: it leaves the lists for new work, and its old records and reports stay.
- A branch with active loans cannot be closed until the Admin moves its customers to another branch.

**Centers, in Sales**
- Remove the separate center list and "Add center" from Settings. Instead, opening a branch in Settings shows **all centers of that branch**, with the groups, members and center leader of each. Every center made in Sales appears there by itself, at once.
- In Sales, choose the branch, then the center from a list of that branch's centers. The last line of the list is **"+ New center"**, which opens a small box without leaving the page: the center details listed in C-18. Save, and the new center is already chosen.
- Sales also has a "Centers" tab to see, edit and close them.
- The Admin, the managers and any role with the tick for Sales and centers can create and edit centers.
- Two centers in one branch may not have the same name. A center with active loans cannot be closed.
- When the customer gets the first center in Sales, it is saved on the customer. The customer page shows "No center yet" until then.

**Data:** keep every existing center with its branch, customers, loans and meeting day. Only the place where they are managed changes.

**Done when:** a center made in Sales shows under its branch in Settings; a branch made in Settings can be chosen in registration right away; a center can be made in the middle of a sale without losing what was typed; and all old centers are still there with the same customers.

## C-10. Settings: company details can be edited and saved

**Today:** Settings > Company and branches > Company details only shows text. Legal name and entity type say "Unconfirmed" (Q-01, Q-03), both registration numbers show "—", and there is no Edit button. Nothing can be filled in.

**Change to:** an "Edit" button for the Admin, then "Save" and "Cancel".

```text
Company details                                             [ Edit ]

[ Logo ]   New Win Microfinance

1 Company        Display name*, legal name*, entity type*, CIN or registration
                 number, date of registration
2 Licences       RBI registration number and date, TN money-lending licence
                 number, date and valid till, other licence (name, number)
3 Contact        Registered address*, office address, phone*, WhatsApp, email,
                 website
4 Complaints     Grievance officer name*, phone*, email
5 Tax            GST number, company PAN
6 On receipts    Logo, short line at the bottom of receipts
```

**Rules**
- Only the Admin sees Edit; the server refuses anyone else. Others can only view.
- Fields with * are needed to save. The rest can stay empty and be filled in later. Do not invent or fill in any value: leave a field empty with "Not filled in yet" until the Admin types it.
- Entity type is a list: Company, NBFC-MFI, NBFC, Section 8 company, Society, Trust, Partnership, Proprietorship, Other.
- Each licence can have a file (PDF or photo). Show a reminder to the Admin 60, 30 and 7 days before a "valid till" date.
- Check the shape of CIN, GST, PAN, phone and email, and say in plain words what is wrong.
- After saving, remove the "Unconfirmed · Q-01" style labels. Never show internal question numbers like Q-01 to users, on this page or any other.
- The saved details are used everywhere: header, receipts, loan card, loan form, statements and reports. There must be no fixed company name or number left in the code. Documents already issued keep the details they were printed with.
- Every change goes to the audit log with the old value, new value, who and when.

**Done when:** the Admin fills in the page, saves, reloads and sees the same details; the next receipt and loan form show them; and a manager cannot edit, also when calling the API directly.

## C-11. "Field Executive" instead of "Agent"

- Everywhere a user can read it, the word **Agent** becomes **Field Executive**, and Agents becomes Field Executives. This covers menus, page titles, table headings, buttons, filters, forms, messages, receipts, reports, exports, printed forms and the login role name.
- "Users and agents" becomes just **"Users"** (C-12). The "Agent assignments" page is removed (C-15).
- In narrow places, such as a phone table heading, use "Executive", never "FE".
- In Tamil screens and printouts, use one Tamil or transliterated term everywhere, kept in the translation file so it can be changed in one place.
- Change only the words people see. Keep database names, API paths, role keys, permissions and existing codes as they are, so nothing breaks and old records stay linked.
- Part C still says "field agent". It means the same person.

**Done when:** a search of every screen, message, printout and export for "agent" in any letter case finds nothing, and the people who are agents today can still log in and see the same customers and collections.

## C-12. Settings: one "Users" page, and roles made by the Admin

**Today:** "Users and agents" has two tabs, Field agents and Admin users.

**Change to:** Settings has **Users** (one list, no tabs) and **Roles**. Who a person is gets decided by the role.

### Users

```text
Settings > Users                                        [ + New user ]
Role [ All v ]  Status [ Active v ]                [ Name or mobile  ]

Name            Mobile         Role                     Status
DUMMY Kumar     90000 00011    Admin                    Active  [Edit]
DUMMY Ravi      90000 00012    Branch Manager           Active  [Edit]
DUMMY Priya     90000 00013    Branch Credit Manager    Active  [Edit]
```

- **New user asks three things: name, phone number, role.** No agent code and no branch. The app then gives the person a **staff code** by itself (C-13). More staff details can be filled in on the user's page.
- The phone number is the login. The new user sets their own password with a one-time code or link. The Admin never sees or types another person's password.
- A user is never deleted. "Stop login" logs them out everywhere at once; their past work keeps their name.
- Before stopping someone who has customers or collections given to them, the app asks who takes over.
- The last active Admin cannot be stopped or given another role.

### Roles

```text
Settings > Roles                                        [ + New role ]

Admin                    Everything                              Fixed
Branch Manager           Verify, register, apply for loans       [Edit]
Branch Credit Manager    Pay out, collect, overdue               [Edit]
```

- Three roles are ready from the start: **Admin, Branch Manager, Branch Credit Manager**, with the rights in K3.
- **New role:** the Admin types a name and ticks what that role may do. "Start from" copies the ticks of an existing role.

| Page | See | Add or edit | Special |
|---|---|---|---|
| Dashboard | tick | | |
| Verification | tick | tick | Run paid checks |
| Customers | tick | tick | See full mobile number, change branch |
| Sales and centers | tick | tick | |
| Loan Approval | tick | | Approve or reject |
| Disbursement | tick | tick | Pay out |
| Collection | tick | tick | Ask for a reversal, approve a reversal |
| Follow-up and promises | tick | tick | |
| Expenses | tick | tick | Approve |
| Reports | tick | | Export |
| GRT | tick | tick | GRT done |
| Attendance | tick | | See all, correct |

- One more choice for each role: **sees all customers**, or **only the customers given to them**.
- A page without a "See" tick is not in the menu and cannot be opened by its address. The server checks every tick on every request; hiding a button is not enough.
- Settings, Users and Roles always stay with the Admin only and are not in the tick list, so no one can give themselves more rights.
- Whatever the ticks say, no one approves a loan or reversal they entered themselves, except as K3 already allows the Admin.
- The Admin role cannot be changed or removed. A role that people still have cannot be removed until they get another one.
- A change to a role works from the next click for everyone who has it, and goes to the audit log with the old and new ticks.

### Branches and users
Users are not tied to a branch. Everyone works in all branches as far as their role allows, and chooses the branch on the page. **This replaces every rule, here and in K3, that limits a manager to certain branches.** Take that limit out of the server checks and tests too. Every record still stores its branch and who did it.

### People already in the app
- Bring both old lists into one. Everyone keeps their login, customers and history.
- People who are field agents today get a fourth role, **Field Executive**, made with the same Roles screen: collect, and only the customers given to them. The Admin can edit it, or remove it when nobody has it. New Win itself works with the three roles; there "Field Executive" is only the name of the person handling a group (C-21).
- If the same mobile is in both old lists, do not join them automatically; show them in the final report.

**Done when:** everyone from the old tabs is in the one list and can log in; the Admin makes a new role with only Collection ticked, gives it to a test user, and that user sees only Collection and is refused everything else, also when calling the API directly.

## C-13. Staff code, attendance, check in and check out

**Staff code**
- Every user gets a code by itself when created: `NWE-101`, `NWE-102` and so on. It never changes, is never given to anyone else, and is shown in the Users list and on the user's page. Search finds it.
- Existing users get one too, in the order they were added. Old agent codes stay in the database but are no longer shown.
- The code joins the user to their attendance and later staff records.

**Staff details, on the user's page**
Photo, email, address, date of birth, joining date, emergency contact name and phone. All optional. The person can change their own details in Profile (C-16); the Admin can change anyone's. Only the Admin changes the joining date.

**Check in and check out**

```text
Good morning, DUMMY Selvam                       Thu, 31 Dec
Not checked in yet                          [   Check in   ]
```

- After login, everyone except the Admin sees this at the top of the first page. One press checks in; at the end of the day the same place has "Check out".
- The server's time is used (India time), not the phone's.
- Save the location with each check in and check out, only at that moment. The app does not follow anyone during the day. Say this on the screen and ask the phone's permission. If location is refused or off, check in still works and is marked "No location".
- One check in and one check out a day. If someone forgets to check out, the day is marked "Check out missing" and the Admin corrects it.
- Forgetting to check in never blocks collection or any other work.

**Attendance page**
- New page "Attendance" in the menu. Everyone sees their own month. The Admin sees all staff.
- Today: how many are in, not in yet, and on leave. Month: one row a person, one box a day (Present, Half day, Absent, Leave, Holiday, Weekly off), with totals and export to Excel.
- Office start time, minutes allowed late, hours for a full and a half day, weekly off and holidays are set by the Admin on the Attendance page itself. Until they are set, show only the times and mark no one late or absent.
- The Admin can correct a day with a reason. The old and new values go to the audit log.
- Add "Attendance" to the tick list of roles in C-12: see own, see all, correct.

**Done when:** a test user checks in and out on a phone, the times and location show on the Admin's page, a forgotten check out can be corrected, and a user cannot see another person's attendance, also when calling the API directly.

## C-14. Settings: loan products, made simple

**Today:** the page is one long scroll. Every product shows an interest policy to choose, guarantor, loan amounts, amounts on the paper form, number of weeks, and a list of what is missing. Business Loan says "Coming later".

**Remove from the page:** interest policies, "Guarantor needed", "Amounts on the paper form", "Member amounts must add up", and "Needed before it can be turned on".

**Change to:** a short list and one "New product" button.

```text
Settings > Loan products                              [ + New product ]

ID       Name            Type         Amount             Interest  Paid      Status
LP-001   Weekly 10,000   Individual   ₹10,000            12%       Weekly    On   [Edit]
LP-002   Group small     Group        ₹10,000, ₹15,000   12%       Weekly    On   [Edit]
```

```text
New product
Product ID       LP-003            (given by the app, can be changed before saving)
Product name     [                              ]
Product type     ( Group loan )  ( Individual loan )  ( Business loan )
Amount           [ ₹ 10,000 ] [ + Add another amount ]
Interest         [ 12 ] % a year, flat
Paid             ( Weekly )  ( Every 2 weeks )  ( Monthly )
How many times   [ 10 ]  [ + Add another ]
Processing charge [ ₹ 0 ]     Document charge [ ₹ 0 ]

For ₹10,000: interest ₹230, 10 weekly payments of ₹1,023, total ₹10,230

                                         [ Cancel ]  [ Save product ]
```

**Rules**
- **Exactly three types:** Group loan, Individual loan, Business loan. No others, and no "Coming later". Business loan works like Individual loan and also asks the business name, kind of business and business address in the loan application.
- **Exactly three ways to pay:** Weekly, Every 2 weeks, Monthly.
- **Processing charge and document charge** are on New Win's loan card, so each product has both, in rupees, starting at 0. They are shown to the customer before the loan, printed on the loan card and terms sheet, counted in the yearly cost, and recorded as income when received at payout. They are never cut from the loan silently.
- "How many times" is the number of instalments. Without it the app cannot work out the instalment.
- The line at the bottom works out the loan while the Admin types, so a wrong rate is seen at once. With several amounts or counts, show a small table.
- **Interest** is flat for a year, as it is today:
  - Weekly: amount x rate x number of weeks / 52
  - Every 2 weeks: amount x rate x (2 x number of payments) / 52
  - Monthly: amount x rate x number of months / 12
  - Round total interest down to a whole rupee (F-08). Every instalment is a whole rupee. If the total does not divide evenly, the last instalment takes the difference.
- First due date: 7 days after payout for weekly, 14 days for every 2 weeks, the same date next month for monthly. If that month has no such date, use its last day.
- For a group product, the amounts are for **one member**, not the whole group. When turning today's group products into the new form, use "Amounts on the paper form" for this. The group total is worked out from the members (C-21).
- A co-borrower is always asked (C-08), so the guarantor setting is not needed.
- Saving turns the product on. An On/Off switch in the list hides it from new sales.
- Only the Admin makes or changes products.
- **A running loan never changes.** When an application is made, it keeps its own copy of the amount, rate, way of paying and count. Editing a product affects only new applications.
- A product used by a loan cannot be deleted, only turned off.
- The loan papers must still show the yearly cost as the law asks (the effective yearly rate, not only the flat rate). Keep the existing calculation and make it right for the two new ways of paying.

**Other places to change**
- Weekly wording, due lists, "this week" totals, overdue days, reports, receipts and the loan card must also be right for loans paid every 2 weeks and monthly. A loan counts in "Today collection" only on its own due day.
- Weekly savings (C-02) is taken with whatever instalment is due.
- The Interest policies page in Loan Approval is removed too. The approver sees the product's rate and cannot change it.

**Data:** turn each existing product and its policy into the new form with the same rate, amounts and week counts. Existing loans and their schedules must not change by a paisa.

**Done when:** three test products, one for each way of paying, give these results for ₹12,000 at 12% flat: 12 weekly payments, interest ₹332 (332.30 rounded down); 6 payments every 2 weeks, interest ₹332; 3 monthly payments, interest ₹360. Total collected equals loan plus interest exactly, and every loan made before the change still has the same schedule.

## C-15. Settings: what stays and what goes

The Settings menu holds only these, and only the Admin sees it:

1. Company details (C-10)
2. Branches (C-09)
3. Users and Roles (C-12)
4. Loan products (C-14)
5. Integrations, as it is today
6. Audit log, as it is today

**Remove "Agent assignments"**
- Remove the page and its menu line. Nobody assigns customers one by one any more.
- A customer's Field Executive comes from the center: each center has one (C-09), and all customers of that center go to that person. For a customer without a center, the Field Executive is chosen in the sale.
- Changing the Field Executive of a center moves its customers from that moment. Past collections keep the name of who collected them.
- Today's assignments stay in force: move them to the center when all its customers have the same person, and keep them on the customer when not. List the second kind in the final report.

**Remove "System settings"**
- Remove the page and its menu line for everyone, the Admin too. The client does not need to see it.
- Fill in every value in advance, so the app works without anyone opening a settings page. Keep today's value where there is one. Where one is empty, choose the safe ordinary value. For anything decided in K2 or in this file, use that.
- Keep the values in one place on the server. DigitalVetri can change them with a documented command; every change is written to the audit log. No API may let an app user read or change them.
- This also covers the settings named elsewhere in this file: the savings on/off setting (C-02), starting as on, and the credit result limits (C-05), starting as written there.
- If a value is still a placeholder, or needs a legal or licence answer from the client, do not guess it: leave that one feature off and list it in the final report. An error message must never send a user to a page that no longer exists.

**Done when:** the menu has only the six lines; the old two addresses open the Settings home; every feature that used a system setting still works; and the final report has one table of all system values with today's value and the value used.

## C-16. Profile: each person keeps their own details up to date

```text
My profile

 ( photo )   DUMMY Kumar                                [ Edit ]
[Change photo]   Admin, NWE-101

Mobile            90000 00011                [ Change ]
Email             Not filled in yet
Address           Not filled in yet
Date of birth     Not filled in yet
Emergency contact Not filled in yet

Password          [ Change password ]
```

- Every user, the Admin too, opens Profile and edits their own name, photo, email, address, date of birth and emergency contact, then saves.
- **Photo:** take one with the camera or choose a file. Show a round preview to move and zoom before saving. JPG, PNG or phone photos up to 10 MB; the app makes them small by itself. "Remove photo" goes back to the first letter of the name.
- The photo and name show at once in the top corner of every page, the Users list, Attendance and "collected by". Receipts show the name only.
- **Mobile is the login.** Changing it needs the password and a code sent to the new number. Until code sending is set up, only the Admin can change it.
- Changing the password needs the current password, and logs out the person's other devices.
- Role, staff code and joining date are shown but can be changed only by the Admin.
- Nobody can open or change another person's profile, except the Admin in Users. The server checks this.
- Name and mobile changes go to the audit log. Old receipts keep the name they were printed with.

**Done when:** the Admin and one other user each change their name and photo, both show everywhere after saving, and a user who tries to change another person's profile or their own role through the API is refused.

## C-17. The app's name

- "New Win CRM" becomes **"NEWWIN Microfinance"**: NEWWIN in capitals, with no space.
- Change it in the top left corner, the login page, the browser tab, the home screen name on phones, and messages sent by the app.
- This is only the app's name. The company's legal name on receipts, loan papers and reports comes from Company details (C-10) and is not changed by this.
- Do not change web addresses, database names or code names.

## C-18. Sales: group loan, first the group and the center

New sale starts with three choices: **Group loan, Individual loan, Business loan.** The products of that type (C-14) are shown after it.

```text
New group loan

( Continue an unfinished group )     ( New group )

Branch         [ Gandhipuram  v ]
Center         [ Choose       v ]   last line: + New center
Group ID       GRP-0012             (given by the app)
Group name     [                ]
```

**Continue an unfinished group**
- Lists only groups that were created but not finished: "Submit application" has not been pressed yet. Shows group ID, name, center, members added so far, and who made it.
- Opening one goes to the place in the form where it stopped. A group already submitted, running or closed is not in this list.

**New group, in this order**
1. **Branch,** from the list made in Settings.
2. **Center,** from that branch's centers, or "+ New center".
3. **Group ID** comes by itself, like `GRP-0012`, and never changes. **Group name** is typed. Two groups in one center may not have the same name.

**New center**

| Field | How |
|---|---|
| Center ID | Filled in by the app, like `CEN-0005`. The user can type another before saving; it must not be in use |
| Center name | Typed |
| Meeting date | The first meeting. The weekday of this date becomes the center's meeting day |
| Meeting time | Chosen |
| Location | Pinned on a map, see below |
| Field Executive | Chosen from users |

**CGT, asked for every new group,** right under the center: **CGT name** (the person who holds it, chosen from users or typed), **CGT date** and **CGT time**. It belongs to the group and not the center, because a second group in the same center has its own CGT. The label stays "CGT".

**Center location**
- "Pin this place" saves the exact place where the center meets, from the phone while standing there. It can also be found by searching the area on the map and moving the pin.
- Save the exact latitude and longitude, how accurate the phone was, the time and who pinned it. Show the pin on a small map with the address and the two numbers under it, and a "Directions" button.
- If the phone is off by more than 50 metres, say so and offer "Try again". Moving a saved pin later keeps the old one in the audit log.
- The customer map (C-08) shows centers too, with a different mark.
- The pin is not needed to save the center; a center without one says "Location not pinned".

- No "Center leader" here. The leader is chosen later from the members, when they have been added.
- Existing centers keep their ID and meeting day.
- Everything is saved as it is typed, so a sale stopped half way appears under "Continue an unfinished group".

**Done when:** a group started and left after choosing the center can be found and continued with nothing lost, and a new center made inside the sale is chosen at once with its ID, meeting date and time saved.

## C-19. Sales: group photo and members

**Group photo**
- Right after the group name, the user takes one photo of all the members together, with the camera or from a file. It shows at the top of the group, in the approval page and at payout.
- It can be given later, but the loan does not go to approval without it. Retaking it keeps only the last one until approval.

**Add members**

```text
Members   3 added                                    [ + Add member ]

1  photo  DUMMY Name    NWC-1001   90000 00098   Ready            [x]
2  photo  DUMMY Name    NWC-1002   90000 00042   Ready            [x]
3  photo  DUMMY Name    NWC-1003   90000 00017   Ready            [x]
```

- A group has **five members or more, with no upper limit.** With fewer than five it cannot be submitted and stays an unfinished group. The smallest number, 5, is one of the values filled in advance (C-15). Lists, totals, forms, GRT and payout must work for any number.
- "Add member" opens a list of customers who finished verification and are registered. The newest come first. Search by name, ID or mobile. Several can be ticked at once.
- Anyone verified can be added, from any center of the branch chosen for the group. A customer without a center gets this group's center when the loan is submitted.
- Shown in grey, with the reason, and not selectable: already in another unfinished or running group, has a running loan, marked inactive, or belongs to another branch.
- **Only customers marked "Ready for loan" (C-08) can be added.** The others are in the same list below, in grey, with what is missing and a "Complete now" button. It opens only that part and comes back here with the person already added.
- A small link, "New customer", goes to Verification and returns to this group afterwards. Nothing is lost.
- When the members are in, the leaders are chosen (C-20).
- Members can be added and removed until the loan is submitted. After that the group is fixed.

**Done when:** five verified customers can be added in under a minute, a group of four is refused and groups of six and twelve work, a person with a running group loan cannot be picked, also when calling the API directly, and the group photo shows on the approval page.

## C-20. Branch, center, group, and their leaders

```text
Branch   Veerapandi
  Center   Kamarajar Street          Center leader: one person for the whole center
    Group 1   5 members, one loan    Group leader: one of them
    Group 2   6 members, one loan    Group leader: one of them
```

- A **center** is a small area, such as one street. It belongs to one branch and can hold several groups. One center leader looks after all members of all its groups.
- For the second group in the same street, the user chooses the same center from the list. No new center is made. The list shows each center with its number of groups, for example "Kamarajar Street, 1 group, 5 members".
- When someone types a new center name close to one that already exists in the branch, ask "Is it this one?" before making it.

**Choosing the leaders**

```text
1  DUMMY Name   NWC-1001     Group leader     [ Make center leader ]
2  DUMMY Name   NWC-1002     [ Make leader ]  [ Make center leader ]
3  DUMMY Name   NWC-1003     [ Make leader ]  Center leader
```

- After the members are in, each row has two buttons: **"Make leader"** and **"Make center leader"**. Pressing one on another row moves the title to that person.
- Each group has exactly one leader. Each center has exactly one center leader. The same person may be both.
- When the center already has a center leader from an earlier group, show the name above the list. Choosing another one asks "Change the center leader from A to B?" first. The old leader's name stays in the history.
- The group leader is needed before the loan goes to approval. The center leader is needed when the center has none.
- If a leader leaves or their loan closes, the center or group shows "Choose a new leader".
- Both leaders show, with a call button, on the group, the center, the collection list and the center meeting page.

**Done when:** two groups are made in one center, each with its own leader and one center leader for both; the center appears once in the list and under its branch in Settings with 2 groups and all their members.

## C-21. Sales: amount, weeks and purpose for each member

Everything about the person was already taken in Verification and Customers. Here the form asks only about the loan, in the same row as each member's name.

```text
Field Executive  [ DUMMY Ravi (you) v ]     Product [ Group small, 12%, weekly v ]

No  Borrower ID  Borrower name   Loan amount    Weeks    Purpose         Each week   Note
1   NWC-1001     DUMMY Name 1    [ ₹ 10,000 ]   [ 10 ]   [ Tailoring ]   ₹1,023      Ready
2   NWC-1002     DUMMY Name 2    [ ₹ 15,000 ]   [ 20 ]   [ Animals   ]   ₹784        No bank statement
3   NWC-1003     DUMMY Name 3    [          ]   [    ]   [           ]               Ready
...
Total group amount   ₹ 55,000     (worked out by the app)
Group duration       20 weeks     (the longest of all members)
First weeks together ₹ ...        (what the whole group pays while all are paying)
```

- **One member, one straight row, read from left to right:** borrower ID, borrower name, loan amount, weeks, purpose, what they pay. Members run from 1 downwards, in the order they were added. Today's layout is turned the wrong way round (each person is a column, or the order runs backwards); replace it.
- On a phone each member is one card with the same fields in the same order. No sideways scrolling.
- The last week may be a little more, so that the total is exact (for ₹15,000 and 20 weeks: 19 of ₹784 and a last one of ₹796). Pressing the amount shows this.
- **Note** shows anything optional that was not given, such as a bank statement. It never stops the user and can be given later. Things a loan cannot do without were finished in Customers, so nothing here stops half way.
- **Each member has their own loan amount, number of weeks and purpose.** They may all differ. "Same for all" copies the first member's three answers to the others.
- In each row the app shows at once what they pay each time and in total, with the rules in C-14. For a product paid every 2 weeks or monthly, the words and the count change to match, for example "Months" and "a month".
- **Total group amount** is the sum of all members, worked out by the app. Nobody types it.
- **Group duration** is the longest one among the members. It is only for showing. Each member's loan has its own schedule and closes when that member has paid; the group closes when the last one closes.
- Amounts are chosen from the product's amounts, or typed up to the largest of them. Weeks are chosen from the product's counts.
- **Purpose** is a list with "Other" to type: business, tailoring, animals, farming, education, medical, house repair, family function, other.

**Field Executive**
- This is the person who goes to the place and handles the group. At New Win that is the **Branch Manager** who makes the sale, so the logged-in person is filled in already. Another name can be chosen from the people whose role allows sales.
- One manager can work in all branches; the name of the person who went is saved with the group.
- The name shows on the group, center, approval page and loan. Money is still given and collected by the Branch Credit Manager (K3).

**Done when:** members with different amounts and weeks each get the right instalment, the total and duration are worked out without typing, and one member's loan can close while the others go on.

## C-22. Sales: the whole group loan in one form

**Today:** a group loan goes through five separate steps: group, loan, members, check, submit.

**Change to:** one form on one page, filled in from top to bottom. No steps, no "Next". What is typed comes first; what the app works out comes last, as plain text and never as a box to fill in.

```text
New group loan                                              Saved just now

A  WHERE     Branch [ v ]   Center [ v  or + New center ]
             CGT name [ ]   CGT date [ ]   CGT time [ ]

B  GROUP     Group name [            ]   Group ID GRP-0012
             Group created date [ today ]   Field Executive [ you v ]
             Product [ Group small, 12%, weekly v ]

C  MEMBERS   [ + Add member ]                                     3 added, 2 more needed
             No  Borrower ID  Name  Loan amount  Weeks  Purpose  Each week  Note
             1   ...
             Leader and center leader buttons in each row
             Group photo [ Take photo ]

D  TOTAL     5 members   ₹55,000   20 weeks   (worked out by the app)
----------------------------------------------------------------------------
Needed now: amount for member 3                       [ Submit application ]
```

- **Members come before totals.** Total group amount, duration, each week's payment, group ID and center ID are never typed fields, except that a new center's ID may be changed (C-18).
- Choosing or finishing one part moves the cursor to the next, so it can be filled in quickly. On a phone it is one column with large fields and the number keyboard for numbers.
- It saves by itself while typing, only as protection against a lost network or a closed phone. "Continue an unfinished group" appears only when there is one. The aim is that a group is finished and submitted in one go, in about three minutes. The bar at the bottom stays in view and lists what is left; pressing an item jumps to it.

**"Submit application"**
- One button for the whole group. It creates the group and one loan application for each member, all at once. If one cannot be made, none is made and the reason is shown.
- **Nothing about a customer is asked again.** Their Aadhaar details, ID, photo, address, income, co-borrower, consents, credit result and documents were taken in Verification and Customers. The app attaches them to the application by itself, as they are on that day.
- It needs the branch, center, group name, at least five members, and an amount and number of weeks for each. Only the group photo and optional papers may be given later. Mistakes are marked beside their field. There is no separate check page.
- Pressing twice, or a slow network, never makes a second group.
- Then show a short result: group ID, all application numbers, total, CGT date, and what is still to be given.
- The same one-page style and the same button are used for Individual and Business loans, without parts for center, CGT and members. Those go straight to approval once nothing is missing.

**Group created date**
- The field called "Formed on" (or "Formed") is renamed **"Group created date"** everywhere: form, group page, lists, reports, exports and printed papers.
- Today's date is filled in already; it can be changed to an earlier date but not a future one. Dates already saved stay the same.

**After submitting a group**
- The group's status is **"CGT planned"**, with its date and time. On that day it shows in "Work to do" on the dashboard.
- When the CGT is over, the user presses **"CGT done"** on the group. The group then moves by itself to the separate **GRT** page (C-23).
- The loan does not go to approval before CGT and GRT are done. The server checks this order.

**Done when:** a group with five members can be created on one page without changing pages, also at phone size, and no customer detail is asked again, "Submit application" makes one group and one application for each member, and pressing "CGT done" moves the group to GRT.

## C-23. GRT: a separate page before Loan Approval

The menu order becomes: Sales, **GRT**, Loan Approval, Disbursement. The label stays "GRT".

GRT is held the day after the CGT. The Branch Manager, or another person sent by them, goes to the center and trains the members.

```text
GRT                                          [ Today ]  [ Coming ]  [ Done ]

Group      Name        Center             GRT date       Goes there     Members
GRP-0012   DUMMY One   Kamarajar Street   Fri, 1 Jan     DUMMY Ravi     5     [Open]
```

- A group comes here by itself when "CGT done" is pressed.
- **GRT date** is filled in as the next day, with the center's meeting time. Both can be changed. It cannot be earlier than the CGT.
- **Who goes** is the Field Executive of the group; another user can be chosen.
- On the page: all members with photo and call button, the center with its pin and "Directions".
- On the GRT date the group shows in "Work to do" for that person.

**On the day**

```text
GRP-0012   GRT, Fri 1 Jan
[x] DUMMY Name 1   [x] DUMMY Name 2   [x] DUMMY Name 3   [ ] DUMMY Name 4   [x] DUMMY Name 5
Photo of the training [ Take photo ]      Notes [            ]
                                  [ New date ]     [ GRT done ]
```

- Tick who came. "GRT done" saves the person, date, time and place, and needs every member ticked.
- **Each member's house is visited and pinned.** Every member's row has "Pin this house"; standing there, the user presses it. It is the same pin as in C-08, with the same consent, accuracy and map. A house pinned earlier shows its pin and "Check again".
- **Meeting place is pinned too.** The group usually meets in the leader's house, so "Leader's house" is chosen already and uses that pin. If they meet in another member's house, choose that member; for any other place, "Other place" with its own pin and a short description.
- The meeting place shows on the group, the center, the GRT page and the collection list, with "Directions".
- "GRT done" needs the meeting place and every member's house. When a phone cannot get its location, or a member does not agree to it, the user writes the reason and can go on; the approval page shows this.
- If someone did not come, "New date" keeps the group here with the new date and the reason.
- **After "GRT done" the group goes to Loan Approval by itself.** The approval page shows the dates of the CGT and GRT, who held them, and the photo.
- Without GRT done, no group loan can be approved. The server checks this. Individual and Business loans have no CGT or GRT.
- Groups already waiting for approval or running before this change are not sent back; they are marked "Before GRT started".

**Done when:** all houses and the meeting place can be pinned from a phone and show on the map; a group goes from CGT done to GRT with the next day's date, cannot be approved before "GRT done", and appears in Loan Approval right after it.

## C-24. Sales: every form of the customer inside the application

**Today:** opening an application shows "Application forms (PDF): No forms yet" and says an admin must activate the template under "Templates". That page does not exist in the menu, so no form can ever appear (F-07).

**Change to:** a "Forms" part on every application, group and loan.

```text
Forms                                         [ Print all ]  [ Download all ]

DUMMY Name 1   NWC-1001
  Loan application        Ready       [View] [Print]   Signed copy [ Upload ]
  Terms and loan form (Tamil)  Ready  [View] [Print]   Signed copy [ Uploaded ]
  Loan terms sheet        After approval
  Loan card               Ready       [View] [Print]   (dates final after payout)
DUMMY Name 2   NWC-1002
  ...
Group form   GRP-0012     Ready       [View] [Print]
```

- The forms are made by themselves, filled in from what is already in the app: loan application, Tamil terms and loan form, and group form at "Submit application"; terms sheet (all costs and the yearly rate) at approval; loan card also at "Submit application", with the planned amounts and no dates, and again with the real payment dates at payout; a receipt for each collection. Nobody types into them and nobody activates anything.
- **One full set for every member of the group, made at once:** application page 1, the Tamil page 2, and the loan card. "Print all" prints the whole group in member order.
- After signing, a photo or PDF of the signed page is uploaded beside each form. Payout needs the signed application and the signed Tamil page of that member.
- The same forms open from the customer page. A signed form never changes later; a changed one gets a new number and both are kept. Only the loan card changes, with every payment (C-26).
- **The layouts are New Win's own paper forms. The pictures are in `docs/forms/` and are described in C-26.** Bring them into the app exactly as they are.
- **Do not write, change or translate legal wording.** Use only the text on these forms. New Win has no paper form yet for the terms sheet and the loan agreement: make the terms sheet from the loan's numbers, and for the agreement use the signed Tamil loan form (page 2) unless New Win gives another. List this in the final report.
- Remove the word "Templates" from every message.

**Done when:** submitting a test group makes all its forms at once with the right names, amounts and dates, they open and print on A4 in English and Tamil without cut letters, and no message points to a page that does not exist.

## C-25. Loan Approval and Disbursement must really work from end to end

**What was seen on 31 December**
- Loan Approval said "Nothing waiting". The group loan NWA-2026-000005 never reached it: it stopped at step 4 of 5 as a draft, with about 30 things missing for its five members, and a typed group total that did not match the members' amounts.
- One of the five was a test person aged 6. The app offered them for a loan.
- Disbursement asks for a second admin's password, so the payout could not be finished with one admin.

**What must be true after this change**
- C-08 and C-19 remove the first cause: only customers marked "Ready for loan" can be added, and the total is worked out by the app.
- Nobody under 18 is ever Ready or can be added (F-19).
- PAN is asked only when the product says so (C-05). It must not stop a loan by itself.
- The order is always: Submit application, CGT, GRT, **Loan Approval** by the Admin, **Disbursement** by the Branch Credit Manager. The second admin's password is no longer asked (K3).
- After each step the application moves to the next page by itself and leaves the old one. Every application shows where it is now and who must act.
- Old drafts from before this change open in the new form with what they already have.

**Done when:** a test group of five new adults goes through all of these steps in one run, from verification to the first collection, on the screen and not through the API. Put a screenshot of each step in the final report.

## C-26. New Win's own forms

Three pictures: `docs/forms/application-page-1.jpg`, `docs/forms/application-page-2-tamil.jpg`, `docs/forms/loan-card.jpg`. **The picture is always right.** If a line below differs from the picture, follow the picture and note it.

**For all three**
- Same heading, logo, boxes, order, tables and lines, on A4. The app only fills in the blanks and the tick boxes. Draw them as real text and lines, not as a photo behind the text, so they print sharply. Embed a Tamil font.
- Take the logo from New Win's original file if the project has it; otherwise crop it from the picture and list it in the report.
- Put the filled form beside the picture in the final report.
- Correct only these plain misprints in the English labels: "Martial Status" to "Marital Status", "xed assets" to "fixed assets", "natice place" to "native place", "PRINCIPLE" to "PRINCIPAL". Change nothing in the Tamil.

### Application, page 1: "NEWWIN WOMEN FOUNDATION, Create your own path, Application for Income Generation Loan"

| On the form | Filled from |
|---|---|
| Photo | The new photo taken in C-08 |
| City, Branch, Center Name | Branch and center |
| RC No., VC No. | Ration card and voter ID, when given |
| Aadhaar Card No. | Last four digits only, as `XXXX XXXX 1234` |
| PAN Card No., Cust ID | Customer. Blank if no PAN |
| First Cycle, Repeat Cycle | First loan, or a later one |
| Name, date of birth, age, marital status | Personal |
| **Religion, Caste** | Boxes stay on the form and are left empty for the customer to tick by hand if they wish. The app does not ask, store or use them, and they play no part in any decision |
| Father's and husband's name and date of birth | Personal. Add both dates of birth to C-08, optional |
| Guarantor name, date of birth, relationship | The co-borrower. Add their date of birth in place of age |
| Nominee name, relationship, age | The nominee; the same person when "Also the nominee" is ticked |
| Present address, landmark, city, village, state, PIN code, years there | Present address. Add landmark and village to C-08 |
| Self owned, rented, parental | Address |
| Mobile No. and "Number owned by" | Mobile. Add "Whose number is it?", starting as the customer |
| Housing conditions 1 to 5 | House type. "5 - Toilet" stays on the paper and is left empty, because the question was removed |
| Assets 1 to 8; land, shop, other property, size | "More details" in C-08. Add land, shop, other property and size there, optional |
| Loan Required: 5000, 7000, 10000, 12000, 15000, 20000 | Tick the member's amount; any other amount is written beside the last empty box |
| Family: number, earning, dependent members | Counted by the app |
| Family table: name, age, relationship, education, occupation | Family members. Add education to each row, optional. More than four people continue on an extra page |
| Family income criteria (per annum) | Household monthly income x 12, ticked in the Rural or Urban line. Above the highest band, tick nothing and print the amount |
| Account holder, number, bank, branch address, IFSC | Printed only when the payout goes to a bank; otherwise blank |

### Application, page 2: Tamil terms and loan form

Print the text exactly as in the picture:

> **நிபந்தனைகள் மற்றும் விதிமுறைகள்**
>
> 1. விண்ணப்பப் படிவத்தில் குறிப்பிட்டுள்ள காரணத்திற்காக மட்டுமே கடன் தொகையைப் பயன்படுத்த வேண்டும்.
> 2. கடன் வசூலிப்புச் சந்திப்புகளில் வாடிக்கையாளர் தவறாமல் கலந்துகொள்ள வேண்டும்.
> 3. கடன் தவணைகளை கடன் வசூலிப்புச் சந்திப்புகளில் மட்டுமே வாடிக்கையாளர் திருப்பிச் செலுத்த வேண்டும்.
> 4. கடன் வசூலிப்புச் சந்திப்பு பண்டிகை நாளிலோ அல்லது பொது விடுமுறை நாளிலோ வந்தால், அதற்கு ஒரு நாள் முன்னதாக நடத்தப்படும்.
> 5. கடன் வசூலிப்புச் சந்திப்புகளின்போது பாஸ்புக்குகளை வாடிக்கையாளர் காண்பிக்க வேண்டும்.
> 6. கடன் வாங்கும் செயலாக்கத்தின்போது வாடிக்கையாளரிடமிருந்து வைப்பு தொகை எதுவும் வாங்கப்படமாட்டாது.
> 7. **நியூவின் வுமன் பவுண்டஷேன்,** அதன் ஊழியர்களின் பொருத்தமற்ற நடத்தைக்குப் பொறுப்பேற்கும்.
> 8. ஏதேனும் தவணையை முன்னதாக அல்லது தாமதமாக செலுத்தினால் அதற்கு அபராதம் எதுவும் வசூலிக்கப்படாது.
> 9. கடன் வழங்கப்படும் நேரத்தில், நாட்களின் எண்ணிக்கை மற்றும் கடன் வட்டி விகிதத்தின் அடிப்படையில் கூடுதல் கடன் தவணையுரிமைக் கட்டணம் வசூலிக்கப்படும்.
> 10. மையத்தின் உறுப்பினர் யாரேனும் ஒரு ஈ.எம்.ஐ. - ஐ கட்டாதபட்சத்தில், ரீபேமெண்டுக்காக JLG செயற்படுத்தப்படும்.
> 11. **நியூவின் வுமன் பவுண்டஷேன்,** கடன் வழங்குவதற்கு முன்னதாகவும் கடன் காலத்தின்போதும் முதன்மை கடன் வாங்குபவர் மற்றும் உத்தரவாதம் அளிப்பவர் பற்றி கிரெடிட் பீரோ சரிபார்ப்பைச் செயற்படுத்த இதன் மூலம் வாடிக்கையாளர் உரிமையளிக்கிறார்.
>
> அனைத்து தவணைகளையும் வாரம் ஒருமுறை தவறாமல் கூட்டத்திற்கு வந்து நூறு சதவீதம் அன்றே கட்டுவோம். எங்களில் ஒருவர் தவணை கட்ட தவறினால் அந்த தொகையை அவரை அன்றே கட்ட வைப்போம் அல்லது நாங்கள் அனைவரும் ஒன்று சேர்ந்து கட்டுவோம் என்று உளமாற உறுதியளிக்கின்றோம்.
>
> இதன்மூலம் வாங்கிய கடன் தொகை முழுவதும் எங்கள் அனைத்து குழு உறுப்பினர்களையும் சார்ந்தது.
>
> **கடன் படிவம்**
>
> ........ ஆகிய நான் ரூ........ (          ) கடன் தொகையை பெற்றுள்ளேன். அதனை ரூ. ........ வீதம் ........ வாரங்களில் கட்டி முடிப்பேன். முறையாக தொழிலுக்காகப் பயன்படுத்துவேன், வேறு எவருக்காகவோ, நிர்பந்தத்தாலோ கடனை பெறவில்லை. குழு உறுப்பினர்கள் எவரேனும் பணம் கட்டத் தவறினால் மீதமுள்ள உறுப்பினர்கள் அனைவரும் ஒன்று சேர்ந்து அத் தொகையை குழு நேரத்தில் முறையாகக் கட்டி முடிப்போம் என்று உறுதியளிக்கிறோம். மேற்கூறிய விபரங்கள் அனைத்தும் உண்மையென உறுதியளிக்கிறேன்.
>
> உறுப்பினர் கையொப்பம் | ஜாமின்தாரர் கையொப்பம் | குழு தலைவி (பெயர் - கையொப்பம்) | தொடர்பு அதிகாரி (பெயர் - கையொப்பம்)

- Blanks: borrower's name, loan amount, amount in Tamil words, instalment, number of weeks. Names of the group leader and Field Executive are printed; all four sign by hand. For an Individual loan the leader's place stays empty.
- The text speaks of weeks and of a group. For products paid every 2 weeks or monthly, and for Individual and Business loans, New Win must approve other wording. Until then print "SAMPLE, NOT FOR SIGNING" on this page for those loans, and list it.

**The app must behave as these terms promise**
- Term 4: when a meeting day is a festival or public holiday, the due date is **one day earlier**. Use the holiday list kept by the Admin. If that day is also a holiday, go back one more. A schedule already printed on a loan card does not change by itself.
- Term 6: no deposit is taken while a loan is being given. So **no savings can be collected at application, approval or payout.** Savings (C-02) begins only with the first instalment and is never a condition for a loan.
- Term 8: no fine for paying early or late. The app has no late fee and no early closing fee, and none can be switched on.
- Term 9: extra interest for extra days before the first instalment. The first instalment is already 7, 14 or 30 days after payout, so charge nothing extra. List this for Vetri.
- Term 10: when a member does not pay, others in the group may pay for them. Record who paid for whom; the missed instalment is then closed, and what the member owes to the others is only a note, not a new loan.

### Loan card: "NEWWIN MICROFINANCE" with the repayment sheet

- **Heading:** logo, name, branch address and contact numbers from Company details and the branch; customer's photo on the right.
- **Line below:** branch code, branch name, group ID, group name, customer ID, number of customers in the group. For Individual and Business loans the group boxes show a dash.
- **Left:** customer name, contact number, guarantor name (the co-borrower), their contact number, alternate number with whose it is (the "S(D)" on the card), loan amount, total weeks.
- **Right:** meeting day and time, EMI mode (weekly, every 2 weeks or monthly), loan disbursement date, first EMI date, end EMI date, loan processing charges, document charges.
- **Repayment sheet, one row for each instalment:** number, loan amount (the principal still owed before that instalment), principal, interest, total EMI, collection date, collection day, then empty places for customer sign, loan officer sign and BM/AM sign. The rows come from the loan's schedule and add up to the loan and the interest exactly. The card has 20 rows; a longer loan continues on a second page with the same heading.
- **Bottom left:** "Scan here to pay" with New Win's own payment QR. The Admin uploads the original QR in Company details (add this field). Do not copy it from the picture and do not make one: a wrong QR sends money to someone else. Until it is uploaded the place stays empty.
- **Bottom middle:** "NOTE: I Accepted to Take This Loan with Above Mentioned Interest Rate and Charges." and "Customer signature".
- **Bottom right:** "For Authorised Signature" with the small logo.
- Money above the instalment goes to savings (C-02). It is shown on the receipt and the customer page, not on this card, because the card has no column for it.

**The loan card is live: it updates by itself with every payment**

```text
No  Loan amount  Principal  Interest  Total EMI  Collection date  Day  Collected by  Status
1   10,000       1,000      23        1,023      07-01-2027       Thu  DUMMY Priya   Paid
2    9,000       1,000      23        1,023      14-01-2027       Thu  DUMMY Priya   Part paid 523, due 500
3    8,000       1,000      23        1,023      21-01-2027       Thu                Next
```

- Each customer's card exists from the day the loan is made. Every collection, weekly, every 2 weeks or monthly, fills in its row at once: the real collection date and day, who collected it, and "Paid". Nobody updates the card by hand.
- Before payment the row shows the planned date in grey. A part payment shows what was paid and what is left. A late one is marked "Overdue". A payment for several weeks fills several rows. A reversed payment empties its row again.
- On the screen the card looks like the paper one, with the status beside each row and "Paid so far" and "Still to pay" at the top. The printed one has the same columns as the paper card; paid rows carry the date and the collector's name in the sign column, and unpaid rows stay empty for signing by hand.
- "View", "Print" and "Download" always give the card as it is at that moment, with the date and time of printing. The other forms do not change after signing.
- It opens from the customer, the loan, the group and the collection screen. The Branch Credit Manager sees it right after saving a payment.
- The figures come from the ledger, so the card, receipt and reports always agree.

**Numbers on the paper card**
The sample shows `NWF01GL161` for the group and `NWF01PGL01842` for the customer. New customers get the shorter IDs of C-06 and C-18. Anyone brought in from the old system keeps their old number, and it is printed on their card.

**Done when:** all three pages, filled for a test member, look like the pictures side by side; every blank named above has the right value; a 20-week and a 30-week card both add up exactly; a due date on a holiday moves one day earlier; and after a full, a part and a reversed payment the card shows the right row each time without anyone touching it.

## C-27. Disbursement: simple and complete

**Today:** the page has a Reconciliation button and five tabs (Ready to prepare, Pending, Processing, Successful, Failed), and a payout needs "prepare", then a second admin's password, then "record the money given".

**Remove:** the **Reconciliation** page, its button and its menu line; the five tabs; the "prepare" step; and the second password.

**Change to:** the Branch Credit Manager sees who is approved, gives the money, and presses one button.

```text
Disbursement                          [ To pay  6 ]  [ Paid ]  [ Problem ]

GRP-0012  DUMMY One   Kamarajar Street   6 members   ₹65,000      [ Open ]
DUMMY Name            Individual loan                ₹10,000      [ Open ]
```

```text
GRP-0012                                              Paid 2 of 6

Member          Loan      Charges   How              Signed papers   
DUMMY Name 1    ₹10,000   ₹0        Cash             Yes             Paid 11:20 am
DUMMY Name 2    ₹15,000   ₹0        Bank             Yes             Paid 11:24 am
DUMMY Name 3    ₹10,000   ₹0        [ Cash v ]       Yes             [ Give money ]
DUMMY Name 4    ₹10,000   ₹0        [ UPI  v ]       Page 2 missing  [ Upload ]
```

**How a payout goes**
1. When the Admin approves, the loan appears under "To pay" by itself. For a group, all members appear together.
2. The user opens it, chooses **Cash, Bank or UPI**, and presses "Give money".
3. One box shows the person's photo, name, customer ID, loan, charges, first due date and instalment. For bank or UPI it asks for the account details or UPI ID and the transfer's reference number. For cash it asks for a photo of the customer with the money, optional.
4. **"Money given"** finishes it. The app makes the ledger entries, the schedule, the final dates on the loan card (C-26) and the payout receipt, all together or not at all.
5. The loan moves to Collection by itself, and the dashboard changes at once.

**Rules**
- Each member is paid separately. One member's missing paper does not stop the others.
- The amount is the approved amount and cannot be typed. Processing and document charges are received separately and get their own line on the receipt; nothing is cut from the loan.
- Needed before "Give money": Admin's approval, GRT done for a group, and the two signed papers of that member (C-24). What is missing is shown in the row, with a button to give it there.
- No savings or deposit is taken here (C-26, term 6).
- Pressing twice, a slow network or two users at once never pays a loan twice. The server refuses the second.
- A bank or UPI transfer that did not go through is marked "Did not go through" with a reason. It goes to "Problem" and can be tried again; nothing is entered in the ledger.
- After "Money given", a mistake can be corrected only with "Wrong entry", which the Admin approves (C-28). This is possible only before the first collection. The old entries stay visible.
- An approved loan can be sent back to the Admin with a reason, for example when the customer no longer wants it.
- Approver and payer are different people, because only the Branch Credit Manager pays (K3). If the Admin has to pay in the manager's absence, the app allows it, asks for a reason and marks it in the audit log.
- Every payout shows who gave it, when, how and the reference, on the loan and in the Disbursement report.

**What takes the place of Reconciliation**
- Nobody needs a page for it. Every night the app checks by itself that money given, money collected and what is still owed agree with the ledger. If they agree, nothing is shown. If not, the Admin gets one line on the dashboard with the loan and the difference.
- Keep the old reconciliation records in the database. Old links open Disbursement.

**Old payouts:** those that were prepared but not paid go to "To pay". Paid ones go to "Paid". Failed ones go to "Problem". No amount changes.

**Done when:** a test group of six is paid with cash, bank and UPI, one member at a time; a second press changes nothing; a failed transfer can be tried again; a wrong entry can be cancelled before the first collection; every payout shows in the report, the ledger, the loan card and Collection with the same amount; and Reconciliation is nowhere in the app.

## C-28. Collection: everything on the first page

**Today:** "Who is due", payments, receipts and "Reversal requests" are separate pages behind buttons. Nobody can see what to collect without going inside.

**Change to:** open Collection and the work is there.

```text
Collection                 Date [ Today v ]  Branch [ All v ]  Center [ All v ]

[Today collection] [Today collected] [Today savings  ] [Today savings] [Overall  ]
[  to collect    ] [               ] [  to collect   ] [ collected   ] [collected]

[ To collect 24 ]  [ Collected 11 ]  [ Not collected 3 ]     [ Name, ID, mobile ]

Kamarajar Street   10:00 am   GRP-0012   6 members   ₹6,138          [ Directions ]
  DUMMY Name 1   NWC-1001   90000 00098   Week 2 of 10   ₹1,023     [ Collect ]
  DUMMY Name 2   NWC-1002   90000 00042   Week 2 of 20   ₹784       [ Collect ]
  DUMMY Name 3   NWC-1003   90000 00017   Late: 1 week   ₹2,046     [ Collect ]
```

- **The five boxes of the dashboard's first row (C-01) are at the top here too,** with the same names and the same figures, taken from the same place. They follow the date, branch and center chosen. Pressing a box filters the list below.
- **The list of who has to pay is right under the boxes:** by center and group, in order of the meeting time. Individual and business loans come after the groups.
- Each row shows name, customer ID, full mobile with call button, which instalment, and the amount to collect today including anything late.
- **"Collect" opens a small box on the same page:** amount (filled in), Cash or UPI, and the split into loan and savings (C-02). Save, and the row moves to Collected, the boxes change, the loan card is filled in (C-26), and the receipt can be printed or sent. The next person is ready.
- **Cash counts at once. UPI and bank money** moves to Collected marked "To be checked", and is added to the boxes, loan card and ledger when it is confirmed (R-06 in K2). The Admin confirms it with one press under "Work to do". Until then the person is not shown as late.
- "Collected" shows who paid, how much, how, at what time and who took it, with the receipt.
- "Not collected" is for people who did not pay: press "Did not pay", choose a reason and the date they promised.
- On a phone each person is one card with a large "Collect" button.

**Plain words**
- "Who is due" becomes **"To collect"**.
- "Reversal request" becomes **"Wrong entry"**. On a payment, press "Wrong entry", say what is wrong, and it goes to the Admin as "Wrong entry to check". The Admin presses "Cancel this payment" or "Keep it". It is not a page of its own: it sits on the payment, and the Admin sees it under "Work to do".
- The old payment stays visible with a line through it. Nothing is deleted.
- Use the same words in reports, messages and Disbursement.

**Done when:** opening Collection shows the five boxes and everyone to collect from today without another press; a payment is saved in two presses; and the boxes here and on the dashboard always show the same figures.

### More in Collection: part paid, promises, late and advance

The old "Overdue management" page is joined into Collection. The menu has only **Collection**. Under the boxes and beside "To collect", "Collected" and "Not collected" there are four more tabs, each with its number:

| Tab | Who is in it | What each row shows |
|---|---|---|
| **Part paid** | Paid less than the instalment | Paid, still to pay, paid on, delay in days, promised date |
| **Promise to pay (PTP)** | Gave a date to pay | Amount and date promised, who took the promise, and: Coming, Today, Kept, Broken |
| **Overdue** | An instalment unpaid after its due date | Overdue amount, instalments missed, **delay days**, last follow-up date and by whom |
| **Advance** | Paid instalments before their due date | Amount in advance, which instalments it covers, next due date |

- **Delay days** means the number of days since the oldest unpaid due date, for example "5 days late". It is counted by the app, and shows on every row where something is late, in every tab, on the customer page and on the loan card. It replaces the column "Band".
- The late groups stay as they are, as filters at the top of Overdue: 1-7, 8-14, 15-30, 31-60, 61-90 and 91+ days, each with borrowers and amount.
- **Follow-up:** "Add follow-up" on any row: call, visit or message, what was said, next date, and a promise if there is one. The row shows the last one; pressing it shows all of them with date and name. Keep the present contact hours, 9:00 to 18:00.
- A promise is "Kept" by itself when the money comes by that date, and "Broken" the day after. Today's promises show in "Work to do".
- **Advance:** when paying, the user can choose "Next week too". The app shows the exact amount for one or more coming instalments, and they are marked paid in advance on the card. Without that choice, extra money goes to savings (C-02). No interest is added or cut for paying early.
- **Several late instalments:** the oldest is filled first.
- **Filters on every tab:** search by name, ID or mobile; branch; center; group; **PIN code**; Field Executive; loan type; date from and to; delay days. Filters stay when changing tabs, and "Clear" removes them. The filtered list can be exported.
- "Agent" in these lists is "Field Executive" (C-11). The text about "§20.2" is removed.
- Old links to Overdue open the Overdue tab.

**Done when, for this part:** a part payment, a kept and a broken promise, a loan 5 days late, one 10 days late and one paid a week ahead each appear in the right tab with the right numbers, and disappear from it when they should.

## C-29. Expenses: from A to Z

**Today:** the page adds an expense with category, branch, amount and note, and shows the month's income minus expenses.

```text
Expenses                 Month [ December v ]  Branch [ All v ]     [ + Add expense ]

[ Income ]  [ Expenses ]  [ Profit or loss ]  [ Waiting for OK ]

Date     Category   Paid to        Branch        Mode   Amount   Bill    Status
31 Dec   Food       DUMMY Hotel    Gandhipuram   Cash   ₹100     [View]  Approved
```

- **Add expense:** date, category, amount, paid to, branch, cash/bank/UPI, who spent it, photo or PDF of the bill, note. On a phone the camera opens for the bill.
- **Categories,** ready from the start and editable by the Admin: rent, electricity, water, internet and phone, salary, travel and fuel, food, stationery and printing, office repair, software, bank charges, credit check charges, legal and licence, marketing, staff welfare, other. A category in use is hidden, not deleted.
- **Repeating expenses,** such as rent: the app prepares the entry each month and the Admin confirms it. Nothing is counted by itself.
- **Monthly limit** for a category, optional. At 80% and 100% it shows a warning. It never blocks.
- An expense entered by anyone except the Admin waits for the Admin's OK and is counted only after it. The Admin sees it under "Work to do".
- A wrong expense is corrected with "Wrong entry" and a reason. The old one stays visible.
- Paid salaries (C-31) and credit check costs come in by themselves, once, and are marked so.
- **Income** counts only money received: interest, processing charges, document charges. Principal and savings are never income. Remove the "Penalties" line, because there are none.
- Charts: expenses by category, and income against expenses for 12 months. Pressing a part opens its entries.
- Filters: date, branch, category, person, mode, status. Export to PDF and Excel.

**Done when:** a month with rent, salary and ten other entries gives the same total on the page, in the report and when added by hand, and an entry waiting for OK is not in the total.

## C-30. Reports: complete and good to look at

**Today:** Daily Collection, Active Loan, Disbursement, Overdue, Sales, Financial Summary. They check themselves against the ledger. Keep that.

- **The Reports page** shows cards in groups, each with one line saying what it answers, and a search box. The last used are at the top.

| Group | Reports |
|---|---|
| Collection | Daily collection, Weekly collection, Collection by Field Executive, Collection by center, Part paid, Promise to pay, Advance |
| Loans | Sales, Disbursement, Active loans, Closed loans, Loans by type and product, Group report |
| Late | Overdue with delay days and late groups, Follow-up |
| Savings | Savings: opening, collected, returned, closing |
| Money | Financial summary, Income and expenses, Expenses by category, Charges received |
| People | Customers, Enrolment, Attendance, Salary |

- **Every report has the same layout:** title, filters (date with Today, This week, This month, Last month and own dates; branch; center; group; Field Executive; loan type), three or four main figures, one chart where it helps, then the table with a total row that stays in view.
- Pressing a name opens the customer or loan. Column headings sort. Columns can be hidden.
- **PDF:** gold logo, NEWWIN Microfinance, address, report name, filters used, page numbers, who printed it and when, on A4, landscape for wide tables. No column is cut off.
- **Excel:** real numbers and dates, not text; frozen heading; totals as formulas.
- "Send every day" to the Admin's email can be switched on for Daily collection and Overdue. It stays off until email sending is set up.
- The same figure is the same everywhere: dashboard, Collection, reports, ledger. All of them use one calculation.
- Each role sees only the reports for pages it may see. Salary is only for the Admin.

**Done when:** each report is opened, filtered and exported to PDF and Excel, every total equals the rows added up separately, and a report of 5,000 rows opens in under 3 seconds.

## C-31. Staff: check in at the top, attendance, salary and pay slip

**Check in** (C-13) is a slim, elegant bar at the very top of the first page, for every user except the Admin:

```text
+--------------------------------------------------------------------------+
|  Good morning, DUMMY Selvam          09:28     Thu 31 Dec    [ Check in ]|
+--------------------------------------------------------------------------+
   after it:   Working since 09:28    4 h 12 min               [ Check out ]
```

- Cherry background, thin gold line, gold button. The greeting changes with the time of day. After check in the time runs quietly. After check out it folds into one line: "Today 9 h 05 min".

**Salary,** only for the Admin:
- On each user: monthly salary, allowances and usual deductions, with the date from which they apply. Old amounts are kept.
- "Prepare salaries" for a month makes one row for each person: days in the month, paid days, leave, absent, salary for paid days, allowances, advance taken, deductions, **net pay**.
- Paid days come from Attendance. The Admin can correct them with a reason. Salary for paid days = monthly salary x paid days / days in the month, rounded to a whole rupee. Weekly offs and holidays are paid days.
- PF, ESI and professional tax are off. The Admin can switch each one on and type the amount. The app does not decide whether they apply.
- "Mark as paid" with date and mode locks the month, makes one Salary expense for each person (C-29), and makes the pay slips. A later correction goes into the next month.

**Pay slip:** A4 PDF with the logo, company name and address, month, name, staff code, role, paid days, earnings, deductions, net pay in figures and words. Each person sees and downloads only their own, in Profile. The Admin sees all.

**Done when:** for one test month with an absent day, a half day and an advance, the net pay matches a hand calculation, the expense appears once, and one user cannot open another's pay slip, also through the API.

## C-32. New look: dark cherry and gold

Same easy layout, completely new finish. Precision over decoration.

**Colours.** Keep them in one place as theme values, and use no other.

| Use | Colour |
|---|---|
| Sidebar, login side, check in bar | Dark cherry `#5A0B1B`, lower edge `#430713` |
| Buttons, links, chosen tab | Cherry `#7A1026`; when pressed `#5A0B1B` |
| Gold on cherry: logo, lines, icons, chosen menu item | `#D9B45B` |
| Gold on white, small text | `#8A6516` |
| Text on cherry | `#FFFFFF`, softer `#F3E3C0` |
| Page | `#FAFAF8`; cards `#FFFFFF`; lines `#E7E3DC` |
| Text | `#1C1917`; softer `#57534E` |
| Good, late, wrong | `#166534`, `#B45309`, `#B42318`, always with a word or an icon, because cherry and red are close |

- Remove purple from the whole app. **New Win's paper forms (C-26) keep their own purple logo and heading.**

**Logo**
- The same tree-woman logo, in gold. Make it from the original drawing file in the project. Change only the colour, not the shape. Provide a one-colour gold version for cherry, a darker gold (`#8A6516`) for white, app icons and a browser icon (gold on cherry).
- If the project has only small pictures of the logo, trace the largest one into clean vector shapes, compare it with the picture at large size, and list "original logo file needed from New Win" in the final report.

**Sidebar**
- Dark cherry from top to bottom. Gold logo with "NEWWIN" and under it "Microfinance".
- Behind the menu, a **kolam pattern** drawn as thin gold lines with dots: a proper, evenly repeating South Indian sikku kolam. Draw it as an SVG, very light (about 7% strong), stronger towards the bottom. It must never make a menu word harder to read.
- The chosen item has a thin gold bar on the left and gold text. Icons are one set, one line thickness.
- The right edge has a one-pixel gold line. The top bar is white with a fine gold line below it, the page name, search, and the person's photo and name.
- The sidebar folds to icons on a laptop. On a phone it slides in, and the four most used pages are in a bar at the bottom.

**The finish everywhere**
- Font: Inter, with Noto Sans Tamil. Money figures line up. One card style, one table style, one button style, one form style, corners 10 px, spacing in steps of 4.
- Every list has a loading state, an empty state that says what to do next, and an error state with "Try again".
- Short, quiet movement: 150 to 200 ms. No glow, no colourful gradients.
- Dates as `31 Dec 2026`, money as `₹1,02,300`, everywhere.

**Login page**

```text
+--------------------------------------+-----------------------------+
|  dark cherry, light gold kolam       |                             |
|                                      |   Welcome                   |
|        the gold tree-woman,          |   Mobile    [            ]  |
|        her branches and leaves       |   Password  [            ]  |
|        moving gently in the wind     |   [        Sign in       ]  |
|                                      |   Forgot password           |
|   NEWWIN Microfinance                |                             |
|   Create your own path               |                             |
+--------------------------------------+-----------------------------+
```

- The tree is the logo itself, large, in gold vector shapes. The woman's body, the trunk, stands still. The branches sway slowly from side to side, and the hand-shaped leaves follow a little later and a little more, like a soft wind. Now and then a stronger breeze passes from left to right and two or three leaves float away and fade.
- One full sway takes 6 to 8 seconds. It repeats without a visible jump and never looks like shaking.
- It moves only with transforms, stays at 60 frames a second on an ordinary laptop, and pauses when the tab is hidden. With "reduce motion" on, the tree stands still.
- On a phone the tree is a smaller strip on top and the form is fully visible with the keyboard open.
- The form works at once, before the animation has loaded.

**Done when:** every page is seen in the new look at 375, 768 and 1440 px wide; a search of the code finds no old purple outside the paper forms; all text has at least 4.5:1 contrast, and the login animation is recorded as a short clip for the final report.

---

# Part C: rules and faults from the first file

This is the needed part of `NEW_WIN_FIX_ALL.md`, so that this file is complete by itself. **Where Part B says something else, Part B wins.** In particular:

- K3 rule 1 and "Own branch" no longer apply: users are not tied to a branch (C-12).
- Field agents are called Field Executives (C-11). Payout, reversal and overdue words changed (C-27, C-28).
- PAN is not needed for every loan (C-05).

## K1. The money check

Use new DUMMY records and one test user for each role in K3.

| Step | Do this |
|---|---|
| 1 | Use a loan of ₹10,000 for 10 weeks at 12% flat. Expect 10 instalments of ₹1,023.00, total ₹10,230.00, the first due 7 days after the money is given |
| 2 | The Branch Manager verifies the customer and submits the application. The Admin approves it. The Credit Manager gives the money and records it |
| 3 | The Credit Manager collects ₹500 in cash |
| 4 | The Credit Manager records ₹523 by UPI. The Admin confirms it |
| 5 | The Credit Manager asks to reverse the UPI payment. The Admin approves the reversal |
| 6 | Try each step above as the wrong role. Every one must be refused |

After every step, compare principal, interest and arrears on the loan page, collection screen, receipt, dashboard, overdue list and reports. The same figure must match everywhere, and the principal check must show ₹0.00 difference. Work out the expected figures separately in the test. Do not copy them from the app.

## K2. Decisions already made

Vetri gave the minimum age and the three roles, and chose on 31 Dec 2026 to set the other rules without waiting for New Win. Keep each rule in one place in the code so it is easy to change if New Win asks.

| ID | Rule to build |
|---|---|
| F-19 | Minimum age 18. No maximum age |
| F-08 | For new loans, round the total interest **down** to a whole rupee before building the schedule. Every instalment, including the last, is then a whole rupee. The borrower never pays more than the agreed rate. Example: ₹10,000, 10 weeks, 12% flat gives ₹230.77, which becomes ₹230 |
| F-09 | For new loans, the first instalment is due 7 days after the money is given, and then every 7 days |
| R-01 | When the QR is read, the Branch Manager can finish the verification. When it is not read, the Admin must look at the card and accept it. Show "Checked by hand" then, not "Aadhaar verified" |
| Aadhaar first | Every loan rests on the Aadhaar. A loan cannot be submitted until the Aadhaar was read from its QR, or the Admin checked it by hand and the last four digits are saved. A picture with no QR and no number read is never enough by itself. When the QR is read, take the date of birth from it for the age check |
| R-02 | Only the Admin approves a loan, and never one that the same person created or submitted |
| R-03 | The approval screen warns with overdue days and overdue amount, and counts the borrower's active loans in this CRM as existing obligations |
| R-04 | A MOCK result shows as "Not checked". Production must refuse MOCK results |
| R-06 | The person who recorded a UPI or bank payment cannot confirm it. A payment recorded by a field agent is confirmed by the Credit Manager. One recorded by the Credit Manager is confirmed by the Admin |

## K3. Three roles

One loan passes through three people, so nobody can create a loan, approve it and take the money alone.

```text
Branch Manager             Admin                Branch Credit Manager
verify and apply   --->    approve or reject    --->   give money, collect
                              ^                                 |
                              +---- UPI check, reversals -------+
```

| Work | Branch Manager | Admin | Branch Credit Manager |
|---|---|---|---|
| Walk-in, Aadhaar, PAN | Does it | View | View |
| Accept an Aadhaar whose QR was not read | No | Does it | No |
| Customers, groups, documents | Add and edit | View | View |
| Loan application | Create and submit | View | View |
| Approve or reject a loan | No | Does it | No |
| Give the money and record it | No | View | Does it |
| Record collections, print receipts | View | View | Does it |
| Confirm UPI and bank payments | No | Those recorded by the Credit Manager | Those recorded by field agents |
| Ask for a payment reversal | No | No | Does it |
| Approve a payment reversal | No | Does it | No |
| Overdue follow-up | View | View | Does it |
| Expenses | View | View and correct | Add |
| Reports | Own branch | All branches | Own branch |
| Users, loan products, interest, settings, audit log | No | Does it | No |

Rules:
1. Each user has one role. The Branch Manager and Credit Manager belong to one branch and see only that branch. The Admin sees every branch.
2. The Admin's approval of the loan is the permission to pay. The Credit Manager then gives the money, and the separate second-admin approval of the payout is removed. The person who approves and the person who pays are still always different.
3. Before paying, the Credit Manager sees the borrower's photo, the approved amount and who approved it. The app refuses any other amount and refuses to pay the same loan twice.
4. Field agents keep their present access and work under the Credit Manager for collections. They never approve or give out money.
5. If someone is on leave, the Admin can give their role to another user from one date to another. The same person still cannot do two of the three steps, applying, approving and paying, on one loan.
6. The menu and dashboard show only what each role uses, with that role's waiting work at the top.
7. Every refused attempt and every role change goes to the audit log.

## K4. What was tested and found on 31 Dec 2026

- **App tested:** https://newwin-test.147.93.105.212.sslip.io (test site, DUMMY data, signed in as DUMMY Admin)
- **Tested on:** 31 Dec 2026, about 5:05 to 5:20 pm IST, through the screens only

### B1. End-to-end test

| Step | Result | Record |
|---|---|---|
| Add a walk-in | Works | NWW-000003 (DUMMY Test Meena), NWW-000004 (DUMMY Kishore) |
| Upload Aadhaar | Works with a blank picture marked "TEST IMAGE, NOT AN ID"; goes to manual review | NWW-000004 |
| Accept in manual review | Works, see R-01 | NWW-000004 |
| Register as customer | Works | NWC-000002 (DUMMY Kishore) |
| Complete the profile | 5 of 6 parts done. Photo and ID stays open: no Aadhaar digits or PAN were entered | NWC-000002 |
| New loan for DUMMY Kishore | Correctly held: asks for Aadhaar and PAN | none |
| New loan for DUMMY Selvi 39441 (already has KYC) | Works, see F-02, F-05, F-06 | NWA-2026-000004 |
| Review and approve | Works | NWL-2026-000002, ₹10,000, 10 weeks |
| Prepare the payment | Works | NWL-2026-000002 |
| Approve the payment | **Stopped here.** DUMMY Admin Two must sign in and enter their password | waiting |
| Collect ₹523 cash on the older active loan | Works | NWP-2026-000002, receipt NWR-BR-01-2026-000002 |
| Record ₹200 by UPI, then confirm it | Works, see R-06 | NWP-2026-000003, receipt NWR-BR-01-2026-000003 |
| Ask to reverse that ₹200 payment | Works. **Stopped here:** another admin must decide it | waiting |
| Record a follow-up visit | Works | NWL-2026-000001 |
| Add an expense of ₹100 | Works, monthly profit or loss updated | Food, 31 Dec 2026 |
| Register a person aged 6 | **Accepted**, see F-19 | NWW-000005, NWC-000003 (DUMMY Child) |
| Register the same person twice | Caught: "A customer with these details may already exist" | NWW-000006 |
| Wrong entries: 5-digit mobile, 2-digit PIN code, amount 0, minus or text, future date, repeated UPI reference | All refused with a message, or the save button stays off | - |
| Phone size (375 px wide): dashboard, customers, collect | Fits, no sideways scrolling | - |
| Dashboard, overdue, reports after the cash payment | Updated. Principal check shows ₹0.00 difference | - |

**Waiting for DUMMY Admin Two to sign in:** approving the payment of NWL-2026-000002, recording the money given, and approving the reversal of NWP-2026-000003.

**Not tested:** a real Aadhaar QR or PDF, PAN entry, submitting a group loan, field agent login, overpayment and early closure, bank transfer, changing settings, the content of the PDFs, and the other screens at phone size. So this list is not every fault in the app.

**Test records left in the app:** every record in the table above. The household and income details of DUMMY Selvi 39441 were also saved again: family of 4, now "1 earning" (it was 2).

---

### B2. Faults found

#### High

**F-01. A sanctioned loan does not open**
- Where: Disbursement > Ready to prepare > DUMMY-LN-0001
- Seen: "Something went wrong on our side". It failed both times. Other loans open.
- Request IDs: `312a2258-54a9-4bc4-bbfb-dc1c3a1d4b0e`, `fdbfc1dc-1f71-4606-b798-bd8a21eba212`
- Check: the server log for these IDs. This is a seeded loan, so it may be missing data that newer loans have.
- Done when: the loan opens, or shows a clear message naming what is missing.

**F-02. The "Fix" link leads nowhere useful**
- Where: new individual loan > Review and submit, for a repeat borrower
- Seen: the review says "confirm income again for this repeat loan". "Fix" opens a page that says "Ready for a loan" with 6 of 6 done, so nothing tells the user what to do. Opening "Household and income" and saving it again clears the problem.
- Done when: "Fix" opens the income part, says the income must be confirmed for this loan, shows the last saved amounts, and has one "Confirm" button.

**F-03. The receipt and the payment screen show different balances**
- Where: payment NWP-2026-000002
- Seen: the payment screen says "Principal outstanding now ₹9,000.08". The receipt says "Balance after ₹9,023.16". The gap of ₹23.08 equals the unpaid interest of week 2.
- Done when: the receipt names what its balance includes, and both screens use the same words for the same number.

**F-04. The top card is out of date after a payment**
- Where: Collection > Collect, right after "Payment posted"
- Seen: the top still shows arrears ₹1,546.00 and principal ₹9,523.08. The correct figures are ₹1,023.00 and ₹9,000.08. An agent could ask for money that was just paid.
- Done when: the card reloads after every payment.

**F-05. Amount boxes follow different rules**
- Seen: "Household and income" refuses `9000` and wants `9000.00`. The first-time profile form accepts `15000`, and the payment screen accepts `523`.
- Done when: every amount box accepts `9000`, `9,000` and `9000.00`.

**F-19. A child can be registered as a customer**
- Where: Verification > New walk-in, then Register as customer
- Seen: DUMMY Child, born 1 Jan 2020, was accepted, marked verified and registered as an Active customer. No age warning appeared. Whether a loan would be blocked later was not tested.
- Done when: anyone under 18 is refused, starting at the walk-in form.

#### Medium

**F-06. "No approved interest rate" shows although a policy exists**
- Where: new individual loan > Loan
- Seen: the message stays after the amount and weeks are chosen, so the weekly amount is never shown. The reviewer could choose the approved policy DUMMY-FLAT v1 for the same loan.
- Check: whether DUMMY Individual Loan has a policy saved under Settings > Loan products. A product should not be "On" without one.
- Done when: the weekly amount shows at this step.

**F-07. Application form messages disagree**
- Where: NWA-2026-000004 after submitting
- Seen: the application page says "No forms yet" and sends the admin to "Templates". No menu item has that name. Before submitting, the page says no document is generated at submission; afterwards it says a form is made at submission. The customer page offers a download of the same form.
- Done when: the application page offers the same download, and the text matches what happens.

**F-08. The last instalment is not a whole rupee**
- Where: loan NWL-2026-000001 > Schedule
- Seen: weeks 1 to 9 are ₹1,023.00 and week 10 is ₹1,023.77, although the terms say instalments are rounded to ₹1.00. Paise are hard to collect in cash.
- Done when: every instalment of a new loan is a whole rupee, following K2.

**F-09. The first due date may be wrong**
- Where: loan NWL-2026-000001
- Seen: the application was approved on 20 Dec 2026 and week 1 is also due on 20 Dec 2026. The approval screen's preview assumes one week later.
- Check: whether this is only how the sample loan was set up. Pay out a new loan and compare.
- Done when: the first instalment of a new loan is due 7 days after the money is given.

**F-10. A chosen photo is not saved by "Continue"**
- Where: complete profile > Photo and ID
- Seen: after choosing a photo and pressing "Continue" without "Upload", the part stays "Needed" and no message explains why.
- Done when: "Continue" uploads the photo, or says what is missing.

**F-11. The income part opens with risky defaults**
- Where: complete profile > Household and income, on a repeat borrower
- Seen: saved income amounts are blank, and "No existing loans" is already ticked for a borrower with an active loan in this CRM.
- Done when: saved amounts are shown, and "No existing loans" is never ticked in advance.

#### Low

| ID | Where | Seen | Change to |
|---|---|---|---|
| F-12 | Sales, "Individual loan" card | Says 6 steps; there are 3 | Correct the text |
| F-13 | Verification | Opens on "Nothing here" although walk-ins exist | Open on "All", or the first tab that has people |
| F-14 | Dashboard, today's progress | "0%, ₹523.00 of ₹0.00" when nothing is due | "Nothing due today, ₹523.00 collected" |
| F-15 | Dashboard, active customers | Shows 1; the Customers list shows 9 with status Active | Say what is counted, for example "Customers with a loan" |
| F-16 | Overdue list | Agent is "—" for a borrower whom DUMMY Agent A serves | Show the agent |
| F-17 | Several screens | "1 instalments", "1 loans", "1 problem(s)" | Correct singular and plural |
| F-20 | Customers list on a phone | A large red "Deactivate" button on every customer, easy to press by mistake | Move it inside the customer page |
| F-18 | Tables at medium width | Right-hand columns are cut off | Keep the status column visible |

---

### B3. Lending-control gaps

The rules to build are in K2 and K3, which replace the suggestions below.

| ID | What the app allows today | First suggestion (K2 and K3 decide) |
|---|---|---|
| R-01 | A blank picture was accepted and the person shows "Aadhaar verified", though the number was "Not read yet". The same admin typed the details, uploaded the picture and accepted it | A second person accepts manual reviews. Show "Checked by hand", not "Verified" |
| R-02 | One admin can create, review and approve a loan. The app only warns | Someone other than the creator approves |
| R-03 | The approval screen did not show that the borrower was 11 days late with ₹1,546.00 unpaid. It showed "existing obligations ₹0.00 a month" beside "other loans 1" | Show overdue days and amount in the warnings, and count the CRM's own loans as obligations |
| R-04 | The PAN result for DUMMY Selvi is marked MOCK | Connect a real check, or show "Not checked" |
| R-06 | The admin who recorded a UPI payment also confirmed that the money arrived | A different admin confirms it |
| R-05 | 37 settings are "Unconfirmed", including the lender's legal name, registration number, consent notices and the partial payment rule | Get the answers from New Win. Do not guess them |

---

### B4. Screens the app has today

| Menu | What it does |
|---|---|
| Dashboard | Due, collected, overdue, principal, weekly chart, pending approvals |
| Verification | Walk-in, Aadhaar, PAN and credit, register as customer |
| Customers | List, profile, documents, household, nominee, consents, history |
| Sales | Groups, group loan (5 steps), individual loan (3 steps). Business loan is marked "Coming later" |
| Loan Approval | Review, terms, preview, approve or reject. Interest policies |
| Disbursement | Prepare, second admin approves, record. Nightly reconciliation |
| Collection | Who is due, payments, receipts, reversal requests |
| Overdue Management | Ageing bands, follow-up record |
| Expenses | Categories, entries, monthly profit or loss |
| Reports | Daily Collection, Active Loan, Disbursement, Overdue, Sales, Financial Summary. PDF and Excel |
| Settings | Company and branches, users and agents, loan products, agent assignments, integrations, system settings, audit log |
| Profile | Change password, signed-in devices |
