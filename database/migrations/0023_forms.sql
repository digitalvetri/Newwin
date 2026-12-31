-- 0023: forms that make themselves (C-24, C-26).
-- built_in marks a form that ships with the app. The app stores its text here the first time it makes one, so
-- every saved paper keeps the exact version it was made from. Nobody loads it or switches it on.
ALTER TABLE document_templates ADD COLUMN built_in boolean NOT NULL DEFAULT false;
ALTER TABLE document_templates DROP CONSTRAINT document_templates_check;
ALTER TABLE document_templates ADD CONSTRAINT document_templates_check
  CHECK (status = 'draft' OR built_in OR (approved_by IS NOT NULL AND approved_at IS NOT NULL));

CREATE INDEX ix_gendoc_member ON generated_documents (application_member_id, generated_at DESC) WHERE application_member_id IS NOT NULL;

-- C-24: the payout needs the signed application and the signed Tamil page of that member, uploaded.
-- A value New Win changed itself is left alone.
UPDATE settings SET value = '["INCOME_GEN_APPLICATION", "TAMIL_LOAN_FORM"]'::jsonb
 WHERE key = 'disbursement_required_signed_documents' AND value = '["INCOME_GEN_APPLICATION"]'::jsonb;
UPDATE settings SET value = 'false'::jsonb
 WHERE key = 'disbursement_paper_signature_accepted' AND value = 'true'::jsonb AND updated_by IS NULL;
