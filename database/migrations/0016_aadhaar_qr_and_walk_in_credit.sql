-- Decision 0022: the Aadhaar Secure QR is checked on our own server, and PAN and the credit score
-- can be taken while the person is still a walk-in.

-- What the QR on each uploaded side said. Never the QR's text (§8.3): only the outcome, the last
-- four digits, the day it was made, and which details differ from the walk-in (names of fields).
ALTER TABLE walk_in_documents
  ADD COLUMN qr_status text CHECK (qr_status IN ('genuine','not_genuine','old_format','unreadable','not_aadhaar','none')),
  ADD COLUMN qr_is_test boolean NOT NULL DEFAULT false,
  ADD COLUMN qr_last4 char(4) CHECK (qr_last4 ~ '^[0-9]{4}$'),
  ADD COLUMN printed_last4 char(4) CHECK (printed_last4 ~ '^[0-9]{4}$'),
  ADD COLUMN qr_made_on date,
  ADD COLUMN qr_mismatch text[],
  ADD COLUMN photo_file_id uuid REFERENCES files(id),
  ADD CONSTRAINT walk_in_documents_qr_genuine CHECK ((qr_status = 'genuine') = (qr_last4 IS NOT NULL)),
  ADD CONSTRAINT walk_in_documents_qr_photo CHECK (photo_file_id IS NULL OR qr_status = 'genuine');
COMMENT ON COLUMN walk_in_documents.qr_status IS 'genuine = signed by UIDAI. NULL on rows from before decision 0022.';
COMMENT ON COLUMN walk_in_documents.qr_is_test IS 'Signed by a DUMMY test key, never by UIDAI. Cannot happen in production.';

ALTER TABLE walk_ins
  ADD COLUMN father_name text,
  ADD COLUMN spouse_name text,
  ADD COLUMN pan_masked text,
  ADD COLUMN pan_enc bytea,
  ADD COLUMN pan_file_id uuid REFERENCES files(id),
  ADD CONSTRAINT walk_ins_pan CHECK ((pan_masked IS NULL) = (pan_enc IS NULL)),
  ADD CONSTRAINT walk_ins_relatives CHECK (
    coalesce(father_name, '') || ' ' || coalesce(spouse_name, '') !~ '[0-9]{4}[ ]?[0-9]{4}[ ]?[0-9]{4}');

-- A credit report can belong to a walk-in first; on registration it gains customer_id.
ALTER TABLE credit_reports ALTER COLUMN customer_id DROP NOT NULL;
ALTER TABLE credit_reports ADD COLUMN walk_in_id uuid REFERENCES walk_ins(id);
ALTER TABLE credit_reports ADD CONSTRAINT credit_report_has_subject CHECK (customer_id IS NOT NULL OR walk_in_id IS NOT NULL);
CREATE INDEX ix_credit_walk_in ON credit_reports(walk_in_id, pulled_at DESC) WHERE walk_in_id IS NOT NULL;
