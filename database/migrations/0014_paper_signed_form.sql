-- Decision 0019: the person preparing a payment may confirm that the signed form is held on paper
-- instead of uploading a photo of it. prepared_by and created_at say who confirmed it and when.
ALTER TABLE disbursements ADD COLUMN form_signed_on_paper boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN disbursements.form_signed_on_paper IS 'prepared_by confirmed the required forms are signed on paper; no signed copy was uploaded (decision 0019).';
