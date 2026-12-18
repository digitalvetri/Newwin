# 0005 Collection: payment confirmations, contact-hour reasons, receipt render retries (Slice 7)

Status: **approved** with the Slice 7 plan (change request: tables and columns added, nothing removed)
Date: 2026-12-18
Slice: 7

## What the spec says

- §19.5: UPI and bank payments wait until an admin has seen the money on the statement.
  `payments` (§24.3) lets only its status change, so it has nowhere to record who decided and why.
- §20.4: contacts happen within contact hours. §24.3 `followups` has no field for the reason
  when a contact falls outside them.
- §23.6: a receipt is issued for every posted payment. When the pdf service is down, a payment
  must not fail (§33.3, gate item 5), so the receipt has to be rendered later.
- §19.2 and §27.22: when partial payments and payment through the group leader are allowed is
  open (Q-39, Q-38); what happens to money above what is due is open (Q-45).

## Change (migration 0006)

| Change | Why |
|---|---|
| Table `payment_confirmations` (append-only, one row per payment) | The admin, decision (`posted` or `rejected`), remarks and time of each UPI or bank confirmation. A deferred trigger refuses a non-cash payment that is `posted` or `rejected` without this row, a cash payment left pending, and a `reversed` payment without an approved reversal (rule tests S7-1 to S7-5). |
| Reversal: `decided_by` must differ from `requested_by`; deciding needs a re-check within 5 minutes | 403 `same_person` for the requester. Approval writes equal and opposite allocations and `payment_reversal` ledger debits; the payment becomes `reversed`; the receipt keeps its number and is marked VOID. |
| Column `followups.outside_hours_reason` | Outside the `contact_hours` setting (9:00–18:00 IST) a contact needs a reason (422 `outside_contact_hours`), and admins are alerted. |
| Columns `generated_documents.attempts`, `last_attempt_at` | A render that fails because the pdf service is unreachable stays `queued`. The API retries queued rows every 30 s (up to 120 attempts, then `failed`). This also closes the Slice 6 later.md item about stale queued documents. |
| Settings `partial_payment_allowed` (unconfirmed, DUMMY true, Q-39), `paid_through_leader_allowed` (unconfirmed, DUMMY false, Q-38), `contacts_per_week_limit` (unconfirmed, not set: only a warning above two contacts in 7 days, Q-41), `contact_hours`, `overdue_ageing_bands` (internal monitoring bands, §20.2) | Company decisions. Production refuses the unconfirmed ones. |
| More than is due to date is refused (422 `amount_exceeds_due`) | Q-45 is open: no advance or excess handling is invented. |
| Receipt number `NWR-<branch>-<year>-<6 digits>` from the yearly counter | One series per branch and year (§23.6). |
