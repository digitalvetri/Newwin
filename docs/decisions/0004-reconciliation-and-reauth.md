# 0004 Reconciliation results, re-check before sensitive actions, disbursement attempts (Slice 6)

Status: **approved** with the Slice 6 plan (change request; columns and tables added, nothing removed)
Date: 2026-12-18
Slice: 6

## What the spec says

- §17.6 and §33.3: a daily reconciliation compares the ledger with disbursements and payments
  and "reports differences". §24.3 has no table for its results.
- §27.15 (policy approval) and §27.20 (disbursement authorisation) are sensitive, and §29 asks for
  a fresh password or TOTP check. §24.3 has nowhere to record when it was last given.
- §17.3: a failed transfer is retried. `disbursement_transactions` (append-only) already numbers
  attempts; the spec does not say whether a retry is a new disbursement or a new attempt.
- §18.2: a processing fee may be "deducted or paid separately". `interest_policies` has the fee
  type and value only.

## Change (migration 0005)

| Change | Why |
|---|---|
| Tables `reconciliation_runs` and `reconciliation_findings`, both append-only (rule test S6-4) | Each run (daily at 01:00 IST from the worker, or `job:run reconciliation`) and every difference is kept, and shown on Disbursement → Reconciliation. Checks built now: §33.3 check 1 (ledger principal = disbursed − principal paid − waived − written off), 2 (instalment paid amounts = allocations) and 5 (each active loan has one successful disbursement and one current schedule). Checks 3 and 4 need collections (Slice 7). |
| Column `user_sessions.reauth_at`, endpoint `POST /auth/reauth` (password or TOTP) | Policy approval, disbursement authorisation and reversal answer 403 `reauth_required` unless the check was given in this session within 5 minutes. |
| A failed transfer is retried on the **same** disbursement as attempt #2, after a fresh authorisation (`POST /disbursements/{id}/retry`) | One instruction per loan keeps "live disbursement" simple (409 `live_disbursement_exists`) and the attempts in one place, which is what the gate screenshot shows. |
| Column `interest_policies.processing_fee_collection` (`deducted` or `paid_separately`, required when there is a fee) | Prepare checks that net + deducted fee = sanctioned amount (422 `deductions_mismatch`); a deducted fee posts `fee_demand` and `fee_netted`. |
| Trigger: an approved interest policy cannot be edited (rule test S6-1) | §18.2 "a change makes a new version", enforced in the database. |
| Deferred trigger: a disbursement cannot be `successful` without its principal in the ledger, nor `reversed` without the reversal (S6-2, S6-3) | The ledger and the disbursement status cannot drift apart, whatever the code does. |
| Setting `disbursement_required_signed_documents` (unconfirmed; DUMMY value INCOME_GEN_APPLICATION, TERMS_STATEMENT) | Which signed documents must exist before money moves is the company's decision (Q-57, Q-60). The Tamil undertaking is left out until Q-57 is answered. Production refuses the setting while it is unconfirmed. |
| Setting `approval_amount_limit` (unconfirmed, DUMMY: no limit) and `separate_approver_and_disburser` (existing, DUMMY true) | Q-64. With the separation on, the person who prepared the instruction or sanctioned the loan cannot authorise it (409 `same_person`). |

## Routes added beyond §27 as written

`GET /approvals/queue`, `GET /approvals/{applicationId}` (the approval workspace, §27.18 screen),
`POST /applications/{id}/remarks`, `GET /documents/generated`, `POST /documents/generated/{id}/signed-copies`,
`POST /disbursements/{id}/retry`, `POST /disbursements/{id}/reverse`, `GET /reconciliation/runs`,
`GET /reconciliation/runs/{id}`. Each declares a permission and applies agent scope; all are in the
endpoint test matrix (`apps/api/test/endpoints.test.ts`).

## Effect

Nothing in 0001 to 0004 changes meaning. The rule tests for the new rules are S6-1 to S6-4 and §24.6 test 18.
