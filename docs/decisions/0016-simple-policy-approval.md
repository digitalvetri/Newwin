# 0016. Simple interest policy approval

Status: accepted (owner, chat 19 Dec 2026: "that interest rate approval can be made into simple
approval"; plan approved "Approve, build it").

Changes §27.15 `POST /policies/{id}/approve`, which required a signed document.

- The signed company document is **optional**. If one is attached it must still be visible to the
  approver and pass the virus scan.
- Migration 0013 replaces `interest_policies_check` with `interest_policies_approved_check`: an
  approved policy still needs an approver and a start date.
- **Kept:** the password re-check (5 minutes), production refusing DUMMY policies, the audit entry
  (`policy.approve`, document recorded as null when none), and frozen terms on approved loans.
- Screen: one confirmation card showing method, rate, payments a year and fee; "Starts from"
  defaults to today; the file box is marked optional.

Why: on a machine without the virus scanner the upload never finished scanning, so no policy could
be approved, and the owner prefers a one-click approval.
