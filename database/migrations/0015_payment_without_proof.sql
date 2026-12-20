-- Decision 0020: a payment may be recorded as given without a bank reference or a proof file.
-- The row must say so itself: a missing proof is still refused unless without_proof is set.
ALTER TABLE disbursement_transactions ADD COLUMN without_proof boolean NOT NULL DEFAULT false;
ALTER TABLE disbursement_transactions DROP CONSTRAINT disbursement_transactions_check;
ALTER TABLE disbursement_transactions ADD CONSTRAINT disbursement_transactions_proof_check
  CHECK (result <> 'successful' OR (transaction_reference IS NOT NULL AND (evidence_file_id IS NOT NULL OR without_proof)));
COMMENT ON TABLE disbursement_transactions IS 'Append-only transfer attempts. Success needs a reference, and an evidence file unless without_proof is set (decision 0020).';
COMMENT ON COLUMN disbursement_transactions.without_proof IS 'recorded_by confirmed the money was given and attached no proof file (decision 0020).';
