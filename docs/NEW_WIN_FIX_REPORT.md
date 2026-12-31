# New Win CRM: final report on the 31 December list

Branch `fix/new-win-dec31`, 31 December 2026. Nothing was deployed or pushed, and no live data was touched. Details of each item, with cause, file, commit and test: [NEW_WIN_FIX_LOG.md](NEW_WIN_FIX_LOG.md).

## Read first

- No item failed and none was undone. Every fault in the list could be reproduced or traced in the code.
- F-01 was repeated on a local copy with the same sample loan. The live test site's own log was not read, because this run may not touch it.
- Seven questions need an answer from Vetri or New Win. They are below.
- Production will refuse walk-ins until an Admin confirms the minimum age (18) once in Settings.
- One Admin alone can no longer take a loan from start to end. Each site needs at least one Admin, one Branch Manager and one Credit Manager, as three people.
- Three small fixes from the last review have no test of their own: counts per agent on the dashboard, the audit entry when a draft is deleted, and the note on Collection pages that only the first rows are added up.
- After the update, the test site's sample products have no usable interest policy, so no new loan can start until the Admin does step 6 of section 5.

## 1. Every item

| ID | Subject | Result |
|---|---|---|
| F-01 | Loan or payment page fails on a loan without terms | Fixed |
| F-02 | "Fix" on the income line | Fixed |
| F-03 | Three different "outstanding" figures | Fixed |
| F-04 | Payment page shows the old amount after a payment | Fixed |
| F-05 | Amounts such as `9,000` refused | Fixed |
| F-06 | Product "On" without a usable policy | Fixed |
| F-07 | Forms on the application page | Fixed |
| F-08 | Last instalment with paise | Fixed for flat interest. Reducing balance needs a decision |
| F-09 | First due date 7 days after payment | Fixed. An early payment date needs a decision |
| F-10 | Chosen photo not uploaded on "Continue" | Fixed |
| F-11 | Income form empty | Fixed |
| F-12 | Number of steps on the card | Fixed |
| F-13 | Verification tab | Fixed |
| F-14, F-15 | Percentage with nothing due; name of the count | Fixed |
| F-16 | Agent missing in the list | Fixed |
| F-17 | "1 loans" | Fixed |
| F-18 | Status column out of view | Fixed |
| F-19 | Minimum age 18 | Fixed |
| F-20 | Deactivate button | Fixed |
| R-01 | Aadhaar without a read QR | Fixed |
| R-02 | Approver is not the person who applied | Fixed |
| R-03 | Warnings on the approval page | Fixed |
| R-04 | MOCK results | Fixed |
| R-05 | List of Unconfirmed settings | Done: 37, section 3 |
| R-06 | Who confirms a UPI payment | Fixed. Old payments need a decision |
| Aadhaar first | No loan without a checked Aadhaar | Fixed |
| A7 | Three roles | Fixed |

The last review found more faults, which are fixed too: an Aadhaar changed during the review did not stop the approval; files and reports stayed open after a temporary role ended; "due today" dropped when a loan closed; interest was missing after a payout entered late; and an impossible weekly plan was refused only after the money was given.

### Needs a decision

1. **UPI confirmed late.** A UPI payment waits, and cash fills the same week first. The UPI then cannot be confirmed. May it fill the next week that is already due? Until then: reverse the cash, confirm the UPI, record the cash again.
2. **Reducing-balance interest (F-08).** The rounding rule covers flat interest only. How should reducing balance be rounded, if it is ever used?
3. **Early payment date (F-09).** The payment date can be typed earlier than the approval date. Should the CRM refuse that?
4. **Old UPI payments (R-06).** They have no role saved. A field agent's goes to the Credit Manager and any other to the Admin, never to the person who recorded it. Is that right?
5. **Aadhaar and a temporary Admin role.** Someone starts a check, then becomes Admin for some days. May they accept that same check?
6. **Payout and a temporary Admin role.** Someone pays out a loan, then becomes Admin for some days. May they reverse that payout?
7. **Before going live.** A payout started before this version, on an approval with paise, cannot be recorded as given. The log has the query that finds one. It would need a new approval.

## 2. Checks on the final code (`77915f6`)

| Check | Result |
|---|---|
| Tests | 497 passed, 0 failed, 0 skipped (362 at the start) |
| Tests that use the database, on PostgreSQL 16.14 | 358 passed, 0 failed. The test site runs 16.6 |
| Type check | exit code 0 |
| Web build | exit code 0, with a note that some files are larger than 500 kB |
| Money check | 120 figures compared, all the same; principal difference ₹0.00 after every step |
| Wrong role | 18 attempts, all refused (403) |

Real output: [tests, type check and build](evidence/fix-dec31/phase-4-gate.txt), [money check](evidence/fix-dec31/phase-4-money-check.txt), [roles table](evidence/fix-dec31/phase-3-roles-table.txt), [screens](evidence/fix-dec31/phase-2-screens/).

Not checked: a real Aadhaar card, a real bank or UPI statement, and an update of the test site.

## 3. What changed, in words for New Win

**Loan rules**

- A borrower must be at least 18. There is no upper limit.
- For new loans the total interest is rounded down to a whole rupee, so every instalment is a whole rupee. Example: ₹10,000 for 10 weeks at 12% flat is 10 payments of ₹1,023, ₹10,230 in all. Loans already given do not change.
- The first instalment is due 7 days after the money is given, then every 7 days. Nobody types this date.
- No loan can be sent in or approved without a checked Aadhaar. If the QR code is read, the Branch Manager can finish. If not, the Admin must look at the card, and the CRM says "Checked by hand".
- If the card, its last four digits or the date of birth changes later, the Aadhaar is checked again.
- The approval page warns if the borrower is late on another New Win loan, and counts those loans in what they already pay each month.
- Results from test services say "Not checked". The real system does not accept them.

**Three roles**

- **Branch Manager:** walk-ins, customers, groups and loan applications, for one branch.
- **Admin:** approves or rejects loans, for all branches. Also users, products, interest, settings and the audit log.
- **Branch Credit Manager:** gives the money, records collections, prints receipts, follows up late payments and adds expenses, for one branch.
- The person who applied never approves, and neither of them gives the money.
- The person who recorded a UPI payment never confirms it. The Credit Manager confirms those of field agents, and the Admin those of the Credit Manager.
- The Credit Manager asks for a reversal and the Admin approves it.
- Someone on leave can be covered for some days. The cover ends by itself.
- Field agents work as before.

**Settings still Unconfirmed**

Nothing was confirmed in this run. All 37 are listed with their question in the [log](NEW_WIN_FIX_LOG.md#r-05-settings-new-win-still-has-to-confirm). New Win must supply these; the CRM does not guess them:

- legal name, registration number and complaints contact
- consent notice wording, Aadhaar (OVSE) registration, how long records are kept
- weekly holidays, group size, approval limit, limit on monthly repayments, agents' cash limit
- credit score provider

## 4. Database change and how to undo it

One migration, `0017_branch_roles.sql`. It adds the two branch roles, a branch for office users, temporary roles, who created an application and the role of the person who recorded a payment. It does not change any payment, ledger entry or schedule. It was run, undone and run again on a copy of the test database: the structure was the same after the undo.

To undo it, go back to the older code and run:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f database/migrations/undo/0017_branch_roles.sql
```

It stops without changing anything while someone still has a new role, or an application has no field agent. The undo removes the history of temporary roles, so take a backup first.

## 5. Putting the branch on the test site

Not done. The steps:

1. Push the branch `fix/new-win-dec31` to GitHub. The repository is public; the changes were searched for passwords, keys and personal details, and none were found.
2. In Coolify, open the New Win application and take a copy of its database.
3. Set the branch to `fix/new-win-dec31` and the commit to the newest one of that branch. The site is fixed to `f3f5ef4` now, so Deploy alone changes nothing.
4. Press Deploy on New Win only, at a quiet time, because other live apps share the server. Migration 0017 runs by itself.
5. The update adds two sample logins, DUMMY Branch Manager and DUMMY Credit Manager, with the password in the site's `SERVICE_PASSWORD_LOGIN`. Sign in as each once. People who already have a login keep their role; the Admin changes it under Users.
6. As Admin, open Interest policies and approve DUMMY-FLAT, if it is not approved yet. Then open Settings, Loan products and choose it for each sample product that says "On, but not ready".
7. Take one DUMMY loan from walk-in to first payment with the three logins.
8. Look at the other apps on the server once.

The update was rehearsed on a local PostgreSQL 16 database: the old version first, then this one. It ran without errors and changed no schedule. That is also where step 6 comes from. [Output](evidence/fix-dec31/phase-4-update-rehearsal.txt).
