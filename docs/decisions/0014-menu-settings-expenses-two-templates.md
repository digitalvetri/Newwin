# 0014. Tidier menu and settings, expenses with monthly profit and loss, two documents only

Status: accepted (owner, chat 19 Dec 2026; plan approved "Approve, build it" with the stated
defaults: the Tamil page as the company's scan, the UPI box empty, holidays removed completely).

## Menu
- Four headings: Work, Loans, Money, General. Only the group holding the current page is open;
  a chevron opens another. The menu fits on one screen without scrolling.
- Settings: "Company & branches" (tabs: Company details, Branches and centers), "Users & agents"
  (tabs: Field agents, Admin users), Agent assignments, System settings, Audit log. Old addresses
  (/settings/organization, /settings/branches, /agents) redirect.

## Holidays removed
- The Holidays page and `GET/PUT /holidays/:year` are gone. Schedules no longer read the holidays
  table (left in place, unused). Weekly days off still apply where a policy moves due dates.
- Note: point 4 of the company's Tamil terms speaks of meetings on holidays. With no holiday list,
  no meeting moves automatically.

## Expenses (migration 0012)
- `expense_categories` (company's own headings, deactivated not deleted) and `expenses`
  (append-only, trigger; a mistake gets one reversing row with a reason, same date/branch/category).
- Permissions `expense.read` and `expense.write` (sensitive), admins only. Field agents get 403.
- Monthly profit and loss, cash basis: income = interest, fee and penalty parts of posted payments
  on the day collected, minus the same parts of approved reversals on the reversal day (as the
  Daily Collection report counts them), plus processing fees of disbursements released that month.
  Profit = income minus expenses. decimal.js and NUMERIC(14,2) throughout.
- Optional receipt: a photo or PDF uploaded as a `financial` file.

## Two documents only
- Kept: INCOME_GEN_APPLICATION (page 1 as the company's English form; page 2 is the company's
  Tamil terms and loan form as their scan, embedded, never retyped: rule 7) and LOAN_CARD (the
  company's card; the processing fee now prints from the loan's frozen terms; document charges stay
  blank as the CRM has no such charge; the UPI box says "UPI code not supplied yet").
- Both are company layouts, so they no longer carry the DUMMY LAYOUT marker. The downloads on the
  customer profile and loan page use the newest version.
- The nine others moved to docs/archive/templates-removed-0014. Migration 0012 retires any that were
  active. Receipts, sanction letters, terms statements, disbursement acknowledgements, group
  statements and closure certificates are no longer printed (the code records "not generated").
  The API tests still load the archived ones as labelled fixtures, so those code paths stay tested.
- The Templates settings page is removed (its API stays, admin only).
- Setting `disbursement_required_signed_documents` default is now ['INCOME_GEN_APPLICATION']
  (it named the removed terms statement, which would have blocked every disbursement). Existing
  databases keep their stored value until an admin changes it in System settings.
