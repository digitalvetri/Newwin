-- Undo of 0023. The papers already made stay; the forms they were made from count as approved by whoever made the first one.
UPDATE settings SET value = 'true'::jsonb
 WHERE key = 'disbursement_paper_signature_accepted' AND value = 'false'::jsonb AND updated_by IS NULL;
UPDATE settings SET value = '["INCOME_GEN_APPLICATION"]'::jsonb
 WHERE key = 'disbursement_required_signed_documents' AND value = '["INCOME_GEN_APPLICATION", "TAMIL_LOAN_FORM"]'::jsonb;
DROP INDEX ix_gendoc_member;
UPDATE document_templates SET approved_by = coalesce(approved_by, created_by), approved_at = coalesce(approved_at, created_at) WHERE built_in AND status <> 'draft';
ALTER TABLE document_templates DROP CONSTRAINT document_templates_check;
ALTER TABLE document_templates ADD CONSTRAINT document_templates_check
  CHECK (status = 'draft' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL));
ALTER TABLE document_templates DROP COLUMN built_in;
