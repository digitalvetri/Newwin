# New Win CRM: fix everything in one run

**Vetri:** save this file as `docs/NEW_WIN_FIX_ALL.md` in the New Win project, then paste this one line into Claude Code:

```text
Read docs/NEW_WIN_FIX_ALL.md fully and carry out Part A from start to finish. Do not stop between phases. Check your own work at every gate and continue.
```

- **Part A:** instructions for Claude Code
- **Part B:** what was tested and every fault found on 31 Dec 2026

---

# Part A: instructions for Claude Code

This app handles loan money, so correct figures matter more than speed. The tester saw only the screens, not the code. Prove each cause in the code before fixing it.

## A1. How to run

1. Work through phases 0 to 4 in order, without waiting for approval.
2. At the end of each phase, run its gate. If the gate passes, commit and continue.
3. If a gate fails, find the cause, fix it and run the gate again, up to 3 times for the same problem.
4. If it still fails, undo that item's change, write it in the log as "not fixed" with the reason, and continue with the next item. Never carry a failing change forward.
5. The decisions in A6 and A7 are already made by Vetri. Build them as written. For small choices such as wording, layout or file names, pick the sensible option yourself, log it and continue. Do not ask. Only a choice that changes money, interest, legal wording or who may approve is logged as "needs a decision"; then continue with the next item.
6. Keep `docs/NEW_WIN_FIX_LOG.md` up to date after every item: ID, cause, file and line, fix, commit, test output, status. If the session ends early, read the log and carry on from there.
7. Never delete, skip or loosen a test to make a gate pass.

## A2. Hard limits

These hold for the whole run, even if a fix looks easier without them.

1. Use the local or test environment only. Do not deploy, push to the live branch or touch live data.
2. Do not edit or delete any posted payment, ledger entry or existing loan schedule. Corrections are reversals.
3. Use exact decimals for money, never floating point.
4. Never weaken a permission, a second-person check or the audit log. The only change allowed is the move to the three roles in A7.
5. Do not fill in any "Unconfirmed" setting except those named in A6. Never invent a legal name, registration number or consent wording. List what is left.
6. Never store or show a full Aadhaar number. Keep test data marked DUMMY.
7. Put no password or key in the code, the log or a commit.
8. Database changes go in a new migration that can be undone. Run it on a copy of the test database first.

If an item cannot be fixed within these limits, log it and continue.

## A3. Phases

### Phase 0: prepare and find causes
- Commit the current work, create the branch `fix/new-win-dec31`, and back up the test database.
- Run the full tests, type check and build once. Save the result as the starting point.
- For F-01 to F-20, find the file and line behind each fault. For F-01, also look up both request IDs in the server log.
- If you cannot reproduce an item, log "not reproduced" with what you tried.
- **Gate:** the log has a row for every ID from F-01 to F-20, and the backup restores into an empty database.

### Phase 1: money and loans
- Fix F-01 to F-06, F-08, F-09 and F-11, one commit per item. For F-08 and F-09, follow A6.
- For each one, write a test that fails first, then make it pass.
- F-08 and F-09 apply to new loans only. Prove with a test that no existing schedule changed.
- **Gate:** all new and old tests pass, then the money check in A4 passes.

### Phase 2: customers and screens
- Fix F-07, F-10, and F-12 to F-20, one commit per item.
- **F-19:** the minimum age is 18 completed years on the day of the check. Someone whose 18th birthday is today is allowed. Check it on the server at the walk-in form, at registration and at loan submission. Keep the number in a setting. Do not add a maximum age.
- **F-20:** move Deactivate inside the customer page and ask for confirmation.
- **Gate:** all tests, type check and build pass. Open every changed screen at desktop size and at 375 px wide, and save a screenshot of each.

### Phase 3: three roles and lending controls
- First build the three roles in A7: Admin, Branch Manager and Branch Credit Manager. Check every permission on the server, for every API route, not only in the menu.
- Then build R-01, R-02, R-03, R-04, R-06 and "Aadhaar first" as written in A6, one commit per item.
- Add seed users DUMMY Branch Manager and DUMMY Credit Manager, created the way the seed data creates DUMMY Admin.
- Existing users keep working. Do not guess anyone's new role: list the users for Vetri to assign.
- For R-05, only list the Unconfirmed settings that are left.
- **Gate:** a test for every row of the table in A7 proves that the right role is allowed and the other roles are refused by the server. One loan goes from walk-in to closed using one person in each role.

### Phase 4: full check
- Run the money check in A4 again from an empty test database.
- Review every commit as if someone else wrote it. Look for rounding, wrong totals, missing permission checks and missing audit entries. Fix what you find and run the tests again.
- **Gate:** tests, type check, build and the money check all pass on the final commit.

## A4. The money check

Use new DUMMY records and one test user for each role in A7.

| Step | Do this |
|---|---|
| 1 | Use a loan of ₹10,000 for 10 weeks at 12% flat. Expect 10 instalments of ₹1,023.00, total ₹10,230.00, the first due 7 days after the money is given |
| 2 | The Branch Manager verifies the customer and submits the application. The Admin approves it. The Credit Manager gives the money and records it |
| 3 | The Credit Manager collects ₹500 in cash |
| 4 | The Credit Manager records ₹523 by UPI. The Admin confirms it |
| 5 | The Credit Manager asks to reverse the UPI payment. The Admin approves the reversal |
| 6 | Try each step above as the wrong role. Every one must be refused |

After every step, compare principal, interest and arrears on the loan page, collection screen, receipt, dashboard, overdue list and reports. The same figure must match everywhere, and the principal check must show ₹0.00 difference. Work out the expected figures separately in the test. Do not copy them from the app.

## A5. Final report

When everything is finished, give one report:

1. A table of every ID: fixed, not fixed, not reproduced or needs a decision.
2. Real output of the tests, type check, build and money check.
3. What changed in the loan rules and roles (A6 and A7), in plain words Vetri can send to New Win, and the Unconfirmed settings still open.
4. The migrations added and how to undo them.
5. How to put the branch on the test site. Do not deploy it yourself.

Do not call anything done without its evidence. If something failed, say so first.

## A6. Decisions already made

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

## A7. Three roles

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

---

# Part B: what was tested and found

- **App tested:** https://newwin-test.147.93.105.212.sslip.io (test site, DUMMY data, signed in as DUMMY Admin)
- **Tested on:** 31 Dec 2026, about 5:05 to 5:20 pm IST, through the screens only

## B1. End-to-end test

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

## B2. Faults found

### High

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

### Medium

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
- Done when: every instalment of a new loan is a whole rupee, following A6.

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

### Low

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

## B3. Lending-control gaps

The rules to build are in A6 and A7, which replace the suggestions below.

| ID | What the app allows today | First suggestion (A6 and A7 decide) |
|---|---|---|
| R-01 | A blank picture was accepted and the person shows "Aadhaar verified", though the number was "Not read yet". The same admin typed the details, uploaded the picture and accepted it | A second person accepts manual reviews. Show "Checked by hand", not "Verified" |
| R-02 | One admin can create, review and approve a loan. The app only warns | Someone other than the creator approves |
| R-03 | The approval screen did not show that the borrower was 11 days late with ₹1,546.00 unpaid. It showed "existing obligations ₹0.00 a month" beside "other loans 1" | Show overdue days and amount in the warnings, and count the CRM's own loans as obligations |
| R-04 | The PAN result for DUMMY Selvi is marked MOCK | Connect a real check, or show "Not checked" |
| R-06 | The admin who recorded a UPI payment also confirmed that the money arrived | A different admin confirms it |
| R-05 | 37 settings are "Unconfirmed", including the lender's legal name, registration number, consent notices and the partial payment rule | Get the answers from New Win. Do not guess them |

---

## B4. Screens the app has today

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
