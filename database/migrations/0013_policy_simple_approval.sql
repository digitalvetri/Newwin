-- Decision 0016: interest policy approval no longer requires a signed document. The approver and the
-- start date are still required; a document can still be attached. The password check stays in the API.
ALTER TABLE interest_policies DROP CONSTRAINT interest_policies_check;
ALTER TABLE interest_policies ADD CONSTRAINT interest_policies_approved_check
  CHECK (status = 'draft' OR (approved_by IS NOT NULL AND effective_from IS NOT NULL));
